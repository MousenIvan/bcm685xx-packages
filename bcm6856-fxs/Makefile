# SPDX-License-Identifier: GPL-2.0-or-later
include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=bcm6856-fxs
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-or-later

include $(INCLUDE_DIR)/package.mk

define KernelPackage/bcm6856-fxs
  SUBMENU:=Voice over IP
  TITLE:=Broadcom BCM68560_B1 / Si32192-FM1 zero-blob FXS/POTS driver
  DEPENDS:=@TARGET_bcmbca||@TARGET_bcm6856||@arm64
  FILES:=$(PKG_BUILD_DIR)/kmod/bcm6856-fxs.ko
  AUTOLOAD:=$(call AutoProbe,bcm6856-fxs)
endef

define KernelPackage/bcm6856-fxs/description
  Pure-source GPL-2.0-or-later, zero-binary-blob Linux 6.18 driver for the Broadcom
  BCM68560_B1 PCM/NCO/ISI/IUDMA engine (0xff860000, GIC_SPI 114, HSSPI CS7) and
  Skyworks/Silicon Labs Si32192-FM1 FXS SLIC (built-in ROM DSP mode) on Tianyi
  TEWA-1108V. Exposes /dev/fxs0 (8 kHz S16_LE PCM + FXS_IOC_* ioctls),
  /sys/class/fxs/fxs0/ controls (including Bell 202 Type-I Caller ID), and the
  "fxs0" LED trigger for front-panel VoIP1.
endef

define Package/bcm6856-fxs-tools
  SECTION:=utils
  CATEGORY:=Utilities
  SUBMENU:=Telephony
  TITLE:=Userspace diagnostic CLI for BCM6856 FXS driver
  DEPENDS:=@TARGET_bcmbca||@TARGET_bcm6856||@arm64 +kmod-bcm6856-fxs
endef

define Package/bcm6856-fxs-tools/description
  Userspace diagnostic CLI (bcm6856-fxs-ctl) for querying SLIC/VBAT status,
  controlling linefeed/ringing/tones/AC impedance/gains, running bit-exact PCM
  loopback self-tests, and monitoring hook transitions on /dev/fxs0.
endef

define Build/Prepare
	rm -rf $(PKG_BUILD_DIR)
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./include ./kmod ./tools $(PKG_BUILD_DIR)/
endef

define Build/Compile
	+$(KERNEL_MAKE) M="$(PKG_BUILD_DIR)/kmod" modules
	$(MAKE) -C "$(PKG_BUILD_DIR)/tools" \
		CC="$(TARGET_CC)" \
		CFLAGS="$(TARGET_CFLAGS) -std=c11 -Wall -Wextra -Werror -I../include -I../include/uapi" \
		LDFLAGS="$(TARGET_LDFLAGS)"
endef

define Build/InstallDev
	$(INSTALL_DIR) $(1)/usr/include/linux
	$(INSTALL_DATA) ./include/uapi/linux/bcm6856_fxs.h $(1)/usr/include/linux/bcm6856_fxs.h
	$(INSTALL_DATA) ./kmod/fxs-cid.h $(1)/usr/include/fxs-cid.h
endef

define Package/bcm6856-fxs-tools/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/tools/bcm6856-fxs-ctl $(1)/usr/bin/bcm6856-fxs-ctl
endef

$(eval $(call KernelPackage,bcm6856-fxs))
$(eval $(call BuildPackage,bcm6856-fxs-tools))
