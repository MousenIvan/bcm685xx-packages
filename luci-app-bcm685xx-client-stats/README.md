<!-- SPDX-License-Identifier: GPL-2.0-or-later -->
# luci-app-bcm685xx-client-stats

Per-client live RX/TX speed, session traffic total, IPv4/IPv6 & hostname
resolution, active flow count, and Broadcom BCM6856 NATC hardware-offload
telemetry for LuCI (`Status -> Overview` widget + dedicated
`Status -> Client Traffic` view at `admin/status/bcm685xx_client_stats`).

## Hardware Counter Accounting (`bcm6856_natc`)

- Enables `net.netfilter.nf_conntrack_acct=1` via
  `/etc/sysctl.d/90-bcm685xx-client-stats.conf` so `bcm6856_natc`'s periodic
  `CACHE_FLUSH` 28-bit packet / 36-bit byte counter readback flows directly into
  `/proc/net/nf_conntrack`.
- Reads `/sys/kernel/debug/bcm6856_rnr/flows` (with `bcm6856-rnr-ctl flows`
  fallback) and `/sys/kernel/bcm6856_rnr/natc_status` to attribute active NATC
  hardware-offloaded IPv4 (Table 0) and IPv6 (Table 1) flows to each client MAC
  and display live **HW NATC** offload badges.
- Resolves client identities across `/tmp/dhcp.leases`, `/proc/net/arp`,
  `ip -6 neigh show`, and LuCI `luci-rpc.getHostHints`.
