include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI dashboard for BCM6856 XRDP Runner & NATC transparent offload
LUCI_DEPENDS:=+luci-base +bcm6856-rnr-offload
LUCI_PKGARCH:=all
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_PO_VERSION:=$(PKG_VERSION)-r$(PKG_RELEASE)
PKG_LICENSE:=GPL-2.0-or-later
# CSSTidy 1.3 predates CSS custom properties and responsive grid rules.
CONFIG_LUCI_CSSTIDY:=

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
