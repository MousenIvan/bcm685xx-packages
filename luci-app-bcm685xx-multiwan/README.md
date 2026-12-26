<!-- SPDX-License-Identifier: GPL-2.0-or-later -->
# luci-app-bcm685xx-multiwan

Multi-WAN Load Balancing, Active Health Failover, Policy Steering, 1D-TCN
Congestion Forecaster, Auto-Pilot & Optical/Ethernet Service Orchestrator for
**Broadcom BCM685xx** (`BCM6856` XRDP / 8-Core Runner GEN4 v41 / NATC,
ImmortalWrt Linux 6.18+).

## Key Capabilities

- **BCM6856 Hardware Integration**:
  - Direct NATC hardware flow flush (`bcm6856-rnr-ctl flush` / `/sys/kernel/bcm6856_rnr/flush`) on WAN failover and policy-routing reload so stale NATC Table 0 (IPv4) / Table 1 (IPv6) hardware flows never blackhole traffic.
  - Real-time XRDP/Runner/NATC offload telemetry (`bcm6856-rnr-ctl status`, `/sys/kernel/bcm6856_rnr/natc_status`, `/sys/kernel/debug/bcm6856_rnr/flows`, `/sys/kernel/debug/bcm6856_rnr/natc_ctrs`) and PON status (`bcm6856-pon-ctl status --json`).
  - Clean detection of BCM6856 ports (`pon0` optical uplink, `eth0` 2.5G HSGMII, `eth1`..`eth3` 1G EGPHY, `pppoe-*`).
- **Zero-Drop Multi-WAN & Policy Routing**:
  - Dedicated policy tables `120..149` and `ctmark` bits `[23:16]` (`0x00ff0000`), isolated from QoS `[31:24]` (`0xff000000`) and transparent proxies `[15:0]` (`0x0000ffff`).
  - 7 pool algorithms: Smart Session Persistence (Src+Dst / Src), PCC Hash, Per-Connection Weighted, Bandwidth Overflow, Lowest Latency First, and Priority Failover.
  - Same-VLAN macvlan multi-dial (`mode=vepa`), mixed L2 bridge + routed dial, and zero-drop adoption of existing OpenWrt WAN interfaces.
- **Autonomous Self-Learning & 1D-TCN**:
  - 378-app catalog & 5-ISP CIDR database (`ct`, `cu`, `cm`, `cernet`, `cn`) with `dnsmasq` `nftset` + Per-WAN Split DNS.
  - Pure-C11 362-parameter 1D-TCN congestion forecaster (`/usr/sbin/bcm685xx-mwan-tcn`) with CBF safety shield (`[0.25x..1.50x]`), 10% deadband, and rolling MAE circuit breaker.
  - Auto-Pilot multi-WAN TCP RTT trial classifier with Scene Mode / Pro Mode UI and JSON/UCI import/export.
