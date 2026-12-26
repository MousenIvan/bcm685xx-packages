include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=bcm6856-sys
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-or-later

include $(INCLUDE_DIR)/package.mk

define KernelPackage/bcm6856-sys
  SUBMENU:=Other modules
  TITLE:=BCM68560_B1 PMC/PVT hwmon, BPCM power-gating, CCI-400 and Dying Gasp driver
  DEPENDS:=@TARGET_bcmbca||@TARGET_bcm6856||@arm64
  FILES:=$(PKG_BUILD_DIR)/kmod/bcm6856_sys.ko
  AUTOLOAD:=$(call AutoLoad,50,bcm6856_sys)
endef

define KernelPackage/bcm6856-sys/description
  Pure-source GPL-2.0 Linux 6.18 platform infrastructure driver for Broadcom
  BCM68560_B1 (Tianyi TEWA-1108V). Exposes lock-free PMC v3.1/PROCMON PVT
  SoC die temperature + 7 voltage rails via hwmon/thermal, safe 19-domain BPCM
  power gating, CCI-400 S3 hardware cache coherency, Boot State reset reason,
  Dying Gasp (GIC_SPI 29) brownout protection, and optional Si32192 SLIC reset.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)/kmod
	$(CP) ./kmod/. $(PKG_BUILD_DIR)/kmod/
endef

define Build/Compile
	+$(KERNEL_MAKE) M="$(PKG_BUILD_DIR)/kmod" modules
endef

$(eval $(call KernelPackage,bcm6856-sys))
