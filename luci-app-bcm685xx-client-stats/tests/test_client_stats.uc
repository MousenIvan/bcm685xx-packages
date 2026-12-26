#!/usr/bin/ucode
// SPDX-License-Identifier: GPL-2.0-or-later
// Unit tests for luci.bcm685xx-client-stats (streaming nf_conntrack + SNAT/IPv6
// accounting + BCM6856 NATC hardware-offload flow merging & fallback).
'use strict';

import { mkdir, readlink, rmdir, unlink, writefile } from 'fs';

let passed = 0, failed = 0;

function assert_eq(name, actual, expected) {
	if (actual === expected) {
		passed++;
	} else {
		failed++;
		warn(sprintf('FAIL [%s]: expected %J, got %J\n', name, expected, actual));
	}
}

function assert_true(name, cond) {
	if (cond) {
		passed++;
	} else {
		failed++;
		warn(sprintf('FAIL [%s]: condition false\n', name));
	}
}

const self_path = sourcepath() || 'tests/test_client_stats.uc';
const pkg_root = (index(self_path, '/tests/') >= 0)
	? replace(self_path, /\/tests\/[^\/]+$/, '')
	: '.';
const pid = readlink('/proc/self') || ('' + time());
const tmpdir = getenv('BCM685XX_TEST_DIR') || ('/tmp/test_bcm685xx_client_stats_' + pid);
const ct_file = getenv('BCM685XX_CONNTRACK_PATH') || (tmpdir + '/nf_conntrack');
const arp_file = getenv('BCM685XX_ARP_PATH') || (tmpdir + '/arp');
const leases_file = getenv('BCM685XX_LEASES_PATH') || (tmpdir + '/dhcp.leases');
const rnr_flows_file = getenv('BCM685XX_RNR_FLOWS_PATH') || (tmpdir + '/rnr_flows');
const rnr_natc_file = getenv('BCM685XX_RNR_NATC_STATUS_PATH') || (tmpdir + '/natc_status');

if (!getenv('BCM685XX_CONNTRACK_PATH')) {
	const exe = readlink('/proc/self/exe') || 'ucode';
	const rc = system([
		'/usr/bin/env',
		'BCM685XX_TEST_DIR=' + tmpdir,
		'BCM685XX_CONNTRACK_PATH=' + ct_file,
		'BCM685XX_ARP_PATH=' + arp_file,
		'BCM685XX_LEASES_PATH=' + leases_file,
		'BCM685XX_RNR_FLOWS_PATH=' + rnr_flows_file,
		'BCM685XX_RNR_NATC_STATUS_PATH=' + rnr_natc_file,
		'BCM685XX_RNR_CTL_BIN=/nonexistent/bcm6856-rnr-ctl',
		'BCM685XX_SKIP_IP_NEIGH=1',
		exe,
		self_path
	]);
	exit(rc == 0 ? 0 : 1);
}

mkdir(tmpdir, 0700);

writefile(leases_file,
	'1799999999 aa:bb:cc:dd:ee:01 192.168.1.10 desktop-pc 01:aa:bb:cc:dd:ee:01\n' +
	'1799999999 aa:bb:cc:dd:ee:02 192.168.1.20 nas-box *\n');

writefile(arp_file,
	'IP address       HW type     Flags       HW address            Mask     Device\n' +
	'192.168.1.10     0x1         0x2         aa:bb:cc:dd:ee:01     *        br-lan\n' +
	'192.168.1.20     0x1         0x2         aa:bb:cc:dd:ee:02     *        br-lan\n');

/* 1. Streaming nf_conntrack with SNAT IPv4 upload+download + LAN hairpin skip (NATC absent) */
writefile(ct_file,
	'ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.10 dst=1.1.1.1 sport=51234 dport=443 packets=100 bytes=12345 src=1.1.1.1 dst=100.64.1.2 sport=443 dport=51234 packets=200 bytes=98765 [ASSURED] [HW_OFFLOAD] mark=0 use=2\n' +
	'ipv4     2 icmp     1 29 src=192.168.1.20 dst=8.8.8.8 type=8 code=0 id=42 packets=5 bytes=420 src=8.8.8.8 dst=192.168.1.20 type=0 code=0 id=42 packets=5 bytes=840 mark=0 use=2\n' +
	'ipv4     2 udp      17 179 src=192.168.1.10 dst=223.5.5.5 sport=53000 dport=53 packets=2 bytes=155 [UNREPLIED] src=223.5.5.5 dst=100.64.1.2 sport=53 dport=53000 packets=0 bytes=0\n' +
	'ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.10 dst=192.168.1.20 sport=40000 dport=445 packets=50 bytes=99999 src=192.168.1.20 dst=192.168.1.10 sport=445 dport=40000 packets=50 bytes=99999\n');

const plugin_path = pkg_root + '/root/usr/share/rpcd/ucode/luci.bcm685xx-client-stats';

let obj1 = loadfile(plugin_path)();
let r_ct = obj1['luci.bcm685xx-client-stats'].stats.call();
assert_eq('ct_mode', r_ct.mode, 'conntrack');
assert_eq('ct_host1_name', r_ct.hosts['aa:bb:cc:dd:ee:01'].name, 'desktop-pc');
assert_eq('ct_host1_ul_bytes', r_ct.hosts['aa:bb:cc:dd:ee:01'].rx, 12345 + 155);
assert_eq('ct_host1_snat_dl_bytes', r_ct.hosts['aa:bb:cc:dd:ee:01'].tx, 98765);
assert_eq('ct_host1_flows', r_ct.hosts['aa:bb:cc:dd:ee:01'].flows, 2);
assert_true('ct_host1_hw_badge_from_ct', r_ct.hosts['aa:bb:cc:dd:ee:01'].hw_offload);
assert_eq('ct_host2_ul_hairpin_skipped', r_ct.hosts['aa:bb:cc:dd:ee:02'].rx, 420);
assert_eq('ct_host2_dl_hairpin_skipped', r_ct.hosts['aa:bb:cc:dd:ee:02'].tx, 840);
assert_eq('ct_host2_no_hw', r_ct.hosts['aa:bb:cc:dd:ee:02'].hw_offload, false);

/* 2. BCM6856 NATC hardware-offload merge (natc+conntrack mode) */
writefile(rnr_natc_file,
	'mapped=1 enabled=1 hw_en=1 ddr_en=1 tables_ready=1 ft_bindings=4 ft_bound_mask=0x27 active_flows=3 active_v4=2 active_v6=1 added=10 deleted=7 errors=0 bypassed_proxy=1\n');
writefile(rnr_flows_file,
	'cookie=0000000011223344 tbl=0 idx=1 proto=6 192.168.1.10:51234->1.1.1.1:443 port=5 if=4 dmac=00:11:22:33:44:55 snat=100.64.1.2:51234 dnat=0.0.0.0:0 vlan=41 vpop=0 pppoe=0 ttl_dec=1 nat_flags=0x03 flags=0x01 pkts=100 bytes=12345\n' +
	'cookie=0000000055667788 tbl=0 idx=2 proto=6 1.1.1.1:443->100.64.1.2:51234 port=2 if=3 dmac=aa:bb:cc:dd:ee:01 snat=0.0.0.0:0 dnat=192.168.1.10:51234 vlan=0 vpop=1 pppoe=0 ttl_dec=1 nat_flags=0x05 flags=0x01 pkts=200 bytes=98765\n' +
	'cookie=0000000099aabbcc tbl=1 idx=3 proto=6 2001:db8::1:443->240e::20:54321 port=1 if=2 dmac=aa:bb:cc:dd:ee:02 vlan=0 vpop=0 pppoe=0 ttl_dec=1 nat_flags=0x01 flags=0x01 pkts=40 bytes=32000\n');

let obj2 = loadfile(plugin_path)();
let r_merged = obj2['luci.bcm685xx-client-stats'].stats.call();
assert_eq('merged_mode', r_merged.mode, 'natc+conntrack');
assert_true('merged_natc_enabled', r_merged.natc.enabled);
assert_eq('merged_natc_active_flows', r_merged.natc.active_flows, 3);
assert_eq('merged_natc_offloaded_clients', r_merged.natc.offloaded_clients, 2);
assert_eq('merged_host1_hw_flows', r_merged.hosts['aa:bb:cc:dd:ee:01'].hw_flows, 2);
assert_true('merged_host1_hw_badge', r_merged.hosts['aa:bb:cc:dd:ee:01'].hw_offload);
assert_eq('merged_host2_v6_dmac_hw_flows', r_merged.hosts['aa:bb:cc:dd:ee:02'].hw_flows, 1);
assert_true('merged_host2_hw_badge', r_merged.hosts['aa:bb:cc:dd:ee:02'].hw_offload);
/* Ensure conntrack bytes were NOT double-counted with NATC flows */
assert_eq('merged_host1_ul_no_double_count', r_merged.hosts['aa:bb:cc:dd:ee:01'].rx, 12345 + 155);

/* 3. Pure natc_flows mode when /proc/net/nf_conntrack is absent */
unlink(ct_file);
let obj3 = loadfile(plugin_path)();
let r_natc = obj3['luci.bcm685xx-client-stats'].stats.call();
assert_eq('natc_only_mode', r_natc.mode, 'natc_flows');
assert_eq('natc_only_host1_rx', r_natc.hosts['aa:bb:cc:dd:ee:01'].rx, 12345);
assert_eq('natc_only_host1_tx', r_natc.hosts['aa:bb:cc:dd:ee:01'].tx, 98765);
assert_eq('natc_only_host2_v6_tx', r_natc.hosts['aa:bb:cc:dd:ee:02'].tx, 32000);

/* 4. Reset RPC clears session accumulators cleanly */
let rst = obj3['luci.bcm685xx-client-stats'].reset.call();
assert_true('reset_ok', rst.ok === true);

unlink(rnr_flows_file);
unlink(rnr_natc_file);
unlink(leases_file);
unlink(arp_file);
rmdir(tmpdir);

print(sprintf('test_client_stats.uc: %d passed, %d failed\n', passed, failed));
exit(failed == 0 ? 0 : 1);
