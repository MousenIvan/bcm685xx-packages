/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * Broadcom BCM68560_B1 (Tianyi TEWA-1108V) PCM / NCO / ISI / IUDMA Hardware
 * Register Map & Ping-Pong DMA Descriptor Layout.
 *
 * Verified on BCM68560_B1 silicon:
 *   - PCM Bus Mux:      0x83058600 (write 0x5 to enable PCM/ISI bus)
 *   - PCM/NCO/ISI/DMA:  0xff860000 (size 0x2000)
 *   - IUDMA IRQ:        GIC_SPI 114 (hwirq 146)
 *   - IUDMA channels:   ch 4 = PCM RX, ch 5 = PCM TX (2 x 320B ping-pong BDs)
 *   - Frame geometry:   40 samples (5 ms @ 8 kHz), 8B/frame (16-bit slot 0 @ +0)
 *   - ISI control bus:  HSSPI (0xff801000) CS7, 2 MHz, SPI_MODE_1, no_clk_gate
 *   - Pinmux:           GPIO 45/46/47/75 -> func 1 (PCM/ISI), GPIO 24 -> func 4
 */

#ifndef _BCM6856_PCM_HW_H_
#define _BCM6856_PCM_HW_H_

#include <linux/bits.h>
#include <linux/types.h>

/* Default physical bases (overridable via DT brcm,pcm-base / brcm,pcm-mux-base) */
#define BCM6856_PCM_PHYS_BASE		0xff860000UL
#define BCM6856_PCM_PHYS_SIZE		0x00002000UL
#define BCM6856_PCM_MUX_PHYS_BASE	0x83058600UL
#define BCM6856_PCM_MUX_PHYS_SIZE	0x00000010UL
#define BCM6856_PCM_MUX_ENABLE_VAL	0x00000005U

/* TEWA-1108V GPIO & Pinmux assignments */
#define BCM6856_PIN_SLIC_RESET		24U	/* func 4 (GPIO, active-low) */
#define BCM6856_PIN_PCM_SDIN		45U	/* func 1 */
#define BCM6856_PIN_PCM_SDOUT		46U	/* func 1 */
#define BCM6856_PIN_PCM_CLK		47U	/* func 1 */
#define BCM6856_PIN_PCM_FS		75U	/* func 1 */
#define BCM6856_PINMUX_FUNC_PCM		1U
#define BCM6856_PINMUX_FUNC_GPIO	4U

/* PCM Core, NCO & ISI/ZSI register offsets relative to 0xff860000 */
#define BCM6856_PCM_CTRL		0x0c00U
#define BCM6856_PCM_CTRL_INIT_BASE	0x23408000U
#define BCM6856_PCM_CTRL_ISI_BITS	0x0001c000U
#define BCM6856_PCM_CTRL_CLKDIV_1	0x00000010U
#define BCM6856_PCM_CTRL_ISI_INIT	(BCM6856_PCM_CTRL_INIT_BASE | \
					 BCM6856_PCM_CTRL_ISI_BITS | \
					 BCM6856_PCM_CTRL_CLKDIV_1) /* 0x2341c010 */
#define BCM6856_PCM_CTRL_ENABLE		BIT(31)

#define BCM6856_PCM_CHAN_CTRL		0x0c04U
#define BCM6856_PCM_INT_PENDING		0x0c08U
#define BCM6856_PCM_INT_MASK		0x0c0cU

#define BCM6856_PCM_NCO_FCW		0x0c10U
#define BCM6856_PCM_NCO_FCW_VAL		0xa7c5ac47U	/* 8 kHz locked NCO */
#define BCM6856_PCM_NCO_SHIFT_SCALE	0x0c14U
#define BCM6856_PCM_NCO_SHIFT_ISI	0x60000000U	/* ISI clock scale */
#define BCM6856_PCM_NCO_MUX_CNTL	0x0c18U

#define BCM6856_PCM_ZSI_CFG		0x0c20U
#define BCM6856_PCM_ISI_CFG		0x0c24U
#define BCM6856_PCM_ISI_ENABLE		0x00000001U

/* 128-bit active 16-bit timeslot allocation mask (0xff860c40..0xff860c4c) */
#define BCM6856_PCM_SLOT_ALLOC_0	0x0c40U
#define BCM6856_PCM_SLOT_ALLOC_1	0x0c44U
#define BCM6856_PCM_SLOT_ALLOC_2	0x0c48U
#define BCM6856_PCM_SLOT_ALLOC_3	0x0c4cU

/* PCM IUDMA controller offsets relative to 0xff860000 */
#define BCM6856_IUDMA_CTRL_CFG		0x1800U
#define BCM6856_IUDMA_CTRL_ENABLE	BIT(0)
#define BCM6856_IUDMA_CTRL_RST		0x1834U
#define BCM6856_IUDMA_GBL_INT_STAT	0x1840U
#define BCM6856_IUDMA_GBL_INT_MASK	0x1844U

#define BCM6856_IUDMA_CH_RX		4U
#define BCM6856_IUDMA_CH_TX		5U

#define BCM6856_IUDMA_CH_CFG(ch)	(0x1a00U + (ch) * 0x10U)
#define BCM6856_IUDMA_CH_INT_STAT(ch)	(0x1a04U + (ch) * 0x10U)
#define BCM6856_IUDMA_CH_INT_MASK(ch)	(0x1a08U + (ch) * 0x10U)
#define BCM6856_IUDMA_CH_MAX_BURST(ch)	(0x1a0cU + (ch) * 0x10U)

#define BCM6856_IUDMA_CH_CFG_DISABLE	0U
#define BCM6856_IUDMA_CH_CFG_ENABLE	1U
#define BCM6856_IUDMA_CH_CFG_HALT	4U

#define BCM6856_IUDMA_INT_BDONE		BIT(0)
#define BCM6856_IUDMA_INT_PDONE		BIT(1)
#define BCM6856_IUDMA_INT_NOTVLD	BIT(2)
#define BCM6856_IUDMA_INT_ALL		0x07U
#define BCM6856_IUDMA_INT_ENABLE_MASK	(BCM6856_IUDMA_INT_BDONE | \
					 BCM6856_IUDMA_INT_NOTVLD)

#define BCM6856_IUDMA_STRAM_BASE(ch)	(0x1c00U + (ch) * 0x10U)
#define BCM6856_IUDMA_STRAM_STATE(ch)	(0x1c04U + (ch) * 0x10U)
#define BCM6856_IUDMA_STRAM_LEN(ch)	(0x1c08U + (ch) * 0x10U)
#define BCM6856_IUDMA_STRAM_BUFPTR(ch)	(0x1c0cU + (ch) * 0x10U)

/* 8-byte IUDMA Buffer Descriptor (32-bit physical addresses) */
#define BCM6856_IUDMA_BD_COUNT		4U	/* 4 x 5 ms = 20 ms ring */
#define BCM6856_IUDMA_BD_OWN		0x8000U
#define BCM6856_IUDMA_BD_WRAP		0x1000U
#define BCM6856_IUDMA_BD_LEN_SHIFT	16U

struct bcm6856_iudma_bd {
	__le32 len_stat;	/* (buf_bytes << 16) | flags */
	__le32 addr;		/* 32-bit DMA physical address */
} __packed;

/* Audio geometry: 8000 Hz, 1 channel, 40 samples = 5 ms tick */
#define BCM6856_PCM_SAMPLE_RATE		8000U
#define BCM6856_PCM_TICK_SAMPLES	40U	/* 5 ms @ 8 kHz */
#define BCM6856_PCM_TICK_BYTES		(BCM6856_PCM_TICK_SAMPLES * sizeof(s16))
#define BCM6856_PCM_DMA_FRAME_STRIDE	8U	/* 8-byte aligned 1-slot frame */
#define BCM6856_PCM_DMA_BUF_BYTES	(BCM6856_PCM_TICK_SAMPLES * \
					 BCM6856_PCM_DMA_FRAME_STRIDE) /* 320 B */
#define BCM6856_PCM_DMA_SLAB_BYTES	(BCM6856_IUDMA_BD_COUNT * \
					 BCM6856_PCM_DMA_BUF_BYTES) /* 640 B */

#endif /* _BCM6856_PCM_HW_H_ */
