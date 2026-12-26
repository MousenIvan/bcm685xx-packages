// SPDX-License-Identifier: GPL-2.0-or-later
'use strict';

import { open } from 'fs';
import * as qos from 'bcm685xx.qos';

const ZERO_MAC = '00:00:00:00:00:00';

function parse_kv_line(line) {
	let out = {};
	for (let tok in split(trim(line), /\s+/)) {
		let eq = index(tok, '=');
		if (eq <= 0)
			continue;
		out[substr(tok, 0, eq)] = substr(tok, eq + 1);
	}
	return out;
}

function is_wifi_dev(name) {
	if (!name)
		return false;
	return match(name, /^(wlan|phy|ath|ra|rai|rax|apcli|wds|wifi)/) != null;
}

function is_local_or_loopback_ip(ip, router_ips) {
	if (!ip)
		return true;
	if (ip == '127.0.0.1' || ip == '::1' || substr(ip, 0, 4) == '127.')
		return true;
	if (router_ips && router_ips[ip])
		return true;
	return false;
}

function fmt_mbps(kbps) {
	if (kbps == null || kbps <= 0)
		return '0.00';
	return sprintf('%.2f', kbps / 1000.0);
}

function fmt_bytes(b) {
	if (b == null || b <= 0)
		return '0 B';
	if (b >= 1073741824)
		return sprintf('%.2f GiB', b / 1073741824.0);
	if (b >= 1048576)
		return sprintf('%.2f MiB', b / 1048576.0);
	if (b >= 1024)
		return sprintf('%.1f KiB', b / 1024.0);
	return `${b} B`;
}

function pad_r(s, w) {
	let str = '' + (s ?? '');
	while (length(str) < w)
		str += ' ';
	return str;
}

function pad_l(s, w) {
	let str = '' + (s ?? '');
	while (length(str) < w)
		str = ' ' + str;
	return str;
}

/**
 * Parse /sys/kernel/debug/<dev>.ethernet/state.
 */
export function parse_fe_state(text) {
	if (text == null || trim(text) == '')
		return {
			available: false, enabled: false, prepared: false,
			pon_attached: false, bindings: 0, error: 0,
			flows: 0, hash_entries: 0, counter_slots: 0,
			counted_flows: 0, activity_flows: 0,
			installs: 0, deletes: 0, rejected: 0, bridge_flows: 0
		};

	let kv = {};
	for (let line in split(text, '\n')) {
		let m = parse_kv_line(line);
		for (let k, v in m)
			kv[k] = v;
	}

	return {
		available: kv.available == '1',
		enabled: kv.enabled == '1',
		prepared: kv.prepared == '1',
		pon_attached: kv.pon_attached == '1',
		bindings: +(kv.bindings || 0),
		error: +(kv.error || 0),
		flows: +(kv.flows || 0),
		hash_entries: +(kv.hash_entries || 0),
		counter_slots: +(kv.counter_slots || 0),
		counted_flows: +(kv.counted_flows || 0),
		activity_flows: +(kv.activity_flows || 0),
		installs: +(kv.installs || 0),
		deletes: +(kv.deletes || 0),
		rejected: +(kv.rejected || 0),
		bridge_flows: +(kv.bridge_flows || 0)
	};
};

/**
 * Parse /sys/kernel/debug/<dev>.ethernet/flows.
 * Compatible with both legacy kernels (no hsrc/dst) and kernels exposing hsrc=%pM dst=%pM.
 */
export function parse_fe_flows(text) {
	let out = {
		available: text != null,
		total: 0,
		active: 0,
		deleting: 0,
		deepq_count: 0,
		pol1_bound: 0,
		pol1_host_bound: 0,
		pol2_bound: 0,
		has_mac_fields: false,
		deepq_violations: [],
		by_pair: {},
		by_pol1: {},
		by_pol2: {},
		flows: []
	};

	if (text == null || trim(text) == '')
		return out;

	for (let line in split(text, '\n')) {
		let s = trim(line);
		if (s == '')
			continue;
		let toks = split(s, /\s+/);
		if (length(toks) < 6)
			continue;
		let kind = toks[0];
		if (kind != 'ipv4' && kind != 'ipv6' && kind != 'bridge')
			continue;

		let kv = {};
		for (let i = 1; i < length(toks); i++) {
			let eq = index(toks[i], '=');
			if (eq > 0)
				kv[substr(toks[i], 0, eq)] = substr(toks[i], eq + 1);
		}

		let rec = {
			kind,
			cookie: kv.cookie || '',
			in_dev: kv['in'] || '',
			out_dev: kv.out || '',
			hash: +(kv.hash || 0),
			counter: +(kv.counter || 0),
			cos: +(kv.cos || 0),
			cos_set: kv.cos_set == '1',
			proto: +(kv.proto || 0),
			packets: +(kv.packets || 0),
			bytes: +(kv.bytes || 0),
			learned: kv.learned == '1',
			deleting: kv.deleting == '1',
			pol: exists(kv, 'pol') ? +kv.pol : -1,
			pol_host: kv.host == '1',
			pol2: exists(kv, 'pol2') ? +kv.pol2 : -1,
			deepq: kv.deepq == '1',
			mce: exists(kv, 'mce') ? +kv.mce : -1,
			l3mc: kv.l3mc == '1',
			dual: exists(kv, 'dual') ? +kv.dual : -1,
			hsrc: exists(kv, 'hsrc') ? lc(kv.hsrc) : null,
			dst: exists(kv, 'dst') ? lc(kv.dst) : null
		};

		if (rec.hsrc != null || rec.dst != null)
			out.has_mac_fields = true;

		out.total++;
		if (rec.deleting) {
			out.deleting++;
			push(out.flows, rec);
			continue;
		}
		out.active++;

		let pair = `${rec.in_dev}->${rec.out_dev}`;
		out.by_pair[pair] = (out.by_pair[pair] || 0) + 1;

		if (rec.deepq)
			out.deepq_count++;
		if (rec.pol >= 0) {
			out.pol1_bound++;
			if (rec.pol_host)
				out.pol1_host_bound++;
			let pk = '' + rec.pol;
			out.by_pol1[pk] = (out.by_pol1[pk] || 0) + 1;
		}
		if (rec.pol2 > 0) {
			out.pol2_bound++;
			let p2k = '' + rec.pol2;
			out.by_pol2[p2k] = (out.by_pol2[p2k] || 0) + 1;
		}

		/*
		 * Critical Broadcom BCM685xx invariant: policing only executes on flows sent through the metered path.
		 */
		if ((rec.pol >= 0 || rec.pol2 > 0) && !rec.deepq)
			push(out.deepq_violations, rec);

		push(out.flows, rec);
	}

	return out;
};

/**
 * Parse /sys/kernel/debug/bcm685xx_te/shaper.
 */
export function parse_shaper(text) {
	let out = {
		available: text != null && trim(text) != '',
		l2te_shaper_en: false,
		l3te_shaper_en: false,
		lan_dq_bufs: 0,
		ports: [],
		by_dev: {}
	};
	if (!out.available)
		return out;

	for (let line in split(text, '\n')) {
		let s = trim(line);
		if (s == '')
			continue;
		let gm = match(s, /^l2te_glb=0x[0-9a-fA-F]+\s+\(shaper_en=([01])\)\s+l3te_glb=0x[0-9a-fA-F]+\s+\(shaper_en=([01])\)/);
		if (gm != null) {
			out.l2te_shaper_en = gm[1] == '1';
			out.l3te_shaper_en = gm[2] == '1';
			continue;
		}
		let bm = match(s, /(^|[ \t])lan_dq_bufs=([0-9]+)/);
		if (bm != null)
			out.lan_dq_bufs = +bm[2];

		let pm = match(s, /^port\[([0-9]+)\]\s+dev=(\S+)\s+tbf=(\S+)\s+ets=(\S+)/);
		if (pm != null) {
			let l2m = match(s, /l2te\(st=([0-9]+)\s+rate=([0-9]+)kbps\s+bs=([0-9]+)\)/);
			let l3m = match(s, /l3te_dq\[([0-9]+)\]\(st=([0-9]+)\s+rate=([0-9]+)kbps\s+bs=([0-9]+)\)/);
			let rec = {
				port: +pm[1],
				dev: pm[2],
				tbf: pm[3],
				ets: pm[4],
				l2te_st: l2m ? +l2m[1] : 0,
				l2te_kbps: l2m ? +l2m[2] : 0,
				l2te_bs: l2m ? +l2m[3] : 0,
				l3te_dq_idx: l3m ? +l3m[1] : -1,
				l3te_dq_st: l3m ? +l3m[2] : 0,
				l3te_dq_kbps: l3m ? +l3m[3] : 0,
				l3te_dq_bs: l3m ? +l3m[4] : 0
			};
			push(out.ports, rec);
			out.by_dev[rec.dev] = rec;
		}
	}

	return out;
};

/**
 * Parse `ip neigh show` output into bidirectional IP <-> MAC lookup tables.
 */
export function parse_ip_neigh(text) {
	let ip_to_mac = {};
	let mac_to_ips = {};
	let entries = [];
	if (text == null || trim(text) == '')
		return { ip_to_mac, mac_to_ips, entries };

	for (let line in split(text, '\n')) {
		let s = trim(line);
		if (s == '')
			continue;
		let m = match(s, /^(\S+)\s+dev\s+(\S+)\s+lladdr\s+([0-9a-fA-F:]{17})\s+(\S+)/);
		if (m == null)
			continue;
		let ip = lc(m[1]);
		let dev = m[2];
		let mac = qos.normalize_mac(m[3]);
		let state = uc(m[4]);
		if (mac == null || state == 'FAILED' || state == 'INCOMPLETE')
			continue;
		ip_to_mac[ip] = mac;
		if (!mac_to_ips[mac])
			mac_to_ips[mac] = [];
		if (index(mac_to_ips[mac], ip) < 0)
			push(mac_to_ips[mac], ip);
		push(entries, { ip, dev, mac, state });
	}

	return { ip_to_mac, mac_to_ips, entries };
};

/**
 * Parse `nft list chain inet fw4 forward` to verify hardware flowtable offload hook
 * and detect common proxy/redirect hints.
 */
export function parse_nft_forward(text) {
	let out = {
		available: text != null && trim(text) != '',
		has_flow_offload: false,
		has_dpi_gate: false,
		flowtable_rules: [],
		ft_devices: [],
		proxy_hints: []
	};
	if (!out.available)
		return out;

	let fm = match(text, /flowtable\s+ft\s*\{[^}]*\bdevices\s*=\s*\{([^}]*)\}/);
	if (fm != null) {
		let dev_seen = {};
		for (let raw in split(fm[1], ',')) {
			let d = trim(replace(raw, /["']/g, ''));
			if (d != '' && !dev_seen[d]) {
				dev_seen[d] = true;
				push(out.ft_devices, d);
			}
		}
	}

	let hint_seen = {};
	for (let line in split(text, '\n')) {
		let s = trim(line);
		if (s == '')
			continue;
		if (match(s, /(^|[ \t])flow[ \t]+add[ \t]+@/) != null) {
			out.has_flow_offload = true;
			push(out.flowtable_rules, s);
			if (index(s, 'bcm685xx-qos:dpi-gate') >= 0)
				out.has_dpi_gate = true;
		}
		let hm = match(lc(s), /(clash|passwall|homeproxy|shadowsocks|tproxy|198\.18\.0\.0\/16)/);
		if (hm != null && !hint_seen[hm[1]]) {
			hint_seen[hm[1]] = true;
			push(out.proxy_hints, hm[1]);
		}
	}

	return out;
};

function init_conntrack_offload_acc(available) {
	return {
		available: !!available,
		total: 0,
		offloaded: 0,
		sw_only: 0,
		offloaded_bytes: 0,
		sw_only_bytes: 0,
		fakeip_sw: 0,
		by_ip: {},
		by_mac: {}
	};
}

function bump_conntrack_offload_bucket(map_obj, key, offloaded, bytes_total, flow_info) {
	if (!map_obj[key]) {
		map_obj[key] = {
			total: 0,
			offloaded: 0,
			sw_only: 0,
			offloaded_bytes: 0,
			sw_only_bytes: 0,
			fakeip_sw: 0,
			sample_sw: []
		};
	}
	let b = map_obj[key];
	b.total++;
	if (offloaded) {
		b.offloaded++;
		b.offloaded_bytes += bytes_total;
	} else {
		b.sw_only++;
		b.sw_only_bytes += bytes_total;
		if (flow_info.is_fakeip)
			b.fakeip_sw++;
		if (length(b.sample_sw) < 32) {
			push(b.sample_sw, flow_info);
		} else {
			sort(b.sample_sw, (x, y) => y.bytes - x.bytes);
			if (flow_info.bytes > b.sample_sw[4].bytes)
				b.sample_sw = [...slice(b.sample_sw, 0, 5), flow_info];
			else
				b.sample_sw = slice(b.sample_sw, 0, 5);
		}
	}
}

function acc_conntrack_offload_line(out, line, ip_to_mac, router_ips) {
	let s = trim(line);
	if (s == '')
		return;
	let parts = split(s, /\s+/);
	if (length(parts) < 10)
		return;
	let proto_str = parts[2];
	if (proto_str != 'tcp' && proto_str != 'udp')
		return;
	let state = (proto_str == 'tcp' && index(parts[5], '=') < 0) ? parts[5] : '';
	if (state == 'TIME_WAIT' || state == 'CLOSE' || state == 'LAST_ACK' || state == 'CLOSE_WAIT')
		return;

	let src1 = null, dst1 = null, sp1 = 0, dp1 = 0;
	let pkts1 = 0, bytes1 = 0, pkts2 = 0, bytes2 = 0;
	let offloaded = false;
	let seen_src = 0, seen_pkts = 0, seen_bytes = 0;

	for (let i = 5; i < length(parts); i++) {
		let tok = parts[i];
		if (tok == '[HW_OFFLOAD]' || tok == '[OFFLOAD]') {
			offloaded = true;
			continue;
		}
		if (substr(tok, 0, 4) == 'src=') {
			if (seen_src == 0) src1 = lc(substr(tok, 4));
			seen_src++;
		} else if (substr(tok, 0, 4) == 'dst=') {
			if (seen_src == 1 && dst1 == null) dst1 = lc(substr(tok, 4));
		} else if (substr(tok, 0, 6) == 'sport=') {
			if (seen_src == 1 && sp1 == 0) sp1 = +substr(tok, 6);
		} else if (substr(tok, 0, 6) == 'dport=') {
			if (seen_src == 1 && dp1 == 0) dp1 = +substr(tok, 6);
		} else if (substr(tok, 0, 8) == 'packets=') {
			if (seen_pkts == 0) pkts1 = +substr(tok, 8);
			else if (seen_pkts == 1) pkts2 = +substr(tok, 8);
			seen_pkts++;
		} else if (substr(tok, 0, 6) == 'bytes=') {
			if (seen_bytes == 0) bytes1 = +substr(tok, 6);
			else if (seen_bytes == 1) bytes2 = +substr(tok, 6);
			seen_bytes++;
		}
	}

	if (!src1 || !dst1)
		return;
	/* Exclude loopback and router-terminated traffic (not forwarded through FE). */
	if (is_local_or_loopback_ip(src1, router_ips) || is_local_or_loopback_ip(dst1, router_ips))
		return;

	let bytes_total = bytes1 + bytes2;
	let pkts_total = pkts1 + pkts2;
	let is_fakeip = (substr(dst1, 0, 7) == '198.18.' || substr(dst1, 0, 7) == '198.19.');

	out.total++;
	if (offloaded) {
		out.offloaded++;
		out.offloaded_bytes += bytes_total;
	} else {
		out.sw_only++;
		out.sw_only_bytes += bytes_total;
		if (is_fakeip)
			out.fakeip_sw++;
	}

	let info = {
		proto: proto_str,
		src: src1,
		sport: sp1,
		dst: dst1,
		dport: dp1,
		packets: pkts_total,
		bytes: bytes_total,
		is_fakeip
	};

	let client_ip = null, client_mac = null;
	if (ip_to_mac && ip_to_mac[src1]) {
		client_ip = src1;
		client_mac = ip_to_mac[src1];
	} else if (ip_to_mac && ip_to_mac[dst1]) {
		client_ip = dst1;
		client_mac = ip_to_mac[dst1];
	} else {
		client_ip = src1;
	}

	if (client_ip)
		bump_conntrack_offload_bucket(out.by_ip, client_ip, offloaded, bytes_total, info);
	if (client_mac)
		bump_conntrack_offload_bucket(out.by_mac, client_mac, offloaded, bytes_total, info);
}

function finalize_conntrack_offload_samples(out) {
	function trim_samples(map_obj) {
		for (let k, b in map_obj) {
			if (length(b.sample_sw) > 1)
				sort(b.sample_sw, (x, y) => y.bytes - x.bytes);
			if (length(b.sample_sw) > 5)
				b.sample_sw = slice(b.sample_sw, 0, 5);
		}
	}
	trim_samples(out.by_ip);
	trim_samples(out.by_mac);
	return out;
}

/**
 * Summarize hardware offload vs CPU software-only flows from /proc/net/nf_conntrack.
 * Groups counters globally, by client IP, and by client MAC (using ip_to_mac).
 */
export function parse_conntrack_offload(ct_text, ip_to_mac, opts) {
	let router_ips = (opts && opts.router_ips) || {};
	let out = init_conntrack_offload_acc(ct_text != null);
	if (ct_text == null || ct_text == '')
		return out;
	for (let line in split(ct_text, '\n'))
		acc_conntrack_offload_line(out, line, ip_to_mac, router_ips);
	return finalize_conntrack_offload_samples(out);
};

export function read_conntrack_offload_stream(ct_path, ip_to_mac, opts) {
	let router_ips = (opts && opts.router_ips) || {};
	let fd = open(ct_path || '/proc/net/nf_conntrack', 'r');
	if (!fd)
		return init_conntrack_offload_acc(false);
	let out = init_conntrack_offload_acc(true);
	let line;
	while ((line = fd.read('line')) != null)
		acc_conntrack_offload_line(out, line, ip_to_mac, router_ips);
	fd.close();
	return finalize_conntrack_offload_samples(out);
};

/**
 * Compute live throughput and drop deltas across two snapshots separated by elapsed_sec.
 */
export function compute_probe_deltas(snap0, snap1, elapsed_sec) {
	if (!snap0 || !snap1 || elapsed_sec == null || elapsed_sec <= 0)
		return null;

	let dt = elapsed_sec * 1.0;
	let out = {
		elapsed_sec: dt,
		te_pm: null,
		hosts_by_mac: {},
		audit_by_grp: {}
	};

	let pm0 = snap0.te_flow && snap0.te_flow.te_pm;
	let pm1 = snap1.te_flow && snap1.te_flow.te_pm;
	if (pm0 && pm1) {
		let d_pkts = pm1.pkts >= pm0.pkts ? (pm1.pkts - pm0.pkts) : 0;
		let d_pol = pm1.pol_drop >= pm0.pol_drop ? (pm1.pol_drop - pm0.pol_drop) : 0;
		let d_tail = pm1.tail_drop >= pm0.tail_drop ? (pm1.tail_drop - pm0.tail_drop) : 0;
		let d_wy = pm1.wred_y_drop >= pm0.wred_y_drop ? (pm1.wred_y_drop - pm0.wred_y_drop) : 0;
		let d_wg = pm1.wred_g_drop >= pm0.wred_g_drop ? (pm1.wred_g_drop - pm0.wred_g_drop) : 0;
		let d_ce = pm1.ce_mark >= pm0.ce_mark ? (pm1.ce_mark - pm0.ce_mark) : 0;
		out.te_pm = {
			pkts: d_pkts,
			pps: int(d_pkts / dt),
			pol_drop: d_pol,
			tail_drop: d_tail,
			wred_y_drop: d_wy,
			wred_g_drop: d_wg,
			ce_mark: d_ce
		};
	}

	let hp0_map = {};
	if (snap0.hostpol && snap0.hostpol.items) {
		for (let it in snap0.hostpol.items)
			hp0_map[it.mac] = it;
	}
	if (snap1.hostpol && snap1.hostpol.items) {
		for (let it1 in snap1.hostpol.items) {
			let it0 = hp0_map[it1.mac];
			if (!it0)
				continue;
			let d_rx = it1.rx_bytes >= it0.rx_bytes ? (it1.rx_bytes - it0.rx_bytes) : 0;
			let d_tx = it1.tx_bytes >= it0.tx_bytes ? (it1.tx_bytes - it0.tx_bytes) : 0;
			out.hosts_by_mac[it1.mac] = {
				rx_delta_bytes: d_rx,
				tx_delta_bytes: d_tx,
				ul_kbps: int((d_tx * 8.0) / dt / 1000.0),
				dl_kbps: int((d_rx * 8.0) / dt / 1000.0)
			};
		}
	}

	let au0_map = (snap0.audit_mib && snap0.audit_mib.by_grp) || {};
	let au1_groups = (snap1.audit_mib && snap1.audit_mib.groups) || [];
	for (let g1 in au1_groups) {
		let g0 = au0_map['' + g1.grp];
		if (!g0)
			continue;
		let d_ul = g1.ul_bytes >= g0.ul_bytes ? (g1.ul_bytes - g0.ul_bytes) : 0;
		let d_dl = g1.dl_bytes >= g0.dl_bytes ? (g1.dl_bytes - g0.dl_bytes) : 0;
		let d_ul_drop = g1.ul_drop >= g0.ul_drop ? (g1.ul_drop - g0.ul_drop) : 0;
		let d_dl_drop = g1.dl_drop >= g0.dl_drop ? (g1.dl_drop - g0.dl_drop) : 0;
		out.audit_by_grp['' + g1.grp] = {
			ul_delta_bytes: d_ul,
			dl_delta_bytes: d_dl,
			ul_kbps: int((d_ul * 8.0) / dt / 1000.0),
			dl_kbps: int((d_dl * 8.0) / dt / 1000.0),
			ul_drop: d_ul_drop,
			dl_drop: d_dl_drop
		};
	}

	return out;
};

/**
 * Parse `tc -s qdisc show dev <dev>` combining QoS's structured parser
 * with root qdisc kind detection (e.g., mq, fq_codel, noop blackhole).
 */
export function parse_tc_qdisc_probe(qdisc_raw) {
	let parsed = qos.parse_tc_qdisc(qdisc_raw);
	let root_kind = parsed.mode || 'none';
	if (qdisc_raw != null && trim('' + qdisc_raw) != '') {
		for (let raw_line in split('' + qdisc_raw, '\n')) {
			let m = match(trim(raw_line), /^qdisc[ \t]+([^ \t]+)[ \t]+[^ \t]+([ \t]+dev[ \t]+[^ \t]+)?[ \t]+root([ \t]|$)/);
			if (m != null) {
				let rk = lc(m[1]);
				if (rk == 'noop' || parsed.mode == 'none')
					root_kind = rk;
				break;
			}
		}
	}
	parsed.root_kind = root_kind;
	return parsed;
};

/**
 * Run automated QoS hardware-pipeline diagnostics from parsed telemetry snapshots.
 */
export function analyze_qos_probe(ctx) {
	let rnr_status = ctx.rnr_status || null;
	let rnr_qos = ctx.rnr_qos || qos.parse_rnr_qos_policer(null);
	let rnr_cores = ctx.rnr_cores || qos.parse_rnr_cores_detail(null);
	let rnr_dpi = ctx.rnr_dpi || qos.parse_rnr_dpi_audit(null);
	let rnr_dos = ctx.rnr_dos || qos.parse_rnr_dos_status(null);
	let hostpol = ctx.hostpol || { available: false, backend: 'bcm685xx_nft_host_limit', entries_used: 0, entries_max: qos.HOSTPOL_MAX_ENTRIES, items: [] };
	let audit_mib = ctx.audit_mib || { available: false, enabled: false, groups: [] };
	let nft_forward = ctx.nft_forward || parse_nft_forward(null);
	let ct_offload = ctx.ct_offload || { available: false, total: 0, offloaded: 0, sw_only: 0, by_ip: {}, by_mac: {} };
	let neigh = ctx.neigh || { ip_to_mac: {}, mac_to_ips: {}, entries: [] };
	let tc_qdiscs = ctx.tc_qdiscs || {};
	let uci_global = ctx.uci_global || {};
	let uci_hosts = ctx.uci_hosts || [];
	let uci_ports = ctx.uci_ports || [];
	let uci_app_limits = ctx.uci_app_limits || [];
	let deltas = ctx.deltas || null;

	/* Resolve optional target filter (--mac / --ip) */
	let target = { mac: null, ip: null, ips: [] };
	if (ctx.target) {
		if (ctx.target.mac)
			target.mac = qos.normalize_mac(ctx.target.mac);
		if (ctx.target.ip) {
			target.ip = lc(trim('' + ctx.target.ip));
			if (!target.mac && neigh.ip_to_mac[target.ip])
				target.mac = neigh.ip_to_mac[target.ip];
		}
		if (target.mac && neigh.mac_to_ips[target.mac])
			target.ips = neigh.mac_to_ips[target.mac];
		if (target.ip && index(target.ips, target.ip) < 0)
			push(target.ips, target.ip);
	}

	let checks = [];
	function add_check(id, level, title, detail, hint) {
		push(checks, { id, level, title, detail, hint: hint || '' });
	}

	/* 1. BCM6856 Runner Core 0 NATC hardware offload */
	if (rnr_status != null && rnr_status.available) {
		let en = !!rnr_status.enabled;
		let flows = +(rnr_status.active_flows || 0);
		let hits = +(rnr_status.natc_hits || 0);
		add_check('rnr_natc', en ? 'pass' : 'warn', 'BCM6856 Runner Core 0 NATC',
			`enabled=${en ? 1 : 0} active_flows=${flows} natc_hits=${hits} fakeip_bypass=${rnr_status.fakeip_bypass ? 1 : 0}`,
			en ? '' : 'Enable bcm6856-rnr-offload to accelerate forwarded flows in Runner Core 0.');
	} else {
		add_check('rnr_natc', 'warn', 'BCM6856 Runner Core 0 NATC',
			'Runner sysfs unavailable (/sys/kernel/bcm6856_rnr/natc_status)',
			'Ensure kmod-bcm6856-natc and bcm6856-rnr-offload are loaded.');
	}

	/* 2. BCM6856 Runner Core 1 tx_qos_engine & CNPL trTCM policers */
	if (rnr_qos.available) {
		let tq = rnr_cores.tx_qos || {};
		add_check('rnr_cnpl', rnr_qos.ready ? 'pass' : 'warn', 'Runner Core 1 CNPL & QM QoS',
			`ready=${rnr_qos.ready ? 1 : 0} mode=${rnr_qos.mode} active_ports=${rnr_qos.active_count}/${rnr_qos.total_policers} G=${rnr_qos.green_total} Y=${rnr_qos.yellow_total} R=${rnr_qos.red_total} (Q0=${tq.q0 || 0} Q1=${tq.q1 || 0} Q2=${tq.q2 || 0} Q3=${tq.q3 || 0})`);
	} else {
		add_check('rnr_cnpl', 'warn', 'Runner Core 1 CNPL & QM QoS',
			'CNPL policer sysfs unavailable (/sys/kernel/bcm6856_rnr/qos_policer)');
	}

	/* 3. BCM6856 Runner Core 2 Hardware L7 DPI */
	if (rnr_dpi.available) {
		add_check('rnr_dpi', rnr_dpi.active ? 'pass' : 'warn', 'Runner Core 2 L7 DPI',
			`active=${rnr_dpi.active ? 1 : 0} pkts=${rnr_dpi.pkts} sni=${rnr_dpi.tls_sni} http=${rnr_dpi.http_host} dns=${rnr_dpi.dns} quic=${rnr_dpi.quic} p2p=${rnr_dpi.p2p} rules=${length(rnr_dpi.rules)} hits=${rnr_dpi.rule_hits}`);
	} else {
		add_check('rnr_dpi', 'warn', 'Runner Core 2 L7 DPI',
			'Hardware L7 DPI sysfs unavailable (/sys/kernel/bcm6856_rnr/dpi_audit)');
	}

	/* 4. fw4 forward flowtable & QoS mangle chain */
	if (nft_forward.available) {
		let gate = nft_forward.has_dpi_gate ? 'with dpi-gate' : 'standard';
		if (!nft_forward.has_flow_offload) {
			add_check('fw4_flowtable', 'warn', 'fw4 flowtable offload',
				'No `flow add @...` rule found in `inet fw4 forward`',
				'Enable Firewall Software/Hardware Flow Offloading or rely on Runner Core 0 NATC fastpath.');
		} else {
			add_check('fw4_flowtable', 'pass', 'fw4 flowtable offload',
				`Active (${gate}, ${length(nft_forward.flowtable_rules)} rule(s))`);
		}
	}

	/* 5. Per-device host limit UCI vs live nftables sync */
	let qos_enabled = qos.is_truthy(uci_global.enabled ?? '1');
	let desired_res = qos_enabled
		? qos.build_host_desired(uci_hosts)
		: { desired: {}, ordered: [], warnings: [], vmeters_used: 0 };
	let desired_map = desired_res.desired;
	let hw_by_mac = {};
	for (let it in (hostpol.items || []))
		hw_by_mac[it.mac] = it;

	let missing_hw = [];
	for (let mac, want in desired_map) {
		if (!hw_by_mac[mac])
			push(missing_hw, mac);
	}
	if (length(missing_hw) > 0) {
		add_check('hostpol_sync', 'fail', 'Host Rate-Limit sync',
			`Configured MAC(s) missing in nftables host chain: ${join(', ', missing_hw)}`,
			'Run `/usr/libexec/bcm685xx-qos-apply` to resync nftables rules.');
	} else {
		add_check('hostpol_sync', 'pass', 'Host Rate-Limit sync',
			`${hostpol.entries_used}/${hostpol.entries_max} device rules synchronized (${hostpol.backend || 'nftables'})`);
	}

	/* Per-host inspection table */
	let inspect_macs = [];
	let seen_mac = {};
	for (let it in (hostpol.items || [])) {
		if (target.mac && it.mac != target.mac) continue;
		seen_mac[it.mac] = true;
		push(inspect_macs, it.mac);
	}
	if (target.mac && !seen_mac[target.mac])
		push(inspect_macs, target.mac);

	let host_reports = [];
	for (let mac in inspect_macs) {
		let hw_it = hw_by_mac[mac] || null;
		let uci_it = desired_map[mac] || null;
		let ips = neigh.mac_to_ips[mac] || [];
		if (target.mac == mac && target.ip && index(ips, target.ip) < 0)
			push(ips, target.ip);
		let ct = ct_offload.by_mac[mac] || null;
		if (!ct && length(ips) > 0) {
			for (let ip in ips) {
				if (ct_offload.by_ip[ip]) { ct = ct_offload.by_ip[ip]; break; }
			}
		}
		let d = (deltas && deltas.hosts_by_mac) ? (deltas.hosts_by_mac[mac] || null) : null;
		push(host_reports, {
			mac,
			ips,
			in_hw: hw_it != null,
			in_uci: uci_it != null,
			idx: hw_it ? hw_it.idx : -1,
			ingress_kbps: hw_it ? hw_it.ingress_kbps : (uci_it ? uci_it.ingress_kbps : 0),
			egress_kbps: hw_it ? hw_it.egress_kbps : (uci_it ? uci_it.egress_kbps : 0),
			rx_bytes: hw_it ? hw_it.rx_bytes : 0,
			tx_bytes: hw_it ? hw_it.tx_bytes : 0,
			live_ul_kbps: d ? d.ul_kbps : null,
			live_dl_kbps: d ? d.dl_kbps : null,
			conntrack: ct
		});
	}

	/* 6. Conntrack HW offload summary */
	if (ct_offload.available && ct_offload.total > 0) {
		let gpct = int((ct_offload.offloaded * 100) / ct_offload.total);
		add_check('offload_bypass', 'pass', 'Conntrack offload ratio',
			`${ct_offload.offloaded}/${ct_offload.total} (${gpct}%) forwarded flows marked offloaded (HW ${fmt_bytes(ct_offload.offloaded_bytes)}, SW ${fmt_bytes(ct_offload.sw_only_bytes)})`);
	}

	/* 7. App-Limit groups summary */
	let audit_limited = [];
	for (let g in (audit_mib.groups || [])) {
		if (g.ul_kbps > 0 || g.dl_kbps > 0) {
			let gd = (deltas && deltas.audit_by_grp) ? (deltas.audit_by_grp['' + g.grp] || null) : null;
			push(audit_limited, {
				grp: g.grp,
				label: g.label || `grp_${g.grp}`,
				ul_kbps: g.ul_kbps,
				dl_kbps: g.dl_kbps,
				ul_drop: g.ul_drop || 0,
				dl_drop: g.dl_drop || 0,
				live_ul_kbps: gd ? gd.ul_kbps : null,
				live_dl_kbps: gd ? gd.dl_kbps : null,
				ul_drop_delta: gd ? gd.ul_drop : null,
				dl_drop_delta: gd ? gd.dl_drop : null
			});
		}
	}
	if (length(audit_limited) > 0) {
		add_check('app_limits', 'pass', 'App/Domain Rate Limits',
			`${length(audit_limited)} active rate-limited group(s), ${length(rnr_dpi.rules)} hardware DPI rule(s) in Runner Core 2`);
	}

	/* 8. Port shaper, Linux tc CAKE/ETS & CNPL policer sanity */
	let port_reports = [];
	let noop_ports = [];
	let uci_port_by_dev = {};
	for (let p in uci_ports) {
		if (p.device) uci_port_by_dev[p.device] = p;
	}
	let all_devs = {};
	for (let dev, _ in tc_qdiscs) all_devs[dev] = true;
	for (let dev, _ in uci_port_by_dev) all_devs[dev] = true;
	for (let p in (rnr_qos.ports || [])) all_devs[p.ifname] = true;

	for (let dev in sort(keys(all_devs))) {
		let tc = tc_qdiscs[dev] || null;
		let up = uci_port_by_dev[dev] || null;
		let cnpl = (rnr_qos.by_ifname && rnr_qos.by_ifname[dev]) || null;
		let uci_shaper_kbps = (up && qos.is_truthy(up.enabled ?? '1')) ? (qos.parse_uint(up.shaper_kbps ?? '0', 0, 10000000) || 0) : 0;
		let root_kind = tc ? (tc.root_kind || tc.mode || 'none') : 'unknown';
		if (root_kind == 'noop') push(noop_ports, dev);
		push(port_reports, {
			dev,
			root_qdisc: root_kind,
			tc_rate_kbps: (tc && tc.rate_kbps) ? tc.rate_kbps : 0,
			uci_shaper_kbps,
			cnpl_en: cnpl ? cnpl.enabled : false,
			cnpl_cir_kbps: cnpl ? cnpl.cir_kbps : 0,
			cnpl_pir_kbps: cnpl ? cnpl.pir_kbps : 0,
			cnpl_red: cnpl ? cnpl.red : 0
		});
	}

	if (length(noop_ports) > 0) {
		add_check('port_qdisc', 'fail', 'Port qdisc sanity',
			`Blackhole 'noop' qdisc detected on: ${join(', ', noop_ports)}`,
			'Run `tc qdisc del dev <dev> root` or reload bcm685xx-qos.');
	} else if (length(port_reports) > 0) {
		add_check('port_qdisc', 'pass', 'Port shaper & qdisc',
			`${length(port_reports)} port(s) checked, CNPL active=${rnr_qos.active_count}`);
	}

	let overall = 'ok';
	for (let c in checks) {
		if (c.level == 'fail') { overall = 'fail'; break; }
		if (c.level == 'warn') overall = 'warn';
	}

	return {
		status: overall,
		target: (target.mac || target.ip) ? target : null,
		checks,
		elapsed_sec: deltas ? deltas.elapsed_sec : 0,
		rnr_status,
		rnr_qos,
		rnr_cores,
		rnr_dpi,
		rnr_dos,
		nft_forward,
		conntrack_global: {
			available: ct_offload.available,
			total: ct_offload.total,
			offloaded: ct_offload.offloaded,
			sw_only: ct_offload.sw_only,
			offloaded_bytes: ct_offload.offloaded_bytes,
			sw_only_bytes: ct_offload.sw_only_bytes,
			fakeip_sw: ct_offload.fakeip_sw
		},
		hosts: host_reports,
		audit_limited,
		ports: port_reports
	};
};

/**
 * Render an analyze_qos_probe() result into a concise CLI diagnostic report.
 */
export function format_probe_report(rep, opts) {
	let lines = [];
	let badge = (lvl) => (lvl == 'fail' ? '[FAIL]' : (lvl == 'warn' ? '[WARN]' : '[PASS]'));
	let hdr = `=== Broadcom BCM685xx QoS Probe [${uc(rep.status)}] ===`;
	if (rep.elapsed_sec > 0)
		hdr += sprintf(' (window %.1fs)', rep.elapsed_sec);
	push(lines, hdr);

	if (rep.target)
		push(lines, `Target: mac=${rep.target.mac || '-'} ip=${rep.target.ip || (length(rep.target.ips) ? join(',', rep.target.ips) : '-')}`);

	push(lines, '');
	push(lines, '-- Diagnostics --');
	for (let c in rep.checks) {
		push(lines, `  ${badge(c.level)} ${pad_r(c.title, 30)} ${c.detail}`);
		if (c.hint != '')
			push(lines, `         -> ${c.hint}`);
	}

	push(lines, '');
	push(lines, '-- BCM6856 Runner Hardware Pipeline --');
	if (rep.rnr_status && rep.rnr_status.available) {
		push(lines, `  Core 0 (NATC): enabled=${rep.rnr_status.enabled ? 1 : 0} active_flows=${rep.rnr_status.active_flows || 0} hits=${rep.rnr_status.natc_hits || 0}`);
	}
	if (rep.rnr_qos && rep.rnr_qos.available) {
		let tq = (rep.rnr_cores && rep.rnr_cores.tx_qos) || {};
		push(lines, `  Core 1 (QoS/CNPL): ready=${rep.rnr_qos.ready ? 1 : 0} active=${rep.rnr_qos.active_count}/${rep.rnr_qos.total_policers} G=${rep.rnr_qos.green_total} Y=${rep.rnr_qos.yellow_total} R=${rep.rnr_qos.red_total} | Q0..3=${tq.q0 || 0}/${tq.q1 || 0}/${tq.q2 || 0}/${tq.q3 || 0}`);
	}
	if (rep.rnr_dpi && rep.rnr_dpi.available) {
		push(lines, `  Core 2 (L7 DPI): pkts=${rep.rnr_dpi.pkts} sni=${rep.rnr_dpi.tls_sni} http=${rep.rnr_dpi.http_host} dns=${rep.rnr_dpi.dns} quic=${rep.rnr_dpi.quic} p2p=${rep.rnr_dpi.p2p} rules=${length(rep.rnr_dpi.rules)} hits=${rep.rnr_dpi.rule_hits}`);
	}
	if (rep.rnr_dos && rep.rnr_dos.available) {
		push(lines, `  Core 5 (DoS Shield): active=${rep.rnr_dos.active ? 1 : 0} checks=${rep.rnr_dos.checks} alerts=${rep.rnr_dos.alerts}`);
	}
	if (rep.conntrack_global.available) {
		let cg = rep.conntrack_global;
		let pct = cg.total > 0 ? int((cg.offloaded * 100) / cg.total) : 0;
		push(lines, `  Conntrack: ${cg.offloaded}/${cg.total} (${pct}%) offloaded | HW=${fmt_bytes(cg.offloaded_bytes)} SW=${fmt_bytes(cg.sw_only_bytes)}`);
	}

	if (length(rep.hosts) > 0) {
		push(lines, '');
		push(lines, '-- Per-Device Host Limiting --');
		push(lines, '  MAC                IP(s)            Cap UL/DL(Mbps)  Live UL/DL(Mbps)  Bytes(UL/DL)');
		for (let h in rep.hosts) {
			let ip_str = length(h.ips) > 0 ? h.ips[0] : '-';
			let cap_str = `${h.ingress_kbps > 0 ? fmt_mbps(h.ingress_kbps) : '-'}/${h.egress_kbps > 0 ? fmt_mbps(h.egress_kbps) : '-'}`;
			let live_str = (h.live_ul_kbps != null) ? `${fmt_mbps(h.live_ul_kbps)}/${fmt_mbps(h.live_dl_kbps)}` : '-/-';
			push(lines, `  ${pad_r(h.mac, 18)} ${pad_r(ip_str, 16)} ${pad_r(cap_str, 16)} ${pad_r(live_str, 17)} ${fmt_bytes(h.tx_bytes)}/${fmt_bytes(h.rx_bytes)}`);
		}
	}

	if (length(rep.audit_limited) > 0) {
		push(lines, '');
		push(lines, '-- App Limit Groups --');
		push(lines, '  Grp  Label                  Cap UL/DL(Mbps)  Drops(UL/DL)');
		for (let g in rep.audit_limited) {
			let cap = `${g.ul_kbps > 0 ? fmt_mbps(g.ul_kbps) : '-'}/${g.dl_kbps > 0 ? fmt_mbps(g.dl_kbps) : '-'}`;
			push(lines, `  ${pad_l(g.grp, 3)}  ${pad_r(g.label, 22)} ${pad_r(cap, 16)} ${g.ul_drop}/${g.dl_drop}`);
		}
	}

	if (length(rep.ports) > 0) {
		push(lines, '');
		push(lines, '-- Ports, Linux tc & CNPL Policers --');
		push(lines, '  Dev       Qdisc      UCI(kbps)   TC(kbps)    CNPL CIR/PIR(kbps)  CNPL Red');
		for (let p in rep.ports) {
			let cnpl_s = p.cnpl_en ? `${p.cnpl_cir_kbps}/${p.cnpl_pir_kbps}` : 'off';
			push(lines, `  ${pad_r(p.dev, 9)} ${pad_r(p.root_qdisc, 10)} ${pad_l(p.uci_shaper_kbps, 9)}   ${pad_l(p.tc_rate_kbps, 9)}   ${pad_r(cnpl_s, 19)} ${p.cnpl_red}`);
		}
	}

	return join('\n', lines) + '\n';
};
