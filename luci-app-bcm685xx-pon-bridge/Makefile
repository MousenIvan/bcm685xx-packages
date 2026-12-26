# SPDX-License-Identifier: GPL-2.0-or-later
include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-bcm685xx-pon-bridge
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_PO_VERSION:=$(PKG_VERSION)-r$(PKG_RELEASE)
PKG_LICENSE:=GPL-2.0-or-later
PKG_MAINTAINER:=BCM685xx Open Source Enablement

LUCI_TITLE:=Broadcom BCM685xx Hardware-Accelerated PON L2 Bridge Assistant
LUCI_DESCRIPTION:=Standalone LuCI assistant for configuring hardware-accelerated \
  PON (XG-PON/GPON/10G-EPON/EPON) to LAN L2 bridging on Broadcom BCM685xx ONUs. \
  Supports one-click transparent VLAN passthrough and multi-service (Internet + \
  IPTV + VoIP + TR069) topologies, BCM6856 PON & Runner Core 4 HASH L2 FDB / \
  NATC flowtable diagnostics, firewall4 hardware flowtable enrollment, LAN lockout \
  protection, and safe snapshot rollback.
LUCI_DEPENDS:=@TARGET_bcmbca +luci-base +luci-lib-bcm685xx-ui +rpcd-mod-ucode \
  +ucode-mod-fs +ucode-mod-uci +ucode-mod-ubus
LUCI_PKGARCH:=all
LUCI_MAINTAINER:=BCM685xx Open Source Enablement
CONFIG_LUCI_CSSTIDY:=

define Package/luci-app-bcm685xx-pon-bridge/conffiles
/etc/config/bcm685xx_pon_bridge
endef

define Package/luci-app-bcm685xx-pon-bridge/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	rm -f /tmp/luci-indexcache.*
	rm -rf /tmp/luci-modulecache/
	/etc/init.d/rpcd reload 2>/dev/null || true
	/etc/init.d/bcm685xx-pon-bridge enable 2>/dev/null || true
}
exit 0
endef

define Package/luci-app-bcm685xx-pon-bridge/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ "$${PKG_UPGRADE}" = "1" ] || [ "$$1" = "upgrade" ]; then
	exit 0
fi
/etc/init.d/bcm685xx-pon-bridge stop 2>/dev/null || true
/etc/init.d/bcm685xx-pon-bridge disable 2>/dev/null || true
ubus call luci.bcm685xx-pon-bridge rollback '{}' >/dev/null 2>&1 || true
exit 0
endef

define Package/luci-app-bcm685xx-pon-bridge/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	rm -f /tmp/luci-indexcache.*
	rm -rf /tmp/luci-modulecache/
	/etc/init.d/rpcd reload 2>/dev/null || true
}
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
