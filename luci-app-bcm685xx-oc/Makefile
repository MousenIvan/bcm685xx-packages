# SPDX-License-Identifier: GPL-2.0-or-later
#
# LuCI CPU Overclocking & AVS Voltage Tuning for Broadcom BCM685xx (BCM68560_B1).

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-bcm685xx-oc
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_PO_VERSION:=$(PKG_VERSION)-r$(PKG_RELEASE)
PKG_LICENSE:=GPL-2.0-or-later
PKG_MAINTAINER:=BCM685xx Open Source Enablement

LUCI_TITLE:=LuCI BCM685xx CPU Overclocking
LUCI_DESCRIPTION:=Broadcom BCM685xx Brahma-B53 Linux cpufreq dynamic scaling, 1.7 GHz PL2 Dynamic Turbo Boost (hard-capped at 1700 MHz), Maestro PMC v3.1 closed-loop AVS voltage tuning (hard-capped at 1035 mV), 5-stage Precision Boost thermal ladder, HW_WDT anti-bootloop protection, and dual-core bit-exact stability verification.
LUCI_DEPENDS:=@TARGET_bcmbca +luci-base +luci-lib-bcm685xx-ui +rpcd-mod-ucode +ucode-mod-fs +ucode-mod-uci +kmod-bcm6856-sys
LUCI_PKGARCH:=all
LUCI_MAINTAINER:=BCM685xx Open Source Enablement
CONFIG_LUCI_CSSTIDY:=

define Package/luci-app-bcm685xx-oc/conffiles
/etc/config/bcm685xx_oc
endef

define Package/luci-app-bcm685xx-oc/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	rm -f /tmp/luci-indexcache.*
	rm -rf /tmp/luci-modulecache/
	/etc/init.d/rpcd reload 2>/dev/null || true
	/etc/init.d/bcm685xx-oc enable 2>/dev/null || true
}
exit 0
endef

define Package/luci-app-bcm685xx-oc/postrm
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
