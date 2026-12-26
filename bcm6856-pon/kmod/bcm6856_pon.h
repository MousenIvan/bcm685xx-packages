/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * Broadcom BCM68560_B1 (Tianyi TEWA-1108V) pure-source 10G PON, WAN SerDes,
 * Semtech GN28L97B BoB optical transceiver, and OMCI chardev kernel driver.
 *
 * ZERO proprietary binary blobs and ZERO embedded calibration tables.
 * Factory identity and GN28L97B calibration are read at runtime from the
 * UBI `factory` NVMEM layout. Laser eye-safety defaults strictly OFF and
 * requires all 6 hardware/optical/TDMA interlocks to pass before enabling.
 */

#ifndef __BCM6856_PON_H__
#define __BCM6856_PON_H__

#include <linux/debugfs.h>
#include <linux/gpio/consumer.h>
#include <linux/i2c.h>
#include <linux/io.h>
#include <linux/kobject.h>
#include <linux/miscdevice.h>
#include <linux/mutex.h>
#include <linux/notifier.h>
#include <linux/platform_device.h>
#include <linux/spinlock.h>
#include <linux/types.h>
#include <linux/wait.h>
#include <linux/workqueue.h>

#define BCM6856_PON_DRV_NAME		"bcm6856_pon"
#define BCM6856_PON_DRV_VERSION		"1.1.0"

/* -------------------------------------------------------------------------
 * WAN_TOP MMIO window (0x82db2000, size 0x200 — strictly +0x000..+0x1ff!)
 * NEVER access >= +0x200 (QEGPHY 0x82db2200 / SGMIIPLUS2 0x82db2280).
 * ------------------------------------------------------------------------- */
#define WAN_TOP_WINDOW_SIZE		0x200U

#define WAN_TOP_SCRATCH			0x000U
#define WAN_TOP_GPON_GEARBOX_0		0x004U
#define WAN_TOP_GPON_GEARBOX_PAT1	0x008U
#define WAN_TOP_GPON_GEARBOX_PAT2	0x00cU
#define WAN_TOP_GPON_GEARBOX_2		0x010U
#define WAN_TOP_EARLY_TXEN_CFG		0x030U
#define WAN_TOP_RESCAL_CFG		0x034U
#define WAN_TOP_RESCAL_STATUS_0		0x038U
#define WAN_TOP_RESCAL_STATUS_1		0x03cU
#define WAN_TOP_MISC_0			0x040U
#define WAN_TOP_MISC_1			0x044U
#define WAN_TOP_MISC_2			0x048U
#define WAN_TOP_MISC_3			0x04cU
#define WAN_TOP_SERDES_PLL_CTL		0x050U
#define WAN_TOP_SERDES_TEMP_CTL		0x054U
#define WAN_TOP_SERDES_PRAM_CTL		0x058U
#define WAN_TOP_PMI_LP_0		0x05cU
#define WAN_TOP_PMI_LP_1		0x060U
#define WAN_TOP_PMI_LP_2		0x064U
#define WAN_TOP_PMI_LP_3		0x068U
#define WAN_TOP_SERDES_STATUS		0x094U
#define WAN_TOP_GPON_GEARBOX_STATUS	0x098U
#define WAN_TOP_FORCE_LBE_CTRL		0x09cU
#define WAN_TOP_NGPON_GBOX_RX_CTL_0	0x0bcU
#define WAN_TOP_NGPON_GBOX_RX_CTL_1	0x0c0U
#define WAN_TOP_NGPON_GBOX_RX_CTL_2	0x0c4U
#define WAN_TOP_NGPON_GBOX_RX_CTL_3	0x0c8U
#define WAN_TOP_NGPON_GBOX_TX_CTL	0x0ccU
#define WAN_TOP_NGPON_GBOX_STATUS	0x0d0U
#define WAN_TOP_TEN_G_GEARBOX		0x0d4U

/* RESCAL bits */
#define WAN_RESCAL_CFG_PWRDN		BIT(13)
#define WAN_RESCAL_CFG_DIAG_ON		BIT(14)
#define WAN_RESCAL_CFG_RSTB		BIT(15)
#define WAN_RESCAL_STATUS_0_VALID	BIT(0)
#define WAN_RESCAL_STATUS_0_DONE	BIT(26)

/* MISC_0 bits */
#define WAN_MISC_0_REFIN_EN		BIT(1)
#define WAN_MISC_0_REFOUT_EN		BIT(2)

/* MISC_2 bits (Merlin SerDes reset & lane controls) */
#define WAN_MISC_2_PMD_RX_MODE		BIT(0)
#define WAN_MISC_2_LN_DP_H_RSTB		BIT(1)
#define WAN_MISC_2_LN_H_RSTB		BIT(2)
#define WAN_MISC_2_CORE_0_DP_H_RSTB	BIT(3)
#define WAN_MISC_2_CORE_1_DP_H_RSTB	BIT(4)
#define WAN_MISC_2_POR_H_RSTB		BIT(5)
#define WAN_MISC_2_EXT_LOS		BIT(6)
#define WAN_MISC_2_LN_TX_PWRDN		BIT(7)
#define WAN_MISC_2_LN_RX_PWRDN		BIT(8)
#define WAN_MISC_2_PMD_TX_DISABLE	BIT(9)
#define WAN_MISC_2_ALL_RSTB_MASK	0x0000003eU

/* MISC_3 bits (WAN interface select & laser OE) */
#define WAN_MISC_3_MEM_REB		BIT(0)
#define WAN_MISC_3_LASER_INVERT		BIT(1)
#define WAN_MISC_3_LASER_MODE_SHIFT	2
#define WAN_MISC_3_LASER_MODE_MASK	GENMASK(4, 2)
#define WAN_MISC_3_WAN_IF_SEL_HS	BIT(5)
#define WAN_MISC_3_WAN_IF_SEL		BIT(6)
#define WAN_MISC_3_LASER_OE		BIT(7)

/* SERDES PLL_CTL (50 MHz reference clock, verified live on TEWA-1108V) */
#define WAN_SERDES_PLL_CTL_50MHZ	0x00000105U

/* PMI_LP_0..3 bits (0x82db205c..0x82db2068) */
#define WAN_PMI_LP_0_WRITE		BIT(0)
#define WAN_PMI_LP_0_EN			BIT(1)
#define WAN_PMI_CMD_IDLE		0x00000000U
#define WAN_PMI_CMD_READ		WAN_PMI_LP_0_EN
#define WAN_PMI_CMD_WRITE		(WAN_PMI_LP_0_EN | WAN_PMI_LP_0_WRITE)
#define WAN_PMI_LP_3_RDDATA_MASK	0x0000ffffU
#define WAN_PMI_LP_3_ACK		BIT(16)
#define WAN_PMI_LP_3_ERR		BIT(17)

/* Verified live Merlin SerDes PMI diagnostic addresses */
#define WAN_PMI_ADDR_D0B9		0x0800d0b9U
#define WAN_PMI_ADDR_D0B1		0x0800d0b1U
#define WAN_PMI_ADDR_D100		0x0800d100U

/* SERDES_STATUS (+0x94) bits */
#define WAN_SERDES_STS_PLL0_LOCK	BIT(0)
#define WAN_SERDES_STS_RX_CLK_VLD	BIT(2)
#define WAN_SERDES_STS_TX_CLK_VLD	BIT(3)
#define WAN_SERDES_STS_RX_LOCK		BIT(4)
#define WAN_SERDES_STS_ENERGY_DET	BIT(5)
#define WAN_SERDES_STS_SIG_DET		BIT(6)
#define WAN_SERDES_STS_PMI_ACK		BIT(7)
#define WAN_SERDES_STS_PMI_ERR		BIT(8)
#define WAN_SERDES_STS_LASER_BURST_EN	BIT(9)
#define WAN_SERDES_STS_PLL1_LOCK	BIT(10)

/* GPON_GEARBOX_0 (+0x004) reset & FIFO sync bits (BCM6856) */
#define WAN_GPON_GBOX_SW_RST_TXPG	BIT(0)
#define WAN_GPON_GBOX_SW_RST_TXFIFO	BIT(1)
#define WAN_GPON_GBOX_SW_RST_RXFIFO	BIT(2)
#define WAN_GPON_GBOX_SW_RST_RXALIGN	BIT(3)
#define WAN_GPON_GBOX_SW_RST_ALL	(WAN_GPON_GBOX_SW_RST_TXPG | \
					 WAN_GPON_GBOX_SW_RST_TXFIFO | \
					 WAN_GPON_GBOX_SW_RST_RXFIFO | \
					 WAN_GPON_GBOX_SW_RST_RXALIGN)
#define WAN_GPON_GBOX_CLR_TX_DRIFT	BIT(4)
#define WAN_GPON_GBOX_CLR_TX_COLL	BIT(6)
#define WAN_GPON_GBOX_TX_20BIT_ORDER	BIT(20)
#define WAN_GPON_GBOX_RX_20BIT_ORDER	BIT(27)

/* NGPON / 10G gearbox bits */
#define WAN_NGPON_RX_CTL_0_RSTN		BIT(0)
#define WAN_NGPON_RX_CTL_0_RXEN		BIT(1)
#define WAN_NGPON_TX_CTL_TXEN		BIT(0)
#define WAN_TEN_G_GBOX_RX_CGEN_RSTN	BIT(0)
#define WAN_TEN_G_GBOX_TX_CGEN_RSTN	BIT(1)
#define WAN_TEN_G_GBOX_RX_GBOX_RSTN	BIT(2)
#define WAN_TEN_G_GBOX_TX_GBOX_RSTN	BIT(3)
#define WAN_TEN_G_GBOX_CLK_EN		BIT(4)

/* BPCM PMB_ADDR_WAN (NEVER power off; ALWAYS preserve BIT(5) SGMIIPLUS2!) */
#define BCM6856_BPCM_DEV_WAN		0x1013U
#define BCM6856_BPCM_WAN_CFG_REG	0x10U
#define BCM6856_BPCM_WAN_SGMII_BIT	BIT(5)

/* Pinmux defaults for TEWA-1108V */
#define BCM6856_PIN_LOS_GPIO		8U
#define BCM6856_PIN_ROGUE_DEFAULT	10U
#define BCM6856_PIN_ROGUE_FUNC_DEF	2U
#define BCM6856_PIN_TX_PWR_GPIO		12U
#define BCM6856_PIN_LBE_DEFAULT		22U
#define BCM6856_PIN_LBE_FUNC_DEF	1U
#define BCM6856_PINMUX_FUNC_GPIO	4U

/* -------------------------------------------------------------------------
 * Semtech GN28L97B Optical Transceiver (I2C0 0x51 / SFF-8472 A2h)
 * ------------------------------------------------------------------------- */
#define GN28L97B_DEFAULT_I2C_ADDR	0x51U
#define GN28L97B_PAGE_SIZE		128U
#define GN28L97B_NUM_PAGES		5U
#define GN28L97B_CAL_HDR_LEN		20U
#define GN28L97B_CAL_MAX_RAW		8192U

#define GN28L97B_REG_DDM_START		0x60U
#define GN28L97B_REG_DDM_LEN		22U	/* 0x60..0x75 */
#define GN28L97B_REG_STATUS		0x6eU
#define GN28L97B_REG_ALARM_0		0x70U
#define GN28L97B_REG_ALARM_1		0x71U
#define GN28L97B_REG_WARN_0		0x74U
#define GN28L97B_REG_WARN_1		0x75U
#define GN28L97B_REG_PASSWD		0x7bU
#define GN28L97B_REG_PAGE_SEL		0x7fU

#define GN28L97B_STATUS_SOFT_TX_DIS	BIT(6)
#define GN28L97B_STATUS_TX_FAULT	BIT(2)
#define GN28L97B_STATUS_RX_LOS		BIT(1)

/* Page 0x80 reg 0x82 bit 2 = ROGUE_ONU_LATCH_INHIBIT; reg 0x83 = status/fault */
#define GN28L97B_P80_REG_CTRL		0x82U
#define GN28L97B_P80_REG_STATUS		0x83U
#define GN28L97B_P80_ROGUE_INHIBIT	BIT(2)
#define GN28L97B_P80_ROGUE_LATCH_BIT	BIT(0)
#define GN28L97B_P80_TX_FAULT_BIT	BIT(1)
/* Page 0x81 commit regs */
#define GN28L97B_P81_REG_COMMIT		0x88U
#define GN28L97B_P81_COMMIT_VAL		0x6aU
#define GN28L97B_P81_REG_PREP		0x8dU

/* SFF-8472 critical alarm masks (excluding benign low-bias/low-txp when TX off) */
#define GN28L97B_CRIT_ALARM0_MASK	(BIT(7) | BIT(6) | BIT(5) | BIT(4) | \
					 BIT(3) | BIT(1))
#define GN28L97B_CRIT_ALARM1_MASK	BIT(7)	/* RX Power High Alarm */

#define BCM6856_POWER_MDBM_DARK		(-99999)

/* -------------------------------------------------------------------------
 * OMCI / OAM chardevs, PLOAM log, GEM / T-CONT / VLAN sizing
 * ------------------------------------------------------------------------- */
#define BCM6856_OMCI_FRAME_MIN		14U
#define BCM6856_OMCI_FRAME_BASELINE	48U
#define BCM6856_OMCI_FRAME_MAX		1980U
#define BCM6856_OMCI_RING_SIZE		64U
#define BCM6856_OMCI_DEV_BASELINE	0x0aU
#define BCM6856_OMCI_DEV_EXTENDED	0x0bU

#define BCM6856_OAM_FRAME_MIN		14U
#define BCM6856_OAM_FRAME_MAX		1518U
#define BCM6856_OAM_RING_SIZE		64U

#define BCM6856_PLOAM_LOG_SIZE		64U
#define BCM6856_MAX_TCONTS		32U
#define BCM6856_MAX_GEMS		128U
#define BCM6856_MAX_VLAN_RULES		64U
#define BCM6856_MAX_LLIDS		32U

/* ITU-T G.984.3 / G.987.3 Disable_Serial_Number (0x06) control bytes */
#define BCM6856_PLOAM_DIS_SN_ALLOW_MATCH	0x00U
#define BCM6856_PLOAM_DIS_SN_DENY_ALL		0x0fU
#define BCM6856_PLOAM_DIS_SN_QUIET_O23		0x3fU
#define BCM6856_PLOAM_DIS_SN_ALLOW_ALL		0xf0U
#define BCM6856_PLOAM_DIS_SN_DENY_MATCH		0xffU

#define BCM6856_O6_POPUP_TO2_MS		100U

enum bcm6856_pon_mode {
	BCM6856_PON_MODE_AUTO = 0,
	BCM6856_PON_MODE_XGPON,
	BCM6856_PON_MODE_XGSPON,
	BCM6856_PON_MODE_GPON,
	BCM6856_PON_MODE_EPON_D10G,
	BCM6856_PON_MODE_EPON,
	BCM6856_PON_MODE_OFF,
};

enum bcm6856_pon_state {
	PON_STATE_O1 = 0,	/* Initial */
	PON_STATE_O2,		/* Standby */
	PON_STATE_O3,		/* Serial_Number */
	PON_STATE_O4,		/* Ranging */
	PON_STATE_O5,		/* Operation */
	PON_STATE_O6,		/* POPUP */
	PON_STATE_O7,		/* Emergency_Stop */
	PON_STATE_E1,		/* EPON Wait_Discovery */
	PON_STATE_E2,		/* EPON Registering */
	PON_STATE_E3,		/* EPON Registered */
};

struct bcm6856_bob_cal {
	bool valid;
	bool primary_valid;
	bool backup_valid;
	u32 primary_crc;
	u32 backup_crc;
	u32 active_crc;
	char source[16];	/* "primary", "backup", "none" */
	u8 table_00[GN28L97B_PAGE_SIZE];
	u8 table_80[GN28L97B_PAGE_SIZE];
	u8 table_81[GN28L97B_PAGE_SIZE];
	u8 table_82[GN28L97B_PAGE_SIZE];
	u8 table_83[GN28L97B_PAGE_SIZE];
};

struct bcm6856_bob_state {
	struct i2c_adapter *adap;
	u16 addr;
	bool present;
	bool calibrated;
	bool init_loaded;	/* true if full 5-table write ran this boot */
	struct bcm6856_bob_cal cal;

	/* Live SFF-8472 DDM readings */
	s32 temp_mc;		/* millidegrees Celsius */
	u32 vcc_uv;		/* microvolts */
	u32 tx_bias_ua;		/* microamps */
	u16 tx_power_0p1uw;	/* 0.1 uW units */
	s32 tx_power_mdbm;	/* millidBm (-99999 if 0) */
	u16 rx_power_0p1uw;	/* 0.1 uW units */
	s32 rx_power_mdbm;	/* millidBm (-99999 if 0) */
	u8 status_reg;		/* A2h[0x6E] */
	u16 alarm_flags;	/* (A2h[0x70] << 8) | A2h[0x71] */
	u16 warning_flags;	/* (A2h[0x74] << 8) | A2h[0x75] */
	u8 p80_ctrl_reg;	/* Page 0x80[0x82] */
	u8 p80_status_reg;	/* Page 0x80[0x83] */
	bool p80_valid;		/* true if Page 0x80 read succeeded */
	u8 ddm_raw[32];		/* Cached A2h[0x60..0x7F] */
	u8 p80_raw[16];		/* Cached Page 0x80[0x80..0x8F] */

	/* Combined eye-safety & fault flags */
	bool soft_tx_disable;
	bool tx_fault;
	bool rx_los_i2c;
	bool los_gpio;
	bool los;		/* los_gpio || rx_power_0p1uw == 0 || rx_los_i2c */
	bool tx_power_gpio_val;
	bool laser_oe;
	bool laser_tx_enabled;
	bool rogue_onu;
	bool rogue_latch_inhibit;
	bool critical_alarm;
};

struct bcm6856_serdes_state {
	bool rescal_done;
	u32 rescal_status;
	u32 pll_ctl;
	u32 misc_0;
	u32 misc_1;
	u32 misc_2;
	u32 misc_3;
	u32 gpon_gearbox_0;
	u32 gpon_gearbox_status;
	u32 ngpon_rx_ctl_0;
	u32 ngpon_tx_ctl;
	u32 ngpon_status;
	u32 ten_g_gearbox;
	u32 serdes_status_0;
	u32 serdes_status_1;
	bool serdes_pll_lock;
	bool rx_clk_valid;
	bool tx_clk_valid;
	bool mac_clocked;

	/* Verified live PMI reads */
	bool pmi_ok;
	u16 pmi_id_d0b9;
	u16 pmi_id_d0b1;
	u16 pmi_id_d100;

	/* Safe XRDP WAN BBH read-only snapshot */
	bool bbh_wan_ok;
	u32 bbh_tx_wan_0;
	u32 bbh_rx_wan_0;
	u32 bpcm_wan_cfg;

	/* Auto-mode passive RX scan state (laser strictly OFF) */
	enum bcm6856_pon_mode auto_probe_mode;
	u8 auto_probe_idx;
	unsigned long auto_probe_next_jiffies;
};

struct bcm6856_factory_id {
	bool nvmem_ready;
	u8 epon_mac[6];
	bool has_epon_mac;
	char gpon_sn[20];
	char device_sn[36];
	char board_id[36];
	char bob_chiptype[20];
	char bob_fcsn[36];
};

struct bcm6856_omci_slot {
	u16 len;
	u8 data[BCM6856_OMCI_FRAME_MAX];
};

struct bcm6856_omci_ring {
	struct bcm6856_omci_slot slots[BCM6856_OMCI_RING_SIZE];
	u32 head;
	u32 tail;
	u32 count;
};

struct bcm6856_oam_slot {
	u16 len;
	u8 data[BCM6856_OAM_FRAME_MAX];
};

struct bcm6856_oam_ring {
	struct bcm6856_oam_slot slots[BCM6856_OAM_RING_SIZE];
	u32 head;
	u32 tail;
	u32 count;
};

struct bcm6856_ploam_event {
	u64 ts_ns;
	enum bcm6856_pon_state old_state;
	enum bcm6856_pon_state new_state;
	char type[16];
	char detail[64];
};

struct bcm6856_tcont_entry {
	bool active;
	u16 alloc_id;
	u8 queue_id;
};

struct bcm6856_gem_entry {
	bool active;
	u16 gem_id;
	u16 alloc_id;
	u8 dir;			/* 1=US, 2=DS, 3=BIDIR */
	bool encrypted;
	bool multicast;
	bool pending_alloc;	/* non-default alloc_id waiting for active T-CONT */
	u64 rx_packets;
	u64 tx_packets;
};

struct bcm6856_vlan_rule {
	bool active;
	u16 gem_id;
	u16 outer_vid;
	u16 inner_vid;
	u8 op;
};

struct bcm6856_pon_dev {
	struct device *dev;
	struct platform_device *pdev;

	/* Mapped hardware windows (all via devm_ioremap!) */
	void __iomem *wan_top;		/* 0x82db2000 size 0x200 ONLY */
	void __iomem *bbh_tx_wan;	/* 0x82d92000 size 0x2000 */
	void __iomem *bbh_rx_wan;	/* 0x82d95800 size 0x400 */
	void __iomem *gpon_rx;		/* 0x82db1000 (GUARDED: mac_clocked && serdes_pll_lock!) */
	void __iomem *ngpon;		/* 0x82db4000 (GUARDED: mac_clocked && serdes_pll_lock!) */
	void __iomem *epon_top;		/* 0x82dac000 (GUARDED: mac_clocked && serdes_pll_lock!) */

	/* GPIOs & pinmux config from DT */
	struct gpio_desc *los_gpio;
	struct gpio_desc *tx_power_gpio;
	u32 lbe_pin;
	u32 lbe_func;
	bool lbe_active_low;
	u32 rogue_pin;
	u32 rogue_func;

	/* Synchronization */
	struct mutex lock;		/* serializes config, BoB I2C, state machine */
	struct mutex serdes_lock;	/* serializes PMI bus & WAN_TOP writes */
	spinlock_t omci_lock;		/* protects OMCI RX ring & counters */
	spinlock_t oam_lock;		/* protects OAM RX ring & counters */

	/* Core state */
	bool enabled;
	bool stopping;
	enum bcm6856_pon_mode mode;
	enum bcm6856_pon_mode active_mode;
	enum bcm6856_pon_state state;
	u16 onu_id;			/* 0xffff when unassigned */
	bool link_up;
	bool lof;
	bool lcdg;
	bool tdma_ready;		/* false unless TDMA MAC actively drives pon_lbe_p */
	bool laser_tx_allow;		/* STRICTLY defaults to false */
	char laser_interlock_reason[32];

	/* PLOAM O1..O7 / MPCP E1..E3 hygiene & OLT compat state */
	bool service_ready;
	u8 pon_tag[8];
	u16 ploam_deactivate_reason;
	bool o7_emergency_stop;
	bool omcc_encrypted;
	u8 active_pik_index;
	u64 mpcp_dereg_cnt;
	u32 mpcp_timeout_streak;
	u32 deferred_alloc_count;
	unsigned long o6_popup_deadline;

	/* Active identity (initialized from factory NVMEM, runtime overridable) */
	struct bcm6856_factory_id factory;
	char serial_number[20];
	char ploam_password[40];
	u8 ploam_password_raw[10];
	u8 ploam_password_len;
	char registration_id[80];
	u8 registration_id_raw[36];
	u8 registration_id_len;
	char vendor_id[8];
	char equipment_id[24];
	char oam_model[20];
	u8 llid_count;
	u8 epon_mac[6];
	char loid[28];
	char loid_password[16];
	u8 omcc_version;

	/* Subsystems */
	struct bcm6856_bob_state bob;
	struct bcm6856_serdes_state serdes;

	/* OMCI character device (/dev/bcm6856_omci) */
	struct miscdevice omci_misc;
	bool omci_registered;
	bool omci_loopback;
	u32 omci_open_count;
	wait_queue_head_t omci_rx_wait;
	struct bcm6856_omci_ring *omci_rx;

	/* EPON OAM character device (/dev/bcm6856_oam) */
	struct miscdevice oam_misc;
	bool oam_registered;
	bool oam_loopback;
	u32 oam_open_count;
	wait_queue_head_t oam_rx_wait;
	struct bcm6856_oam_ring *oam_rx_ring;

	/* Counters & logs */
	u64 rx_ploam;
	u64 tx_ploam;
	u64 rx_omci;
	u64 tx_omci;
	u64 omci_ext_rx;
	u64 omci_ext_tx;
	u64 omci_rx_drops;
	u64 omci_tx_errors;
	u64 oam_rx;
	u64 oam_tx;
	u64 oam_rx_drops;
	u64 oam_tx_errors;
	u64 rx_mpcp;
	u64 tx_mpcp;
	u64 state_transitions;
	u64 watchdog_ticks;
	u64 safety_trips;

	struct bcm6856_ploam_event ploam_log[BCM6856_PLOAM_LOG_SIZE];
	u32 ploam_log_head;
	u32 ploam_log_count;

	struct bcm6856_tcont_entry tconts[BCM6856_MAX_TCONTS];
	struct bcm6856_gem_entry gems[BCM6856_MAX_GEMS];
	struct bcm6856_vlan_rule vlan_rules[BCM6856_MAX_VLAN_RULES];

	/* Safety watchdog & reboot notifier */
	struct delayed_work watchdog_work;
	struct notifier_block reboot_nb;

	/* Sysfs / Debugfs */
	struct kobject *sysfs_kobj;
	struct dentry *debugfs_dir;
};

/* Helpers in bcm6856_pon_main.c */
const char *bcm6856_pon_mode_str(enum bcm6856_pon_mode mode);
int bcm6856_pon_parse_mode(const char *s, enum bcm6856_pon_mode *out);
const char *bcm6856_pon_state_code(enum bcm6856_pon_state st);
const char *bcm6856_pon_state_name(enum bcm6856_pon_state st);
void bcm6856_pon_log_event(struct bcm6856_pon_dev *pon, const char *type,
			   enum bcm6856_pon_state old_st,
			   enum bcm6856_pon_state new_st,
			   const char *fmt, ...);
int bcm6856_pon_handle_disable_sn(struct bcm6856_pon_dev *pon,
				  u8 ctrl, const u8 *sn_8b);

/* bcm6856_pon_bob.c */
s32 bcm6856_pon_uw01_to_mdbm(u16 raw_0p1uw);
int bcm6856_pon_bob_validate_cal_blob(const u8 *raw, size_t raw_len);
int bcm6856_pon_bob_load_nvmem_cal(struct bcm6856_pon_dev *pon);
int bcm6856_pon_bob_init(struct bcm6856_pon_dev *pon);
void bcm6856_pon_bob_remove(struct bcm6856_pon_dev *pon);
int bcm6856_pon_bob_poll_ddm(struct bcm6856_pon_dev *pon);
void bcm6856_pon_bob_force_laser_off(struct bcm6856_pon_dev *pon);
int bcm6856_pon_bob_check_interlocks(struct bcm6856_pon_dev *pon,
				     const char **reason_out);
int bcm6856_pon_bob_set_tx_allow(struct bcm6856_pon_dev *pon, bool allow);

/* bcm6856_pon_serdes.c */
int bcm6856_pon_pmi_read(struct bcm6856_pon_dev *pon, u32 addr, u16 *val_out);
int bcm6856_pon_pmi_write(struct bcm6856_pon_dev *pon, u32 addr,
			  u16 val, u16 mask);
void bcm6856_pon_serdes_set_laser_oe(struct bcm6856_pon_dev *pon, bool enable);
bool bcm6856_pon_serdes_get_laser_oe(struct bcm6856_pon_dev *pon);
int bcm6856_pon_serdes_init(struct bcm6856_pon_dev *pon);
int bcm6856_pon_serdes_configure_mode(struct bcm6856_pon_dev *pon,
				      enum bcm6856_pon_mode mode);
void bcm6856_pon_serdes_auto_probe_step(struct bcm6856_pon_dev *pon);
void bcm6856_pon_serdes_refresh(struct bcm6856_pon_dev *pon);

#endif /* __BCM6856_PON_H__ */
