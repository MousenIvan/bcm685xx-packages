# SPDX-License-Identifier: GPL-2.0-or-later
include $(TOPDIR)/rules.mk

PKG_NAME:=bcm6856-fxs-sip
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
VOICE_SRC:=$(realpath $(CURDIR))/../bcm6856-fxs-h248/src
FXS_UAPI_INC:=$(realpath $(CURDIR))/../bcm6856-fxs/include/uapi
PKG_FILE_DEPENDS:=$(VOICE_SRC)/fxs_media.c $(VOICE_SRC)/fxs_media.h \
	$(VOICE_SRC)/dtmf.c $(VOICE_SRC)/dtmf.h $(VOICE_SRC)/g711.c $(VOICE_SRC)/g711.h
PKG_LICENSE:=GPL-2.0-or-later

include $(INCLUDE_DIR)/package.mk

define Package/bcm6856-fxs-sip
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=Telephony
  TITLE:=Lightweight SIP/UDP phone for BCM6856 FXS
  DEPENDS:=@TARGET_bcmbca||@TARGET_bcm6856||@arm64 +kmod-bcm6856-fxs
endef

define Package/bcm6856-fxs-sip/description
  Single-line pure-C11 SIP user agent (fxs-sipd) for /dev/fxs0 on Broadcom
  BCM68560_B1 with Digest MD5, 100rel/PRACK, optional outbound proxy, RFC 4733
  & in-band DTMF dialling, 256-tap Q15 NLMS echo cancellation, Bell 202 Type-I
  Caller ID (ring_cid), and G.711 RTP. Shares the H.248 media engine at build
  time. Disabled in UCI until configured.
endef

define Package/bcm6856-fxs-sip/conffiles
/etc/config/bcm6856_sip
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)/src
	$(CP) ./src/. $(PKG_BUILD_DIR)/src/
	$(CP) $(PKG_FILE_DEPENDS) $(PKG_BUILD_DIR)/src/
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_LDFLAGS) \
		-std=c11 -D_GNU_SOURCE -O2 -Wall -Wextra -Werror -pthread \
		-I$(FXS_UAPI_INC) \
		$(PKG_BUILD_DIR)/src/fxs-sipd.c \
		$(PKG_BUILD_DIR)/src/ua.c \
		$(PKG_BUILD_DIR)/src/fxs_media.c \
		$(PKG_BUILD_DIR)/src/sip.c \
		$(PKG_BUILD_DIR)/src/dtmf.c \
		$(PKG_BUILD_DIR)/src/g711.c \
		-lm -o $(PKG_BUILD_DIR)/fxs-sipd
endef

define Package/bcm6856-fxs-sip/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/fxs-sipd $(1)/usr/bin/fxs-sipd

	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./files/etc/config/bcm6856_sip $(1)/etc/config/bcm6856_sip

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/etc/init.d/bcm6856-fxs-sip $(1)/etc/init.d/bcm6856-fxs-sip

	$(INSTALL_DIR) $(1)/etc/hotplug.d/iface
	$(INSTALL_DATA) ./files/etc/hotplug.d/iface/90-bcm6856-fxs-sip $(1)/etc/hotplug.d/iface/90-bcm6856-fxs-sip

	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) ./files/lib/upgrade/keep.d/bcm6856-fxs-sip $(1)/lib/upgrade/keep.d/bcm6856-fxs-sip
endef

$(eval $(call BuildPackage,bcm6856-fxs-sip))
