// SPDX-License-Identifier: GPL-2.0-or-later
/*
 * Broadcom BCM68560_B1 WAN_TOP (0x82db2000..0x82db21ff) RESCAL, 50 MHz PLL,
 * Merlin SerDes PMI Bus, Mode Gearbox Control, and Safe XRDP WAN BBH Telemetry.
 *
 * CRITICAL SILICON SAFETY INVARIANTS:
 *   - NEVER power off BPCM PMB_ADDR_WAN (0x1013); preserve word 0x10 BIT(5) (SGMIIPLUS2).
 *   - NEVER touch WAN_TOP offsets >= +0x200 (QEGPHY 0x82db2200 / SGMIIPLUS2 0x82db2280).
 *   - NEVER read unclocked PON MAC MMIO (NGPON 0x82db4000, GPON_RX 0x82db1000,
 *     EPON_TOP 0x82dac000) unless serdes_pll_lock && mac_clocked!
 *   - ALWAYS keep WAN_TOP_MISC_3 BIT(7) laser_oe = 0 unless explicitly armed!
 */

#include <linux/bcm6856_xrdp_offload.h>
#include <linux/delay.h>
#include <linux/errno.h>
#include <linux/io.h>
#include <linux/iopoll.h>
#include <linux/jiffies.h>

#include "bcm6856_pon.h"

/* -------------------------------------------------------------------------
 * PMI Bus Access (WAN_TOP +0x5c..+0x68, polling +0x68 BIT(16) ACK)
 * ------------------------------------------------------------------------- */

int bcm6856_pon_pmi_read(struct bcm6856_pon_dev *pon, u32 addr, u16 *val_out)
{
	u32 sts = 0;
	int ret;

	if (!pon->wan_top || !val_out)
		return -ENODEV;

	mutex_lock(&pon->serdes_lock);

	writel(WAN_PMI_CMD_IDLE, pon->wan_top + WAN_TOP_PMI_LP_0);
	writel(addr, pon->wan_top + WAN_TOP_PMI_LP_1);
	writel(WAN_PMI_CMD_READ, pon->wan_top + WAN_TOP_PMI_LP_0);

	ret = readl_poll_timeout_atomic(pon->wan_top + WAN_TOP_PMI_LP_3,
					sts, (sts & WAN_PMI_LP_3_ACK),
					5, 10000);
	writel(WAN_PMI_CMD_IDLE, pon->wan_top + WAN_TOP_PMI_LP_0);

	mutex_unlock(&pon->serdes_lock);

	if (ret)
		return -ETIMEDOUT;
	if (sts & WAN_PMI_LP_3_ERR)
		return -EIO;

	*val_out = (u16)(sts & WAN_PMI_LP_3_RDDATA_MASK);
	return 0;
}

int bcm6856_pon_pmi_write(struct bcm6856_pon_dev *pon, u32 addr,
			  u16 val, u16 mask)
{
	u32 sts = 0;
	int ret;

	if (!pon->wan_top)
		return -ENODEV;

	mutex_lock(&pon->serdes_lock);

	writel(WAN_PMI_CMD_IDLE, pon->wan_top + WAN_TOP_PMI_LP_0);
	writel(addr, pon->wan_top + WAN_TOP_PMI_LP_1);
	writel(((u32)val << 16) | (u32)mask, pon->wan_top + WAN_TOP_PMI_LP_2);
	writel(WAN_PMI_CMD_WRITE, pon->wan_top + WAN_TOP_PMI_LP_0);

	ret = readl_poll_timeout_atomic(pon->wan_top + WAN_TOP_PMI_LP_3,
					sts, (sts & WAN_PMI_LP_3_ACK),
					5, 10000);
	writel(WAN_PMI_CMD_IDLE, pon->wan_top + WAN_TOP_PMI_LP_0);

	mutex_unlock(&pon->serdes_lock);

	if (ret)
		return -ETIMEDOUT;
	if (sts & WAN_PMI_LP_3_ERR)
		return -EIO;
	return 0;
}

/* -------------------------------------------------------------------------
 * Laser OE control in WAN_TOP_MISC_3 (+0x4c BIT(7)) & FORCE_LBE (+0x9c)
 * ------------------------------------------------------------------------- */

void bcm6856_pon_serdes_set_laser_oe(struct bcm6856_pon_dev *pon, bool enable)
{
	u32 v, ngpon_tx;

	if (!pon->wan_top)
		return;

	mutex_lock(&pon->serdes_lock);

	/* NEVER force continuous LBE on */
	writel(0U, pon->wan_top + WAN_TOP_FORCE_LBE_CTRL);

	v = readl(pon->wan_top + WAN_TOP_MISC_3);
	if (pon->lbe_active_low)
		v |= WAN_MISC_3_LASER_INVERT;
	else
		v &= ~WAN_MISC_3_LASER_INVERT;

	/* Keep NGPON_GBOX_TX_CTL TXEN strictly OFF unless laser_tx_allow && tdma_ready */
	ngpon_tx = readl(pon->wan_top + WAN_TOP_NGPON_GBOX_TX_CTL);
	if (enable && pon->tdma_ready) {
		v |= WAN_MISC_3_LASER_OE;
		if (pon->active_mode == BCM6856_PON_MODE_XGPON)
			ngpon_tx |= WAN_NGPON_TX_CTL_TXEN;
		else
			ngpon_tx &= ~WAN_NGPON_TX_CTL_TXEN;
	} else {
		v &= ~WAN_MISC_3_LASER_OE;
		ngpon_tx &= ~WAN_NGPON_TX_CTL_TXEN;
	}

	writel(ngpon_tx, pon->wan_top + WAN_TOP_NGPON_GBOX_TX_CTL);
	writel(v, pon->wan_top + WAN_TOP_MISC_3);
	pon->serdes.ngpon_tx_ctl = ngpon_tx;
	pon->serdes.misc_3 = v;

	mutex_unlock(&pon->serdes_lock);
}

bool bcm6856_pon_serdes_get_laser_oe(struct bcm6856_pon_dev *pon)
{
	if (!pon->wan_top)
		return false;

	return !!(readl(pon->wan_top + WAN_TOP_MISC_3) & WAN_MISC_3_LASER_OE);
}

/* -------------------------------------------------------------------------
 * Safe Register & XRDP WAN BBH Refresh (NEVER touches unclocked PON MACs)
 * ------------------------------------------------------------------------- */

void bcm6856_pon_serdes_refresh(struct bcm6856_pon_dev *pon)
{
	struct bcm6856_serdes_state *s = &pon->serdes;
	u32 bpcm_val = 0;

	if (pon->wan_top) {
		s->rescal_status = readl(pon->wan_top + WAN_TOP_RESCAL_STATUS_0);
		s->rescal_done = !!(s->rescal_status & WAN_RESCAL_STATUS_0_DONE);
		s->pll_ctl = readl(pon->wan_top + WAN_TOP_SERDES_PLL_CTL);
		s->misc_0 = readl(pon->wan_top + WAN_TOP_MISC_0);
		s->misc_1 = readl(pon->wan_top + WAN_TOP_MISC_1);
		s->misc_2 = readl(pon->wan_top + WAN_TOP_MISC_2);
		s->misc_3 = readl(pon->wan_top + WAN_TOP_MISC_3);
		s->gpon_gearbox_0 = readl(pon->wan_top + WAN_TOP_GPON_GEARBOX_0);
		s->gpon_gearbox_status = readl(pon->wan_top + WAN_TOP_GPON_GEARBOX_STATUS);
		s->ngpon_rx_ctl_0 = readl(pon->wan_top + WAN_TOP_NGPON_GBOX_RX_CTL_0);
		s->ngpon_tx_ctl = readl(pon->wan_top + WAN_TOP_NGPON_GBOX_TX_CTL);
		s->ngpon_status = readl(pon->wan_top + WAN_TOP_NGPON_GBOX_STATUS);
		s->ten_g_gearbox = readl(pon->wan_top + WAN_TOP_TEN_G_GEARBOX);
		s->serdes_status_0 = readl(pon->wan_top + WAN_TOP_SERDES_STATUS);
		s->serdes_status_1 = s->gpon_gearbox_status;

		s->serdes_pll_lock = !!(s->serdes_status_0 &
					(WAN_SERDES_STS_PLL0_LOCK |
					 WAN_SERDES_STS_PLL1_LOCK));
		s->rx_clk_valid = !!(s->serdes_status_0 & WAN_SERDES_STS_RX_CLK_VLD);
		s->tx_clk_valid = !!(s->serdes_status_0 & WAN_SERDES_STS_TX_CLK_VLD);

		/*
		 * Guard unclocked PON MAC MMIO reads: only mark mac_clocked true
		 * if PLL is locked AND RX/TX clocks are reported valid by silicon.
		 */
		s->mac_clocked = s->serdes_pll_lock &&
				 s->rx_clk_valid &&
				 s->tx_clk_valid;
	}

	if (pon->bbh_tx_wan && pon->bbh_rx_wan) {
		s->bbh_tx_wan_0 = readl(pon->bbh_tx_wan + 0x00);
		s->bbh_rx_wan_0 = readl(pon->bbh_rx_wan + 0x00);
		s->bbh_wan_ok = true;
	} else {
		s->bbh_wan_ok = false;
	}

	if (!bcm6856_xrdp_bpcm_read(BCM6856_BPCM_DEV_WAN,
				    BCM6856_BPCM_WAN_CFG_REG, &bpcm_val))
		s->bpcm_wan_cfg = bpcm_val;
}

/* -------------------------------------------------------------------------
 * Safe Mode Gearbox Configuration (xgpon / gpon / epon-d10g / epon / auto)
 * ------------------------------------------------------------------------- */

static const enum bcm6856_pon_mode bcm6856_auto_probe_order[] = {
	BCM6856_PON_MODE_XGPON,
	BCM6856_PON_MODE_EPON_D10G,
	BCM6856_PON_MODE_GPON,
	BCM6856_PON_MODE_EPON,
};

static void serdes_apply_gearbox_locked(struct bcm6856_pon_dev *pon,
					enum bcm6856_pon_mode mode)
{
	u32 misc3, gpon_gbox, ngpon_rx, ngpon_tx, ten_g;

	misc3 = readl(pon->wan_top + WAN_TOP_MISC_3);
	misc3 &= ~(WAN_MISC_3_LASER_OE | WAN_MISC_3_WAN_IF_SEL |
		   WAN_MISC_3_WAN_IF_SEL_HS | WAN_MISC_3_LASER_MODE_MASK);
	if (pon->lbe_active_low)
		misc3 |= WAN_MISC_3_LASER_INVERT;
	else
		misc3 &= ~WAN_MISC_3_LASER_INVERT;

	gpon_gbox = readl(pon->wan_top + WAN_TOP_GPON_GEARBOX_0);
	ngpon_rx = readl(pon->wan_top + WAN_TOP_NGPON_GBOX_RX_CTL_0);
	ngpon_tx = readl(pon->wan_top + WAN_TOP_NGPON_GBOX_TX_CTL);
	ten_g = readl(pon->wan_top + WAN_TOP_TEN_G_GEARBOX);

	/* ALWAYS keep NGPON TXEN disabled during mode/gearbox configuration */
	ngpon_tx &= ~WAN_NGPON_TX_CTL_TXEN;

	switch (mode) {
	case BCM6856_PON_MODE_XGPON:
	case BCM6856_PON_MODE_AUTO:
		/*
		 * NGPON / 10G XG-PON1 passive RX gearbox (laser_oe=0, NGPON_TX=0).
		 * AUTO starts with safe passive 10G RX until carrier/PLL locks.
		 */
		misc3 |= WAN_MISC_3_WAN_IF_SEL | WAN_MISC_3_WAN_IF_SEL_HS |
			 (3U << WAN_MISC_3_LASER_MODE_SHIFT);
		gpon_gbox |= WAN_GPON_GBOX_SW_RST_ALL;
		ngpon_rx |= WAN_NGPON_RX_CTL_0_RSTN | WAN_NGPON_RX_CTL_0_RXEN;
		ten_g &= ~WAN_TEN_G_GBOX_CLK_EN;
		break;

	case BCM6856_PON_MODE_GPON:
		/*
		 * 2.5G/1.25G GPON interface selection + GPON_GEARBOX_0 RX/TX
		 * FIFO sync release (laser_oe remains strictly 0).
		 */
		misc3 |= WAN_MISC_3_WAN_IF_SEL |
			 (1U << WAN_MISC_3_LASER_MODE_SHIFT);
		ngpon_rx &= ~WAN_NGPON_RX_CTL_0_RXEN;
		ten_g &= ~WAN_TEN_G_GBOX_CLK_EN;

		/* Pulse GPON gearbox FIFO resets, then release cleanly */
		gpon_gbox |= WAN_GPON_GBOX_SW_RST_ALL |
			     WAN_GPON_GBOX_CLR_TX_DRIFT |
			     WAN_GPON_GBOX_CLR_TX_COLL;
		writel(gpon_gbox, pon->wan_top + WAN_TOP_GPON_GEARBOX_0);
		udelay(2);
		gpon_gbox &= ~(WAN_GPON_GBOX_SW_RST_ALL |
			       WAN_GPON_GBOX_CLR_TX_DRIFT |
			       WAN_GPON_GBOX_CLR_TX_COLL);
		gpon_gbox |= WAN_GPON_GBOX_RX_20BIT_ORDER |
			     WAN_GPON_GBOX_TX_20BIT_ORDER;
		break;

	case BCM6856_PON_MODE_EPON_D10G:
		/* 10G/1G asymmetric 10G-EPON interface selection (passive RX) */
		misc3 |= WAN_MISC_3_WAN_IF_SEL_HS |
			 (2U << WAN_MISC_3_LASER_MODE_SHIFT);
		gpon_gbox |= WAN_GPON_GBOX_SW_RST_ALL;
		ngpon_rx &= ~WAN_NGPON_RX_CTL_0_RXEN;
		ten_g |= WAN_TEN_G_GBOX_RX_CGEN_RSTN |
			 WAN_TEN_G_GBOX_TX_CGEN_RSTN |
			 WAN_TEN_G_GBOX_RX_GBOX_RSTN |
			 WAN_TEN_G_GBOX_TX_GBOX_RSTN |
			 WAN_TEN_G_GBOX_CLK_EN;
		break;

	case BCM6856_PON_MODE_EPON:
		/* 1G/2G EPON interface selection (passive RX) */
		misc3 |= (2U << WAN_MISC_3_LASER_MODE_SHIFT);
		gpon_gbox |= WAN_GPON_GBOX_SW_RST_ALL;
		ngpon_rx &= ~WAN_NGPON_RX_CTL_0_RXEN;
		ten_g &= ~WAN_TEN_G_GBOX_CLK_EN;
		break;

	case BCM6856_PON_MODE_OFF:
	default:
		/* Safe idle baseline with laser_oe=0 and all gearboxes quiet */
		gpon_gbox |= WAN_GPON_GBOX_SW_RST_ALL;
		ngpon_rx &= ~WAN_NGPON_RX_CTL_0_RXEN;
		ten_g &= ~WAN_TEN_G_GBOX_CLK_EN;
		break;
	}

	writel(misc3, pon->wan_top + WAN_TOP_MISC_3);
	writel(gpon_gbox, pon->wan_top + WAN_TOP_GPON_GEARBOX_0);
	writel(ngpon_rx, pon->wan_top + WAN_TOP_NGPON_GBOX_RX_CTL_0);
	writel(ngpon_tx, pon->wan_top + WAN_TOP_NGPON_GBOX_TX_CTL);
	writel(ten_g, pon->wan_top + WAN_TOP_TEN_G_GEARBOX);
}

int bcm6856_pon_serdes_configure_mode(struct bcm6856_pon_dev *pon,
				      enum bcm6856_pon_mode mode)
{
	if (!pon->wan_top)
		return -ENODEV;

	/* Always disarm laser_oe when changing PON mode */
	bcm6856_pon_serdes_set_laser_oe(pon, false);

	/* GN28L97B TX burst driver is 2.5G max: XGS-PON 10G US unsupported */
	if (mode == BCM6856_PON_MODE_XGSPON)
		return -EOPNOTSUPP;

	mutex_lock(&pon->serdes_lock);
	serdes_apply_gearbox_locked(pon, mode);
	if (mode == BCM6856_PON_MODE_AUTO) {
		pon->serdes.auto_probe_idx = 0;
		pon->serdes.auto_probe_mode = bcm6856_auto_probe_order[0];
		pon->serdes.auto_probe_next_jiffies = jiffies + 5U * HZ;
	} else {
		pon->serdes.auto_probe_mode = mode;
		pon->serdes.auto_probe_next_jiffies = 0;
	}
	mutex_unlock(&pon->serdes_lock);

	bcm6856_pon_serdes_refresh(pon);
	return 0;
}

/*
 * Passive RX mode cycler for BCM6856_PON_MODE_AUTO.
 * Called by watchdog ONLY when optical carrier is present (!bob.los) and
 * SerDes PLL is not yet locked (!serdes.serdes_pll_lock). Laser stays OFF!
 */
void bcm6856_pon_serdes_auto_probe_step(struct bcm6856_pon_dev *pon)
{
	enum bcm6856_pon_mode next_mode;

	if (!pon || !pon->wan_top || pon->mode != BCM6856_PON_MODE_AUTO)
		return;
	if (pon->bob.los || pon->serdes.serdes_pll_lock)
		return;

	if (!pon->serdes.auto_probe_next_jiffies) {
		if (pon->serdes.auto_probe_mode != bcm6856_auto_probe_order[0]) {
			bcm6856_pon_serdes_set_laser_oe(pon, false);
			mutex_lock(&pon->serdes_lock);
			pon->serdes.auto_probe_idx = 0;
			pon->serdes.auto_probe_mode = bcm6856_auto_probe_order[0];
			pon->serdes.auto_probe_next_jiffies = jiffies + 5U * HZ;
			serdes_apply_gearbox_locked(pon, bcm6856_auto_probe_order[0]);
			mutex_unlock(&pon->serdes_lock);
			bcm6856_pon_serdes_refresh(pon);
		} else {
			pon->serdes.auto_probe_idx = 0;
			pon->serdes.auto_probe_next_jiffies = jiffies + 5U * HZ;
		}
		return;
	}

	if (time_before(jiffies, pon->serdes.auto_probe_next_jiffies))
		return;

	/* Guarantee laser_oe=0 and NGPON_TX=0 before stepping passive RX */
	bcm6856_pon_serdes_set_laser_oe(pon, false);

	mutex_lock(&pon->serdes_lock);
	pon->serdes.auto_probe_idx =
		(u8)((pon->serdes.auto_probe_idx + 1U) %
		     ARRAY_SIZE(bcm6856_auto_probe_order));
	next_mode = bcm6856_auto_probe_order[pon->serdes.auto_probe_idx];
	pon->serdes.auto_probe_mode = next_mode;
	pon->serdes.auto_probe_next_jiffies = jiffies + 5U * HZ;
	serdes_apply_gearbox_locked(pon, next_mode);
	mutex_unlock(&pon->serdes_lock);

	bcm6856_pon_serdes_refresh(pon);
	bcm6856_pon_log_event(pon, "auto_rx", pon->state, pon->state,
			      "passive RX probe -> %s (laser=OFF)",
			      bcm6856_pon_mode_str(next_mode));
}

/* -------------------------------------------------------------------------
 * Initial Live-Proven WAN_TOP Bring-Up (RESCAL + 50MHz PLL + MISC_2 + PMI)
 * ------------------------------------------------------------------------- */

int bcm6856_pon_serdes_init(struct bcm6856_pon_dev *pon)
{
	static const u32 misc2_stages[] = { 0x20U, 0x30U, 0x38U, 0x3cU, 0x3eU };
	u32 val = 0, st = 0;
	u16 d0b9 = 0, d0b1 = 0, d100 = 0;
	int i, ret;

	if (!pon->wan_top)
		return -ENODEV;

	/*
	 * Verify BPCM PMB_ADDR_WAN (0x1013) word 0x10 safely via shared spinlock.
	 * NEVER power off 0x1013 and ALWAYS preserve BIT(5) (SGMIIPLUS2)!
	 */
	ret = bcm6856_xrdp_bpcm_read(BCM6856_BPCM_DEV_WAN,
				     BCM6856_BPCM_WAN_CFG_REG, &val);
	if (!ret) {
		pon->serdes.bpcm_wan_cfg = val;
		if (!(val & BCM6856_BPCM_WAN_SGMII_BIT)) {
			/* Never clear existing bits; ensure SGMIIPLUS2 stays enabled */
			val |= BCM6856_BPCM_WAN_SGMII_BIT;
			(void)bcm6856_xrdp_bpcm_write(BCM6856_BPCM_DEV_WAN,
						      BCM6856_BPCM_WAN_CFG_REG,
						      val);
			pon->serdes.bpcm_wan_cfg = val;
		}
	}

	/* Ensure laser_oe = 0 and FORCE_LBE = 0 before bringing up SerDes */
	bcm6856_pon_serdes_set_laser_oe(pon, false);

	mutex_lock(&pon->serdes_lock);

	/* 1. Safe RESCAL calibration (writel 0x8000 -> poll +0x38 BIT(26)) */
	st = readl(pon->wan_top + WAN_TOP_RESCAL_STATUS_0);
	if (!(st & WAN_RESCAL_STATUS_0_DONE)) {
		writel(WAN_RESCAL_CFG_RSTB, pon->wan_top + WAN_TOP_RESCAL_CFG);
		ret = readl_poll_timeout(pon->wan_top + WAN_TOP_RESCAL_STATUS_0,
					 st, (st & WAN_RESCAL_STATUS_0_DONE),
					 100, 50000);
		if (ret)
			dev_warn(pon->dev,
				 "WAN_TOP RESCAL timeout (status=0x%08x)\n", st);
	}
	pon->serdes.rescal_status = st;
	pon->serdes.rescal_done = !!(st & WAN_RESCAL_STATUS_0_DONE);

	/* 2. 50 MHz reference clock PLL_CTL (0x105) + MISC_0 REFIN_EN (0x2) */
	writel(WAN_SERDES_PLL_CTL_50MHZ, pon->wan_top + WAN_TOP_SERDES_PLL_CTL);
	writel(WAN_MISC_0_REFIN_EN, pon->wan_top + WAN_TOP_MISC_0);

	/* 3. Staged MISC_2 reset release: 0x20 -> 0x30 -> 0x38 -> 0x3c -> 0x3e */
	val = readl(pon->wan_top + WAN_TOP_MISC_2);
	if ((val & WAN_MISC_2_ALL_RSTB_MASK) != WAN_MISC_2_ALL_RSTB_MASK) {
		for (i = 0; i < ARRAY_SIZE(misc2_stages); i++) {
			writel(misc2_stages[i], pon->wan_top + WAN_TOP_MISC_2);
			usleep_range(500, 1000);
		}
		usleep_range(1000, 2000);
	}

	mutex_unlock(&pon->serdes_lock);

	/* 4. Verify live PMI bus connectivity against Merlin SerDes IDs */
	ret = bcm6856_pon_pmi_read(pon, WAN_PMI_ADDR_D0B9, &d0b9);
	if (!ret)
		ret = bcm6856_pon_pmi_read(pon, WAN_PMI_ADDR_D0B1, &d0b1);
	if (!ret)
		ret = bcm6856_pon_pmi_read(pon, WAN_PMI_ADDR_D100, &d100);

	if (!ret) {
		pon->serdes.pmi_ok = true;
		pon->serdes.pmi_id_d0b9 = d0b9;
		pon->serdes.pmi_id_d0b1 = d0b1;
		pon->serdes.pmi_id_d100 = d100;
	} else {
		pon->serdes.pmi_ok = false;
		dev_warn(pon->dev, "WAN SerDes PMI probe failed: %d\n", ret);
	}

	/* Apply safe initial mode (laser_oe remains strictly 0) */
	bcm6856_pon_serdes_configure_mode(pon, pon->mode);
	bcm6856_pon_serdes_refresh(pon);

	dev_info(pon->dev,
		 "WAN_TOP ready: rescal=%d(0x%08x) pll_ctl=0x%08x misc2=0x%08x misc3=0x%08x pmi=%d(d0b9=0x%04x d0b1=0x%04x d100=0x%04x)\n",
		 pon->serdes.rescal_done, pon->serdes.rescal_status,
		 pon->serdes.pll_ctl, pon->serdes.misc_2, pon->serdes.misc_3,
		 pon->serdes.pmi_ok, d0b9, d0b1, d100);

	return 0;
}
