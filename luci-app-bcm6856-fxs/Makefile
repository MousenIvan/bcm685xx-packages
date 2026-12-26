# SPDX-License-Identifier: GPL-2.0-or-later
include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-bcm6856-fxs
LUCI_TITLE:=LuCI management interface for Broadcom BCM6856 FXS telephony
LUCI_DESCRIPTION:=Zero-blob ARM64 FXS voice & telephony management interface for Broadcom BCM68560_B1 \
  on Tianyi TEWA-1108V (Si32192-FM1 HSSPI CS7 ISI + PCM/IUDMA): live SLIC/VBAT telemetry, ring & tone \
  diagnostics, bit-exact PCM loopback self-test, hardware gain trim, SIP/IMS client, and H.248/MEGACO \
  carrier voice gateway.
LUCI_DEPENDS:=@TARGET_bcmbca||@TARGET_bcm6856||@arm64 +luci-base +kmod-bcm6856-fxs +bcm6856-fxs-tools +ucode +ucode-mod-fs +ucode-mod-uci +ucode-mod-ubus +rpcd +rpcd-mod-ucode
LUCI_PKGARCH:=all
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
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

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
