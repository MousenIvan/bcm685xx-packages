# SPDX-License-Identifier: GPL-2.0-or-later
#
# Full-featured Multi-WAN, Policy Routing, Auto-Pilot & PON Service Orchestrator
# for Broadcom BCM685xx (BCM6856 XRDP/Runner/NATC, ImmortalWrt Linux 6.18+).

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-bcm685xx-multiwan
PKG_VERSION:=2.4.0
PKG_RELEASE:=1
PKG_PO_VERSION:=$(PKG_VERSION)-r$(PKG_RELEASE)
PKG_LICENSE:=GPL-2.0-or-later
PKG_MAINTAINER:=BCM685xx Open Source Enablement

LUCI_TITLE:=LuCI BCM685xx Multi-WAN & Service Orchestrator
LUCI_DESCRIPTION:=Zero-drop multi-WAN load balancing (7 pool algorithms with zero-rehash sticky sessions), same-VLAN macvlan multi-dial, PON L2 hardware bridging, 5-ISP CIDR & 378-app Split DNS routing, L1-L4 DPI self-learning, 1D-TCN congestion forecasting, Auto-Pilot, and BCM6856 XRDP/Runner/NATC hardware offload integration.
LUCI_DEPENDS:=@TARGET_bcmbca +luci-base +luci-lib-bcm685xx-ui +rpcd-mod-ucode +ucode-mod-fs +ucode-mod-uci +ucode-mod-ubus +bcm685xx-mwan-tcn +ip-full +kmod-macvlan +nftables-json +conntrack +bcm6856-rnr-offload
LUCI_PKGARCH:=all
LUCI_MAINTAINER:=BCM685xx Open Source Enablement
# CSSTidy 1.3 predates CSS custom properties and responsive grid rules.
CONFIG_LUCI_CSSTIDY:=

define Package/luci-app-bcm685xx-multiwan/conffiles
/etc/config/bcm685xx_multiwan
endef

define Package/luci-app-bcm685xx-multiwan/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
rm -f /etc/nftables.d/80-bcm685xx-multiwan.nft
rm -rf /tmp/luci-indexcache /tmp/luci-indexcache.* /tmp/luci-modulecache/
/etc/init.d/rpcd reload >/dev/null 2>&1 || true
exit 0
endef

define Package/luci-app-bcm685xx-multiwan/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
[ "$${PKG_UPGRADE}" = "1" ] || [ "$$1" = "upgrade" ] && exit 0
/etc/init.d/bcm685xx-multiwan stop >/dev/null 2>&1 || true
[ -x /usr/libexec/bcm685xx-multiwan-apply ] && /usr/libexec/bcm685xx-multiwan-apply cleanup >/dev/null 2>&1 || true
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
