# SPDX-License-Identifier: GPL-2.0-or-later
include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-bcm6856-fxs
LUCI_TITLE:=LuCI management interface for Broadcom BCM685xx FXS telephony
LUCI_DESCRIPTION:=Zero-blob ARM64 FXS voice & telephony management interface for Broadcom BCM685xx \
  platforms (Si32192-FM1 HSSPI CS7 ISI + PCM/IUDMA): live SLIC/VBAT telemetry, ring & tone \
  diagnostics, bit-exact PCM loopback self-test, hardware gain trim, SIP/IMS client, and H.248/MEGACO \
  carrier voice gateway.
LUCI_DEPENDS:=@TARGET_bcmbca +luci-base +kmod-bcm6856-fxs +bcm6856-fxs-tools +ucode +ucode-mod-fs +ucode-mod-uci +ucode-mod-ubus +rpcd +rpcd-mod-ucode
LUCI_PKGARCH:=all
LUCI_MAINTAINER:=BCM685xx Open Source Enablement
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_PO_VERSION:=$(PKG_VERSION)-r$(PKG_RELEASE)
PKG_LICENSE:=GPL-2.0-or-later
# CSSTidy 1.3 breaks CSS custom properties and color-mix rules.
CONFIG_LUCI_CSSTIDY:=

define Package/luci-app-bcm6856-fxs/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	rm -f /tmp/luci-indexcache.*
	rm -rf /tmp/luci-modulecache/
	/etc/init.d/rpcd reload 2>/dev/null || true
}
exit 0
endef

define Package/luci-app-bcm6856-fxs/postrm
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
