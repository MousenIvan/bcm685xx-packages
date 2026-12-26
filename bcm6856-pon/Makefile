# SPDX-License-Identifier: GPL-2.0-or-later
include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=bcm6856-pon
PKG_VERSION:=2.0.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-or-later

include $(INCLUDE_DIR)/package.mk

define KernelPackage/bcm6856-pon
  SUBMENU:=Network Devices
  TITLE:=BCM68560_B1 pure-source PON, SerDes, BoB and OMCI kernel driver
  DEPENDS:=@TARGET_bcmbca +kmod-i2c-core
  FILES:=$(PKG_BUILD_DIR)/kmod/bcm6856_pon.ko
  AUTOLOAD:=$(call AutoLoad,56,bcm6856_pon)
endef

define KernelPackage/bcm6856-pon/description
  Pure-source GPL-2.0-or-later Linux 6.18 PON kernel driver for Broadcom
  BCM685xx platforms. Drives the PON SerDes, GPON/XGPON/EPON MAC, Semtech
  GN28L97B BoB I2C SFF-8472 DDM, hardware eye-safety laser interlock, factory
  identity NVMEM, sysfs telemetry (/sys/kernel/bcm6856_pon), and OMCI character
  device (/dev/bcm6856_omci). Zero proprietary binary blobs.
endef

define Package/bcm6856-pon
  SECTION:=net
  CATEGORY:=Network
  TITLE:=BCM68560_B1 PON control daemon, OMCI MIB engine, CLI and rpcd backend
  DEPENDS:=+kmod-bcm6856-pon +ucode +ucode-mod-fs +ucode-mod-uci +ucode-mod-ubus +rpcd +rpcd-mod-ucode +ethtool
endef

define Package/bcm6856-pon/description
  100% pure-source userspace PON control stack for Broadcom BCM685xx:
  ITU-T G.988 Baseline (0x0A) + Extended (0x0B) OMCI & IEEE 802.3ah / CTC 3.0 /
  Huawei 0xE7 EPON OAM daemon (bcm6856-omcid), pure-C AES-CMAC/HMAC-SHA-256/MD5
  crypto, ucode telemetry/control library, 5-layer L0-L4 diagnostics, LED
  controller, CLI tool (bcm6856-pon-ctl), UCI config, and rpcd backend.
endef

define Package/bcm6856-pon/conffiles
/etc/config/pon
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)/kmod $(PKG_BUILD_DIR)/src
	$(CP) ./kmod/. $(PKG_BUILD_DIR)/kmod/
	$(CP) ./src/. $(PKG_BUILD_DIR)/src/
endef

define Build/Compile
	+$(KERNEL_MAKE) M="$(PKG_BUILD_DIR)/kmod" modules
	$(MAKE) -C $(PKG_BUILD_DIR)/src \
		CC="$(TARGET_CC)" \
		CFLAGS="$(TARGET_CFLAGS) -Os -Wall -Wextra" \
		LDFLAGS="$(TARGET_LDFLAGS)"
endef

define Package/bcm6856-pon/install
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/src/bcm6856-omcid $(1)/usr/sbin/bcm6856-omcid
	$(INSTALL_BIN) ./files/usr/sbin/bcm6856-pon-ctl $(1)/usr/sbin/bcm6856-pon-ctl

	$(INSTALL_DIR) $(1)/usr/share/ucode/bcm6856
	$(INSTALL_DATA) ./files/usr/share/ucode/bcm6856/pon.uc $(1)/usr/share/ucode/bcm6856/pon.uc
	$(INSTALL_BIN) ./files/usr/share/ucode/bcm6856/pon-leds.uc $(1)/usr/share/ucode/bcm6856/pon-leds.uc

	$(INSTALL_DIR) $(1)/usr/share/rpcd/ucode
	$(INSTALL_BIN) ./files/usr/share/rpcd/ucode/luci.bcm6856-pon $(1)/usr/share/rpcd/ucode/luci.bcm6856-pon

	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./files/etc/config/pon $(1)/etc/config/pon

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/etc/init.d/bcm6856-pon $(1)/etc/init.d/bcm6856-pon

	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./files/etc/uci-defaults/96-bcm6856-pon-perms $(1)/etc/uci-defaults/96-bcm6856-pon-perms

	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) ./files/lib/upgrade/keep.d/bcm6856-pon $(1)/lib/upgrade/keep.d/bcm6856-pon
endef

$(eval $(call KernelPackage,bcm6856-pon))
$(eval $(call BuildPackage,bcm6856-pon))
