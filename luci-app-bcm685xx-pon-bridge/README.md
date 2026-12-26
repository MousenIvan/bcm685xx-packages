<!-- SPDX-License-Identifier: GPL-2.0-or-later -->
# luci-app-bcm685xx-pon-bridge

Standalone hardware-accelerated PON L2 Bridge assistant for Broadcom BCM685xx
(ImmortalWrt Linux 6.18+, target `bcmbca`).

## Features

1. **One-Click Topology Presets & Multi-Service Wizard**:
   - **Broadband Pure Bridge**: Untags ISP broadband VLAN onto a dedicated LAN port (auto-prefers 2.5G `eth0`), keeping remaining ports in `br-lan`.
   - **Full Transparent Passthrough**: Bridges raw `pon0` (all VLANs intact) to your main router and safely disables conflicting native `wan`/`wan6` interfaces.
   - **Internet + IPTV Single-Line Trunk**: Carries broadband untagged + IPTV tagged on one cable with IGMP snooping.
   - **Internet + Dedicated IPTV**: Splits broadband and IPTV across separate LAN ports while retaining management access.
   - **Multi-Service Quad-Play (Internet + IPTV + VoIP + TR069)**: Configures all four carrier VLANs with appropriate 802.1p PCP markings and service tags.
2. **BCM6856 Hardware Integration**:
   - **PON Telemetry & VLAN Discovery**: Reads `bcm6856.pon` / `bcm6856-pon-ctl status --json` / `/sys/kernel/bcm6856_pon` for live ONU state (`O1`..`O7` / `E1`..`E3`), optical RX/TX power, and OMCI / EPON OAM provisioned VLANs.
   - **Runner NATC L2B & Core 4 HASH L2 FDB**: Monitors and ensures `natc_l2b` (bit 1 of `/sys/kernel/bcm6856_rnr/features`) and displays live Runner Core 4 (`hash_l2_fdb`) hardware MAC table and NATC offloaded flows via `bcm6856.rnr` / `bcm6856-rnr-ctl`.
   - **Physical Port Detection**: Supports BCM6856 `eth0` (2.5G HSGMII) and `eth1..eth3` (1G EGPHY) as well as `lan1..lan4` / `br-lan`.
3. **Safety & One-Click Rollback**:
   - Prevents `br-lan` lockout unless explicitly overridden.
   - Detects conflicts with `luci-app-bcm685xx-iptv`, `luci-app-bcm685xx-multiwan`, unmanaged bridges, and 802.1Q devices.
   - Captures a pre-change snapshot at `/etc/bcm685xx-pon-bridge/snapshot.json` for lossless one-click restore.

## Menu & Backend

- Menu path: `admin/network/bcm685xx_pon_bridge` (with alias at `admin/onu/bridge`)
- UCI config: `/etc/config/bcm685xx_pon_bridge`
- Init script: `/etc/init.d/bcm685xx-pon-bridge`
- rpcd ubus object: `luci.bcm685xx-pon-bridge`
