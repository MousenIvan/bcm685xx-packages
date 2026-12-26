// SPDX-License-Identifier: GPL-2.0-or-later
/*
 * Broadcom BCM68560_B1 (Tianyi TEWA-1108V) Platform Infrastructure Driver
 *
 * Pure open-source Linux 6.18 driver providing:
 *   1. PMC v3.1 / PROCMON / PVT Sensor (0xffb20100, lock-free keyhole kh=2):
 *      - SoC Die Temperature + 7 hardware voltage rails via standard hwmon
 *      - Optional thermal_zone with 130 C critical trip when CONFIG_THERMAL=y
 *   2. 19-Domain BPCM Power Gating & Telemetry (via bcm6856_xrdp_bpcm_*):
 *      - Strict safety allowlist (pcie0..2, usb30, idle xrdp_rc1..7 ONLY)
 *      - Hard-refuses core domains & wan(0x1013) which feeds eth0..eth3
 *   3. ARM CoreLink CCI-400 S3 Hardware Cache Coherency (0x81090000):
 *      - Enables S3 Snoop Requests (0x81094000 |= BIT(0)) + status poll
 *   4. Boot State / Reset Reason (0xff85a03c [31:28] & 0xff80263c [16:0])
 *   5. Dying Gasp Power-Loss Interrupt (GIC_SPI 29, enable 0xff85a024 BIT(3)):
 *      - Emergency optical laser cut (GPIO 12 + WAN_TOP_MISC_3 BIT(7))
 *      - UART0 "D%G" marker + atomic notifier chain for PON / storage hooks
 *   6. Optional Si32192 FXS SLIC Reset Power-Down (GPIO 24 = LOW)
 *
 * Zero proprietary binary blobs.
 */

#include <linux/atomic.h>
#include <linux/bcm6856_xrdp_offload.h>
#include <linux/delay.h>
#include <linux/hwmon.h>
#include <linux/interrupt.h>
#include <linux/io.h>
#include <linux/kobject.h>
#include <linux/module.h>
#include <linux/mutex.h>
#include <linux/notifier.h>
#include <linux/of.h>
#include <linux/of_irq.h>
#include <linux/platform_device.h>
#include <linux/sysfs.h>
#ifdef CONFIG_THERMAL
#include <linux/thermal.h>
#endif

#include "bcm6856_sys.h"

#define DRV_NAME			"bcm6856_sys"
#define DRV_VERSION			"1.0"

/* PROCMON / PMC v3.1 PMB Keyhole Master (0xffb20100) */
#define PHYS_PROCMON_PMB		0xffb20100UL
#define SIZE_PROCMON_PMB		0x40UL
#define PMB_CFG_OFF			0x00U
#define PMB_KH2_CTRL			0x30U	/* Lock-free thermal keyhole kh=2 */
#define PMB_KH2_WR_DATA			0x34U
#define PMB_KH2_RD_DATA			0x3cU
#define PMB_ADDR_PVTMON			0x0002U
#define PVTMON_REG_BASE			0x18U	/* words 0x18..0x1f = sel 0..7 */
#define PVTMON_ADC_VALID		BIT(18)
#define PVTMON_ADC_MASK			0x3ffU

/* BPCM Zone Control bits (verified from BCM68560_B1 PMC v3.1) */
#define BPCM_REG_CAPABILITIES		0x01U
#define BPCM_ZONE_CTRL_WORD(z)		(((u32)((z) + 4U) * 8U) & ~7U)
#define BPCM_ZONE_PWR_ON_STATE		BIT(26)
#define BPCM_ZONE_PWR_OFF_STATE		BIT(25)
#define BPCM_ZONE_PWR_UP_REQ		BIT(10)
#define BPCM_ZONE_PWR_DN_REQ		BIT(9)
#define BPCM_ZONE_PWR_ON_BITS		0x1d00U	/* DPG_CTL|PWR_UP|MEM_PWR|BLK_RST */
#define BPCM_ZONE_PWR_CTRL_MASK		0x1f00U

/* Runner Core Global Control (for idle-check before gating xrdp_rc1..7) */
#define PHYS_RNR_REGS			0x82d00000UL
#define SIZE_RNR_REGS			0x8000UL
#define RNR_STRIDE			0x1000U
#define RNR_GLOBAL_CTRL			0x0000U

/* ARM CoreLink CCI-400 (0x81090000) */
#define PHYS_CCI400			0x81090000UL
#define SIZE_CCI400			0xe000UL
#define CCI_SEC_ACCESS			0x0008U
#define CCI_STATUS			0x000cU
#define CCI_S3_SNOOP_CTRL		0x4000U

/* TOP_CTRL / MISC / Boot State / Dying Gasp */
#define PHYS_TOP_MISC			0xff85a000UL
#define SIZE_TOP_MISC			0x40UL
#define TOP_DG_CTRL			0x24U	/* BIT(3) = Dying Gasp IRQ enable */
#define TOP_RESET_STATUS		0x3cU	/* [31:28] POR/HW/SW/PCIe */

#define PHYS_MISC_RST_REASON		0xff80263cUL
#define PHYS_WDT_RST_AUX		0xff80044cUL

/* Emergency Dying Gasp laser cut & UART0 marker */
#define PHYS_GPIO0			0xff800500UL
#define SIZE_GPIO0			0x40UL
#define GPIO0_DIR			0x00U
#define GPIO0_DATA			0x20U
#define PIN_TX_POWER			12U	/* GN28L97B TX power rail */
#define PIN_SLIC_RESET			24U	/* Si32192 active-low HW reset */
#define PHYS_WAN_TOP			0x82db2000UL
#define WAN_TOP_MISC_3			0x0cU	/* BIT(7) = laser_oe */
#define PHYS_UART0			0xff800640UL
#define UART0_FIFO			0x14U

/* Hardware LAN LED controller (0xff800800) for EGPHY eth1..3 (GPIOs 53/51/48) */
#define PHYS_LED_CTRL			0xff800800UL
#define SIZE_LED_CTRL			0xe0UL
#define LED_HW_LED_EN			0x08U
#define LED_HW_POLARITY			0xb4U
#define LED_PAR_POLARITY		0xc0U
#define LED_HW_STATUS			0xc8U
#define LED_PAR_OUT_STATUS		0xd4U
#define LED_TEWA_LAN_HW_MASK		0x00000148U	/* BIT(3)|BIT(6)|BIT(8) */
#define LED_TEWA_HW_POLARITY		0xc0000000U	/* OEM hw-polarity-quirk */

static bool auto_gate_unwired = true;
module_param(auto_gate_unwired, bool, 0444);
MODULE_PARM_DESC(auto_gate_unwired,
		 "Auto BPCM power-gate PCB-unpopulated pcie0..2 & usb30 on load (default: true)");

static bool auto_gate_idle_rnr;
module_param(auto_gate_idle_rnr, bool, 0444);
MODULE_PARM_DESC(auto_gate_idle_rnr,
		 "Auto BPCM power-gate halted xrdp_rc1..7 cores on load (default: false; managed by bcm6856-rnr-ctl apply)");

static bool enable_cci = true;
module_param(enable_cci, bool, 0444);
MODULE_PARM_DESC(enable_cci,
		 "Enable ARM CCI-400 S3 hardware cache coherency snoops on load (default: true)");

static bool slic_power_down = true;
module_param(slic_power_down, bool, 0444);
MODULE_PARM_DESC(slic_power_down,
		 "Hold unused Si32192 FXS SLIC in HW reset (GPIO 24 LOW) to disable -100V DC-DC (default: true)");

static bool hw_lan_leds = true;
module_param(hw_lan_leds, bool, 0444);
MODULE_PARM_DESC(hw_lan_leds,
		 "Enable 3-port zero-CPU hardware LAN LED offload on eth1..3 (GPIOs 48/51/53 -> func 2, default: true)");

struct bcm6856_bpcm_domain {
	const char *name;
	u32 dev;
	bool gateable;
	int rnr_core;		/* >= 0 if Runner core (must verify EN==0) */
};

static const struct bcm6856_bpcm_domain bcm6856_domains[] = {
	{ "periph",      0x0000, false, -1 },
	{ "memc",        0x0001, false, -1 },
	{ "chip_clkrst", 0x0003, false, -1 },
	{ "usb30",       0x0004, true,  -1 },
	{ "syspll",      0x0005, false, -1 },
	{ "rdppll",      0x0006, false, -1 },
	{ "pcie0",       0x1007, true,  -1 },
	{ "pcie1",       0x1008, true,  -1 },
	{ "pcie2",       0x1009, true,  -1 },
	{ "xrdp",        0x100a, false, -1 },
	{ "xrdp_rc0",    0x100b, false,  0 },	/* Core 0 protected */
	{ "xrdp_rc1",    0x100c, true,   1 },
	{ "xrdp_rc2",    0x100d, true,   2 },
	{ "xrdp_rc3",    0x100e, true,   3 },
	{ "xrdp_rc4",    0x100f, true,   4 },
	{ "xrdp_rc5",    0x1010, true,   5 },
	{ "xrdp_rc6",    0x1011, true,   6 },
	{ "xrdp_rc7",    0x1012, true,   7 },
	{ "wan",         0x1013, false, -1 },	/* NEVER gate: feeds eth0..eth3 */
};

static const char *const pvt_in_labels[7] = {
	"V0.85_1",
	"V0.85_2",
	"VIN",
	"V1.0",
	"V1.8",
	"V3.3",
	"Vtest",
};

struct bcm6856_sys_priv {
	struct device *dev;
	void __iomem *pmb;		/* 0xffb20100 (kh=2 PVT) */
	void __iomem *rnr_regs;		/* 0x82d00000 (idle check) */
	void __iomem *cci;		/* 0x81090000 */
	void __iomem *top_misc;		/* 0xff85a000 */
	void __iomem *rst_reason;	/* 0xff80263c */
	void __iomem *wdt_aux;		/* 0xff80044c */
	void __iomem *gpio0;		/* 0xff800500 */
	void __iomem *wan_top;		/* 0x82db2000 */
	void __iomem *uart0;		/* 0xff800640 */
	void __iomem *led_ctrl;		/* 0xff800800 */

	struct mutex pvt_lock;
	struct mutex bpcm_lock;
	struct device *hwmon_dev;
#ifdef CONFIG_THERMAL
	struct thermal_zone_device *tzd;
#endif
	struct kobject *kobj;
	u8 pvt_in_valid_mask;
	int dg_irq;
	atomic_t dg_count;
	bool cci_s3_enabled;
	bool slic_held_reset;
	bool slic_managed_by_fxs;
	bool hw_lan_leds_enabled;
};

static struct bcm6856_sys_priv *g_sys_priv;
static struct platform_device *g_fallback_pdev;
static ATOMIC_NOTIFIER_HEAD(bcm6856_dg_chain);

int bcm6856_dying_gasp_register_notifier(struct notifier_block *nb)
{
	return atomic_notifier_chain_register(&bcm6856_dg_chain, nb);
}
EXPORT_SYMBOL_GPL(bcm6856_dying_gasp_register_notifier);

int bcm6856_dying_gasp_unregister_notifier(struct notifier_block *nb)
{
	return atomic_notifier_chain_unregister(&bcm6856_dg_chain, nb);
}
EXPORT_SYMBOL_GPL(bcm6856_dying_gasp_unregister_notifier);

/* ------------------------------------------------------------------
 * 1. PMC v3.1 / PROCMON PVT Sensor (dedicated lock-free keyhole kh=2)
 * ------------------------------------------------------------------ */

static int bcm6856_pvt_read_adc(struct bcm6856_sys_priv *priv, u32 sel,
				u32 *adc_out)
{
	u32 mult, req, ctrl, raw;
	int tries, wait;

	if (!priv->pmb || sel > 7U)
		return -EINVAL;

	mutex_lock(&priv->pvt_lock);

	mult = (readl_relaxed(priv->pmb + PMB_CFG_OFF) >> 20) & 0x3ffU;
	req = (mult * PMB_ADDR_PVTMON) | 0x80000000U | (PVTMON_REG_BASE + sel);

	for (tries = 0; tries < 64; tries++) {
		writel_relaxed(req, priv->pmb + PMB_KH2_CTRL);
		for (wait = 0; wait < 10000; wait++) {
			ctrl = readl_relaxed(priv->pmb + PMB_KH2_CTRL);
			if (!(ctrl & BIT(28)))
				break;
			cpu_relax();
		}
		if (wait == 10000) {
			mutex_unlock(&priv->pvt_lock);
			return -ETIMEDOUT;
		}
		if (ctrl & BIT(30)) {
			mutex_unlock(&priv->pvt_lock);
			return -EIO;
		}

		raw = readl_relaxed(priv->pmb + PMB_KH2_RD_DATA);
		if (raw & PVTMON_ADC_VALID) {
			*adc_out = raw & PVTMON_ADC_MASK;
			mutex_unlock(&priv->pvt_lock);
			return 0;
		}
		udelay(10);
	}

	mutex_unlock(&priv->pvt_lock);
	return -EAGAIN;
}

/* Exact conversion formulas verified from BCM68560_B1 pmc_convert_pvtmon */
static long bcm6856_pvt_convert(u32 sel, u32 adc)
{
	long a = (long)adc;

	switch (sel) {
	case 0: /* DieTemp in millidegrees Celsius */
		return (41335000L - 49055L * a) / 100L;
	case 1: /* V0.85_1 in mV */
	case 2: /* V0.85_2 in mV */
		return (8800L * a) / 10240L;
	case 3: /* VIN in mV */
	case 4: /* V1.0 in mV */
		return (8800L * a) / 7168L;
	case 5: /* V1.8 in mV */
		return (8800L * a) >> 12;
	case 6: /* V3.3 in mV */
		return (8800L * a) >> 11;
	case 7: /* Vtest in mV */
		return (880L * a) >> 10;
	default:
		return 0;
	}
}

static umode_t bcm6856_hwmon_is_visible(const void *drvdata,
					enum hwmon_sensor_types type,
					u32 attr, int channel)
{
	const struct bcm6856_sys_priv *priv = drvdata;

	if (type == hwmon_temp && channel == 0 &&
	    (attr == hwmon_temp_input || attr == hwmon_temp_label ||
	     attr == hwmon_temp_crit))
		return 0444;
	if (type == hwmon_in && channel >= 0 && channel < 7 &&
	    (priv->pvt_in_valid_mask & BIT(channel)) &&
	    (attr == hwmon_in_input || attr == hwmon_in_label))
		return 0444;
	return 0;
}

static int bcm6856_hwmon_read(struct device *dev, enum hwmon_sensor_types type,
			      u32 attr, int channel, long *val)
{
	struct bcm6856_sys_priv *priv = dev_get_drvdata(dev);
	u32 adc = 0;
	int ret;

	if (type == hwmon_temp && channel == 0) {
		if (attr == hwmon_temp_crit) {
			*val = 130000; /* OEM brcm-therm reboot trip: 130 C */
			return 0;
		}
		if (attr == hwmon_temp_input) {
			ret = bcm6856_pvt_read_adc(priv, 0, &adc);
			if (ret)
				return ret;
			*val = bcm6856_pvt_convert(0, adc);
			return 0;
		}
	} else if (type == hwmon_in && attr == hwmon_in_input &&
		   channel >= 0 && channel < 7) {
		ret = bcm6856_pvt_read_adc(priv, (u32)(channel + 1), &adc);
		if (ret)
			return ret;
		*val = bcm6856_pvt_convert((u32)(channel + 1), adc);
		return 0;
	}

	return -EOPNOTSUPP;
}

static int bcm6856_hwmon_read_string(struct device *dev,
				     enum hwmon_sensor_types type,
				     u32 attr, int channel, const char **str)
{
	if (type == hwmon_temp && attr == hwmon_temp_label && channel == 0) {
		*str = "SoC Die";
		return 0;
	}
	if (type == hwmon_in && attr == hwmon_in_label &&
	    channel >= 0 && channel < 7) {
		*str = pvt_in_labels[channel];
		return 0;
	}
	return -EOPNOTSUPP;
}

static const struct hwmon_channel_info *const bcm6856_hwmon_info[] = {
	HWMON_CHANNEL_INFO(temp, HWMON_T_INPUT | HWMON_T_LABEL | HWMON_T_CRIT),
	HWMON_CHANNEL_INFO(in,
			   HWMON_I_INPUT | HWMON_I_LABEL,
			   HWMON_I_INPUT | HWMON_I_LABEL,
			   HWMON_I_INPUT | HWMON_I_LABEL,
			   HWMON_I_INPUT | HWMON_I_LABEL,
			   HWMON_I_INPUT | HWMON_I_LABEL,
			   HWMON_I_INPUT | HWMON_I_LABEL,
			   HWMON_I_INPUT | HWMON_I_LABEL),
	NULL
};

static const struct hwmon_ops bcm6856_hwmon_ops = {
	.is_visible = bcm6856_hwmon_is_visible,
	.read = bcm6856_hwmon_read,
	.read_string = bcm6856_hwmon_read_string,
};

static const struct hwmon_chip_info bcm6856_hwmon_chip = {
	.ops = &bcm6856_hwmon_ops,
	.info = bcm6856_hwmon_info,
};

#ifdef CONFIG_THERMAL
static int bcm6856_thermal_get_temp(struct thermal_zone_device *tzd, int *temp)
{
	struct bcm6856_sys_priv *priv = thermal_zone_device_priv(tzd);
	u32 adc = 0;
	int ret;

	ret = bcm6856_pvt_read_adc(priv, 0, &adc);
	if (ret)
		return ret;
	*temp = (int)bcm6856_pvt_convert(0, adc);
	return 0;
}

static const struct thermal_zone_device_ops bcm6856_thermal_ops = {
	.get_temp = bcm6856_thermal_get_temp,
};

static const struct thermal_trip bcm6856_thermal_trips[] = {
	{
		.temperature = 105000,
		.hysteresis = 5000,
		.type = THERMAL_TRIP_HOT,
	},
	{
		.temperature = 130000,
		.hysteresis = 0,
		.type = THERMAL_TRIP_CRITICAL,
	},
};
#endif

/* ------------------------------------------------------------------
 * 2. Safe 19-Domain BPCM Power Gating
 * ------------------------------------------------------------------ */

static const struct bcm6856_bpcm_domain *bcm6856_find_domain(const char *name)
{
	size_t i;

	for (i = 0; i < ARRAY_SIZE(bcm6856_domains); i++) {
		if (!strcmp(bcm6856_domains[i].name, name))
			return &bcm6856_domains[i];
	}
	return NULL;
}

static bool bcm6856_rnr_core_running(struct bcm6856_sys_priv *priv, int core)
{
	u32 ctrl;

	if (core < 0 || core >= 8)
		return true;
	if (!bcm6856_xrdp_rnr_is_powered(core))
		return false;
	if (!priv->rnr_regs)
		return true; /* Fail-safe: assume running if unmapped */
	ctrl = readl_relaxed(priv->rnr_regs + (u32)core * RNR_STRIDE +
			     RNR_GLOBAL_CTRL);
	return !!(ctrl & BIT(0));
}

static int bcm6856_bpcm_set_domain_power(struct bcm6856_sys_priv *priv,
					 const struct bcm6856_bpcm_domain *dom,
					 bool power_on)
{
	u32 caps = 0, val = 0;
	int z, nzones, wait, ret;

	if (!dom->gateable)
		return -EPERM;

	if (!power_on && dom->rnr_core >= 0 &&
	    bcm6856_rnr_core_running(priv, dom->rnr_core)) {
		dev_warn(priv->dev,
			 "refusing to power-gate active Runner core %s (EN=1)\n",
			 dom->name);
		return -EBUSY;
	}

	mutex_lock(&priv->bpcm_lock);

	ret = bcm6856_xrdp_bpcm_read(dom->dev, BPCM_REG_CAPABILITIES, &caps);
	if (ret)
		goto out;

	nzones = min_t(int, caps & 0xffU, 16);
	if (nzones == 0) {
		ret = -EOPNOTSUPP;
		goto out;
	}

	for (z = 0; z < nzones; z++) {
		u32 word = BPCM_ZONE_CTRL_WORD(z);

		ret = bcm6856_xrdp_bpcm_read(dom->dev, word, &val);
		if (ret)
			goto out;

		if (power_on) {
			if (val & BPCM_ZONE_PWR_ON_STATE)
				continue;
			val = (val & ~BPCM_ZONE_PWR_CTRL_MASK) |
			      BPCM_ZONE_PWR_ON_BITS;
			ret = bcm6856_xrdp_bpcm_write(dom->dev, word, val);
			if (ret)
				goto out;
			for (wait = 0; wait < 100; wait++) {
				if (!bcm6856_xrdp_bpcm_read(dom->dev, word, &val) &&
				    (val & BPCM_ZONE_PWR_ON_STATE))
					break;
				usleep_range(50, 100);
			}
		} else {
			if (val & BPCM_ZONE_PWR_OFF_STATE)
				continue;
			val = (val & ~(BPCM_ZONE_PWR_UP_REQ |
				       BPCM_ZONE_PWR_DN_REQ)) |
			      BPCM_ZONE_PWR_DN_REQ;
			ret = bcm6856_xrdp_bpcm_write(dom->dev, word, val);
			if (ret)
				goto out;
			for (wait = 0; wait < 100; wait++) {
				if (!bcm6856_xrdp_bpcm_read(dom->dev, word, &val) &&
				    (val & BPCM_ZONE_PWR_OFF_STATE))
					break;
				usleep_range(50, 100);
			}
		}
	}

	dev_info(priv->dev, "BPCM domain %s (0x%04x, %d zone%s) -> %s\n",
		 dom->name, dom->dev, nzones, nzones == 1 ? "" : "s",
		 power_on ? "ON" : "OFF");

out:
	mutex_unlock(&priv->bpcm_lock);
	return ret;
}

/* ------------------------------------------------------------------
 * 3. ARM CoreLink CCI-400 S3 Hardware Cache Coherency
 * ------------------------------------------------------------------ */

static int bcm6856_cci_enable_s3(struct bcm6856_sys_priv *priv)
{
	u32 sec, s3, st;
	int i;

	if (!priv->cci)
		return -ENODEV;

	sec = readl_relaxed(priv->cci + CCI_SEC_ACCESS);
	if (!(sec & BIT(0))) {
		dev_warn(priv->dev,
			 "CCI-400 non-secure access override not set by TPL (sec=0x%08x)\n",
			 sec);
		return -EACCES;
	}

	s3 = readl_relaxed(priv->cci + CCI_S3_SNOOP_CTRL);
	if (!(s3 & BIT(0))) {
		writel_relaxed(s3 | BIT(0), priv->cci + CCI_S3_SNOOP_CTRL);
		mb();
		for (i = 0; i < 10000; i++) {
			st = readl_relaxed(priv->cci + CCI_STATUS);
			if (!(st & BIT(0)))
				break;
			udelay(1);
		}
		if (i == 10000) {
			dev_err(priv->dev,
				"CCI-400 S3 snoop change_pending timeout\n");
			return -ETIMEDOUT;
		}
	}

	s3 = readl_relaxed(priv->cci + CCI_S3_SNOOP_CTRL);
	priv->cci_s3_enabled = !!(s3 & BIT(0));
	dev_info(priv->dev,
		 "CCI-400 hardware cache coherency active (sec=0x%08x s3=0x%08x)\n",
		 sec, s3);
	return 0;
}

/* ------------------------------------------------------------------
 * 4. Optional Si32192 FXS SLIC Reset Power-Down (GPIO 24 LOW)
 * ------------------------------------------------------------------ */

static int bcm6856_set_slic_reset(struct bcm6856_sys_priv *priv, bool hold_low)
{
	u32 dir, dat;

	if (!priv->gpio0)
		return -ENODEV;

	/* Route pin 24 to GPIO function (func 4) */
	bcm6856_xrdp_set_pinmux(PIN_SLIC_RESET, 4U);

	dir = readl_relaxed(priv->gpio0 + GPIO0_DIR);
	dat = readl_relaxed(priv->gpio0 + GPIO0_DATA);

	if (hold_low) {
		dat &= ~BIT(PIN_SLIC_RESET);
		dir |= BIT(PIN_SLIC_RESET);
		writel_relaxed(dat, priv->gpio0 + GPIO0_DATA);
		writel_relaxed(dir, priv->gpio0 + GPIO0_DIR);
	} else {
		dat |= BIT(PIN_SLIC_RESET);
		dir |= BIT(PIN_SLIC_RESET);
		writel_relaxed(dat, priv->gpio0 + GPIO0_DATA);
		writel_relaxed(dir, priv->gpio0 + GPIO0_DIR);
	}
	wmb();
	priv->slic_held_reset = hold_low;
	return 0;
}

/* ------------------------------------------------------------------
 * 4b. 3-Port Zero-CPU Hardware LAN LED Offload (eth1..3)
 *   eth3 (port 0) -> GPIO 48 (LED bit 3), func 2
 *   eth2 (port 1) -> GPIO 51 (LED bit 6), func 2
 *   eth1 (port 2) -> GPIO 53 (LED bit 8), func 2
 * ------------------------------------------------------------------ */

static int bcm6856_hw_lan_leds_init(struct bcm6856_sys_priv *priv)
{
	static const u32 lan_led_pins[] = { 48U, 51U, 53U };
	u32 v;
	size_t i;

	if (!priv->led_ctrl)
		return -ENODEV;

	for (i = 0; i < ARRAY_SIZE(lan_led_pins); i++)
		bcm6856_xrdp_set_pinmux(lan_led_pins[i], 2U);

	writel_relaxed(LED_TEWA_HW_POLARITY, priv->led_ctrl + LED_HW_POLARITY);
	v = readl_relaxed(priv->led_ctrl + LED_HW_LED_EN);
	writel_relaxed(v | LED_TEWA_LAN_HW_MASK, priv->led_ctrl + LED_HW_LED_EN);
	/* TEWA-1108V parallel LAN LEDs are active_low: PAR_POLARITY bit = 0 */
	v = readl_relaxed(priv->led_ctrl + LED_PAR_POLARITY);
	writel_relaxed(v & ~LED_TEWA_LAN_HW_MASK,
		       priv->led_ctrl + LED_PAR_POLARITY);
	wmb();

	priv->hw_lan_leds_enabled = true;
	dev_info(priv->dev,
		 "HW LAN LED offload active (eth1..3 GPIOs 53/51/48, hw_en=0x%08x pol=0x%08x par=0x%08x hw_sts=0x%08x p_out=0x%08x)\n",
		 readl_relaxed(priv->led_ctrl + LED_HW_LED_EN),
		 readl_relaxed(priv->led_ctrl + LED_HW_POLARITY),
		 readl_relaxed(priv->led_ctrl + LED_PAR_POLARITY),
		 readl_relaxed(priv->led_ctrl + LED_HW_STATUS),
		 readl_relaxed(priv->led_ctrl + LED_PAR_OUT_STATUS));
	return 0;
}

/* ------------------------------------------------------------------
 * 5. Dying Gasp (GIC_SPI 29, enable 0xff85a024 BIT(3))
 * ------------------------------------------------------------------ */

static irqreturn_t bcm6856_dying_gasp_isr(int irq, void *data)
{
	struct bcm6856_sys_priv *priv = data;
	u32 v;

	/* Disable DG IRQ immediately to prevent storm during capacitor droop */
	if (priv->top_misc) {
		v = readl_relaxed(priv->top_misc + TOP_DG_CTRL);
		writel_relaxed(v & ~BIT(3), priv->top_misc + TOP_DG_CTRL);
	}

	/* Emergency optical laser shutdown (anti-rogue eye safety) */
	if (priv->gpio0) {
		v = readl_relaxed(priv->gpio0 + GPIO0_DATA);
		writel_relaxed(v & ~BIT(PIN_TX_POWER),
			       priv->gpio0 + GPIO0_DATA);
	}
	if (priv->wan_top) {
		v = readl_relaxed(priv->wan_top + WAN_TOP_MISC_3);
		writel_relaxed(v & ~BIT(7), priv->wan_top + WAN_TOP_MISC_3);
	}

	/* OEM-compatible immediate UART0 FIFO marker ("D%G") */
	if (priv->uart0) {
		writel_relaxed('D', priv->uart0 + UART0_FIFO);
		writel_relaxed('%', priv->uart0 + UART0_FIFO);
		writel_relaxed('G', priv->uart0 + UART0_FIFO);
	}
	wmb();

	atomic_inc(&priv->dg_count);
	atomic_notifier_call_chain(&bcm6856_dg_chain, 0, NULL);
	pr_emerg(DRV_NAME ": DYING GASP power-loss detected (laser cut)!\n");

	return IRQ_HANDLED;
}

/* ------------------------------------------------------------------
 * 6. Sysfs Interface (/sys/kernel/bcm6856_sys/)
 * ------------------------------------------------------------------ */

static ssize_t pvt_status_show(struct kobject *kobj,
			       struct kobj_attribute *attr, char *buf)
{
	struct bcm6856_sys_priv *priv = g_sys_priv;
	int len = 0, i;
	u32 adc = 0;

	if (!priv)
		return -ENODEV;

	if (!bcm6856_pvt_read_adc(priv, 0, &adc)) {
		long mc = bcm6856_pvt_convert(0, adc);

		len += sysfs_emit_at(buf, len, "DieTemp: %ld.%03ld C (adc=%u)\n",
				     mc / 1000, abs(mc % 1000), adc);
	} else {
		len += sysfs_emit_at(buf, len, "DieTemp: err\n");
	}

	for (i = 0; i < 7; i++) {
		if (!bcm6856_pvt_read_adc(priv, (u32)(i + 1), &adc)) {
			long mv = bcm6856_pvt_convert((u32)(i + 1), adc);

			len += sysfs_emit_at(buf, len, "%-8s %ld mV (adc=%u)\n",
					     pvt_in_labels[i], mv, adc);
		}
	}
	return len;
}
static struct kobj_attribute attr_pvt_status = __ATTR_RO(pvt_status);

static ssize_t bpcm_status_show(struct kobject *kobj,
				struct kobj_attribute *attr, char *buf)
{
	struct bcm6856_sys_priv *priv = g_sys_priv;
	int len = 0;
	size_t i;

	if (!priv)
		return -ENODEV;

	for (i = 0; i < ARRAY_SIZE(bcm6856_domains); i++) {
		const struct bcm6856_bpcm_domain *d = &bcm6856_domains[i];
		u32 caps = 0, z0 = 0;
		int nzones, on_cnt = 0, z;

		if (bcm6856_xrdp_bpcm_read(d->dev, BPCM_REG_CAPABILITIES, &caps)) {
			len += sysfs_emit_at(buf, len, "%-12s 0x%04x err\n",
					     d->name, d->dev);
			continue;
		}
		nzones = min_t(int, caps & 0xffU, 16);
		for (z = 0; z < nzones; z++) {
			u32 zv = 0;

			if (!bcm6856_xrdp_bpcm_read(d->dev,
						    BPCM_ZONE_CTRL_WORD(z),
						    &zv)) {
				if (z == 0)
					z0 = zv;
				if (zv & BPCM_ZONE_PWR_ON_STATE)
					on_cnt++;
			}
		}

		len += sysfs_emit_at(buf, len,
				     "%-12s 0x%04x zones=%d on=%d/%d z0=0x%08x gateable=%d",
				     d->name, d->dev, nzones, on_cnt, nzones,
				     z0, d->gateable ? 1 : 0);
		if (d->rnr_core >= 0)
			len += sysfs_emit_at(buf, len, " rnr_en=%d",
					     (on_cnt > 0 &&
					      bcm6856_rnr_core_running(priv, d->rnr_core)) ? 1 : 0);
		len += sysfs_emit_at(buf, len, "\n");
	}

	return len;
}
static struct kobj_attribute attr_bpcm_status = __ATTR_RO(bpcm_status);

static ssize_t bpcm_gate_store(struct kobject *kobj,
			       struct kobj_attribute *attr,
			       const char *buf, size_t count)
{
	struct bcm6856_sys_priv *priv = g_sys_priv;
	char kbuf[48] = {};
	char *name, *op;
	const struct bcm6856_bpcm_domain *dom;
	bool power_on;
	int ret;

	if (!priv)
		return -ENODEV;
	if (!count || count >= sizeof(kbuf))
		return -EINVAL;

	memcpy(kbuf, buf, count);
	name = strim(kbuf);
	op = strchr(name, ' ');
	if (!op)
		return -EINVAL;
	*op++ = '\0';
	op = skip_spaces(op);

	if (!strcmp(op, "on") || !strcmp(op, "1"))
		power_on = true;
	else if (!strcmp(op, "off") || !strcmp(op, "0"))
		power_on = false;
	else
		return -EINVAL;

	dom = bcm6856_find_domain(name);
	if (!dom)
		return -ENOENT;

	ret = bcm6856_bpcm_set_domain_power(priv, dom, power_on);
	return ret ? ret : count;
}
static struct kobj_attribute attr_bpcm_gate = __ATTR_WO(bpcm_gate);

static ssize_t cci_status_show(struct kobject *kobj,
			       struct kobj_attribute *attr, char *buf)
{
	struct bcm6856_sys_priv *priv = g_sys_priv;
	u32 sec, st, s3;

	if (!priv || !priv->cci)
		return -ENODEV;

	sec = readl_relaxed(priv->cci + CCI_SEC_ACCESS);
	st = readl_relaxed(priv->cci + CCI_STATUS);
	s3 = readl_relaxed(priv->cci + CCI_S3_SNOOP_CTRL);
	return sysfs_emit(buf,
			  "s3_snoop=%d sec_access=0x%08x status=0x%08x s3_ctrl=0x%08x\n",
			  !!(s3 & BIT(0)), sec, st, s3);
}
static struct kobj_attribute attr_cci_status = __ATTR_RO(cci_status);

static ssize_t reset_reason_show(struct kobject *kobj,
				 struct kobj_attribute *attr, char *buf)
{
	struct bcm6856_sys_priv *priv = g_sys_priv;
	u32 st = 0, reason = 0, aux = 0;
	const char *cause = "UNKNOWN";

	if (!priv)
		return -ENODEV;

	if (priv->top_misc)
		st = readl_relaxed(priv->top_misc + TOP_RESET_STATUS);
	if (priv->rst_reason)
		reason = readl_relaxed(priv->rst_reason);
	if (priv->wdt_aux)
		aux = readl_relaxed(priv->wdt_aux);

	if (st & BIT(31))
		cause = "POR";
	else if (st & BIT(30))
		cause = "HW_WDT";
	else if (st & BIT(29))
		cause = "SW";
	else if (st & BIT(28))
		cause = "PCIE";

	return sysfs_emit(buf,
			  "cause=%s reset_status=0x%08x sw_reason=0x%05x wdt_aux=0x%08x\n",
			  cause, st, reason & 0x1ffffU, aux);
}
static struct kobj_attribute attr_reset_reason = __ATTR_RO(reset_reason);

static ssize_t dying_gasp_show(struct kobject *kobj,
			       struct kobj_attribute *attr, char *buf)
{
	struct bcm6856_sys_priv *priv = g_sys_priv;
	u32 ctrl = 0;

	if (!priv)
		return -ENODEV;

	if (priv->top_misc)
		ctrl = readl_relaxed(priv->top_misc + TOP_DG_CTRL);

	return sysfs_emit(buf,
			  "armed=%d irq=%d dg_ctrl=0x%08x count=%d\n",
			  (priv->dg_irq > 0 && (ctrl & BIT(3))) ? 1 : 0,
			  priv->dg_irq, ctrl, atomic_read(&priv->dg_count));
}
static struct kobj_attribute attr_dying_gasp = __ATTR_RO(dying_gasp);

static ssize_t slic_reset_show(struct kobject *kobj,
			       struct kobj_attribute *attr, char *buf)
{
	struct bcm6856_sys_priv *priv = g_sys_priv;

	if (!priv)
		return -ENODEV;
	return sysfs_emit(buf, "%d\n", priv->slic_held_reset ? 1 : 0);
}

static ssize_t slic_reset_store(struct kobject *kobj,
				struct kobj_attribute *attr,
				const char *buf, size_t count)
{
	struct bcm6856_sys_priv *priv = g_sys_priv;
	bool hold;
	int ret;

	if (!priv)
		return -ENODEV;
	if (priv->slic_managed_by_fxs)
		return -EBUSY;
	ret = kstrtobool(buf, &hold);
	if (ret)
		return ret;
	ret = bcm6856_set_slic_reset(priv, hold);
	return ret ? ret : count;
}
static struct kobj_attribute attr_slic_reset = __ATTR_RW(slic_reset);

static ssize_t hw_lan_leds_show(struct kobject *kobj,
				struct kobj_attribute *attr, char *buf)
{
	struct bcm6856_sys_priv *priv = g_sys_priv;

	if (!priv || !priv->led_ctrl)
		return -ENODEV;

	return sysfs_emit(buf,
			  "enabled=%d hw_en=0x%08x hw_pol=0x%08x par_pol=0x%08x hw_sts=0x%08x p_out=0x%08x\n",
			  priv->hw_lan_leds_enabled ? 1 : 0,
			  readl_relaxed(priv->led_ctrl + LED_HW_LED_EN),
			  readl_relaxed(priv->led_ctrl + LED_HW_POLARITY),
			  readl_relaxed(priv->led_ctrl + LED_PAR_POLARITY),
			  readl_relaxed(priv->led_ctrl + LED_HW_STATUS),
			  readl_relaxed(priv->led_ctrl + LED_PAR_OUT_STATUS));
}
static struct kobj_attribute attr_hw_lan_leds = __ATTR_RO(hw_lan_leds);

static struct attribute *bcm6856_sys_attrs[] = {
	&attr_pvt_status.attr,
	&attr_bpcm_status.attr,
	&attr_bpcm_gate.attr,
	&attr_cci_status.attr,
	&attr_reset_reason.attr,
	&attr_dying_gasp.attr,
	&attr_slic_reset.attr,
	&attr_hw_lan_leds.attr,
	NULL,
};

static const struct attribute_group bcm6856_sys_attr_group = {
	.attrs = bcm6856_sys_attrs,
};

/* ------------------------------------------------------------------
 * Platform Driver Probe / Remove
 * ------------------------------------------------------------------ */

static int bcm6856_sys_probe(struct platform_device *pdev)
{
	struct bcm6856_sys_priv *priv;
	u32 adc = 0;
	int ret, irq;
	size_t i;

	priv = devm_kzalloc(&pdev->dev, sizeof(*priv), GFP_KERNEL);
	if (!priv)
		return -ENOMEM;

	priv->dev = &pdev->dev;
	mutex_init(&priv->pvt_lock);
	mutex_init(&priv->bpcm_lock);
	atomic_set(&priv->dg_count, 0);
	platform_set_drvdata(pdev, priv);

	priv->pmb = devm_ioremap(&pdev->dev, PHYS_PROCMON_PMB, SIZE_PROCMON_PMB);
	priv->rnr_regs = devm_ioremap(&pdev->dev, PHYS_RNR_REGS, SIZE_RNR_REGS);
	priv->cci = devm_ioremap(&pdev->dev, PHYS_CCI400, SIZE_CCI400);
	priv->top_misc = devm_ioremap(&pdev->dev, PHYS_TOP_MISC, SIZE_TOP_MISC);
	priv->rst_reason = devm_ioremap(&pdev->dev, PHYS_MISC_RST_REASON, 4);
	priv->wdt_aux = devm_ioremap(&pdev->dev, PHYS_WDT_RST_AUX, 4);
	priv->gpio0 = devm_ioremap(&pdev->dev, PHYS_GPIO0, SIZE_GPIO0);
	priv->wan_top = devm_ioremap(&pdev->dev, PHYS_WAN_TOP, 0x40);
	priv->uart0 = devm_ioremap(&pdev->dev, PHYS_UART0, 0x20);
	priv->led_ctrl = devm_ioremap(&pdev->dev, PHYS_LED_CTRL, SIZE_LED_CTRL);

	if (!priv->pmb || !priv->top_misc) {
		dev_err(&pdev->dev, "failed to map PROCMON/TOP_MISC MMIO\n");
		return -ENOMEM;
	}

	/* 1. Register hwmon (DieTemp + active voltage rails via lock-free kh=2) */
	if (!bcm6856_pvt_read_adc(priv, 0, &adc)) {
		long mc = bcm6856_pvt_convert(0, adc);

		for (i = 0; i < 7; i++) {
			u32 vadc = 0;

			if (!bcm6856_pvt_read_adc(priv, (u32)(i + 1), &vadc) &&
			    vadc >= 32U)
				priv->pvt_in_valid_mask |= BIT(i);
		}

		dev_info(&pdev->dev,
			 "PMC/PVT online: SoC DieTemp %ld.%03ld C (adc=%u, rails=0x%02x)\n",
			 mc / 1000, abs(mc % 1000), adc,
			 priv->pvt_in_valid_mask);
		priv->hwmon_dev = devm_hwmon_device_register_with_info(
			&pdev->dev, "bcm6856_pvt", priv,
			&bcm6856_hwmon_chip, NULL);
		if (IS_ERR(priv->hwmon_dev)) {
			dev_warn(&pdev->dev, "hwmon register failed: %ld\n",
				 PTR_ERR(priv->hwmon_dev));
			priv->hwmon_dev = NULL;
		}
#ifdef CONFIG_THERMAL
		priv->tzd = thermal_zone_device_register_with_trips(
			"bcm6856-soc", bcm6856_thermal_trips,
			ARRAY_SIZE(bcm6856_thermal_trips), priv,
			&bcm6856_thermal_ops, NULL, 0, 2000);
		if (IS_ERR(priv->tzd)) {
			dev_warn(&pdev->dev, "thermal_zone register failed: %ld\n",
				 PTR_ERR(priv->tzd));
			priv->tzd = NULL;
		} else {
			thermal_zone_device_enable(priv->tzd);
		}
#endif
	} else {
		dev_warn(&pdev->dev, "PMC/PVT ADC initial read failed\n");
	}

	/* 2. Enable ARM CCI-400 S3 hardware cache coherency */
	if (enable_cci)
		(void)bcm6856_cci_enable_s3(priv);

	/* 3. Optional safe BPCM power-gating of unwired blocks & idle Runner cores */
	if (auto_gate_unwired) {
		static const char *const unwired[] = {
			"pcie0", "pcie1", "pcie2", "usb30"
		};
		for (i = 0; i < ARRAY_SIZE(unwired); i++) {
			const struct bcm6856_bpcm_domain *d =
				bcm6856_find_domain(unwired[i]);
			if (d)
				(void)bcm6856_bpcm_set_domain_power(priv, d, false);
		}
	}

	if (auto_gate_idle_rnr) {
		for (i = 0; i < ARRAY_SIZE(bcm6856_domains); i++) {
			const struct bcm6856_bpcm_domain *d = &bcm6856_domains[i];

			if (d->gateable && d->rnr_core >= 1 &&
			    !bcm6856_rnr_core_running(priv, d->rnr_core))
				(void)bcm6856_bpcm_set_domain_power(priv, d, false);
		}
	}

	/* 4. Optional Si32192 FXS SLIC reset power-down (yield if bcm6856-fxs owns it) */
	{
		struct device_node *fxs_np;

		fxs_np = of_find_compatible_node(NULL, NULL, "brcm,bcm6856-fxs");
		if (fxs_np && of_device_is_available(fxs_np)) {
			priv->slic_managed_by_fxs = true;
			priv->slic_held_reset = false;
			dev_info(&pdev->dev,
				 "Si32192 FXS SLIC managed by bcm6856-fxs; skipping GPIO 24 reset hold\n");
		} else if (slic_power_down) {
			bcm6856_set_slic_reset(priv, true);
			dev_info(&pdev->dev,
				 "Si32192 FXS SLIC held in HW reset (GPIO 24 LOW, -100V DC-DC off)\n");
		}
		of_node_put(fxs_np);
	}

	/* 4b. 3-port zero-CPU hardware LAN LED offload (eth1..3) */
	if (hw_lan_leds)
		(void)bcm6856_hw_lan_leds_init(priv);

	/* 5. Dying Gasp (GIC_SPI 29) when DT supplies interrupt */
	irq = platform_get_irq_optional(pdev, 0);
	if (irq > 0) {
		ret = devm_request_irq(&pdev->dev, irq, bcm6856_dying_gasp_isr,
				       IRQF_NO_SUSPEND, "bcm6856-dying-gasp",
				       priv);
		if (!ret) {
			u32 v = readl_relaxed(priv->top_misc + TOP_DG_CTRL);

			writel_relaxed(v | BIT(3), priv->top_misc + TOP_DG_CTRL);
			wmb();
			priv->dg_irq = irq;
			dev_info(&pdev->dev,
				 "Dying Gasp armed on IRQ %d (dg_ctrl=0x%08x)\n",
				 irq, readl_relaxed(priv->top_misc + TOP_DG_CTRL));
		} else {
			dev_warn(&pdev->dev, "Dying Gasp IRQ %d request failed: %d\n",
				 irq, ret);
		}
	} else {
		dev_info(&pdev->dev,
			 "Dying Gasp DT IRQ not bound (add bcm6856-sys DT node to arm SPI 29)\n");
	}

	/* 6. Sysfs (/sys/kernel/bcm6856_sys/) */
	g_sys_priv = priv;
	priv->kobj = kobject_create_and_add("bcm6856_sys", kernel_kobj);
	if (priv->kobj) {
		ret = sysfs_create_group(priv->kobj, &bcm6856_sys_attr_group);
		if (ret) {
			kobject_put(priv->kobj);
			priv->kobj = NULL;
		}
	}

	return 0;
}

static void bcm6856_sys_remove(struct platform_device *pdev)
{
	struct bcm6856_sys_priv *priv = platform_get_drvdata(pdev);

	if (priv->dg_irq > 0 && priv->top_misc) {
		u32 v = readl_relaxed(priv->top_misc + TOP_DG_CTRL);

		writel_relaxed(v & ~BIT(3), priv->top_misc + TOP_DG_CTRL);
		wmb();
	}
	if (priv->kobj) {
		sysfs_remove_group(priv->kobj, &bcm6856_sys_attr_group);
		kobject_put(priv->kobj);
		priv->kobj = NULL;
	}
#ifdef CONFIG_THERMAL
	if (priv->tzd) {
		thermal_zone_device_unregister(priv->tzd);
		priv->tzd = NULL;
	}
#endif
	if (g_sys_priv == priv)
		g_sys_priv = NULL;
}

static const struct of_device_id bcm6856_sys_of_match[] = {
	{ .compatible = "brcm,bcm6856-sys" },
	{ /* sentinel */ }
};
MODULE_DEVICE_TABLE(of, bcm6856_sys_of_match);

static struct platform_driver bcm6856_sys_driver = {
	.probe = bcm6856_sys_probe,
	.remove = bcm6856_sys_remove,
	.driver = {
		.name = DRV_NAME,
		.of_match_table = bcm6856_sys_of_match,
	},
};

static int __init bcm6856_sys_init(void)
{
	int ret;

	ret = platform_driver_register(&bcm6856_sys_driver);
	if (ret)
		return ret;

	/* Allow live insmod testing even before DTS adds brcm,bcm6856-sys */
	if (!g_sys_priv) {
		g_fallback_pdev = platform_device_register_simple(DRV_NAME, -1,
								  NULL, 0);
		if (IS_ERR(g_fallback_pdev)) {
			ret = PTR_ERR(g_fallback_pdev);
			g_fallback_pdev = NULL;
			platform_driver_unregister(&bcm6856_sys_driver);
			return ret;
		}
	}

	return 0;
}

static void __exit bcm6856_sys_exit(void)
{
	if (g_fallback_pdev) {
		platform_device_unregister(g_fallback_pdev);
		g_fallback_pdev = NULL;
	}
	platform_driver_unregister(&bcm6856_sys_driver);
}

module_init(bcm6856_sys_init);
module_exit(bcm6856_sys_exit);

MODULE_LICENSE("GPL");
MODULE_AUTHOR("TEWA-1108V OpenWrt Contributors");
MODULE_DESCRIPTION("BCM68560_B1 PMC/PVT hwmon, BPCM power gating, CCI-400 and Dying Gasp");
MODULE_VERSION(DRV_VERSION);
