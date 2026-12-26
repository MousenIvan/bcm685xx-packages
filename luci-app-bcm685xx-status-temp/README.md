<!-- SPDX-License-Identifier: GPL-2.0-or-later -->
# luci-app-bcm685xx-status-temp

Non-intrusive, compact LuCI Status Overview plugin for Broadcom BCM685xx
(`bcmbca`) gateways. Inserts a single `Temperature` row into the native System
Overview table (SoC PVT die temperature from `thermal_zone0` / `hwmon` plus
`GN28L97B` optical transceiver BOSA temperature from `/sys/kernel/bcm6856_pon/optical`
or `bcm6856.rnr`) via the `luci.bcm685xx-status-temp` ubus RPC without modifying
`feeds/luci`.
