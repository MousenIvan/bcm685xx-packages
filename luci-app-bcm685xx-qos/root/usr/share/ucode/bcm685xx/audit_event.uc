// SPDX-License-Identifier: GPL-2.0-or-later
'use strict';

import { readfile } from 'fs';

const RNR_TYPE_TO_SOURCE = {
	tls_sni: 'tls_sni',
	http_host: 'http_host',
	dns: 'audit_dns',
	quic: 'quic_sni',
	ssh: 'port_sig',
	p2p_stun: 'bt_dpi'
};

const RNR_TYPE_TO_GRP = {
	tls_sni: 31,
	http_host: 31,
	dns: 31,
	quic: 31,
	ssh: 4,
	p2p_stun: 25
};

const RNR_TYPE_TO_COS = {
	tls_sni: 3,
	http_host: 3,
	dns: 7,
	quic: 3,
	ssh: 7,
	p2p_stun: 0
};

/**
 * Decode a single 16-column TSV audit line (or a BCM6856 Runner Core 2
 * `audit seq=...` line) into a normalized audit event object.
 */
export function parse_audit_line(s) {
	if (s == null || s == '')
		return null;
	if (substr(s, 0, 6) == 'audit ') {
		let kv = {};
		for (let tok in split(trim(substr(s, 6)), /[[:space:]]+/)) {
			let eq = index(tok, '=');
			if (eq > 0)
				kv[substr(tok, 0, eq)] = substr(tok, eq + 1);
		}
		let seq = +(kv.seq || 0);
		if (!(seq > 0))
			return null;
		let rtype = kv.type || 'tls_sni';
		let src = kv.src || '0.0.0.0';
		let dst = kv.dst || '0.0.0.0';
		let host = (!kv.host || kv.host == '-') ? '' : kv.host;
		let proto = (rtype == 'quic' || rtype == 'dns' || rtype == 'p2p_stun') ? 17 : 6;
		return {
			seq,
			ts: kv.ts ? +kv.ts : time(),
			family: index(src, ':') >= 0 ? 6 : 4,
			proto,
			src,
			sport: +(kv.sport || 0),
			dst,
			dport: +(kv.dport || 0),
			mac: (kv.mac && kv.mac != '-') ? lc(kv.mac) : '',
			cos: RNR_TYPE_TO_COS[rtype] != null ? RNR_TYPE_TO_COS[rtype] : -1,
			source: RNR_TYPE_TO_SOURCE[rtype] || 'audit_sni',
			audit_grp: RNR_TYPE_TO_GRP[rtype] || 31,
			app_id: rtype == 'ssh' ? 'rnr_ssh' : (rtype == 'p2p_stun' ? 'rnr_p2p' : ''),
			app_name: rtype == 'ssh' ? 'SSH' : (rtype == 'p2p_stun' ? 'P2P / STUN' : ''),
			host,
			bytes: +(kv.bytes || 0)
		};
	}

	let f = split(s, '\t');
	if (length(f) < 16)
		return null;
	return {
		seq: +f[0],
		ts: +f[1],
		family: +f[2],
		proto: +f[3],
		src: f[4],
		sport: +f[5],
		dst: f[6],
		dport: +f[7],
		mac: f[8] == '-' ? '' : lc(f[8]),
		cos: +f[9],
		source: f[10],
		audit_grp: +f[11],
		app_id: f[12] == '-' ? '' : f[12],
		app_name: f[13] == '-' ? '' : f[13],
		host: f[14] == '-' ? '' : f[14],
		bytes: +f[15]
	};
};

/**
 * Format a normalized audit event object back into the canonical 16-column TSV line.
 */
export function format_audit_tsv(e) {
	if (!e)
		return '';
	return join('\t', [
		e.seq || 0,
		e.ts || time(),
		e.family || 4,
		e.proto || 6,
		e.src || '0.0.0.0',
		e.sport || 0,
		e.dst || '0.0.0.0',
		e.dport || 0,
		e.mac && e.mac != '' ? lc(e.mac) : '-',
		e.cos != null ? e.cos : -1,
		e.source || 'audit_sni',
		e.audit_grp || 31,
		e.app_id && e.app_id != '' ? e.app_id : '-',
		e.app_name && e.app_name != '' ? e.app_name : '-',
		e.host && e.host != '' ? e.host : '-',
		e.bytes || 0
	]);
};

/**
 * Read BCM6856 Runner Core 2 hardware audit ring from /sys/kernel/bcm6856_rnr/dpi_audit
 * and return normalized events sorted newest-first (descending seq).
 */
export function read_rnr_dpi_audit_events(sysfs_path, ip_to_mac) {
	let raw = readfile(sysfs_path || '/sys/kernel/bcm6856_rnr/dpi_audit');
	if (!raw || raw == '')
		return null;
	let lines = split(raw, '\n');
	let hdr = trim(lines[0] || '');
	if (index(hdr, 'active=1') < 0)
		return [];
	let now_s = time();
	let items = [];
	for (let i = 1; i < length(lines); i++) {
		let ln = trim(lines[i]);
		if (substr(ln, 0, 6) != 'audit ')
			continue;
		let e = parse_audit_line(ln);
		if (!e)
			continue;
		e.ts = now_s;
		if (e.mac == '' && ip_to_mac) {
			if (ip_to_mac[e.src]) e.mac = ip_to_mac[e.src];
			else if (ip_to_mac[e.dst]) e.mac = ip_to_mac[e.dst];
		}
		push(items, e);
	}
	sort(items, (a, b) => b.seq - a.seq);
	return items;
};
