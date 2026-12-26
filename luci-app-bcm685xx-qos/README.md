<!-- SPDX-License-Identifier: GPL-2.0-or-later -->
# luci-app-bcm685xx-qos

Native LuCI Smart Hardware SQM, Network Security & Behavior Audit suite and rpcd/ucode
backend for Broadcom BCM685xx (BCM68560_B1 / target `bcmbca`, ImmortalWrt Linux 6.18+),
integrating:

- **Runner Core 0 (`natc_fastpath`) + Hardware TCAM (`#32–#63`)** via
  `/sys/kernel/bcm6856_rnr/{enable,features,natc_status}`,
  `/sys/kernel/debug/bcm6856_rnr/tcam_status`, and `bcm6856-rnr-ctl tcam` —
  accelerating IPv4/IPv6 classification, DSCP remarking, console prioritization,
  per-device blackholes, and proxy-bypass rules alongside `fw4` flowtable offload
- **Runner Core 1 (`tx_qos_engine`) + Hardware CNPL trTCM Policers + 160 QM Queues**
  via `bcm6856-rnr-ctl` (`qos`, `set_qos`, `cnpl_selftest`), `/sys/kernel/bcm6856_rnr/qos_policer`,
  `/sys/kernel/bcm6856_rnr/cores_detail` (live Q0–Q3 and CNPL Green/Yellow/Red counters), and
  `/sys/kernel/debug/bcm6856_rnr/{qm_status,cnpl_status,fpm_status,sbpm_status,tcam_status}`
- **Runner Core 2 (`l7_dpi`) Hardware L7 DPI & Audit** via `/sys/kernel/bcm6856_rnr/dpi_audit`
  and `bcm6856-rnr-ctl dpi` (TLS SNI, HTTP Host, DNS, QUIC, SSH, P2P/STUN, 16 SRAM rules, and
  16-slot hardware audit ring) paired with the 378-app signature catalog
  (`/usr/share/bcm685xx-qos/app_signatures.json`) and OpenAppFilter signatures
  (`/usr/share/bcm685xx-qos/custom_oaf.cfg`)
- **Runner Core 4 (`hash_fdb`) Hardware L2 FDB Lock** + **Runner Core 5 (`dos_shield`)**
  combining live Runner Core 4/5 hardware counters (`/sys/kernel/bcm6856_rnr/dos_status`,
  `bcm6856-rnr-ctl fdb`) with 8 `nftables` prerouting rules in `inet fw4 bcm685xx_qos_dos`
- **Linux CAKE (`diffserv8`), 8-VoQ ETS/SP, FQ-CoDel, IFB Ingress Shaping & RTT Autorate**
  with seamless DSCP + `meta priority` marking and automatic fallback between BCM6856 CNPL
  port policers, `tc cake`, and `tc tbf`
- **Runner Core 6 (`m2u_tunnel`) + ARMv8 AES-CE / ChaCha20-NEON / kTLS / `iproc-rng200` TRNG**
  diagnostics and VPN interface monitoring
- **Per-Device & Per-App Policies** with weekly/overnight schedules, silent MAC blackholes
  (`bcm685xx_qos_host_block` + `bridge bcm685xx_qos_br` + TCAM + NATC flush), nftables rate limiting,
  and per-app/domain blacklisting
- **Memory-Adaptive RAM Spool, USB JSONL Logger, WebDAV NAS Archiver, and UDP Syslog Exporter**

## Split Menus & Views (3 Menus · 11 Views)

1. **Network → Hardware Smart QoS** (`admin/network/bcm685xx_qos`, order 59):
   - Live QoS Cockpit (`bcm685xx-qos/cockpit`)
   - Classification & TCAM Rules (`bcm685xx-qos/rules`)
   - Per-Device Rate Limiting (`bcm685xx-qos/hosts`)
   - App & Domain Rate Limiting (`bcm685xx-qos/applimit`)
   - Port Shaping & Autorate (`bcm685xx-qos/ports`)
   - QoS Hardware Pipeline (`bcm685xx-qos/te`)
2. **Network → Network Security** (`admin/network/bcm685xx_security`, order 62):
   - HW DoS Shield & FDB Lock (`bcm685xx-qos/dos`)
   - Crypto, VPN & TRNG (`bcm685xx-qos/vpn`)
   - Port Traffic Mirroring (`bcm685xx-qos/mirror`)
3. **Network → Network Behavior Audit** (`admin/network/bcm685xx_audit`, order 63):
   - Behavior Audit & Logs (`bcm685xx-qos/audit`)
   - Live Connections & NATC (`bcm685xx-qos/conntrack`)

Runner hardware offload views are provided by `luci-app-bcm6856-rnr` under
`admin/network/bcm6856_accel/*` (with backward-compatible menu aliases).

## Services & Helpers

- `/etc/init.d/bcm685xx-qos` — applies DPI, TCAM, CNPL policers, host policies, DoS rules, nftables mangle/DSCP chains, CAKE/ETS port shapers, and manages `autorate` / `audit_logger`
- `/etc/init.d/bcm685xx-qos-sched` — procd watcher for scheduled `app_limit` and `host` rules
- `/etc/init.d/bcm685xx-audit-nas` — procd supervisor for RAM spool and scheduled WebDAV NAS archival
- `/etc/init.d/bcm685xx-audit-syslog` — procd supervisor for RFC5424/RFC3164 Syslog forwarding
- `/usr/libexec/bcm685xx-qos-apply` — unified transactional applier (`flock`-serialized)
- `/usr/libexec/bcm685xx-qos-autorate` — RTT autorate daemon targeting `bcm6856-rnr-ctl set_qos`, `tc cake`, or `tc tbf`
- `/usr/libexec/bcm685xx-qos-fw4-include` — fw4 reload hook keeping mangle/gate/app-limit rules synchronized
- `/usr/bin/bcm685xx-qos-probe` — read-only CLI diagnostic probe

## Package Dependencies

`luci-app-bcm685xx-qos` depends on `bcm6856-rnr-offload`, `luci-lib-bcm685xx-ui`,
`luci-app-bcm6856-rnr`, `tc-tiny`, `kmod-sched-cake`, `kmod-sched-core`, `kmod-sched-ets`,
`kmod-sched-flower`, `kmod-sched-act-police`, `kmod-ifb`, `kmod-nft-bridge`,
`nftables-json`, `curl`, `ethtool`, and `ucode` modules.
Runtime custom signatures under `/etc/bcm685xx-qos/` are preserved across sysupgrade via
`/lib/upgrade/keep.d/luci-app-bcm685xx-qos`.
Build `luci-i18n-bcm685xx-qos-zh-cn` via `feeds/luci/luci.mk`.
