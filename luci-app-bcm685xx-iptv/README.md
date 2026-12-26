<!-- SPDX-License-Identifier: GPL-2.0-or-later -->
# luci-app-bcm685xx-iptv

Native LuCI interface (JavaScript views using `luci-lib-bcm685xx-ui` + rpcd/ucode
backend) for Broadcom BCM685xx IPTV multicast, carrier presets, Error-1302
anti-MAC-flap bridge protection, four HTTP unicast proxy engines, batch M3U/TXT
playlist conversion, `omcproxy` / `igmpproxy` orchestration, DHCP Option
60/61/121/249 handling, and **BCM6856 Runner Core 6 (`m2u_tunnel`)** hardware
M2U offload.

## Menu Structure

Mounted under `admin/network/bcm685xx_iptv` (`order: 56`) with a hidden
backward-compatible alias at `admin/onu/iptv`:

- `Overview` (`bcm685xx-iptv/overview`)
- `Unicast Proxy` (`bcm685xx-iptv/proxy`)
- `M2U Offload` (`bcm685xx-iptv/m2u`)

## BCM6856 Hardware Integration

- **Runner Core 6 (`m2u_tunnel`)**: Direct status, one-click wake/sleep toggle
  (`m2u_tunnel` / `idle` with BPCM power gating, since the default `balanced`
  profile boots with Core 6 BPCM OFF), and hardware subscriber table control via
  `bcm6856.rnr` / `bcm6856-rnr-ctl m2u` (`/sys/kernel/bcm6856_rnr/m2u_status`,
  `/sys/kernel/bcm6856_rnr/cores_detail`, `/sys/kernel/bcm6856_rnr/core_ctrl`).
- **Physical Interface Detection**: Dynamically selects `pon0` when present or
  defaults to `eth0` (2.5G HSGMII) on BCM68560_B1, plus OMCI multicast VLAN
  hints via `bcm6856.pon`, `eth1..eth3` / `lan1..lan4`, and `br-lan`.
- **XRDP / NATC Telemetry**: Live NATC Table 0/1 flow counters, Core 0 fastpath
  hits, and Runner Core 4 (`hash_l2_fdb`) bridge FDB telemetry.

## Backend Contract

The rpcd ucode plugin `/usr/share/rpcd/ucode/luci.bcm685xx-iptv` exposes the
ubus object `luci.bcm685xx-iptv` with:

- Read: `overview`
- Write: `setIgmpSnooping`, `setRunnerM2u`, `setM2uSubscriber`, `setMsdConfig`,
  `setFusionConfig`, `setProxyConfig`, `setM2uConfig`, `savePlaylist`

Runtime state lives under `/var/run/bcm685xx-iptv/` and UCI configuration under
`/etc/config/bcm685xx_iptv`.

## Validation

- JSON validation: `python3 -m json.tool`
- JS syntax check: `node --check`
- Shell syntax check: `sh -n`
- Translation validation: `msgfmt -c`
- ucode unit tests: `ucode -L root/usr/share/ucode tests/test_iptv.uc`
