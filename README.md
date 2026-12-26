<!-- SPDX-License-Identifier: GPL-2.0-or-later -->
# bcm685xx-packages — Broadcom BCM685xx Open SoC Enablement Feed

100% pure-source (`GPL-2.0-or-later`), zero-binary-blob out-of-tree OpenWrt / ImmortalWrt
package feed for **Broadcom BCM685xx** (`BCM68560_B1` / `BCM6856` family) optical
gateways running mainline **Linux 6.18+**.

## Clean-Room & Zero-Blob Architecture

- **Zero proprietary firmware blobs**: Every Runner microcode, PON transceiver /
  OMCI / CTC OAM stack, and Si32192 FXS SLIC backend (`JMPEN=0` silicon ROM DSP)
  is built strictly from clean-room GPL-2.0 source code.
- **Native Linux 6.18 interfaces**: Standard `netdev` / `nf_flow_table`, `hwmon`
  & thermal zones, `leds-triggers`, `/dev/fxs0` character device, `ubus`/`rpcd`
  ucode backends, and pure-DOM bilingual (`zh_Hans` / `en`) LuCI views compatible
  with Vantage, Argon, and Bootstrap (Light & Dark).

## Package Layout

| Package | Contents |
| --- | --- |
| `bcm6856-sys/` | `kmod-bcm6856-sys`: PMC/PVT die temperature & voltage rails, CCI-400 coherency, BPCM domain power gating, HW LAN LED offload, Dying Gasp IRQ, and SLIC reset coordination |
| `bcm6856-rnr-offload/` | `kmod-bcm6856-rnr-offload`, `bcm6856-rnr-offload`, `luci-app-bcm6856-rnr`: 8-core Runner GEN4 v41 clean-room ISA microcode + assembler (`rnr-asm.py`), dual-stack IPv4/IPv6 NATC flow offload, Fake-IP/QUIC transparent proxy guard, CNPL QoS, L2 FDB hash, L7 DPI, DoS shield, M2U, and RFC 2544 pktgen |
| `bcm6856-pon/` | `kmod-bcm6856-pon`, `bcm6856-pon`: pure-source 10G PON (`GPON` / `XGPON` / `EPON` / `10G-EPON`) SerDes/MAC + BOSA I2C telemetry, NVMEM calibration, OMCI (`bcm6856-omcid`), CTC OAM (`bcm6856-oamd`), and PON/LOS LED controller |
| `luci-app-bcm6856-pon/` | Bilingual LuCI ONU cockpit (optical status, hardware identity, line/LOID/SN authentication, MIB & diagnostics) |
| `bcm6856-fxs/` | `kmod-bcm6856-fxs`, `bcm6856-fxs-tools`: zero-blob BCM6856 PCM/NCO/ISI/IUDMA (`GIC_SPI 114`, HSSPI CS7) + Silicon Labs Si32192-FM1 ROM DSP driver, `/dev/fxs0`, `/sys/class/fxs/fxs0/*`, Bell 202 Type-I CID, `fxs0` LED trigger, and `bcm6856-fxs-ctl` diagnostic CLI |
| `bcm6856-fxs-sip/` | Pure-C11 SIP/UDP user agent (`fxs-sipd`) with Digest MD5, 100rel/PRACK, RFC 4733 & Goertzel DTMF, 256-tap Q15 NLMS echo canceller, sequence-aware jitter buffer + PLC, and G.711 PCMA/PCMU RTP |
| `bcm6856-fxs-h248/` | Pure-C11 H.248.1 / MEGACO (RFC 3525) carrier voice gateway (`fxs-h248d`) with primary/backup MGC failover, Bell 202 CID, and shared NLMS/PLC media engine |
| `luci-app-bcm6856-fxs/` | Bilingual LuCI FXS telephony & VoIP cockpit (SLIC/VBAT telemetry, ringing/tone tests, bit-exact PCM loopback self-test, SIP/IMS & H.248 management) |

## Usage as OpenWrt / ImmortalWrt Feed

Add to `feeds.conf` in `bcm685xx-immortalwrt`:

```sh
src-git bcm685xx https://github.com/crysister/bcm685xx-packages.git;main
# Or for local development:
# src-link bcm685xx /absolute/path/to/bcm685xx-packages
```

Update and install:

```sh
./scripts/feeds update bcm685xx
./scripts/feeds install -a -p bcm685xx
```

## Silicon Verification Highlights (`BCM68560_B1`)

- **XRDP + 8-Core Runner GEN4 v41**: 2.5G `YT8821C` + 3×1G EGPHY verified live (`SBPM GL_BAC=0x60`, 32 MiB FPM DDR TX pool, `fpm_errors=0`, NATC IPv4/IPv6 dual-stack offload + BPCM per-core gating).
- **10G PON + BOSA**: Verified `GN28L97B` NVMEM calibration, live optical telemetry, WAN_TOP SerDes/PMI, and OMCI/OAM daemon stack.
- **Zero-Blob FXS (`Si32192-FM1`)**: Verified HSSPI CS7 ISI (`ID=0xaa`, `JMPEN=0x00`), LCCB DC-DC `-59 V` regulation / `>70 V` 25 Hz ring boost / safe discharge to `<5 V`, `200 Hz` `GIC_SPI 114` IUDMA interrupts (`dma_errors=0`), and 100% bit-exact 1 kHz 16-bit PCM loopback (`peak=16384`, `RESULT: PASS`).

## License

All kernel modules, userspace tools/daemons, scripts, and LuCI applications are
licensed under **GNU General Public License v2.0 or later** (`GPL-2.0-or-later`; see [LICENSE](LICENSE)
and individual file SPDX headers).
