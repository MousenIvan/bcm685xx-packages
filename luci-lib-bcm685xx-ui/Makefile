# SPDX-License-Identifier: GPL-2.0-or-later
#
# Shared LuCI design system (CSS tokens, monochrome SVG icons, SVG charts,
# and layout primitives) for all Broadcom BCM685xx LuCI applications.

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-lib-bcm685xx-ui
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
LUCI_TITLE:=BCM685xx Shared LuCI Design System
LUCI_DESCRIPTION:=Shared neutral design tokens, Vantage/Argon/Bootstrap/Material light and dark theme adaptation, monochrome SVG icons, sparklines, hatched capacity bars, and tabular-numeric UI components for BCM685xx LuCI modules
LUCI_DEPENDS:=+luci-base
LUCI_PKGARCH:=all
PKG_LICENSE:=GPL-2.0-or-later
PKG_MAINTAINER:=BCM685xx Open SoC Enablement Stack
LUCI_MAINTAINER:=BCM685xx Open SoC Enablement Stack
# CSSTidy 1.3 predates CSS custom properties, color-mix(), :is(), and grid rules.
CONFIG_LUCI_CSSTIDY:=

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
