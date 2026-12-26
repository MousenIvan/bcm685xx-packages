# SPDX-License-Identifier: GPL-2.0-or-later
include $(TOPDIR)/rules.mk

PKG_NAME:=bcm6856-fxs-h248
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-or-later
FXS_UAPI_INC:=$(realpath $(CURDIR))/../bcm6856-fxs/include/uapi

include $(INCLUDE_DIR)/package.mk

define Package/bcm6856-fxs-h248
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=Telephony
  TITLE:=Lightweight pure-C H.248/MEGACO voice gateway daemon for BCM6856 FXS
  DEPENDS:=@TARGET_bcmbca||@TARGET_bcm6856||@arm64 +kmod-bcm6856-fxs
endef

define Package/bcm6856-fxs-h248/description
  Lightweight pure-C11 H.248.1 / MEGACO (RFC 3525) Media Gateway daemon
  (fxs-h248d) for Broadcom BCM68560_B1 native FXS/POTS port (/dev/fxs0).
  Zero Python3 or heavy runtime dependencies; connects an analog handset on
  the RJ11 jack directly to carrier IMS/SBC voice gateways with in-process
  Goertzel DTMF detection, 256-tap Q15 NLMS echo cancellation, sequence-aware
  jitter buffer + PLC, ITU-T G.711 PCMA/PCMU RTP bridging, Bell 202 Type-I
  Caller ID, primary/backup MGC failover, dynamic voice interface IP tracking,
  and strict MGC/RTP source validation. Disabled in UCI by default.
endef

define Package/bcm6856-fxs-h248/conffiles
/etc/config/bcm6856_h248
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)/src
	$(CP) ./src/. $(PKG_BUILD_DIR)/src/
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_LDFLAGS) \
		-std=c11 -D_GNU_SOURCE -O2 -Wall -Wextra -Werror -pthread \
		-I$(FXS_UAPI_INC) \
		$(PKG_BUILD_DIR)/src/fxs-h248d.c \
		$(PKG_BUILD_DIR)/src/fxs_media.c \
		$(PKG_BUILD_DIR)/src/megaco.c \
		$(PKG_BUILD_DIR)/src/dtmf.c \
		$(PKG_BUILD_DIR)/src/g711.c \
		-lm -o $(PKG_BUILD_DIR)/fxs-h248d
endef

define Package/bcm6856-fxs-h248/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/fxs-h248d $(1)/usr/bin/fxs-h248d

	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./files/etc/config/bcm6856_h248 $(1)/etc/config/bcm6856_h248

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/etc/init.d/bcm6856-fxs-h248 $(1)/etc/init.d/bcm6856-fxs-h248

	$(INSTALL_DIR) $(1)/etc/hotplug.d/iface
	$(INSTALL_DATA) ./files/etc/hotplug.d/iface/90-bcm6856-fxs-h248 $(1)/etc/hotplug.d/iface/90-bcm6856-fxs-h248

	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) ./files/lib/upgrade/keep.d/bcm6856-fxs-h248 $(1)/lib/upgrade/keep.d/bcm6856-fxs-h248
endef

$(eval $(call BuildPackage,bcm6856-fxs-h248))
