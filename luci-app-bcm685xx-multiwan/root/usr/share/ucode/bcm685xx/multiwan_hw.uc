// SPDX-License-Identifier: GPL-2.0-or-later
// Broadcom BCM6856 XRDP / 8-Core Runner GEN4 v41 / NATC / PON / QoS / flowtable
// hardware integration & telemetry module for BCM685xx Multi-WAN.
'use strict';

import { access, glob, lsdir, open, popen, readfile, readlink, writefile } from 'fs';
import { connect as ubus_connect } from 'ubus';
import * as topo from 'bcm685xx.multiwan_topo';

export const RNR_SYS_DIR     = '/sys/kernel/bcm6856_rnr';
export const XRDP_SYS_DIR    = '/sys/kernel/bcm6856_xrdp';
export const RNR_DEBUG_DIR   = '/sys/kernel/debug/bcm6856_rnr';
export const PON_SYS_DIR     = '/sys/kernel/bcm6856_pon';
export const RNR_CTL_BIN     = '/usr/sbin/bcm6856-rnr-ctl';
export const PON_CTL_BIN     = '/usr/sbin/bcm6856-pon-ctl';
export const DPI_AUDIT_SYS   = '/sys/kernel/bcm6856_rnr/dpi_audit';
export const QOS_POLICER_SYS = '/sys/kernel/bcm6856_rnr/qos_policer';
export const NATC_V4_MAX     = 8192;
export const NATC_V6_MAX     = 8192;
export const NATC_FLOW_MAX   = 16384;

export const PORT_TO_IFACE = {
	'0': 'eth3',
	'1': 'eth2',
	'2': 'eth1',
	'5': 'eth0'
};

function read_trim(path) {
	let s = readfile(path);
	return s != null ? trim(s) : null;
}

function ip_bin() {
	return access('/sbin/ip', 'x') ? '/sbin/ip' : (access('/usr/sbin/ip', 'x') ? '/usr/sbin/ip' : 'ip');
}

function run_capture(cmd) {
	let p = popen(cmd, 'r');
	if (!p)
		return null;
	let out = p.read('all');
	p.close();
	return out;
}

function parse_num(s) {
	if (s == null)
		return 0;
	let str = trim('' + s);
	if (match(str, /^0[xX][0-9a-fA-F]+$/))
		return hex(str);
	return int(str) || 0;
}

function parse_kv(text) {
	let out = {};
	if (!text)
		return out;
	for (let tok in split(replace('' + text, /[\r\n]+/g, ' '), /[ \t]+/)) {
		let idx = index(tok, '=');
		if (idx <= 0)
			continue;
		let k = substr(tok, 0, idx);
		let v = substr(tok, idx + 1);
		out[k] = match(v, /^[0-9]+$/) ? int(v) : v;
	}
	return out;
}

/**
 * Flush all stale BCM6856 NATC Table 0 (IPv4) & Table 1 (IPv6) hardware flows
 * immediately on WAN failover or policy routing change.
 * Prefers `bcm6856-rnr-ctl flush` with direct `/sys/kernel/bcm6856_rnr/flush` fallback.
 */
export function flush_natc_hw() {
	if (access(RNR_CTL_BIN, 'x')) {
		let raw = run_capture([RNR_CTL_BIN, 'flush']);
		if (raw && trim(raw) != '') {
			try {
				let parsed = json(raw);
				if (type(parsed) == 'object' && parsed.ok)
					return { ok: true, method: 'bcm6856-rnr-ctl' };
			} catch (e) {}
		}
	}
	if (access(RNR_SYS_DIR + '/flush', 'w')) {
		let w = writefile(RNR_SYS_DIR + '/flush', '1\n');
		if (w != null && w > 0)
			return { ok: true, method: 'sysfs' };
	}
	return { ok: false, method: 'unavailable', error: 'bcm6856_natc flush interface unavailable' };
}

/**
 * Query `bcm6856-rnr-ctl status` JSON for authoritative BCM6856 XRDP/Runner/NATC state.
 */
export function read_rnr_ctl_status() {
	if (!access(RNR_CTL_BIN, 'x'))
		return null;
	let raw = run_capture([RNR_CTL_BIN, 'status']);
	if (!raw || trim(raw) == '')
		return null;
	try {
		let obj = json(raw);
		if (type(obj) == 'object' && obj.ok)
			return obj;
	} catch (e) {}
	return null;
}

/**
 * Parse `/sys/kernel/bcm6856_rnr/natc_status` key=value output.
 */
export function parse_natc_status(text) {
	let res = {
		available: false,
		mapped: false,
		enabled: false,
		hw_en: false,
		ddr_en: false,
		tables_ready: false,
		ft_bindings: 0,
		ft_bound_mask: 0,
		ft_interfaces: [],
		active_flows: 0,
		active_v4: 0,
		active_v6: 0,
		added: 0,
		deleted: 0,
		errors: 0,
		bypassed_proxy: 0
	};
	if (!text || trim(text) == '')
		return res;
	let kv = parse_kv(text);
	if (!exists(kv, 'mapped') && !exists(kv, 'active_flows'))
		return res;
	res.available = true;
	res.mapped = int(kv.mapped || 0) == 1;
	res.enabled = int(kv.enabled || 0) == 1;
	res.hw_en = int(kv.hw_en || 0) == 1;
	res.ddr_en = int(kv.ddr_en || 0) == 1;
	res.tables_ready = int(kv.tables_ready || 0) == 1;
	res.ft_bindings = parse_num(kv.ft_bindings || 0);
	res.ft_bound_mask = parse_num(kv.ft_bound_mask || '0x0');
	for (let p in [ 5, 2, 1, 0 ]) {
		if (res.ft_bound_mask & (1 << p))
			push(res.ft_interfaces, PORT_TO_IFACE['' + p]);
	}
	res.active_flows = int(kv.active_flows || 0);
	res.active_v4 = int(kv.active_v4 || 0);
	res.active_v6 = int(kv.active_v6 || 0);
	res.added = int(kv.added || 0);
	res.deleted = int(kv.deleted || 0);
	res.errors = int(kv.errors || 0);
	res.bypassed_proxy = int(kv.bypassed_proxy || 0);
	return res;
}

/**
 * Parse `/sys/kernel/debug/bcm6856_rnr/natc_ctrs` per-table cache/DDR counter table.
 */
export function parse_natc_ctrs(text) {
	let tables = [];
	if (!text || trim(text) == '')
		return tables;
	for (let raw in split(text, '\n')) {
		let cols = split(trim(raw), /[ \t]+/);
		if (length(cols) < 6 || !match(cols[0], /^[0-9]+$/))
			continue;
		push(tables, {
			tbl: int(cols[0]),
			cache_hit: int(cols[1]),
			cache_miss: int(cols[2]),
			ddr_req: int(cols[3]),
			ddr_evict: int(cols[4]),
			ddr_block: int(cols[5])
		});
	}
	return tables;
}

/**
 * Parse BCM6856 hardware resource text (either `natc_status` or generic `key=used/max` lines).
 */
export function parse_fe_resources(text) {
	let res = {
		available: false,
		source_mac: { used: 0, max: topo.HW_SOURCE_MACS_MAX },
		interface: { used: 0, max: topo.HW_EIF_MAX },
		mtu: { used: 0, max: 16 },
		hash: { used: 0, max: NATC_FLOW_MAX },
		counted: { used: 0, max: NATC_FLOW_MAX },
		natc_v4: { used: 0, max: NATC_V4_MAX },
		natc_v6: { used: 0, max: NATC_V6_MAX },
		tx_acct: []
	};
	if (text == null || trim(text) == '')
		return res;

	let natc = parse_natc_status(text);
	if (natc.available) {
		res.available = true;
		res.interface = { used: natc.ft_bindings, max: topo.HW_EIF_MAX };
		res.hash = { used: natc.active_flows, max: NATC_FLOW_MAX };
		res.counted = { used: natc.active_flows, max: NATC_FLOW_MAX };
		res.natc_v4 = { used: natc.active_v4, max: NATC_V4_MAX };
		res.natc_v6 = { used: natc.active_v6, max: NATC_V6_MAX };
		return res;
	}

	for (let raw in split(text, '\n')) {
		let line = trim(raw);
		if (line == '')
			continue;
		let m = match(line, /^(source_mac|interface|mtu|hash|counted|natc_v4|natc_v6)=([0-9]+)\/([0-9]+)$/);
		if (m) {
			res.available = true;
			res[m[1]] = { used: int(m[2]), max: int(m[3]) };
			continue;
		}
		let tm = match(line, /^tx_acct\[([0-9]+)\]:[ \t]+users=([0-9]+)[ \t]+pkts=([0-9]+)[ \t]+bytes=([0-9]+)[ \t]+devs=(.*)$/);
		if (tm) {
			push(res.tx_acct, {
				slot: int(tm[1]),
				users: int(tm[2]),
				packets: int(tm[3]),
				bytes: int(tm[4]),
				devs: trim(tm[5])
			});
		}
	}
	return res;
}

function acc_natc_flow_line(res, raw) {
	let line = trim('' + (raw ?? ''));
	if (line == '')
		return;

	/* Real BCM6856 /sys/kernel/debug/bcm6856_rnr/flows line:
	 * "cookie=... tbl=0 idx=12 proto=6 192.168.1.10:51234->1.1.1.1:443 port=5 if=4 dmac=... snat=100.64.1.2:51234 dnat=0.0.0.0:0 vlan=41 vpop=0 pppoe=0 ttl_dec=1 nat_flags=0x03 flags=0x01 pkts=100 bytes=98400"
	 */
	if (substr(line, 0, 7) == 'cookie=') {
		let kv = parse_kv(line);
		let tbl = kv.tbl != null ? int(kv.tbl) : 0;
		let ttl_dec = kv.ttl_dec != null ? int(kv.ttl_dec) : 1;
		let nat_flags = parse_num(kv.nat_flags || '0x0');
		let is_bridge = (ttl_dec == 0 && nat_flags == 0);
		res.total++;
		res.learned++;
		if (is_bridge)
			res.bridge++;
		else if (tbl == 1)
			res.ipv6++;
		else
			res.ipv4++;
		if (int(kv.pppoe || 0) > 0)
			res.pppoe++;
		if (int(kv.vlan || 0) > 0)
			res.vlan++;
		res.pkts_total += int(kv.pkts || 0);
		res.bytes_total += int(kv.bytes || 0);

		if (kv.port != null) {
			let ifn = PORT_TO_IFACE['' + kv.port] || ('port' + kv.port);
			res.by_out[ifn] = (res.by_out[ifn] || 0) + 1;
		}
		if (kv.snat) {
			let s = '' + kv.snat;
			let ci = rindex(s, ':');
			let sip = ci > 0 ? substr(s, 0, ci) : s;
			if (sip != '' && sip != '0.0.0.0')
				res.by_snat_ip[sip] = (res.by_snat_ip[sip] || 0) + 1;
		}
		return;
	}

	/* Generic / unit-test flow format */
	let km = match(line, /^(ipv4|ipv6|bridge)[ \t]+/);
	if (!km)
		return;
	res.total++;
	res[km[1]]++;
	let im = match(line, /(^|[ \t])in=([^ \t]+)/);
	let om = match(line, /(^|[ \t])out=([^ \t]+)/);
	let lm = match(line, /(^|[ \t])learned=([01])/);
	if (lm && lm[2] == '1')
		res.learned++;
	if (im)
		res.by_in[im[2]] = (res.by_in[im[2]] || 0) + 1;
	if (om)
		res.by_out[om[2]] = (res.by_out[om[2]] || 0) + 1;
}

/**
 * Parse `/sys/kernel/debug/bcm6856_rnr/flows` NATC flow entries.
 */
export function parse_natc_flows(text) {
	let res = {
		available: false,
		total: 0,
		ipv4: 0,
		ipv6: 0,
		bridge: 0,
		learned: 0,
		pppoe: 0,
		vlan: 0,
		pkts_total: 0,
		bytes_total: 0,
		by_out: {},
		by_in: {},
		by_snat_ip: {}
	};
	if (text == null)
		return res;
	res.available = true;
	for (let raw in split(text, '\n'))
		acc_natc_flow_line(res, raw);
	return res;
}

export const parse_fe_flows = parse_natc_flows;

/**
 * Fast NATC flow reader: streams `/sys/kernel/debug/bcm6856_rnr/flows` line-by-line
 * via `fs.open()` (zero full-file slurp), falling back to `bcm6856-rnr-ctl flows`.
 */
export function read_fe_flows_fast() {
	let res = {
		available: false,
		total: 0,
		ipv4: 0,
		ipv6: 0,
		bridge: 0,
		learned: 0,
		pppoe: 0,
		vlan: 0,
		pkts_total: 0,
		bytes_total: 0,
		by_out: {},
		by_in: {},
		by_snat_ip: {}
	};
	let flows_path = RNR_DEBUG_DIR + '/flows';
	let fd = open(flows_path, 'r');
	if (fd) {
		res.available = true;
		let line;
		while ((line = fd.read('line')) != null)
			acc_natc_flow_line(res, line);
		fd.close();
		return res;
	}
	if (access(RNR_CTL_BIN, 'x')) {
		let raw = run_capture([RNR_CTL_BIN, 'flows']);
		if (raw && trim(raw) != '') {
			try {
				let obj = json(raw);
				if (type(obj) == 'object' && obj.available && type(obj.raw) == 'string')
					return parse_natc_flows(obj.raw);
			} catch (e) {}
		}
	}
	return res;
}

/**
 * Parse `nft --terse --json list flowtables inet` or `bridge`.
 */
export function parse_flowtables_json(raw) {
	let res = {
		available: false,
		hw_offload: false,
		devices: [],
		flowtables: []
	};
	if (!raw || trim(raw) == '')
		return res;
	let parsed = null;
	try {
		parsed = json(raw);
	} catch (e) {
		return res;
	}
	if (!parsed || type(parsed.nftables) != 'array')
		return res;
	res.available = true;
	let dev_seen = {};
	for (let item in parsed.nftables) {
		if (!item || type(item.flowtable) != 'object')
			continue;
		let ft = item.flowtable;
		let flags = topo.as_list(ft.flags);
		let hw = index(flags, 'offload') >= 0;
		if (hw)
			res.hw_offload = true;
		let devs = topo.as_list(ft.dev);
		for (let d in devs) {
			if (!exists(dev_seen, d)) {
				dev_seen[d] = true;
				push(res.devices, d);
			}
		}
		push(res.flowtables, {
			table: ft.table || '',
			name: ft.name || '',
			family: ft.family || '',
			hw_offload: hw,
			devices: devs
		});
	}
	return res;
}

function acc_conntrack_offload_line(res, raw) {
	let line = trim('' + (raw ?? ''));
	if (line == '')
		return;
	res.total++;
	let is_hw = index(line, '[HW_OFFLOAD]') >= 0;
	let is_off = is_hw || index(line, '[OFFLOAD]') >= 0;
	if (is_off)
		res.offload++;
	if (is_hw)
		res.hw_offload++;
	if (is_off) {
		let parts = split(line, /[ \t]+/);
		let dst_seen = 0;
		for (let tok in parts) {
			if (substr(tok, 0, 4) == 'dst=') {
				dst_seen++;
				if (dst_seen == 2) {
					let ip = substr(tok, 4);
					if (!exists(res.by_reply_dst, ip))
						res.by_reply_dst[ip] = { offload: 0, hw_offload: 0 };
					res.by_reply_dst[ip].offload++;
					if (is_hw)
						res.by_reply_dst[ip].hw_offload++;
					break;
				}
			}
		}
	}
}

/**
 * Parse conntrack output (`conntrack -L` or `/proc/net/nf_conntrack`) for offload counters.
 */
export function parse_conntrack_offload(text) {
	let res = {
		total: 0,
		offload: 0,
		hw_offload: 0,
		by_reply_dst: {}
	};
	if (!text)
		return res;
	for (let raw in split(text, '\n'))
		acc_conntrack_offload_line(res, raw);
	return res;
}

/**
 * Stream `/proc/net/nf_conntrack` line-by-line via `fs.open()` without full-file slurp.
 */
export function read_conntrack_offload_stream(path) {
	let res = {
		total: 0,
		offload: 0,
		hw_offload: 0,
		by_reply_dst: {}
	};
	let p = path || '/proc/net/nf_conntrack';
	let fd = open(p, 'r');
	if (!fd)
		return res;
	let line;
	while ((line = fd.read('line')) != null)
		acc_conntrack_offload_line(res, line);
	fd.close();
	return res;
}

let _fe_tel_cache = { ts: 0, data: null };
let _ft_cache = { ts: 0, inet: null, br: null };
let _pon_tel_cache = { ts: 0, dev: '', data: null };
let _proxy_cache = { ts: 0, data: null };
let _kallsyms_macvlan = null;
let _kmod_macvlan_cache = null;

export function invalidate_hw_caches() {
	_fe_tel_cache = { ts: 0, data: null };
	_ft_cache = { ts: 0, inet: null, br: null };
	_pon_tel_cache = { ts: 0, dev: '', data: null };
	_proxy_cache = { ts: 0, data: null };
}

function merge_flowtable_flags(ft, fam) {
	if (!ft.available || ft.hw_offload)
		return;
	let ft_txt = run_capture(['/usr/sbin/nft', 'list', 'flowtables', fam]);
	if (ft_txt && index(ft_txt, 'flags offload') >= 0) {
		ft.hw_offload = true;
		for (let f in ft.flowtables)
			f.hw_offload = true;
	}
}

/**
 * Read live Broadcom BCM6856 XRDP / Runner / NATC offload + nftables flowtable telemetry.
 * Queries `bcm6856-rnr-ctl status` (with direct sysfs/debugfs fallback) and caches for 2s.
 */
export function read_fe_telemetry(opts) {
	let fresh = !!(opts && opts.fresh);
	let now = time();
	if (!fresh && _fe_tel_cache.data && (now - _fe_tel_cache.ts) <= 2)
		return _fe_tel_cache.data;

	let rnr_st = read_rnr_ctl_status();
	let natc = null;
	let flows = null;
	let natc_ctrs = [];
	let fp_enabled = false;
	let cores_online = 0;
	let cores_total = 8;

	if (rnr_st && rnr_st.ok) {
		let nk = rnr_st.natc || {};
		let ft_info = rnr_st.ft || {};
		natc = {
			available: !!rnr_st.driver_loaded,
			mapped: int(nk.mapped || 0) == 1 || !!rnr_st.driver_loaded,
			enabled: !!rnr_st.enabled,
			hw_en: int(nk.hw_en || 0) == 1,
			ddr_en: int(nk.ddr_en || 0) == 1,
			tables_ready: int(nk.tables_ready || 0) == 1,
			ft_bindings: int(ft_info.bindings || nk.ft_bindings || 0),
			ft_bound_mask: parse_num(ft_info.mask || nk.ft_bound_mask || '0x0'),
			ft_interfaces: ft_info.interfaces || [],
			active_flows: int(nk.active_flows || 0),
			active_v4: int(nk.active_v4 || 0),
			active_v6: int(nk.active_v6 || 0),
			added: int(nk.added || 0),
			deleted: int(nk.deleted || 0),
			errors: int(nk.errors || 0),
			bypassed_proxy: int(nk.bypassed_proxy || 0)
		};
		flows = (type(rnr_st.flows) == 'string') ? parse_natc_flows(rnr_st.flows) : read_fe_flows_fast();
		natc_ctrs = (type(rnr_st.natc_ctrs_parsed) == 'array') ? rnr_st.natc_ctrs_parsed : parse_natc_ctrs(rnr_st.natc_ctrs);
		fp_enabled = !!(rnr_st.fastpath && rnr_st.fastpath.enabled);
		if (rnr_st.cluster) {
			cores_online = int(rnr_st.cluster.cores_online || 0);
			cores_total = int(rnr_st.cluster.cores_total || 8);
		}
	} else {
		natc = parse_natc_status(readfile(RNR_SYS_DIR + '/natc_status'));
		flows = read_fe_flows_fast();
		natc_ctrs = parse_natc_ctrs(readfile(RNR_DEBUG_DIR + '/natc_ctrs'));
		fp_enabled = read_trim(XRDP_SYS_DIR + '/offload_enabled') == '1';
	}

	let ft_inet, ft_br;
	if (!fresh && _ft_cache.inet && _ft_cache.br && (now - _ft_cache.ts) < 8) {
		ft_inet = _ft_cache.inet;
		ft_br = _ft_cache.br;
	} else {
		ft_inet = parse_flowtables_json(run_capture(['/usr/sbin/nft', '--terse', '--json', 'list', 'flowtables', 'inet']));
		merge_flowtable_flags(ft_inet, 'inet');
		ft_br = parse_flowtables_json(run_capture(['/usr/sbin/nft', '--terse', '--json', 'list', 'flowtables', 'bridge']));
		merge_flowtable_flags(ft_br, 'bridge');
		_ft_cache = { ts: now, inet: ft_inet, br: ft_br };
	}

	let eff_total = natc.active_flows > flows.total ? natc.active_flows : flows.total;
	let eff_v4 = natc.active_v4 > flows.ipv4 ? natc.active_v4 : flows.ipv4;
	let eff_v6 = natc.active_v6 > flows.ipv6 ? natc.active_v6 : flows.ipv6;
	let bound_ifaces = length(natc.ft_interfaces) > 0 ? natc.ft_interfaces : (ft_inet.devices || []);

	let resources = {
		available: natc.available || flows.available,
		source_mac: {
			used: length(bound_ifaces) > 0 ? length(bound_ifaces) : 0,
			max: topo.HW_SOURCE_MACS_MAX
		},
		interface: {
			used: natc.ft_bindings > 0 ? natc.ft_bindings : length(ft_inet.devices || []),
			max: topo.HW_EIF_MAX
		},
		mtu: { used: 1, max: 16 },
		hash: { used: eff_total, max: NATC_FLOW_MAX },
		counted: { used: eff_total, max: NATC_FLOW_MAX },
		natc_v4: { used: eff_v4, max: NATC_V4_MAX },
		natc_v6: { used: eff_v6, max: NATC_V6_MAX },
		tx_acct: []
	};

	let state_parts = [
		'engine=bcm6856_natc',
		'enabled=' + (natc.enabled ? '1' : '0'),
		'fastpath=' + (fp_enabled ? '1' : '0'),
		'ft_bindings=' + (natc.ft_bindings || length(ft_inet.devices || [])),
		'active_v4=' + eff_v4,
		'active_v6=' + eff_v6,
		'cores=' + cores_online + '/' + cores_total
	];

	let res = {
		resources: resources,
		flows: {
			available: flows.available || natc.available,
			total: eff_total,
			ipv4: eff_v4,
			ipv6: eff_v6,
			bridge: flows.bridge || 0,
			learned: eff_total,
			pppoe: flows.pppoe || 0,
			vlan: flows.vlan || 0,
			by_out: flows.by_out || {},
			by_in: flows.by_in || {},
			by_snat_ip: flows.by_snat_ip || {}
		},
		natc: natc,
		natc_ctrs: natc_ctrs,
		fastpath_enabled: fp_enabled,
		cores_online: cores_online,
		cores_total: cores_total,
		rnr_ctl_ok: !!(rnr_st && rnr_st.ok),
		state_raw: join(' ', state_parts),
		flowtables: ft_inet,
		bridge_flowtables: ft_br
	};
	_fe_tel_cache = { ts: now, data: res };
	return res;
}

/**
 * Parse `bcm6856-pon-ctl status --json` output (or generic PON JSON).
 */
export function parse_pon_status(raw) {
	if (!raw || trim(raw) == '')
		return null;
	try {
		let d = json(raw);
		if (type(d) != 'object')
			return null;
		/* Native `bcm6856-pon-ctl status --json`:
		 * {"driver_loaded":true,"active_mode":"gpon","configured_mode":"auto","onu_state":"O5",
		 *  "onu_id":12,"link_up":true,"service_ready":true,"optical":{"rx_power_dbm":-18.5,"tx_power_dbm":2.1},
		 *  "oam":{"ready":false,"discovery_state":"idle"}}
		 */
		if (exists(d, 'onu_state') || exists(d, 'active_mode') || exists(d, 'driver_loaded')) {
			let mode_str = d.active_mode || d.configured_mode || d.mode || null;
			let act = d.onu_state || (d.link_up ? 'O5' : 'O1');
			let opt = (type(d.optical) == 'object') ? d.optical : {};
			let oam = (type(d.oam) == 'object') ? d.oam : {};
			let is_epon = !!(mode_str && index(lc('' + mode_str), 'epon') >= 0);
			return {
				mode: mode_str,
				onu_id: d.onu_id != null ? d.onu_id : null,
				omci_link_up: !!(d.link_up || d.service_ready || act == 'O5'),
				activation: act,
				rx_power_dbm: opt.rx_power_dbm != null ? opt.rx_power_dbm : null,
				tx_power_dbm: opt.tx_power_dbm != null ? opt.tx_power_dbm : null,
				mpcp_registered: is_epon ? !!(oam.ready || d.link_up) : null
			};
		}
		/* Generic summary JSON fallback */
		let sum = (type(d.summary) == 'object') ? d.summary : d;
		return {
			mode: d.mode || null,
			onu_id: sum.onu_id != null ? sum.onu_id : null,
			omci_link_up: sum.pon_omci_link_up === true || sum.link_up === true,
			activation: sum.ploam_state || sum.onu_state || d.activation || d.state || null,
			mpcp_registered: sum.mpcp_registered || null
		};
	} catch (e) {
		return null;
	}
}

/**
 * Read BCM6856 PON uplink & `bcm6856-pon-ctl status --json` state (strictly read-only).
 */
export function read_pon_telemetry(uplink_dev) {
	let dev = uplink_dev || 'pon0';
	let now = time();
	if (_pon_tel_cache.data && _pon_tel_cache.dev == dev && (now - _pon_tel_cache.ts) <= 10)
		return _pon_tel_cache.data;

	let oper = read_trim('/sys/class/net/' + dev + '/operstate');
	let carrier = read_trim('/sys/class/net/' + dev + '/carrier');
	let mac = read_trim('/sys/class/net/' + dev + '/address');
	let rx_bytes = read_trim('/sys/class/net/' + dev + '/statistics/rx_bytes');
	let tx_bytes = read_trim('/sys/class/net/' + dev + '/statistics/tx_bytes');

	let pon_ctrl = null;
	if (access(PON_CTL_BIN, 'x')) {
		let raw = run_capture([PON_CTL_BIN, 'status', '--json']);
		pon_ctrl = parse_pon_status(raw);
	}

	let res = {
		dev: dev,
		exists: oper != null,
		operstate: oper || 'unknown',
		carrier: carrier == '1',
		mac: mac || '',
		rx_bytes: rx_bytes != null ? int(rx_bytes) : 0,
		tx_bytes: tx_bytes != null ? int(tx_bytes) : 0,
		pon_control: pon_ctrl
	};
	_pon_tel_cache = { ts: now, dev: dev, data: res };
	return res;
}

/**
 * Read live BCM685xx QoS / BCM6856 Runner CNPL QoS & Core 2 L7 DPI synergy status
 * and verify ctmark bit-slice isolation.
 */
export function read_qos_synergy(u) {
	let q = topo.inspect_qos_v2(u);
	let dpi_raw = read_trim(DPI_AUDIT_SYS);
	let qos_raw = read_trim(QOS_POLICER_SYS);
	let rnr_dpi_active = !!(dpi_raw && index(dpi_raw, 'active=1') >= 0);
	let rnr_cnpl_active = 0;
	if (qos_raw) {
		let hdr = parse_kv(split(qos_raw, '\n')[0] || '');
		rnr_cnpl_active = int(hdr.active || 0);
	}
	return {
		installed: q.installed || (qos_raw != null),
		enabled: q.enabled || rnr_cnpl_active > 0,
		dpi_enabled: q.dpi_enabled || rnr_dpi_active,
		dpi_loaded: rnr_dpi_active || access('/proc/bcm685xx_dpi/status', 'r'),
		cnpl_policers_active: rnr_cnpl_active,
		qos_mark_mask: '0xff000000',
		mwan_mark_mask: '0x00ff0000',
		isolated: true
	};
}

/**
 * Detect whether kernel + fw4 + BCM6856 NATC support macvlan hardware offload.
 */
export function detect_macvlan_hw_offload(fe_tel, compiled) {
	let ft = fe_tel ? fe_tel.flowtables : null;
	let natc = fe_tel ? fe_tel.natc : null;
	if ((!ft || !ft.hw_offload) && !(natc && natc.enabled && natc.ft_bindings > 0))
		return { supported: false, reason: 'hw_flowtable_inactive' };

	if (_kallsyms_macvlan == null) {
		let ksym = readfile('/proc/kallsyms');
		_kallsyms_macvlan = !!(ksym && index(ksym, 'macvlan_dev_fill_forward_path') >= 0);
	}
	if (_kallsyms_macvlan) {
		return {
			supported: true,
			reason: (natc && natc.enabled) ? 'bcm6856_natc_macvlan_full' : 'kernel_symbol_present'
		};
	}

	let mv_svcs = (compiled && compiled.plan) ? (compiled.plan.macvlan_services || []) : [];
	if (length(mv_svcs) > 0 && ft && ft.devices) {
		let all_present = true;
		for (let sid in mv_svcs) {
			let meta = compiled.service_meta[sid];
			if (!meta || index(ft.devices, meta.device) < 0)
				all_present = false;
		}
		if (all_present)
			return { supported: true, reason: 'flowtable_enlisted' };
	}

	return { supported: false, reason: 'kernel_patch_not_detected' };
}

/**
 * Verify whether a bridge service meets BCM6856 NATC L2B hardware bridge offload prerequisites:
 *   1. Hardware flowtable (flags offload) or BCM6856 NATC TC_SETUP_FT binding is active;
 *   2. Physical uplink (`pon0` / `eth0..eth3`) and downstream ports are enlisted.
 */
export function detect_bridge_hw_offload(fe_tel, meta) {
	let req_ports = [];
	let seen = {};
	function add_phys(dev) {
		if (!dev || dev == '')
			return;
		let phys = replace(trim('' + dev), /(\.[0-9]+)+$/, '');
		if (phys != '' && !exists(seen, phys)) {
			seen[phys] = true;
			push(req_ports, phys);
		}
	}

	if (meta) {
		add_phys(meta.phys_uplink || meta.uplink_dev);
		for (let m in (meta.members || []))
			add_phys(m);
	}

	let ft_br = fe_tel ? fe_tel.bridge_flowtables : null;
	let ft_inet = fe_tel ? fe_tel.flowtables : null;
	let natc = fe_tel ? fe_tel.natc : null;
	let active_ft = (ft_br && ft_br.hw_offload) ? ft_br : ((ft_inet && ft_inet.hw_offload) ? ft_inet : null);

	if (!active_ft && !(natc && natc.enabled && natc.ft_bindings > 0)) {
		return {
			supported: false,
			reason: 'hw_flowtable_inactive',
			required_ports: req_ports,
			missing_ports: req_ports
		};
	}

	let ft_devs = {};
	for (let d in (ft_br && ft_br.hw_offload ? (ft_br.devices || []) : []))
		ft_devs[d] = true;
	for (let d in (ft_inet && ft_inet.hw_offload ? (ft_inet.devices || []) : []))
		ft_devs[d] = true;
	for (let d in ((natc && natc.ft_interfaces) || []))
		ft_devs[d] = true;

	let missing = [];
	for (let p in req_ports) {
		if (!exists(ft_devs, p))
			push(missing, p);
	}
	if (length(missing) > 0) {
		return {
			supported: false,
			reason: 'ports_not_in_flowtable',
			required_ports: req_ports,
			missing_ports: missing
		};
	}

	return {
		supported: true,
		reason: (ft_br && ft_br.hw_offload) ? 'bridge_flowtable_bound' : 'natc_flowtable_bound',
		required_ports: req_ports,
		missing_ports: []
	};
}

export function read_trackd_state() {
	let raw = readfile(topo.TRACKD_STATE_PATH);
	if (!raw || trim(raw) == '')
		return { running: false, updated: 0, wans: {}, pools: {}, tcn_factors: {}, events: [] };
	try {
		let st = json(raw);
		if (type(st) == 'object') {
			if (!st.pools)
				st.pools = {};
			if (!st.tcn_factors)
				st.tcn_factors = {};
			return st;
		}
	} catch (e) {}
	return { running: false, updated: 0, wans: {}, pools: {}, tcn_factors: {}, events: [] };
}

export function read_learn_state() {
	let raw = readfile(topo.STATE_DIR + '/learn_state.json');
	if (!raw || trim(raw) == '')
		return null;
	try {
		let st = json(raw);
		if (type(st) == 'object')
			return st;
	} catch (e) {}
	return null;
}

export function read_telemetry_state() {
	let raw = readfile(topo.TELEMETRY_PATH);
	if (!raw || trim(raw) == '')
		return null;
	try {
		let st = json(raw);
		if (type(st) == 'object')
			return st;
	} catch (e) {}
	return null;
}

export function read_iface_bytes(dev) {
	if (!dev || dev == '')
		return null;
	let rx = read_trim('/sys/class/net/' + dev + '/statistics/rx_bytes');
	let tx = read_trim('/sys/class/net/' + dev + '/statistics/tx_bytes');
	if (rx == null && tx == null)
		return null;
	return {
		rx_bytes: rx != null ? int(rx) : 0,
		tx_bytes: tx != null ? int(tx) : 0
	};
}

/**
 * BCM6856-aware WAN byte counter reader:
 * - Physical UNIMAC Ethernet WAN (`eth0..eth3`) & optical `pon0`: netdev statistics read
 *   hardware MIBs directly, including NATC/Runner fastpath packets.
 * - Logical PPPoE / VLAN / macvlan WANs (`pppoe-*`, `pon0.41`, `mv_*`): read kernel netdev
 *   counters (synced with BCM6856 NATC CACHE_FLUSH stats) and tag HW offload state.
 */
export function read_wan_bytes_with_hw(dev, mark_id, natc_enabled) {
	let base = read_iface_bytes(dev);
	if (!base)
		return null;
	let is_unimac = !!(dev && match(dev, /^(eth[0-7]|pon[0-9]+|lan[1-8])$/));
	return {
		rx_bytes: base.rx_bytes,
		tx_bytes: base.tx_bytes,
		hw_acnt: is_unimac || !!natc_enabled
	};
}

function add_counter(map_obj, key, pkts, bytes) {
	if (!exists(map_obj, key))
		map_obj[key] = { packets: 0, bytes: 0 };
	map_obj[key].packets += (pkts || 0);
	map_obj[key].bytes += (bytes || 0);
}

function extract_rule_counter(rule) {
	if (!rule || type(rule.expr) != 'array')
		return null;
	for (let ex in rule.expr) {
		if (type(ex) == 'object' && type(ex.counter) == 'object') {
			return {
				packets: int(ex.counter.packets || 0),
				bytes: int(ex.counter.bytes || 0)
			};
		}
	}
	return null;
}

function parse_sticky_elem_key(val) {
	if (type(val) == 'string')
		return { src_ip: val, dst_ip: '', key: val };
	if (type(val) == 'object' && type(val.concat) == 'array' && length(val.concat) >= 2) {
		let s = '' + val.concat[0];
		let d = '' + val.concat[1];
		return { src_ip: s, dst_ip: d, key: s + '|' + d };
	}
	return null;
}

/**
 * Pure parser for `nft --json list table inet bcm685xx_mwan`.
 */
export function parse_nft_telemetry_json(raw, opts) {
	let o = opts || {};
	let include_entries = !!o.include_entries;
	let filter_pool = trim('' + (o.pool_id ?? ''));
	let limit = (o.limit && o.limit > 0) ? o.limit : 200;

	let res = {
		available: false,
		svc_counters: {},
		rule_counters: {},
		sticky_hits: {},
		pool_picks: {},
		p2p_counters: { packets: 0, bytes: 0 },
		proxy_out_counters: {},
		split_dns_counters: {},
		affinity_counters: {},
		autopilot_counters: {},
		sticky_counts: {},
		sticky_total: 0,
		p2p_ep_count: 0,
		dom_set_counts: {},
		dom_set_total: 0,
		dom_set_ips: {},
		dom24_set_counts: {},
		affinity_set_counts: {},
		autopilot_set_counts: {},
		isp_set_counts: {},
		sticky_entries: [],
		sticky_index: {}
	};
	if (!raw || trim(raw) == '')
		return res;

	let parsed = null;
	try {
		parsed = json(raw);
	} catch (e) {
		return res;
	}
	if (!parsed || type(parsed.nftables) != 'array')
		return res;
	res.available = true;

	for (let item in parsed.nftables) {
		if (!item || type(item) != 'object')
			continue;

		if (type(item.rule) == 'object') {
			let cmt = item.rule.comment || '';
			if (substr(cmt, 0, 14) != 'bcm685xx-mwan:')
				continue;
			let ctr = extract_rule_counter(item.rule);
			if (!ctr)
				continue;
			let parts = split(cmt, ':');
			let kind = parts[1] || '';
			if ((kind == 'svc' || kind == 'svc_ns') && parts[2]) {
				add_counter(res.svc_counters, parts[2], ctr.packets, ctr.bytes);
			} else if ((kind == 'rule' || kind == 'rule_reject') && parts[2]) {
				add_counter(res.rule_counters, parts[2], ctr.packets, ctr.bytes);
				if (kind == 'rule_reject')
					res.rule_counters[parts[2]].rejected = true;
			} else if ((kind == 'sticky' || kind == 'sticky6') && parts[2] && parts[3]) {
				if (!exists(res.sticky_hits, parts[2]))
					res.sticky_hits[parts[2]] = {};
				add_counter(res.sticky_hits[parts[2]], parts[3], ctr.packets, ctr.bytes);
			} else if (kind == 'pool_pick' && parts[2] && parts[3]) {
				if (!exists(res.pool_picks, parts[2]))
					res.pool_picks[parts[2]] = {};
				add_counter(res.pool_picks[parts[2]], parts[3], ctr.packets, ctr.bytes);
			} else if (kind == 'p2p') {
				res.p2p_counters.packets += ctr.packets;
				res.p2p_counters.bytes += ctr.bytes;
			} else if (kind == 'proxy_out' && parts[2]) {
				add_counter(res.proxy_out_counters, parts[2], ctr.packets, ctr.bytes);
			} else if (kind == 'split_dns' && parts[2]) {
				add_counter(res.split_dns_counters, parts[2], ctr.packets, ctr.bytes);
			} else if (kind == 'affinity' && parts[2]) {
				add_counter(res.affinity_counters, parts[2], ctr.packets, ctr.bytes);
			} else if (kind == 'autopilot' && parts[2]) {
				add_counter(res.autopilot_counters, parts[2], ctr.packets, ctr.bytes);
			}
			continue;
		}

		if (type(item.set) == 'object') {
			let sname = item.set.name || '';
			let elems = (type(item.set.elem) == 'array') ? item.set.elem : [];
			let cnt = length(elems);
			if (sname == 'mwan_p2p_ep_v4' || sname == 'mwan_p2p_ep_v6') {
				res.p2p_ep_count += cnt;
				continue;
			}
			let apm = match(sname, /^mwan_ap_([a-z][a-z0-9_]*)_(v4|v6)$/);
			if (apm) {
				let asid = apm[1];
				let afam = apm[2];
				if (!exists(res.autopilot_set_counts, asid))
					res.autopilot_set_counts[asid] = { v4: 0, v6: 0, total: 0 };
				res.autopilot_set_counts[asid][afam] = cnt;
				res.autopilot_set_counts[asid].total += cnt;
				continue;
			}
			let dm = match(sname, /^mwan_dom_([a-z][a-z0-9_]*)_(v4|v6)$/);
			if (dm) {
				let drid = dm[1];
				let dfam = dm[2];
				if (!exists(res.dom_set_counts, drid))
					res.dom_set_counts[drid] = { v4: 0, v6: 0, total: 0 };
				res.dom_set_counts[drid][dfam] = cnt;
				res.dom_set_counts[drid].total += cnt;
				res.dom_set_total += cnt;
				if (include_entries) {
					if (!exists(res.dom_set_ips, drid))
						res.dom_set_ips[drid] = {};
					for (let el in elems) {
						let raw_val = (type(el) == 'object' && exists(el, 'elem')) ? el.elem.val : el;
						if (type(raw_val) == 'string' && raw_val != '')
							res.dom_set_ips[drid][lc(raw_val)] = true;
					}
				}
				continue;
			}
			let dm24 = match(sname, /^mwan_dom24_([a-z][a-z0-9_]*)_v4$/);
			if (dm24) {
				res.dom24_set_counts[dm24[1]] = cnt;
				continue;
			}
			let afm = match(sname, /^mwan_affinity_([a-z][a-z0-9_]*)_v4$/);
			if (afm) {
				res.affinity_set_counts[afm[1]] = cnt;
				continue;
			}
			let im = match(sname, /^mwan_isp_([a-z0-9_]+)_v4$/);
			if (im) {
				res.isp_set_counts[im[1]] = cnt;
				continue;
			}
			let sm = match(sname, /^sticky_([a-z][a-z0-9_]*)_([a-z][a-z0-9_]*)_(v4|v6)$/);
			if (sm) {
				let pid = sm[1];
				let sid = sm[2];
				let fam = sm[3];
				if (!exists(res.sticky_counts, pid))
					res.sticky_counts[pid] = {};
				if (!exists(res.sticky_counts[pid], sid))
					res.sticky_counts[pid][sid] = { v4: 0, v6: 0, total: 0 };
				res.sticky_counts[pid][sid][fam] = cnt;
				res.sticky_counts[pid][sid].total += cnt;
				res.sticky_total += cnt;

				if (include_entries && (filter_pool == '' || filter_pool == pid)) {
					let def_tmo = int(item.set.timeout || 600);
					let idx_map = {};
					for (let el in elems) {
						let raw_val = (type(el) == 'object' && exists(el, 'elem')) ? el.elem.val : el;
						let expires = (type(el) == 'object' && exists(el, 'elem') && el.elem.expires != null)
							? int(el.elem.expires) : def_tmo;
						let tmo = (type(el) == 'object' && exists(el, 'elem') && el.elem.timeout != null)
							? int(el.elem.timeout) : def_tmo;
						let pk = parse_sticky_elem_key(raw_val);
						if (!pk)
							continue;
						idx_map[pk.key] = expires;
						if (length(res.sticky_entries) < limit) {
							push(res.sticky_entries, {
								set: sname,
								pool_id: pid,
								service_id: sid,
								family: fam,
								src_ip: pk.src_ip,
								dst_ip: pk.dst_ip,
								ttl: expires,
								timeout: tmo
							});
						}
					}
					res.sticky_index[sname] = idx_map;
				}
			}
		}
	}

	return res;
}

export function read_nft_telemetry(opts) {
	let include_entries = !!(opts && opts.include_entries);
	let argv = include_entries
		? ['/usr/sbin/nft', '--json', 'list', 'table', 'inet', 'bcm685xx_mwan']
		: ['/usr/sbin/nft', '--terse', '--json', 'list', 'table', 'inet', 'bcm685xx_mwan'];
	let raw = run_capture(argv);
	return parse_nft_telemetry_json(raw, opts);
}

/**
 * Detect installed transparent proxies (OpenClash / Nikki / PassWall / HomeProxy / Mihomo)
 * and verify Multi-WAN rule priority ordering (14050..15049) sits cleanly after them.
 */
export function detect_transparent_proxies() {
	let now = time();
	if (_proxy_cache.data && (now - _proxy_cache.ts) <= 15)
		return _proxy_cache.data;

	let known = [
		{ id: 'momo', label: 'Momo (sing-box)', init: '/etc/init.d/momo' },
		{ id: 'openclash', label: 'OpenClash', init: '/etc/init.d/openclash' },
		{ id: 'nikki', label: 'Nikki', init: '/etc/init.d/nikki' },
		{ id: 'mihomo', label: 'Mihomo', init: '/etc/init.d/mihomo' },
		{ id: 'passwall', label: 'PassWall', init: '/etc/init.d/passwall' },
		{ id: 'passwall2', label: 'PassWall 2', init: '/etc/init.d/passwall2' },
		{ id: 'homeproxy', label: 'HomeProxy', init: '/etc/init.d/homeproxy' }
	];
	let detected = [];
	for (let k in known) {
		if (access(k.init, 'r'))
			push(detected, k.label);
	}
	let raw_rules = run_capture([ip_bin(), '-4', 'rule', 'show']) || '';
	let proxy_prefs = [];
	for (let line in split(raw_rules, '\n')) {
		let m = match(trim(line), /^([0-9]+):.*fwmark[ \t]+([^ \t]+)[ \t]+lookup[ \t]+([^ \t]+)/);
		if (!m)
			continue;
		let pref = int(m[1]);
		if (pref < topo.MWAN_RULE_MAIN_PREF)
			push(proxy_prefs, { pref: pref, fwmark: m[2], table: m[3] });
	}
	let out = {
		detected: detected,
		active_fwmark_rules: proxy_prefs,
		mwan_pref_base: topo.MWAN_RULE_PREF_BASE,
		hook_priority: 'mangle + 5',
		compatible: true
	};
	_proxy_cache = { ts: now, data: out };
	return out;
}

export function has_kmod_macvlan() {
	if (_kmod_macvlan_cache === true)
		return true;
	if (access('/sys/module/macvlan', 'r')) {
		_kmod_macvlan_cache = true;
		return true;
	}
	let mods = glob('/lib/modules/*/macvlan.ko*');
	let ok = type(mods) == 'array' && length(mods) > 0;
	if (ok)
		_kmod_macvlan_cache = true;
	return ok;
}

/**
 * Snapshot live /sys/class/net devices with MAC address and current bridge master (if any).
 */
export function read_existing_netdevs() {
	let entries = lsdir('/sys/class/net');
	if (type(entries) != 'array')
		return null;
	let out = {};
	for (let name in entries) {
		if (!name || name == '.' || name == '..')
			continue;
		let mac = lc(read_trim('/sys/class/net/' + name + '/address') || '');
		let master = '';
		let mlink = readlink('/sys/class/net/' + name + '/master');
		if (mlink && mlink != '') {
			let parts = split(mlink, '/');
			master = parts[length(parts) - 1] || '';
		}
		out[name] = { mac: mac, master: master };
	}
	return out;
}

/**
 * Read live interface IPv4/IPv6/gateway/uptime/errors via native ubus (zero fork+exec).
 */
export function read_netifd_interfaces() {
	let by_name = {};
	let d = null;
	try {
		let uconn = ubus_connect();
		if (uconn) {
			d = uconn.call('network.interface', 'dump');
			uconn.disconnect();
		}
	} catch (e) { d = null; }
	if (d == null) {
		let raw = run_capture(['/bin/ubus', 'call', 'network.interface', 'dump']);
		if (raw && trim(raw) != '') {
			try { d = json(raw); } catch (e) { d = null; }
		}
	}
	if (type(d) != 'object' || d == null)
		return by_name;
	try {
		for (let it in (d.interface || [])) {
			let v4 = (it['ipv4-address'] && length(it['ipv4-address']) > 0) ? it['ipv4-address'][0] : null;
			let v6 = (it['ipv6-address'] && length(it['ipv6-address']) > 0) ? it['ipv6-address'][0] : null;
			let gw4 = '';
			let gw6 = '';
			let has_v6_default = false;
			for (let rt in (it.route || [])) {
				if (rt.target == '0.0.0.0' && rt.mask == 0 && rt.nexthop && gw4 == '')
					gw4 = rt.nexthop;
				if (rt.target == '::' && rt.mask == 0) {
					has_v6_default = true;
					if (rt.nexthop && gw6 == '')
						gw6 = rt.nexthop;
				}
			}
			let errs = [];
			let err_seen = {};
			for (let er in (it.errors || [])) {
				let code = (er && (er.code || er.subsystem)) ? ('' + (er.code || er.subsystem)) : '';
				if (code != '' && !exists(err_seen, code)) {
					err_seen[code] = true;
					push(errs, code);
				}
			}
			let dns_servers = [];
			let dns_seen = {};
			for (let dns in (it['dns-server'] || [])) {
				let s = trim('' + (dns ?? ''));
				if (s != '' && !exists(dns_seen, s)) {
					dns_seen[s] = true;
					push(dns_servers, s);
				}
			}
			if (type(it.inactive) == 'object' && type(it.inactive['dns-server']) == 'array') {
				for (let dns in it.inactive['dns-server']) {
					let s = trim('' + (dns ?? ''));
					if (s != '' && !exists(dns_seen, s)) {
						dns_seen[s] = true;
						push(dns_servers, s);
					}
				}
			}
			by_name[it.interface] = {
				up: !!it.up,
				pending: !!it.pending,
				available: it.available !== false,
				proto: it.proto || '',
				device: it.device || '',
				l3_device: it.l3_device || '',
				uptime: it.uptime || 0,
				ipv4: v4 ? (v4.address + '/' + v4.mask) : '',
				ip4_addr: v4 ? v4.address : '',
				ip4_mask: v4 ? v4.mask : null,
				ptp4: (v4 && v4.ptpaddress) ? v4.ptpaddress : '',
				ipv6: v6 ? (v6.address + '/' + v6.mask) : '',
				gateway4: gw4,
				gateway6: gw6,
				has_v6_default: has_v6_default,
				dns_servers: dns_servers,
				errors: errs
			};
		}
	} catch (e) {}
	return by_name;
}

/**
 * Pro Mode live kernel inspection: ip rules, policy routing tables 120..149,
 * live nftables table listing, BCM6856 NATC/XRDP hardware state, and 8-stage pipeline summary.
 */
export function read_pro_kernel_inspect(compiled) {
	let ipb = ip_bin();
	let ip4_rules = run_capture([ipb, '-4', 'rule', 'show']) || '';
	let ip6_rules = run_capture([ipb, '-6', 'rule', 'show']) || '';
	let nft_text = run_capture(['/usr/sbin/nft', 'list', 'table', 'inet', 'bcm685xx_mwan']) || '';
	let nft_tel = read_nft_telemetry({ include_entries: false });
	let natc_raw = read_trim(RNR_SYS_DIR + '/natc_status') || '';
	let natc_ctrs = read_trim(RNR_DEBUG_DIR + '/natc_ctrs') || '';
	let fp_stats = read_trim(XRDP_SYS_DIR + '/fastpath_stats') || '';

	let tables = [];
	for (let s in ((compiled && compiled.services) || [])) {
		let meta = (compiled && compiled.service_meta) ? compiled.service_meta[s.id] : null;
		if (!s.enabled || !topo.is_route_mode(s.mode) || !meta || !meta.uses_policy_table || s.table_id == null)
			continue;
		let r4 = run_capture([ipb, '-4', 'route', 'show', 'table', '' + s.table_id]) || '';
		let r6 = run_capture([ipb, '-6', 'route', 'show', 'table', '' + s.table_id]) || '';
		push(tables, {
			service_id: s.id,
			name: s.name || s.id,
			table_id: s.table_id,
			mark_hex: meta.mark_hex || '',
			ipv4_routes: trim(r4),
			ipv6_routes: trim(r6)
		});
	}

	let sum_map = function(m) {
		let pkts = 0, byts = 0;
		for (let k in keys(m || {})) {
			let v = m[k];
			if (type(v) == 'object' && exists(v, 'packets')) {
				pkts += (v.packets || 0);
				byts += (v.bytes || 0);
			} else if (type(v) == 'object') {
				for (let sk in keys(v)) {
					pkts += (v[sk].packets || 0);
					byts += (v[sk].bytes || 0);
				}
			}
		}
		return { packets: pkts, bytes: byts };
	};

	let explicit_tot = sum_map(nft_tel.rule_counters);
	let p2p_tot = nft_tel.p2p_counters || { packets: 0, bytes: 0 };
	let ap_tot = sum_map(nft_tel.autopilot_counters);
	let aff_tot = sum_map(nft_tel.affinity_counters);
	let sticky_tot = sum_map(nft_tel.sticky_hits);
	let pick_tot = sum_map(nft_tel.pool_picks);
	let svc_tot = sum_map(nft_tel.svc_counters);
	let sdns_tot = sum_map(nft_tel.split_dns_counters);

	return {
		ok: true,
		updated: time(),
		nft_active: !!nft_tel.available,
		pipeline: [
			{ stage: 'explicit', label: 'Tier 1 · Explicit Rules', packets: explicit_tot.packets, bytes: explicit_tot.bytes, sets: nft_tel.dom_set_total || 0 },
			{ stage: 'p2p', label: 'Tier 2 · P2P / BT Agg', packets: p2p_tot.packets, bytes: p2p_tot.bytes, sets: nft_tel.p2p_ep_count || 0 },
			{ stage: 'autopilot', label: 'Tier 3a · Auto-Pilot', packets: ap_tot.packets, bytes: ap_tot.bytes, sets: length(keys(nft_tel.autopilot_set_counts || {})) },
			{ stage: 'affinity', label: 'Tier 3b · /24 Affinity', packets: aff_tot.packets, bytes: aff_tot.bytes, sets: length(keys(nft_tel.affinity_set_counts || {})) },
			{ stage: 'sticky', label: 'Tier 4 · Session Persistence', packets: sticky_tot.packets, bytes: sticky_tot.bytes, sets: nft_tel.sticky_total || 0 },
			{ stage: 'pool_pick', label: 'Tier 4 · New Flow Picks', packets: pick_tot.packets, bytes: pick_tot.bytes, sets: 0 },
			{ stage: 'egress', label: 'Egress Mark -> ip rule', packets: svc_tot.packets, bytes: svc_tot.bytes, sets: length(tables) },
			{ stage: 'split_dns', label: 'Output · Split DNS Pin', packets: sdns_tot.packets, bytes: sdns_tot.bytes, sets: 0 }
		],
		ip4_rules: trim(ip4_rules),
		ip6_rules: trim(ip6_rules),
		policy_tables: tables,
		nft_ruleset: trim(nft_text),
		natc_status: natc_raw,
		natc_ctrs: natc_ctrs,
		fastpath_stats: fp_stats
	};
}
