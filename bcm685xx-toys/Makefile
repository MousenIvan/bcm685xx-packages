# SPDX-License-Identifier: GPL-2.0-or-later
#
# Standalone zero-dependency C11 user-space helpers for Broadcom BCM685xx:
#   - bcm685xx-iptv-msd: Multicast / FCC / RTSP to HTTP unicast hub
#   - bcm685xx-iptv-m2u-joiner: IGMP group membership keeper for hardware M2U / proxy
#   - bcm685xx-mwan-tcn: 1D-TCN Multi-WAN congestion forecaster with CBF guard
#   - bcm685xx-fault-logd: Persistent flash hardware/PON anomaly blackbox daemon

include $(TOPDIR)/rules.mk

PKG_NAME:=bcm685xx-toys
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-or-later
PKG_MAINTAINER:=BCM685xx Open SoC Enablement Stack

include $(INCLUDE_DIR)/package.mk

define Package/bcm685xx-iptv-msd
  SECTION:=net
  CATEGORY:=Network
  TITLE:=BCM685xx lightweight Multicast/FCC/RTSP to HTTP Unicast Hub
  DEPENDS:=@TARGET_bcmbca
endef

define Package/bcm685xx-iptv-msd/description
  Zero-dependency C11 IPTV multicast-to-unicast HTTP hub combining a shared
  power-of-2 ring buffer (188-byte MPEG-TS sync precache and slow-client guard)
  with Telecom/Unicom/Huawei/ZTE FCC fast channel switching and RTSP replay.
endef

define Package/bcm685xx-iptv-m2u-joiner
  SECTION:=net
  CATEGORY:=Network
  TITLE:=BCM685xx IPTV IGMPv2/v3 group membership keeper
  DEPENDS:=@TARGET_bcmbca
endef

define Package/bcm685xx-iptv-m2u-joiner/description
  Lightweight IGMPv2/v3 IP_ADD_MEMBERSHIP group membership keeper for Broadcom
  BCM685xx XRDP/Runner hardware multicast and M2U offload.
endef

define Package/bcm685xx-mwan-tcn
  SECTION:=net
  CATEGORY:=Network
  TITLE:=BCM685xx Multi-WAN 1D-TCN congestion forecaster (pure C11)
  DEPENDS:=@TARGET_bcmbca
endef

define Package/bcm685xx-mwan-tcn/description
  Zero-dependency pure C11 362-parameter 1D-TCN congestion forecaster with
  idle-time L2-anchored fine-tuning and 3-layer CBF safety shield for BCM685xx
  Multi-WAN adaptive load balancing.
endef

define Package/bcm685xx-fault-logd
  SECTION:=net
  CATEGORY:=Network
  TITLE:=BCM685xx persistent flash hardware/PON anomaly blackbox daemon
  DEPENDS:=@TARGET_bcmbca +procd
endef

define Package/bcm685xx-fault-logd/description
  Zero-dependency pure C11 background watcher that persists BCM685xx PON
  optical/state drops, XRDP/Runner/NATC faults, FPM/SBPM buffer errors, PVT
  thermal trips, Dying Gasp power-loss events, and kernel crashes into a
  bounded, wear-protected JSONL blackbox on flash.
endef

define Package/bcm685xx-fault-logd/conffiles
/etc/config/bcm685xx_fault_log
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)/src $(PKG_BUILD_DIR)/files
	$(CP) ./src/. $(PKG_BUILD_DIR)/src/
	$(CP) ./files/. $(PKG_BUILD_DIR)/files/
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_LDFLAGS) \
		-std=gnu11 -O2 -Wall -Wextra -Werror \
		-o $(PKG_BUILD_DIR)/bcm685xx-iptv-msd \
		$(PKG_BUILD_DIR)/src/iptv-msd.c
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_LDFLAGS) \
		-std=gnu11 -O2 -Wall -Wextra -Werror \
		-o $(PKG_BUILD_DIR)/bcm685xx-iptv-m2u-joiner \
		$(PKG_BUILD_DIR)/src/m2u-joiner.c
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_LDFLAGS) \
		-std=gnu11 -O2 -Wall -Wextra -Werror \
		-o $(PKG_BUILD_DIR)/bcm685xx-mwan-tcn \
		$(PKG_BUILD_DIR)/src/mwan-tcn.c -lm
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_LDFLAGS) \
		-std=gnu11 -O2 -Wall -Wextra -Werror \
		-o $(PKG_BUILD_DIR)/bcm685xx-fault-logd \
		$(PKG_BUILD_DIR)/src/fault-logd.c
endef

define Package/bcm685xx-iptv-msd/install
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/bcm685xx-iptv-msd $(1)/usr/sbin/bcm685xx-iptv-msd
endef

define Package/bcm685xx-iptv-m2u-joiner/install
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/bcm685xx-iptv-m2u-joiner $(1)/usr/sbin/bcm685xx-iptv-m2u-joiner
endef

define Package/bcm685xx-mwan-tcn/install
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/bcm685xx-mwan-tcn $(1)/usr/sbin/bcm685xx-mwan-tcn
endef

define Package/bcm685xx-fault-logd/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/etc/init.d $(1)/etc/config $(1)/etc/bcm685xx $(1)/lib/upgrade/keep.d
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/bcm685xx-fault-logd $(1)/usr/sbin/bcm685xx-fault-logd
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/files/bcm685xx-fault-logd.init $(1)/etc/init.d/bcm685xx-fault-logd
	$(INSTALL_CONF) $(PKG_BUILD_DIR)/files/bcm685xx_fault_log.config $(1)/etc/config/bcm685xx_fault_log
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/files/lib/upgrade/keep.d/bcm685xx-fault-logd $(1)/lib/upgrade/keep.d/bcm685xx-fault-logd
endef

$(eval $(call BuildPackage,bcm685xx-iptv-msd))
$(eval $(call BuildPackage,bcm685xx-iptv-m2u-joiner))
$(eval $(call BuildPackage,bcm685xx-mwan-tcn))
$(eval $(call BuildPackage,bcm685xx-fault-logd))
