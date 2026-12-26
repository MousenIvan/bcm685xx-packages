// SPDX-License-Identifier: GPL-2.0-or-later
// Broadcom BCM68560_B1 XRDP 8-Core Runner GEN4 v41 Coprocessor Console:
// 3s live polling, datapath pipeline & PSRAM/IMEM memory layout, offload switch
// strip, 4x2 core telemetry grid with smooth SVG sparklines & modal confirmations,
// XRDP accelerator engine, micro-app telemetry, flow inspector, and fold drawer.

'use strict';
'require view';
'require dom';
'require poll';
'require rpc';
'require ui';

var SVG_NS = 'http://www.w3.org/2000/svg';
var CSS_VER = '20261227c';
var POLL_SECONDS = 3;
var CACHE_KEY = 'bcm6856_rnr_status_v11';
var svgIdSeq = 0;

var SCH_NAME_MAP = {
	0: '2SP+14RR',
	1: '4SP+12RR',
	2: '8SP+8RR',
	3: '16RR',
	4: '16SP'
};

function popcount16(v) {
	var n = (toNum(v) || 0) & 0xffff;
	var c = 0;
	while (n) { c += n & 1; n >>= 1; }
	return c;
}

function threadTaskDesc(rec, t) {
	if (!rec.powered)
		return _('T%d · BPCM power-gated OFF (zero leakage)').format(t);
	var bound = !!((rec.tmask || 0) & (1 << t));
	if (!bound)
		return _('T%d · Standby 96B CNTXT hardware context (zero-cycle switch ready)').format(t);
	if (rec.id === 0) {
		if (t === 0) return _('T0 · DSPTCHR Ingress RX + Dual-Stack NATC Fastpath + Inter-Core Fan-Out');
		if (t === 1) return _('T1 · 64-Slot FPM DDR Host TX Ring Drainer (fallback)');
	}
	return _('T%d · Active %s packet-plane context').format(t, roleLabel(rec.role_id, rec.role));
}

/* ==========================================================================
   RPC Declarations (luci.bcm6856-rnr)
   ========================================================================== */
var callStatus = rpc.declare({
	object: 'luci.bcm6856-rnr',
	method: 'status',
	params: []
});

var callSetEnabled = rpc.declare({
	object: 'luci.bcm6856-rnr',
	method: 'set_enabled',
	params: ['enabled']
});

var callSetFeature = rpc.declare({
	object: 'luci.bcm6856-rnr',
	method: 'set_feature',
	params: ['id', 'enabled']
});

var callFlush = rpc.declare({
	object: 'luci.bcm6856-rnr',
	method: 'flush',
	params: []
});

var callSelftest = rpc.declare({
	object: 'luci.bcm6856-rnr',
	method: 'selftest',
	params: []
});

var callSetCoreRole = rpc.declare({
	object: 'luci.bcm6856-rnr',
	method: 'set_core_role',
	params: ['core', 'role']
});

var callCoreAction = rpc.declare({
	object: 'luci.bcm6856-rnr',
	method: 'core_action',
	params: ['core', 'action']
});

var callSleepIdleCores = rpc.declare({
	object: 'luci.bcm6856-rnr',
	method: 'sleep_idle_cores',
	params: []
});

var callSetProfile = rpc.declare({
	object: 'luci.bcm6856-rnr',
	method: 'set_profile',
	params: ['profile']
});

var callRunBench = rpc.declare({
	object: 'luci.bcm6856-rnr',
	method: 'run_bench',
	params: ['core']
});

var callDpiRule = rpc.declare({
	object: 'luci.bcm6856-rnr',
	method: 'dpi_rule',
	params: ['action', 'domain']
});

var callFdbCtrl = rpc.declare({
	object: 'luci.bcm6856-rnr',
	method: 'fdb_ctrl',
	params: ['cmd']
});

/* ==========================================================================
   Monochrome 1.5px Linear SVG Icons (zero decorative emojis)
   ========================================================================== */
var ICONS = {
	activity:        ['M22 12h-4l-3 9L9 3l-3 9H2'],
	alert:           ['M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z', 'M12 9v4', 'M12 17h.01'],
	'arrow-up-right':['M7 17L17 7', 'M7 7h10v10'],
	check:           ['M20 6L9 17l-5-5'],
	'chevron-right': ['M9 18l6-6-6-6'],
	cpu:             ['M4 4h16v16H4z', 'M9 9h6v6H9z', 'M9 1v3', 'M15 1v3', 'M9 20v3', 'M15 20v3', 'M20 9h3', 'M20 14h3', 'M1 9h3', 'M1 14h3'],
	download:        ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M7 10l5 5 5-5', 'M12 15V3'],
	layers:          ['M12 2L2 7l10 5 10-5-10-5z', 'M2 17l10 5 10-5', 'M2 12l10 5 10-5'],
	network:         ['M9 3h6v6H9z', 'M2 15h6v6H2z', 'M16 15h6v6h-6z', 'M12 9v3', 'M5 15v-3h14v3'],
	power:           ['M18.36 6.64a9 9 0 1 1-12.73 0', 'M12 2v10'],
	refresh:         ['M23 4v6h-6', 'M1 20v-6h6', 'M3.51 9a9 9 0 0 1 14.85-3.36L23 10', 'M1 14l4.64 4.36A9 9 0 0 0 20.49 15'],
	server:          ['M2 3h20v7H2z', 'M2 14h20v7H2z', 'M6 6.5h.01', 'M6 17.5h.01'],
	sliders:         ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6'],
	terminal:        ['M4 17l6-6-6-6', 'M12 19h8'],
	trash:           ['M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2']
};

var CORE0_ROLES = [
	{ id: 'natc_fastpath', label: _('NATC Hardware Fastpath') },
	{ id: 'host_bridge',   label: _('Host Bridge Mode') },
	{ id: 'telemetry',     label: _('Telemetry Only Mode') }
];

var CORE_BOUND_ROLE = {
	1: 'tx_qos_engine',
	2: 'l7_dpi',
	3: 'rx_dma_engine',
	4: 'hash_l2_fdb',
	5: 'dos_shield',
	6: 'm2u_tunnel',
	7: 'rx_dma_rss'
};

var ROLE_LABEL_MAP = {
	natc_fastpath:  _('Dual-Stack NATC Fastpath'),
	host_bridge:    _('Host Bridge Mode'),
	telemetry:      _('Telemetry Only Mode'),
	idle:           _('BPCM Power-Gate Sleep'),
	tx_qos_engine:  _('Burst Pacer & 4Q TX QoS'),
	l7_dpi:         _('L7 DPI & Domain Audit'),
	geoip_dpi:      _('L7 DPI & Domain Audit'),
	rx_dma_engine:  _('128-Slot RX Q0 (CPU0)'),
	rx_dma_rss:     _('128-Slot RSS Q1 (CPU1)'),
	hash_l2_fdb:    _('HASH HW L2 FDB Engine'),
	dos_shield:     _('14-Check DoS HW Shield'),
	m2u_tunnel:     _('IPTV M2U & VXLAN/GRE'),
	silicon_bench:  _('On-Demand Silicon Verify')
};

function coreRoleOptions(id) {
	if (id === 0) return CORE0_ROLES;
	var bound = CORE_BOUND_ROLE[id];
	var opts = [{ id: 'idle', label: ROLE_LABEL_MAP.idle }];
	if (bound) opts.push({ id: bound, label: ROLE_LABEL_MAP[bound] || bound });
	return opts;
}

var FEATURE_I18N = {
	natc_l3:       { name: _('NATC L3 IPv4'),      desc: _('Routed/NAT IPv4 5-tuple hardware cache & DDR Table 0 (16B)') },
	natc_l2b:      { name: _('NATC L2 Bridge'),    desc: _('Hardware L2 bridging via NATC + XRDP TCAM lookup') },
	ipv6_offload:  { name: _('IPv6 Offload (Tbl 1)'), desc: _('32-byte key native IPv6 forwarding offload in NATC Table 1') },
	vlan_rewrite:  { name: _('Hardware VLAN'),     desc: _('802.1Q VLAN push/pop actions via TC_SETUP_FT') },
	pppoe_offload: { name: _('PPPoE Encap'),       desc: _('Hardware PPPoE session framing for WAN acceleration') },
	hw_counters:   { name: _('HW Flow Counters'),  desc: _('CACHE_FLUSH readback of 28b pkt / 36b byte counters') },
	fakeip_guard:  { name: _('Fake-IP & DNS Lock'), desc: _('Blocks 198.18.0.0/15 & port 53 from polluting NATC flow tables') }
};

/* ==========================================================================
   Low-Level Helpers & De-AI UI Primitives
   ========================================================================== */
function ensureCss() {
	if (typeof document === 'undefined')
		return;
	var href = ((typeof L !== 'undefined' && L.resource)
		? L.resource('bcm6856-rnr/rnr.css')
		: '/luci-static/resources/bcm6856-rnr/rnr.css') + '?v=' + CSS_VER;
	var existing = document.getElementById('bcm6856-rnr-css');
	if (!existing) {
		var link = document.createElement('link');
		link.id = 'bcm6856-rnr-css';
		link.rel = 'stylesheet';
		link.href = href;
		document.head.appendChild(link);
	} else if (existing.getAttribute('href') !== href) {
		existing.setAttribute('href', href);
	}
}

function cacheGet(key, maxAgeMs) {
	if (!key || typeof window === 'undefined' || !window.sessionStorage)
		return null;
	try {
		var raw = window.sessionStorage.getItem(key);
		if (!raw) return null;
		var obj = JSON.parse(raw);
		if (!obj || typeof obj !== 'object' || obj.d == null) return null;
		if (maxAgeMs && (Date.now() - (obj.ts || 0)) > maxAgeMs) return null;
		return obj.d;
	} catch (e) {
		return null;
	}
}

function cacheSet(key, data) {
	if (!key || data == null || typeof window === 'undefined' || !window.sessionStorage)
		return;
	try {
		window.sessionStorage.setItem(key, JSON.stringify({ ts: Date.now(), d: data }));
	} catch (e) {}
}

function callSafe(fn) {
	return Promise.resolve().then(fn).then(null, function (err) {
		return { __rpcError: (err && err.message) ? err.message : String(err || '') };
	});
}

function isSet(v) {
	return v !== null && v !== undefined && v !== '';
}

function toNum(v) {
	if (!isSet(v) || typeof v === 'boolean')
		return null;
	if (typeof v === 'string' && /^0x[0-9a-f]+$/i.test(v.trim()))
		return parseInt(v.trim(), 16);
	var n = Number(v);
	return isFinite(n) ? n : null;
}

function isNum(v) {
	return typeof v === 'number' && isFinite(v);
}

function popcount8(v) {
	var n = toNum(v);
	if (n === null) return 0;
	n = n & 0xff;
	var c = 0;
	while (n) {
		c += n & 1;
		n >>= 1;
	}
	return c;
}

function fmtNum(v) {
	var n = toNum(v);
	return n === null ? '—' : Math.round(n).toLocaleString();
}

function fmtBytes(v) {
	var n = toNum(v);
	if (n === null || n < 0) return '—';
	var units = ['B', 'KB', 'MB', 'GB', 'TB'];
	var i = 0;
	while (n >= 1024 && i < units.length - 1) {
		n /= 1024;
		i++;
	}
	return (i === 0 ? n.toFixed(0) : n.toFixed(1)) + ' ' + units[i];
}

function fmtHex(v, pad) {
	if (!isSet(v)) return '—';
	if (typeof v === 'string' && /^0x/i.test(v.trim())) return v.trim();
	var n = toNum(v);
	if (n === null) return String(v);
	var h = (n >>> 0).toString(16);
	if (pad && h.length < pad) h = h.padStart(pad, '0');
	return '0x' + h;
}

function fmtCompactHex(v) {
	var n = toNum(v);
	if (n === null) return isSet(v) ? String(v) : '—';
	return '0x' + (n >>> 0).toString(16);
}

function fmtProto(p) {
	if (p === 6 || p === '6') return 'TCP';
	if (p === 17 || p === '17') return 'UDP';
	if (p === 47 || p === '47') return 'GRE';
	return isSet(p) ? String(p) : '—';
}

function fmtNatRewrite(f) {
	var nf = (typeof f.nat_flags === 'string') ? parseInt(f.nat_flags, 16) : (f.nat_flags || 0);
	var parts = [];
	if (nf & 0x05) parts.push('SNAT ' + (f.snat || '—'));
	if (nf & 0x0a) parts.push('DNAT ' + (f.dnat || '—'));
	if (f.dmac && f.dmac !== '00:00:00:00:00:00') parts.push('dmac=' + f.dmac);
	if (f.vlan) parts.push('vlan+' + f.vlan);
	if (f.vpop) parts.push('vlan-');
	if (f.pppoe) parts.push('pppoe=' + f.pppoe);
	if (f.ttl_dec) parts.push('ttl-1');
	return parts.length ? parts.join(' ') : '—';
}

function roleLabel(roleId, fallback) {
	if (roleId && ROLE_LABEL_MAP[roleId])
		return ROLE_LABEL_MAP[roleId];
	return fallback || roleId || _('Idle');
}

function svgEl(tag, attrs, children) {
	var el = document.createElementNS(SVG_NS, tag);
	if (attrs) {
		Object.keys(attrs).forEach(function (k) {
			if (attrs[k] != null) el.setAttribute(k, String(attrs[k]));
		});
	}
	if (Array.isArray(children)) {
		children.forEach(function (c) { if (c) el.appendChild(c); });
	}
	return el;
}

function icon(name, size) {
	var paths = ICONS[name] || ICONS.activity;
	var sz = size || 16;
	var svg = svgEl('svg', {
		width: sz,
		height: sz,
		viewBox: '0 0 24 24',
		fill: 'none',
		stroke: 'currentColor',
		'stroke-width': '1.5',
		'stroke-linecap': 'round',
		'stroke-linejoin': 'round',
		'aria-hidden': 'true'
	});
	paths.forEach(function (d) { svg.appendChild(svgEl('path', { d: d })); });
	return svg;
}

function dot(tone) {
	return E('span', { 'class': tone ? ('rnr-dot rnr-dot-' + tone) : 'rnr-dot', 'aria-hidden': 'true' });
}

function pill(text, tone, opts) {
	opts = opts || {};
	var cls = 'rnr-pill' + (tone ? (' rnr-pill-' + tone) : '');
	var kids = [];
	if (opts.dot !== false) kids.push(dot(tone));
	else if (opts.icon) kids.push(icon(opts.icon, 13));
	var str = String(text == null ? '' : text);
	kids.push(E('span', { 'class': 'rnr-pill-txt' }, [str]));
	var attrs = { 'class': cls };
	if (opts.title) attrs.title = opts.title;
	return E('span', attrs, kids);
}

function button(label, opts) {
	opts = opts || {};
	var cls = 'rnr-btn';
	if (opts.kind && opts.kind !== 'secondary') cls += ' rnr-btn-' + opts.kind;
	if (opts.small) cls += ' rnr-btn-sm';
	if (opts.className) cls += ' ' + opts.className;

	var attrs = { type: opts.type || 'button', 'class': cls };
	if (opts.disabled) attrs.disabled = 'disabled';
	if (opts.title) attrs.title = opts.title;
	if (opts.onClick) attrs.click = opts.onClick;

	var kids = [];
	if (opts.icon) kids.push(icon(opts.icon, opts.small ? 13 : 15));
	if (label != null && label !== '') kids.push(document.createTextNode(String(label)));
	return E('button', attrs, kids);
}

function toggleSwitch(checked, onChange, opts) {
	opts = opts || {};
	var isOn = !!checked;
	var disabled = !!opts.disabled;
	var node = E('button', {
		type: 'button',
		role: 'switch',
		'aria-checked': isOn ? 'true' : 'false',
		disabled: disabled ? 'disabled' : null,
		'class': 'rnr-switch' + (isOn ? ' is-on' : '') + (disabled ? ' is-disabled' : ''),
		click: function () {
			if (disabled) return;
			isOn = !isOn;
			node.setAttribute('aria-checked', isOn ? 'true' : 'false');
			if (node.classList) node.classList.toggle('is-on', isOn);
			if (onChange) onChange(isOn, node);
		}
	}, [
		E('span', { 'class': 'rnr-switch-track' }, [
			E('span', { 'class': 'rnr-switch-thumb' })
		]),
		opts.label ? E('span', {}, [String(opts.label)]) : ''
	]);
	return node;
}

function card(title, body, opts) {
	opts = opts || {};
	var cls = 'rnr-card' + (opts.compact ? ' rnr-card-compact' : '') + (opts.className ? (' ' + opts.className) : '');
	var kids = [];
	if (title || opts.badge || opts.actions) {
		var left = [];
		if (opts.icon) left.push(E('span', { 'class': 'rnr-card-icon' }, [icon(opts.icon, 16)]));
		var titleBlock = [E('h3', { 'class': 'rnr-card-title' }, [String(title || '')])];
		if (opts.subtitle) titleBlock.push(E('div', { 'class': 'rnr-card-sub' }, [String(opts.subtitle)]));
		left.push(E('div', {}, titleBlock));

		var right = [];
		if (opts.badge) right.push(opts.badge);
		if (Array.isArray(opts.actions)) opts.actions.forEach(function (a) { if (a) right.push(a); });

		kids.push(E('div', { 'class': 'rnr-card-head' }, [
			E('div', { 'class': 'rnr-card-title-wrap' }, left),
			right.length ? E('div', { 'class': 'rnr-actions' }, right) : ''
		]));
	}
	if (Array.isArray(body)) {
		body.forEach(function (b) { if (b != null && b !== '') kids.push(b); });
	} else if (body != null && body !== '') {
		kids.push(body);
	}
	return E('section', { 'class': cls }, kids);
}

function kpiCard(opts) {
	opts = opts || {};
	var kids = [
		E('div', { 'class': 'rnr-kpi-top' }, [
			E('span', { 'class': 'rnr-kpi-label' }, [String(opts.label || '')]),
			opts.badge || (opts.icon ? E('span', { 'class': 'rnr-card-icon' }, [icon(opts.icon, 15)]) : '')
		]),
		E('div', { 'class': 'rnr-kpi-val-row' }, [
			E('span', { 'class': 'rnr-kpi-val' }, [String(opts.value != null ? opts.value : '—')]),
			opts.unit ? E('span', { 'class': 'rnr-kpi-unit' }, [String(opts.unit)]) : ''
		])
	];
	if (opts.sub) {
		kids.push(E('div', { 'class': 'rnr-kpi-sub' }, [
			E('span', {}, [String(opts.sub)])
		]));
	}
	return E('div', { 'class': 'rnr-kpi' }, kids);
}

function kvList(rows) {
	return E('div', { 'class': 'rnr-kv' }, (rows || []).map(function (r) {
		return E('div', { 'class': 'rnr-kv-row' }, [
			E('span', { 'class': 'rnr-kv-key' }, [String(r[0])]),
			E('span', { 'class': 'rnr-kv-val' + (r[2] ? (' ' + r[2]) : '') }, [
				typeof r[1] === 'object' && r[1] !== null ? r[1] : String(r[1] != null ? r[1] : '—')
			])
		]);
	}));
}

function table(columns, rows, opts) {
	opts = opts || {};
	if (!rows || !rows.length)
		return E('div', { 'class': 'rnr-empty' }, [String(opts.emptyText || '—')]);
	var thead = E('thead', {}, [
		E('tr', {}, columns.map(function (c) {
			return E('th', { 'class': c.numeric ? 'rnr-num' : '' }, [String(c.label || '')]);
		}))
	]);
	var tbody = E('tbody', {}, rows.map(function (r) {
		return E('tr', {}, columns.map(function (c, idx) {
			var cell = Array.isArray(r) ? r[idx] : r[c.key];
			var cls = (c.numeric ? 'rnr-num' : '') + (c.mono ? ' rnr-mono' : '');
			return E('td', { 'class': cls.trim() }, [
				typeof cell === 'object' && cell !== null ? cell : String(cell != null ? cell : '—')
			]);
		}));
	}));
	return E('div', { 'class': 'rnr-table-wrap' }, [
		E('table', { 'class': 'rnr-table' }, [thead, tbody])
	]);
}

function notice(text, tone, opts) {
	opts = opts || {};
	var cls = 'rnr-notice' + (tone ? (' rnr-notice-' + tone) : '');
	var ic = opts.icon || (tone === 'err' || tone === 'warn' ? 'alert' : tone === 'ok' ? 'check' : 'activity');
	return E('div', { 'class': cls }, [
		E('span', { style: 'display:inline-flex;margin-top:2px;flex-shrink:0' }, [icon(ic, 15)]),
		E('div', {}, [typeof text === 'object' && text !== null ? text : String(text || '')])
	]);
}

function topologyFlow(nodes) {
	var kids = [];
	(nodes || []).forEach(function (n, idx) {
		if (idx > 0)
			kids.push(E('div', { 'class': 'rnr-topo-arrow' }, [icon('chevron-right', 16)]));
		kids.push(E('div', { 'class': 'rnr-topo-node' + (n.active ? ' is-active' : '') }, [
			E('div', { 'class': 'rnr-between', style: 'gap:6px' }, [
				E('span', { style: 'font-size:12px;font-weight:600;color:var(--rnr-text)' }, [String(n.title || '')]),
				n.tone ? dot(n.tone) : ''
			]),
			n.value ? E('div', { 'class': 'rnr-mono rnr-num', style: 'font-size:12px;color:var(--rnr-accent);font-weight:500' }, [String(n.value)]) : '',
			n.sub ? E('div', { style: 'font-size:11px;color:var(--rnr-text-3)' }, [String(n.sub)]) : ''
		]));
	});
	return E('div', { 'class': 'rnr-topo' }, kids);
}

function stackedBar(segments, total) {
	var t = Math.max(1, Number(total) || 1);
	var usedPct = 0;
	var segEls = [];

	(segments || []).forEach(function (seg) {
		var val = Math.max(0, Number(seg.value) || 0);
		if (!val) return;
		var segPct = Math.min(100 - usedPct, (val / t) * 100);
		if (segPct <= 0) return;
		var color = seg.tone ? ('var(--rnr-' + seg.tone + ')') : 'var(--rnr-accent-fill)';
		var style = 'width:' + segPct.toFixed(2) + '%;background:' + color;
		if (seg.opacity != null) style += ';opacity:' + String(seg.opacity);
		segEls.push(E('div', { 'class': 'rnr-bar-seg', style: style }));
		usedPct += segPct;
	});

	var bar = E('div', { 'class': 'rnr-bar-track', 'aria-hidden': 'true' }, segEls);
	var legendItems = (segments || []).map(function (seg) {
		var c = seg.tone ? ('var(--rnr-' + seg.tone + ')') : 'var(--rnr-accent-fill)';
		return E('span', { 'class': 'rnr-row', style: 'gap:6px;font-size:12px;color:var(--rnr-text-2)' }, [
			E('span', { 'class': 'rnr-dot', style: 'background:' + c }),
			E('span', {}, [String(seg.label || '')]),
			seg.text != null ? E('span', { 'class': 'rnr-num', style: 'color:var(--rnr-text);font-weight:500' }, [String(seg.text)]) : ''
		]);
	});

	return E('div', { 'class': 'rnr-bar-wrap' }, [
		bar,
		E('div', { 'class': 'rnr-row', style: 'gap:16px' }, legendItems)
	]);
}

/* Smooth cubic-Bezier SVG sparkline with non-scaling stroke & crisp hollow dot */
function sparkline(values, opts) {
	opts = opts || {};
	var pts = Array.isArray(values) ? values.filter(function (v) { return isFinite(Number(v)); }).map(Number) : [];
	if (pts.length < 2) pts = [0, 0];
	var w = 1000;
	var h = Math.max(16, Number(opts.height) || 44);
	var padY = Math.min(6, Math.max(4, Math.round(h * 0.12)));
	var minV = opts.min != null ? opts.min : Math.min.apply(null, pts);
	var maxV = opts.max != null ? opts.max : Math.max.apply(null, pts);
	if (maxV <= minV) maxV = minV + 1;

	var coords = pts.map(function (v, idx) {
		var x = (idx / (pts.length - 1)) * w;
		var y = padY + (1 - (v - minV) / (maxV - minV)) * (h - padY * 2);
		return [x, y];
	});

	var pathD = 'M' + coords[0][0].toFixed(1) + ',' + coords[0][1].toFixed(1);
	for (var i = 0; i < coords.length - 1; i++) {
		var p0 = coords[Math.max(0, i - 1)];
		var p1 = coords[i];
		var p2 = coords[i + 1];
		var p3 = coords[Math.min(coords.length - 1, i + 2)];
		var cp1x = p1[0] + (p2[0] - p0[0]) / 6;
		var cp1y = Math.max(padY, Math.min(h - padY, p1[1] + (p2[1] - p0[1]) / 6));
		var cp2x = p2[0] - (p3[0] - p1[0]) / 6;
		var cp2y = Math.max(padY, Math.min(h - padY, p2[1] - (p3[1] - p1[1]) / 6));
		pathD += ' C' + cp1x.toFixed(1) + ',' + cp1y.toFixed(1) + ' ' +
			cp2x.toFixed(1) + ',' + cp2y.toFixed(1) + ' ' +
			p2[0].toFixed(1) + ',' + p2[1].toFixed(1);
	}

	var areaD = pathD + ' L' + coords[coords.length - 1][0].toFixed(1) + ',' + (h - 1) +
		' L' + coords[0][0].toFixed(1) + ',' + (h - 1) + ' Z';
	var last = coords[coords.length - 1];
	var lastXPct = ((last[0] / w) * 100).toFixed(3) + '%';
	var lastYPct = ((last[1] / h) * 100).toFixed(3) + '%';
	var padYPct = ((padY / h) * 100).toFixed(2) + '%';
	var gradId = 'rnr-grad-' + (++svgIdSeq);
	var strokeColor = opts.color || 'var(--rnr-accent)';

	var defs = svgEl('defs', {}, [
		svgEl('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '0', y2: '1' }, [
			svgEl('stop', { offset: '0%', 'stop-color': strokeColor, 'stop-opacity': '0.18' }),
			svgEl('stop', { offset: '100%', 'stop-color': strokeColor, 'stop-opacity': '0' })
		])
	]);

	var svg = svgEl('svg', {
		'class': 'rnr-sparkline',
		viewBox: '0 0 ' + w + ' ' + h,
		preserveAspectRatio: 'none',
		'aria-hidden': 'true'
	}, [
		defs,
		svgEl('path', { d: areaD, fill: 'url(#' + gradId + ')' }),
		svgEl('path', {
			d: pathD,
			fill: 'none',
			stroke: strokeColor,
			'stroke-width': '1.75',
			'stroke-linecap': 'round',
			'stroke-linejoin': 'round',
			'vector-effect': 'non-scaling-stroke'
		})
	]);

	return E('div', { 'class': 'rnr-sparkline-wrap', style: 'height:' + h + 'px', 'aria-hidden': 'true' }, [
		E('div', { 'class': 'rnr-sparkline-stage' }, [
			svg,
			E('span', {
				'class': 'rnr-sparkline-guide',
				style: 'left:' + lastXPct + ';top:' + padYPct + ';border-left-color:' + strokeColor
			}),
			E('span', {
				'class': 'rnr-sparkline-dot',
				style: 'left:' + lastXPct + ';top:' + lastYPct + ';border-color:' + strokeColor
			})
		])
	]);
}

function fold(title, key, body, opts) {
	opts = opts || {};
	var storeKey = key ? ('rnr_fold_' + key) : null;
	var open = opts.defaultOpen === true;
	if (storeKey && typeof sessionStorage !== 'undefined') {
		try {
			var saved = sessionStorage.getItem(storeKey);
			if (saved === '1') open = true;
			else if (saved === '0') open = false;
		} catch (e) {}
	}
	var headLeft = E('span', { 'class': 'rnr-row', style: 'gap:8px' }, [
		opts.icon ? E('span', { 'class': 'rnr-card-icon' }, [icon(opts.icon, 15)]) : '',
		E('span', {}, [String(title || '')]),
		opts.badge || ''
	]);
	var det = E('details', {
		'class': 'rnr-fold',
		open: open ? 'open' : null,
		toggle: function () {
			if (storeKey && typeof sessionStorage !== 'undefined') {
				try { sessionStorage.setItem(storeKey, det.open ? '1' : '0'); } catch (e) {}
			}
		}
	}, [
		E('summary', { 'class': 'rnr-fold-head' }, [
			headLeft,
			E('span', { 'class': 'rnr-fold-chev' }, [icon('chevron-right', 15)])
		]),
		E('div', { 'class': 'rnr-fold-body' }, Array.isArray(body) ? body : [body])
	]);
	return det;
}

function downloadJson(obj, filename) {
	var blob = new Blob([JSON.stringify(obj, null, 2) + '\n'], { type: 'application/json' });
	var url = URL.createObjectURL(blob);
	var a = document.createElement('a');
	a.href = url;
	a.download = filename;
	document.body.appendChild(a);
	a.click();
	document.body.removeChild(a);
	setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
}

/* Normalize runner.cores[0..7] with defensive fallbacks */
function normalizeCores(res) {
	var rawCores = (res && res.runner && Array.isArray(res.runner.cores)) ? res.runner.cores : [];
	var fp = (res && res.fastpath) || {};
	var mode = (res && res.mode) || 'natc_fastpath';
	var map = {};
	rawCores.forEach(function (c) {
		if (c && c.id != null) map[c.id] = c;
	});

	var list = [];
	for (var id = 0; id < 8; id++) {
		var src = map[id] || {};
		var online = src.online != null ? !!src.online : !!src.en;
		var clockOn = src.clock_on != null ? !!src.clock_on : online;
		var isProt = src.protected != null ? !!src.protected : (id === 0);
		var defaultRoleId = id === 0
			? (fp.enabled ? 'natc_fastpath' : (mode === 'telemetry' ? 'telemetry' : 'host_bridge'))
			: (online ? (CORE_BOUND_ROLE[id] || 'idle') : 'idle');
		var roleId = (ROLE_LABEL_MAP[src.role] ? src.role : defaultRoleId);
		var stalls = src.stalls != null
			? (toNum(src.stalls) || 0)
			: ((toNum(src.ld_stall) || 0) + (toNum(src.acc_stall) || 0) + (toNum(src.ldio_stall) || 0) + (toNum(src.st_stall) || 0));
		var utilPct = null;
		if (online && clockOn) {
			if (isNum(src.util_pct))
				utilPct = Math.max(0, Math.min(100, src.util_pct));
			else
				utilPct = 0.0;
		}
		var pkts = src.pkts != null ? toNum(src.pkts)
			: (src.heartbeat != null ? toNum(src.heartbeat)
			: (id === 0 && online ? (toNum(fp.hits) || 0) + (toNum(fp.v6_hits) || 0) + (toNum(fp.miss) || 0) + (toNum(fp.nonip) || 0) : 0));
		var ops = src.ops != null ? toNum(src.ops) : (id === 0 ? (toNum(fp.hits) || 0) + (toNum(fp.v6_hits) || 0) : 0);
		var faults = src.faults != null ? (toNum(src.faults) || 0) : (toNum(src.overrun) || 0);
		var appName = src.app || (id === 0 ? (fp.fw_source || 'rnr_natc_fastpath') : roleId);
		var appState = src.app_state || (online ? (roleId === 'idle' ? 'idle' : 'active') : 'halted');

		var schVal = src.sch != null ? toNum(src.sch) : (online ? 4 : 0);
		var tmaskVal = src.tmask != null ? (toNum(src.tmask) || 0) : (online ? (id === 0 ? 3 : 1) : 0);
		var thrBound = src.threads_bound != null ? (toNum(src.threads_bound) || 0) : popcount16(tmaskVal);
		var poweredVal = src.powered != null ? !!src.powered : online;

		list.push({
			id: id,
			quad: src.quad != null ? src.quad : (id < 4 ? 0 : 1),
			present: src.present != null ? !!src.present : !!map[id],
			powered: poweredVal,
			en: !!src.en,
			online: online,
			clock_on: clockOn,
			protected: isProt,
			role_id: roleId,
			role: src.role || roleLabel(roleId),
			app: appName,
			app_state: appState,
			magic: src.magic || '0x00000000',
			util_pct: utilPct,
			hw_profiler: !!src.hw_profiler,
			ld_stall: toNum(src.ld_stall) || 0,
			acc_stall: toNum(src.acc_stall) || 0,
			ldio_stall: toNum(src.ldio_stall) || 0,
			st_stall: toNum(src.st_stall) || 0,
			jmp_miss: toNum(src.jmp_miss) || 0,
			pkts: pkts,
			heartbeat: pkts,
			ops: ops,
			faults: faults,
			stalls: stalls,
			stats: Array.isArray(src.stats) ? src.stats : [],
			csum: src.csum,
			aux0: src.aux0,
			aux1: src.aux1,
			aux2: src.aux2,
			exec_us: src.exec_us,
			pc: src.pc || (id === 0 ? fp.core0_pc : '0x0000'),
			ret: src.ret || '0x0000',
			thr: src.thr != null ? src.thr : 0,
			tmask: tmaskVal,
			threads_bound: thrBound,
			idle_nt: src.idle_nt != null ? src.idle_nt : 1,
			usec_val: src.usec_val,
			sch: schVal,
			sch_name: src.sch_name || (poweredVal ? (SCH_NAME_MAP[schVal] || '16SP') : 'BPCM_OFF'),
			detail: src.detail || ''
		});
	}
	return list;
}

function normalizeCluster(res, cores) {
	var cl = (res && res.cluster) || {};
	var fp = (res && res.fastpath) || {};
	var online = cores.filter(function (c) { return c.online; }).length;
	var utilVals = cores.filter(function (c) { return c.util_pct != null; }).map(function (c) { return c.util_pct; });
	var avgUtil = isNum(cl.avg_util_pct)
		? cl.avg_util_pct
		: (utilVals.length ? (utilVals.reduce(function (a, b) { return a + b; }, 0) / utilVals.length) : 0);

	var thrBound = 0, thrReady = 0, thrGated = 0;
	var q0On = 0, q1On = 0, q0B = 0, q1B = 0;
	cores.forEach(function (c) {
		var tb = c.threads_bound || 0;
		if (c.online) {
			if (c.quad === 0) q0On++; else q1On++;
		}
		if (c.quad === 0) q0B += tb; else q1B += tb;
		if (!c.powered) thrGated += 16;
		else { thrBound += tb; thrReady += (16 - tb); }
	});

	var psramKb = isNum(cl.sram_psram_kb) ? cl.sram_psram_kb : 256;
	var imemKb = isNum(cl.sram_imem_kb) ? cl.sram_imem_kb : 256;
	var dmemCtxKb = (isNum(cl.sram_dmem_kb) || isNum(cl.sram_ctx_kb))
		? ((cl.sram_dmem_kb || 0) + (cl.sram_ctx_kb || 0))
		: 148;
	var totalKb = isNum(cl.sram_total_kb) ? cl.sram_total_kb : (psramKb + imemKb + dmemCtxKb);

	return {
		soc: cl.soc || 'BCM68560_B1',
		arch: cl.arch || 'Runner GEN4 v41',
		quads_total: isNum(cl.quads_total) ? cl.quads_total : 2,
		cores_total: isNum(cl.cores_total) ? cl.cores_total : 8,
		cores_online: isNum(cl.cores_online) ? cl.cores_online : online,
		threads_per_core: isNum(cl.threads_per_core) ? cl.threads_per_core : 16,
		threads_total: isNum(cl.threads_total) ? cl.threads_total : 128,
		threads_bound: isNum(cl.threads_bound) ? cl.threads_bound : thrBound,
		threads_ready: isNum(cl.threads_ready) ? cl.threads_ready : thrReady,
		threads_gated: isNum(cl.threads_gated) ? cl.threads_gated : thrGated,
		quads: Array.isArray(cl.quads) && cl.quads.length === 2 ? cl.quads : [
			{ id: 0, base: '0x82d08400', cores_online: q0On, cores_total: 4, threads_bound: q0B, threads_total: 64, sram_kb: 202 },
			{ id: 1, base: '0x82d09400', cores_online: q1On, cores_total: 4, threads_bound: q1B, threads_total: 64, sram_kb: 202 }
		],
		clock_mhz: isNum(cl.clock_mhz) ? cl.clock_mhz : 1400,
		fw_name: cl.fw_name || fp.fw_source || 'rnr_natc_fastpath.bin',
		fw_bytes: isNum(cl.fw_bytes) ? cl.fw_bytes : 4976,
		fw_words: isNum(cl.fw_words) ? cl.fw_words : 1244,
		sram_psram_kb: psramKb,
		sram_imem_kb: imemKb,
		sram_dmem_ctx_kb: dmemCtxKb,
		sram_total_kb: totalKb,
		ddr_fpm_mb: isNum(cl.ddr_fpm_mb) ? cl.ddr_fpm_mb : 32,
		avg_util_pct: avgUtil,
		worker_ctrl_available: cl.worker_ctrl_available != null ? !!cl.worker_ctrl_available : true
	};
}

/* ==========================================================================
   Main View
   ========================================================================== */
return view.extend({
	render: function () {
		ensureCss();

		var cards = {};
		var lastKey = '';
		var lastRes = null;
		var prevCoreHb = {};
		var coreUnchanged = {};
		var coreUtilHistory = {};
		var natcTestBusy = false;
		var natcTestOutcome = null;
		var benchBusy = false;
		var profileBusy = false;
		var flowProto = 'all';
		var flowQuery = '';
		var lastFlows = [];
		var refreshInFlight = null;
		var pollFn = null;

		var headerSlot = E('div', {});
		var alertSlot = E('div', { 'class': 'rnr-stack' });
		var msgSlot = E('div', {});
		var topoSlot = E('div', {});
		var kpiSlot = E('div', {});
		var profileBenchSlot = E('div', {});
		var featSlot = E('div', {});
		var quad0MetaSlot = E('div', { 'class': 'rnr-row', style: 'gap:6px;flex-wrap:wrap' });
		var quad1MetaSlot = E('div', { 'class': 'rnr-row', style: 'gap:6px;flex-wrap:wrap' });
		var quad0Grid = E('div', { 'class': 'rnr-grid rnr-grid-4' });
		var quad1Grid = E('div', { 'class': 'rnr-grid rnr-grid-4' });
		var quadsSlot = E('div', { 'class': 'rnr-stack', style: 'gap:16px' }, [
			E('section', { 'class': 'rnr-quad-box' }, [
				E('div', { 'class': 'rnr-quad-head' }, [
					E('div', { 'class': 'rnr-card-title-wrap' }, [
						E('span', { 'class': 'rnr-card-icon' }, [icon('layers', 16)]),
						E('div', {}, [
							E('h3', { 'class': 'rnr-quad-title' }, [_('Runner Quad 0 · Cores 0–3 (64 HW Threads)')]),
							E('div', { 'class': 'rnr-quad-sub rnr-mono' }, [_('RNR_QUAD0 0x82d08400 · Primary Packet Pipeline (NATC / TX Burst Pacer / L7 DPI / 128-Slot RX Q0)')])
						])
					]),
					quad0MetaSlot
				]),
				quad0Grid
			]),
			E('section', { 'class': 'rnr-quad-box' }, [
				E('div', { 'class': 'rnr-quad-head' }, [
					E('div', { 'class': 'rnr-card-title-wrap' }, [
						E('span', { 'class': 'rnr-card-icon' }, [icon('layers', 16)]),
						E('div', {}, [
							E('h3', { 'class': 'rnr-quad-title' }, [_('Runner Quad 1 · Cores 4–7 (64 HW Threads)')]),
							E('div', { 'class': 'rnr-quad-sub rnr-mono' }, [_('RNR_QUAD1 0x82d09400 · L2 HASH FDB / 14-Check DoS Shield / IPTV M2U & VXLAN / 128-Slot RSS Q1')])
						])
					]),
					quad1MetaSlot
				]),
				quad1Grid
			])
		]);
		var packetPlaneSlot = E('div', { 'class': 'rnr-stack' });
		var accelSlot = E('div', {});
		var appStatsSlot = E('div', {});
		var flowTableSlot = E('div', {});
		var flowCountBadgeSlot = E('span', {});
		var portStripSlot = E('div', {});
		var diagSlot = E('div', {});

		/* Persistent input for Core 2 L7 DPI suffix rules (no focus loss on 3s poll) */
		var dpiRuleInput = E('input', {
			type: 'text',
			placeholder: _('Add suffix rule (e.g. netflix.com)…'),
			style: 'width:220px;max-width:100%'
		});

		function showGlobalMsg(text, tone) {
			dom.content(msgSlot, text ? notice(text, tone) : '');
		}

		function confirmModal(title, desc, confirmLabel, kind, onConfirm) {
			var okBtn = button(confirmLabel, {
				kind: kind || 'danger',
				onClick: function () {
					ui.hideModal();
					onConfirm();
				}
			});
			ui.showModal(title, [
				E('div', { 'class': 'ah-modal-body' }, [
					E('p', { style: 'margin:0;font-size:13px;color:var(--rnr-text-2);line-height:1.55' }, [desc]),
					E('div', { 'class': 'ah-modal-actions' }, [
						button(_('Cancel'), { onClick: ui.hideModal }),
						okBtn
					])
				])
			]);
		}

		function setCardMsg(st, text, tone) {
			if (st.msgTimer) {
				clearTimeout(st.msgTimer);
				st.msgTimer = null;
			}
			if (!text) {
				st.msg.textContent = '';
				st.msg.removeAttribute('title');
				st.msg.style.display = 'none';
				return;
			}
			st.msg.style.display = 'block';
			st.msg.textContent = text;
			st.msg.setAttribute('title', text);
			st.msg.style.color = tone === 'ok' ? 'var(--rnr-ok)' : (tone === 'err' ? 'var(--rnr-err)' : 'var(--rnr-text-3)');
			if (tone === 'ok') {
				st.msgTimer = setTimeout(function () {
					st.msgTimer = null;
					st.msg.textContent = '';
					st.msg.removeAttribute('title');
					st.msg.style.display = 'none';
				}, 6000);
			}
		}

		function setBusy(st, busy) {
			st.busy = busy;
			var isCore0 = st.id === 0;
			st.select.disabled = busy;
			st.applyBtn.disabled = busy;
			st.resetBtn.disabled = busy || isCore0;
			st.testBtn.disabled = busy || isCore0;
			st.powerBtn.disabled = busy || isCore0;
		}

		/* Sleep Idle Cores header action */
		var sleepBtn = button(_('Sleep Idle Cores'), {
			icon: 'power',
			onClick: function () {
				confirmModal(
					_('Sleep Idle Cores'),
					_('Halt all idle Runner worker cores (Cores 1–7) that are not actively serving a role? Core 0 fastpath stays protected.'),
					_('Sleep Now'),
					'danger',
					function () {
						sleepBtn.disabled = true;
						showGlobalMsg(_('Putting idle Runner cores to sleep…'), '');
						callSafe(callSleepIdleCores).then(function (r) {
							sleepBtn.disabled = false;
							if (r && r.ok) {
								var cnt = r.count != null ? r.count : (Array.isArray(r.halted) ? r.halted.length : 0);
								showGlobalMsg(cnt > 0
									? _('%d idle Runner core(s) halted cleanly').format(cnt)
									: _('No active idle worker core needed halting'), 'ok');
							} else {
								showGlobalMsg((r && (r.error || r.__rpcError)) || _('Failed to sleep idle cores'), 'err');
							}
							refresh();
						});
					}
				);
			}
		});

		/* 1. Clean Broadcom XRDP Header */
		function renderHeader(res, cluster) {
			var th = (res && res.sys && res.sys.thermals) || {};
			var badges = [
				pill(_('2×Quad · %d / %d Cores').format(cluster.cores_online, cluster.cores_total),
					cluster.cores_online > 0 ? 'ok' : 'warn'),
				pill(_('Bound %d / %d Threads').format(cluster.threads_bound, cluster.threads_total), 'accent'),
				pill(String(cluster.clock_mhz) + ' MHz', 'ok')
			];
			if (th.die_temp_c != null)
				badges.push(pill(_('SoC Die') + ' ' + th.die_temp_c.toFixed(1) + ' °C',
					th.die_temp_c >= 90 ? 'err' : (th.die_temp_c >= 75 ? 'warn' : 'ok')));

			dom.content(headerSlot, E('div', { 'class': 'rnr-header' }, [
				E('div', { 'class': 'rnr-header-main' }, [
					E('div', { 'class': 'rnr-header-icon' }, [icon('cpu', 18)]),
					E('div', { 'class': 'rnr-stack', style: 'gap:0' }, [
						E('h2', { 'class': 'rnr-title vt-repeat' }, [_('Runner Coprocessor')]),
						E('p', { 'class': 'rnr-subtitle' }, [
							_('%s XRDP %s · 2 Quads × 4 Cores × 16 HW Threads (128 Contexts)').format(cluster.soc, cluster.arch)
						])
					])
				]),
				E('div', { 'class': 'rnr-header-meta' }, badges.concat([
					sleepBtn,
					button(_('Refresh'), { icon: 'refresh', onClick: refresh })
				]))
			]));
		}

		function updateWatchdog(rec) {
			var id = rec.id;
			var pkts = isNum(rec.pkts) ? rec.pkts : 0;
			if (!rec.online || !rec.clock_on) {
				prevCoreHb[id] = null;
				coreUnchanged[id] = 0;
				return { state: 'off', pps: 0 };
			}
			var prev = prevCoreHb[id];
			var delta = (prev != null && pkts >= prev) ? (pkts - prev) : 0;
			var pps = Math.round(delta / POLL_SECONDS);
			prevCoreHb[id] = pkts;
			/* Packet-driven silicon engines sleep at 0% CPU between packets — only flag real HW faults.
			 * Core 0 (txfull tail-drops), Core 1 (CNPL red drops), Core 4 (MAC spoof alerts),
			 * and Core 5 (DoS mitigations) report normal datapath counters in rec.faults. */
			if (id > 0 && rec.magic && rec.magic !== '0x42434d36' && rec.magic !== '0x00000000')
				return { state: 'fault', pps: pps };
			if (id !== 0 && id !== 1 && id !== 4 && id !== 5 && rec.faults > 0)
				return { state: 'fault', pps: pps };
			return { state: delta > 0 ? 'active' : 'ready', pps: pps };
		}

		/* 3. Broadcom XRDP 2xQuad · 128-Thread Architecture & 3-Tier Memory Topology */
		function renderTopology(res, cluster, cores) {
			var natc = (res && res.natc) || {};
			var fp = (res && res.fastpath) || {};
			var ctrs0 = (res && res.natc_ctrs_tbl0) || {};
			var qm = (res && res.qm && res.qm.parsed) || {};
			var ifaces = (res && res.unimac && Array.isArray(res.unimac.interfaces)) ? res.unimac.interfaces : [];
			var upCount = ifaces.filter(function (i) { return !!(i && i.carrier); }).length;
			var totalPorts = ifaces.length || 4;
			var activeFlows = toNum(natc.active_flows) || 0;
			var drops = (toNum(fp.txfull) || 0) + (toNum(qm.wred_drops) || 0) + (toNum(qm.fpm_congest_drops) || 0);

			var flowNodes = [
				{
					title: 'UNIMAC / BBH_RX',
					value: upCount > 0 ? _('%d Ports Up').format(upCount) : _('%d Physical Ports').format(totalPorts),
					sub: 'YT8821C 2.5G + 3×1G EGPHY',
					tone: upCount > 0 ? 'ok' : '',
					active: upCount > 0
				},
				{
					title: 'DSPTCHR / REORDER / SBPM',
					value: _('32 VIQ · 1,024 Reorder'),
					sub: _('255.5 KiB PSRAM · 2,044×128B BNs'),
					tone: 'ok',
					active: !!(res && res.driver_loaded)
				},
				{
					title: _('2×Runner Quad · 128 Threads'),
					value: _('%d/8 Cores · %d/128 Bound').format(cluster.cores_online, cluster.threads_bound),
					sub: _('Quad 0 (C0–3 · 64T) + Quad 1 (C4–7 · 64T)'),
					tone: cluster.cores_online > 0 ? 'accent' : 'warn',
					active: cluster.cores_online > 0
				},
				{
					title: _('BBUS Shared Accelerators'),
					value: _('NATC %d · HASH 2K · CNPL 96').format(activeFlows),
					sub: _('Tbl0 v4 + Tbl1 v6 · TCAM · QM 160Q'),
					tone: natc.tables_ready ? 'ok' : 'warn',
					active: !!natc.tables_ready
				}
			];

			/* Clean 2xQuad 128-Thread Allocation Summary (smooth continuous bars + active thread chips, zero grid clutter) */
			function buildQuadSummary(qIdx, titleTxt, qCores) {
				var qOnline = qCores.filter(function (c) { return c.online; }).length;
				var qBound = qCores.reduce(function (a, c) { return a + (c.threads_bound || 0); }, 0);
				var qReady = qCores.reduce(function (a, c) { return a + (c.powered ? (16 - (c.threads_bound || 0)) : 0); }, 0);
				var qGated = 64 - qBound - qReady;
				var boundPct = Math.max(qBound > 0 ? 4 : 0, (qBound / 64) * 100);
				var readyPct = Math.max(0, Math.min(100 - boundPct, (qReady / 64) * 100));

				var chips = qCores.map(function (c) {
					var activeList = [];
					for (var t = 0; t < 16; t++) {
						if ((c.tmask || 0) & (1 << t)) activeList.push('T' + t);
					}
					var txt = !c.powered
						? ('C' + c.id + ' · ' + _('Off'))
						: (activeList.length ? ('C' + c.id + ' ' + activeList.join('·') + ' (' + (c.sch_name || '16SP') + ')') : ('C' + c.id + ' · ' + _('Standby')));
					return E('span', {
						'class': 'rnr-qsum-chip' + (!c.powered ? ' is-off' : ''),
						title: _('Core %d · %s · %d/16 HW Threads Bound').format(c.id, roleLabel(c.role_id, c.role), c.threads_bound || 0)
					}, [
						dot(c.online ? 'ok' : ''),
						document.createTextNode(txt)
					]);
				});

				return E('div', { 'class': 'rnr-qsum-card' }, [
					E('div', { 'class': 'rnr-between', style: 'gap:8px;flex-wrap:wrap' }, [
						E('span', { 'class': 'rnr-mono', style: 'font-size:12px;font-weight:600;color:var(--rnr-text)' }, [titleTxt]),
						E('span', { 'class': 'rnr-mono', style: 'font-size:11px;color:var(--rnr-text-2)' }, [
							_('%d/4 Cores · %d/64T Bound · %d Standby · %d Off').format(qOnline, qBound, qReady, qGated)
						])
					]),
					E('div', { 'class': 'rnr-qsum-bar', 'aria-hidden': 'true' }, [
						boundPct > 0 ? E('div', { 'class': 'rnr-qsum-seg-bound', style: 'width:' + boundPct.toFixed(1) + '%' }) : '',
						readyPct > 0 ? E('div', { 'class': 'rnr-qsum-seg-ready', style: 'width:' + readyPct.toFixed(1) + '%' }) : ''
					]),
					E('div', { 'class': 'rnr-qsum-chips' }, chips)
				]);
			}

			var quadSummaryBox = E('div', { 'class': 'rnr-qsum-grid' }, [
				buildQuadSummary(0, 'Quad 0 · 0x82d08400 (64T)', cores.slice(0, 4)),
				buildQuadSummary(1, 'Quad 1 · 0x82d09400 (64T)', cores.slice(4, 8))
			]);

			var memSegs = [
				{ label: 'SBPM PSRAM (0x82600000)', value: cluster.sram_psram_kb, text: '255.5 KiB', tone: 'accent' },
				{ label: '8× IMEM (32K/Core)', value: cluster.sram_imem_kb, text: fmtNum(cluster.sram_imem_kb) + ' KiB', tone: 'ok' },
				{ label: _('8× DMEM + CNTXT + PRED (18.5K/Core)'), value: cluster.sram_dmem_ctx_kb, text: fmtNum(cluster.sram_dmem_ctx_kb) + ' KiB', tone: 'warn', opacity: 0.85 }
			];

			var memBox = E('div', {
				'class': 'rnr-stack',
				style: 'gap:8px;padding:10px 12px;border-radius:10px;background:var(--rnr-elevated)'
			}, [
				E('div', { 'class': 'rnr-between', style: 'flex-wrap:wrap;gap:8px' }, [
					E('span', { style: 'font-size:12px;font-weight:600;color:var(--rnr-text)' }, [
						_('3-Tier Silicon Memory Hierarchy (%s KiB On-Chip + %d MiB FPM DDR3)').format(fmtNum(cluster.sram_total_kb), cluster.ddr_fpm_mb || 32)
					]),
					E('span', { 'class': 'rnr-mono', style: 'font-size:11.5px;color:var(--rnr-text-3)' }, [
						_('NATC Cache Hits %s · Fastpath Hits %s · Drops %s').format(
							fmtNum(ctrs0.cache_hit),
							fmtNum(fp.hits),
							fmtNum(drops)
						)
					])
				]),
				stackedBar(memSegs, cluster.sram_total_kb)
			]);

			dom.content(topoSlot, card(_('Broadcom XRDP 2×Quad · 128-Thread Topology & Memory Hierarchy'), [
				topologyFlow(flowNodes),
				quadSummaryBox,
				memBox
			], { compact: true, icon: 'layers' }));
		}

		/* 4. Four Broadcom-Native KPI Summary Cards */
		function renderKpis(res, cluster, wdogOkCount, activeCount) {
			var fp = (res && res.fastpath) || {};
			var sbpm = (res && res.sbpm && res.sbpm.parsed) || {};
			var glBac = toNum(sbpm.gl_bac);
			var hits = toNum(fp.hits) || 0;
			var miss = toNum(fp.miss) || 0;
			var hitRate = (hits + miss) > 0 ? ((hits / (hits + miss)) * 100).toFixed(1) + '%' : '—';
			var denom = activeCount > 0 ? activeCount : cluster.cores_total;
			var q0 = cluster.quads[0] || { cores_online: 0, cores_total: 4 };
			var q1 = cluster.quads[1] || { cores_online: 0, cores_total: 4 };

			dom.content(kpiSlot, E('div', { 'class': 'rnr-grid rnr-grid-4' }, [
				kpiCard({
					label: _('Dual-Quad Online Cores'),
					value: cluster.cores_online,
					unit: '/ ' + cluster.cores_total,
					icon: 'cpu',
					sub: _('Quad 0: %d/4 · Quad 1: %d/4 · %d MHz').format(q0.cores_online, q1.cores_online, cluster.clock_mhz)
				}),
				kpiCard({
					label: _('128 HW Thread Contexts'),
					value: cluster.threads_bound,
					unit: '/ ' + cluster.threads_total,
					icon: 'layers',
					sub: _('%d 0-Cycle Standby · %d BPCM Off · 16T/Core').format(cluster.threads_ready, cluster.threads_gated)
				}),
				kpiCard({
					label: _('On-Chip + DDR3 HW Pools'),
					value: fmtNum(cluster.sram_total_kb) + ' KiB',
					icon: 'server',
					sub: _('+32 MiB FPM DDR3 TX · SBPM Used %s').format(glBac !== null ? fmtNum(glBac) : '—')
				}),
				kpiCard({
					label: _('HW Profiler Avg Load'),
					value: cluster.avg_util_pct.toFixed(1) + '%',
					icon: 'activity',
					sub: _('%d/%d Packet Engines Ready · Hit Rate %s').format(wdogOkCount, denom, hitRate)
				})
			]));
		}

		/* 4b. Cluster Scenario Profiles & On-Demand Core 7 Silicon Benchmark */
		function applyProfile(profId) {
			if (profileBusy) return;
			profileBusy = true;
			showGlobalMsg(_('Switching cluster profile to %s…').format(profId), '');
			callSafe(function () { return callSetProfile(profId); }).then(function (r) {
				profileBusy = false;
				if (r && r.ok)
					showGlobalMsg(_('Cluster profile switched to %s').format(profId), 'ok');
				else
					showGlobalMsg((r && (r.error || r.__rpcError)) || _('Profile switch failed'), 'err');
				refresh();
			});
		}

		function triggerBench() {
			if (benchBusy) return;
			benchBusy = true;
			showGlobalMsg(_('Waking Core 7 via BPCM and running silicon ALU + NATC benchmark…'), '');
			if (lastRes) renderProfileBench(lastRes, normalizeCores(lastRes));
			callSafe(function () { return callRunBench(7); }).then(function (r) {
				benchBusy = false;
				if (r && r.ok)
					showGlobalMsg(_('Core 7 silicon benchmark passed (auto-returned to BPCM sleep)'), 'ok');
				else
					showGlobalMsg((r && (r.error || r.__rpcError)) || _('Core 7 silicon benchmark failed'), 'err');
				refresh();
			});
		}

		function renderProfileBench(res, cores) {
			var driverLoaded = !!(res && res.driver_loaded);
			var curProf = (res && res.profile) || 'balanced';
			var bench = (res && res.bench) || {};
			var c0 = cores && cores[0];
			var hwProfActive = !!(c0 && c0.hw_profiler);

			var profDefs = [
				{ id: 'balanced',    title: _('2.5G Balanced'),     desc: _('Cores 0–4 active (NATC + Burst Pacer/QoS + L7 DPI + 128-Slot RX Q0 + HASH FDB), Cores 5–7 BPCM off') },
				{ id: 'performance', title: _('Full Performance'),  desc: _('All 8/8 cores active (+ 14-Check DoS Shield + IPTV M2U/VXLAN + Core 7 Dual-CPU RX RSS Q1 + QUIC HW drop)') },
				{ id: 'eco',         title: _('Fanless Eco'),       desc: _('Core 0 only, Cores 1–7 BPCM zero-leak off') }
			];

			var profBtns = E('div', { 'class': 'rnr-grid rnr-grid-3', style: 'gap:10px' }, profDefs.map(function (p) {
				var active = curProf === p.id;
				return E('div', {
					'class': 'rnr-feat-card',
					style: active ? 'border-color:var(--rnr-accent);background:var(--rnr-accent-bg)' : ''
				}, [
					E('div', { 'class': 'rnr-between', style: 'gap:8px' }, [
						E('span', { style: 'font-size:13px;font-weight:600;color:var(--rnr-text)' }, [p.title]),
						active
							? pill(_('Active'), 'ok')
							: button(_('Apply'), {
								small: true,
								disabled: !driverLoaded || profileBusy,
								onClick: function () { applyProfile(p.id); }
							})
					]),
					E('div', { style: 'font-size:11.5px;color:var(--rnr-text-3);line-height:1.4' }, [p.desc])
				]);
			}));

			var benchBody;
			if (bench.valid) {
				var mpps1 = (bench.natc_kpps_1c / 1000).toFixed(2);
				var mpps4 = ((bench.natc_kpps_1c * 4) / 1000).toFixed(2);
				benchBody = E('div', { 'class': 'rnr-grid rnr-grid-4', style: 'gap:10px' }, [
					kpiCard({
						label: _('Core 7 ALU / Bitfield'),
						value: fmtNum(bench.alu_mips),
						unit: 'MIPS',
						sub: _('%s ops · %s µs').format(fmtNum(bench.alu_ops), fmtNum(bench.alu_us))
					}),
					kpiCard({
						label: _('NATC Dual-Stack Latency'),
						value: fmtNum(bench.natc_ns),
						unit: _('ns/lkp'),
						sub: _('%s lookups · %s faults').format(fmtNum(bench.natc_lookups), fmtNum(bench.faults))
					}),
					kpiCard({
						label: _('NATC Projected Rate'),
						value: mpps1,
						unit: 'Mpps',
						sub: _('4-Core Pool ~%s Mpps').format(mpps4)
					}),
					kpiCard({
						label: _('Silicon Proof'),
						value: bench.pass ? _('PASS') : _('FAIL'),
						badge: pill(_('Auto BPCM Off'), 'accent', { dot: false }),
						sub: _('v4 %s · v6 %s · %s').format(fmtNum(bench.natc_v4_hits), fmtNum(bench.natc_v6_hits), bench.alu_csum || '—')
					})
				]);
			} else {
				benchBody = E('div', { style: 'font-size:12px;color:var(--rnr-text-3);padding:4px 2px' }, [
					_('Click Run Core 7 Silicon Bench to wake Core 7 on demand, measure real ALU MIPS and dual-stack NATC lookup latency, then automatically return Core 7 to BPCM power-gated sleep.')
				]);
			}

			var benchBar = E('div', {
				'class': 'rnr-stack',
				style: 'gap:10px;padding:10px 12px;border-radius:8px;background:var(--rnr-elevated)'
			}, [
				E('div', { 'class': 'rnr-between', style: 'flex-wrap:wrap;gap:8px' }, [
					E('div', { 'class': 'rnr-row', style: 'gap:8px;flex-wrap:wrap' }, [
						E('span', { style: 'font-size:12.5px;font-weight:600;color:var(--rnr-text)' }, [_('Core 7 On-Demand Silicon Benchmark')]),
						pill(hwProfActive ? _('HW Cycle Profiler Active') : _('HW Profiler Standby'), hwProfActive ? 'ok' : '')
					]),
					button(benchBusy ? _('Running…') : _('Run Core 7 Silicon Bench'), {
						small: true,
						icon: 'activity',
						disabled: !driverLoaded || benchBusy,
						onClick: triggerBench
					})
				]),
				benchBody
			]);

			dom.content(profileBenchSlot, card(_('Cluster Profiles & Core 7 Silicon Verification'), [
				profBtns,
				benchBar
			], {
				compact: true,
				icon: 'cpu',
				subtitle: _('Switch 8-core BPCM power profiles or wake Core 7 on demand for ALU & dual-stack NATC verification (auto BPCM-OFF)')
			}));
		}

		/* 5. Offload Features & Role Control Card (7 sleek mini-cards) */
		function renderFeatureStrip(res) {
			var driverLoaded = !!(res && res.driver_loaded);
			var masterOn = !!(res && res.enabled);
			var features = (res && Array.isArray(res.features)) ? res.features : [];

			var items = [{
				isMaster: true,
				id: 'master_fastpath',
				label: _('NATC Hardware Fastpath'),
				desc: _('Master Core 0 NATC fastpath & nftables TC_SETUP_FT switch'),
				enabled: masterOn,
				tag: 'FP_EN'
			}];

			features.forEach(function (f) {
				var loc = FEATURE_I18N[f.id] || {};
				items.push({
					isMaster: false,
					id: f.id,
					label: loc.name || f.name,
					desc: loc.desc || f.desc,
					enabled: !!f.enabled,
					tag: _('Bit %s').format(f.bit != null ? f.bit : 0)
				});
			});

			var miniCards = items.map(function (it) {
				var sw = toggleSwitch(it.enabled, function (nextOn) {
					showGlobalMsg(_('Applying %s…').format(it.label), '');
					var rpcCall = it.isMaster
						? function () { return callSetEnabled(nextOn); }
						: function () { return callSetFeature(it.id, nextOn); };
					callSafe(rpcCall).then(function (r) {
						if (r && r.ok) {
							showGlobalMsg(it.label + ': ' + (nextOn ? _('Enabled') : _('Disabled')), 'ok');
						} else {
							showGlobalMsg((r && (r.error || r.__rpcError)) || _('Update failed'), 'err');
						}
						refresh();
					});
				}, { disabled: !driverLoaded });

				return E('div', { 'class': 'rnr-feat-card' }, [
					E('div', { 'class': 'rnr-between', style: 'gap:8px' }, [
						E('span', { style: 'font-size:13px;font-weight:600;color:var(--rnr-text)' }, [it.label]),
						sw
					]),
					E('div', { style: 'font-size:11px;color:var(--rnr-text-3);line-height:1.38' }, [it.desc]),
					E('div', { 'class': 'rnr-between', style: 'margin-top:auto' }, [
						pill(it.enabled ? _('Core 0') : _('Off'), it.enabled ? 'accent' : ''),
						E('span', { 'class': 'rnr-mono', style: 'font-size:11px;color:var(--rnr-text-3)' }, [it.tag])
					])
				]);
			});

			dom.content(featSlot, card(_('Offload Features & Role Control'), [
				E('div', { 'class': 'rnr-feat-grid' }, miniCards)
			], {
				compact: true,
				icon: 'sliders',
				subtitle: _('Toggle BCM68560_B1 NATC hardware offload capabilities and Core 0 fastpath master switch')
			}));
		}

		/* 6. Quad-Grouped Runner Core Cards with Clean Thread Allocation Strip (built ONCE, updated in-place) */
		function buildCoreCard(rec) {
			var st = {
				id: rec.id,
				selectDirty: false,
				busy: false,
				lastRec: null
			};

			st.rolePillSlot = E('span', {});
			st.stateRow = E('div', { 'class': 'rnr-row', style: 'gap:5px;flex-wrap:nowrap;overflow:hidden' });
			st.thrChips = E('div', { 'class': 'rnr-thr-chips' });
			st.thrMeta = E('span', { 'class': 'rnr-mono', style: 'font-size:10.5px;color:var(--rnr-text-3);white-space:nowrap;flex-shrink:0' }, '0/16');
			st.thrBarFill = E('div', { 'class': 'rnr-thr-bar-fill', style: 'width:0%' });
			st.thrWrap = E('div', { 'class': 'rnr-thr-strip' }, [
				E('div', { 'class': 'rnr-thr-top' }, [
					st.thrChips,
					st.thrMeta
				]),
				E('div', { 'class': 'rnr-thr-bar', 'aria-hidden': 'true' }, [st.thrBarFill])
			]);
			st.utilVal = E('span', { 'class': 'rnr-num', style: 'font-size:19px;font-weight:600;color:var(--rnr-text)' }, '—');
			st.wdogStatus = E('span', {
				'class': 'rnr-row',
				style: 'gap:5px;flex-wrap:nowrap;font-size:11px;font-weight:500;white-space:nowrap;cursor:help;color:var(--rnr-text-3)'
			});
			st.sparkSlot = E('div', {});
			st.kvSlot = E('div', {});
			st.msg = E('div', { 'class': 'rnr-core-msg', style: 'display:none' });

			var roleOpts = coreRoleOptions(rec.id);
			st.select = E('select', { style: 'flex:1 1 auto;min-width:0' }, roleOpts.map(function (o) {
				return E('option', { value: o.id }, [o.label]);
			}));
			st.select.addEventListener('change', function () {
				var dirty = st.lastRec ? (st.select.value !== st.lastRec.role_id) : true;
				st.selectDirty = dirty;
				if (st.applyBtn && st.applyBtn.classList)
					st.applyBtn.classList.toggle('rnr-btn-primary', dirty);
			});

			st.applyBtn = button(_('Apply'), {
				small: true,
				onClick: function () {
					if (st.busy) return;
					var role = st.select.value;
					setBusy(st, true);
					setCardMsg(st, _('Applying role…'), '');
					callSafe(function () { return callSetCoreRole(st.id, role); }).then(function (r) {
						setBusy(st, false);
						if (r && r.ok) {
							st.selectDirty = false;
							if (st.applyBtn && st.applyBtn.classList)
								st.applyBtn.classList.remove('rnr-btn-primary');
							setCardMsg(st, _('Core %d role set to %s').format(st.id, roleLabel(role)), 'ok');
							refresh();
						} else {
							setCardMsg(st, (r && (r.error || r.__rpcError)) || _('Role update failed'), 'err');
						}
					});
				}
			});

			st.resetBtn = button(_('Reset'), {
				small: true,
				icon: 'refresh',
				disabled: rec.id === 0,
				title: rec.id === 0 ? _('Core 0 fastpath is protected') : _('Reset Runner core'),
				onClick: function () {
					if (st.busy || st.id === 0) return;
					confirmModal(
						_('Reset Core %d').format(st.id),
						_('Reset Runner Core %d now? Its current worker microcode will re-initialize.').format(st.id),
						_('Reset'),
						'danger',
						function () {
							setBusy(st, true);
							setCardMsg(st, _('Resetting core…'), '');
							callSafe(function () { return callCoreAction(st.id, 'reset'); }).then(function (r) {
								setBusy(st, false);
								if (r && r.ok) {
									prevCoreHb[st.id] = null;
									coreUnchanged[st.id] = 0;
									setCardMsg(st, _('Core reset completed'), 'ok');
									refresh();
								} else {
									setCardMsg(st, (r && (r.error || r.__rpcError)) || _('Reset failed'), 'err');
								}
							});
						}
					);
				}
			});

			st.testBtn = button(_('Self-Test'), {
				small: true,
				icon: 'activity',
				disabled: rec.id === 0,
				title: rec.id === 0 ? _('Use NATC Hardware Self-Test for Core 0') : _('Run worker core self-test'),
				onClick: function () {
					if (st.busy || st.id === 0) return;
					confirmModal(
						_('Core %d Self-Test').format(st.id),
						_('Run pure-source ALU & heartbeat verification on Runner Core %d?').format(st.id),
						_('Run Test'),
						'primary',
						function () {
							setBusy(st, true);
							setCardMsg(st, _('Running core self-test…'), '');
							callSafe(function () { return callCoreAction(st.id, 'selftest'); }).then(function (r) {
								setBusy(st, false);
								if (r && r.ok && r.passed !== false) {
									var parts = [];
									if (r.exec_us != null) parts.push(r.exec_us + ' µs');
									if (r.csum != null) parts.push(_('Checksum') + ' ' + fmtCompactHex(r.csum));
									if (r.hb_delta != null) parts.push('HB +' + r.hb_delta);
									setCardMsg(st, parts.length
										? _('Self-test passed (%s)').format(parts.join(' · '))
										: (r.output || _('Self-test passed')), 'ok');
								} else {
									setCardMsg(st, (r && (r.error || r.output || r.__rpcError)) || _('Self-test failed'), 'err');
								}
								refresh();
							});
						}
					);
				}
			});

			st.powerBtn = button(rec.id === 0 ? _('Protected') : _('Start'), {
				small: true,
				icon: 'power',
				disabled: rec.id === 0,
				onClick: function () {
					if (st.busy || st.id === 0 || !st.lastRec) return;
					var haltNow = !!st.lastRec.online;
					var action = haltNow ? 'halt' : 'start';
					confirmModal(
						haltNow ? _('Sleep Core %d').format(st.id) : _('Start Core %d').format(st.id),
						haltNow
							? _('Halt Runner Core %d and put it into sleep state?').format(st.id)
							: _('Wake and start Runner Core %d with its assigned microcode?').format(st.id),
						haltNow ? _('Sleep') : _('Start'),
						haltNow ? 'danger' : 'primary',
						function () {
							setBusy(st, true);
							setCardMsg(st, haltNow ? _('Halting core…') : _('Starting core…'), '');
							callSafe(function () { return callCoreAction(st.id, action); }).then(function (r) {
								setBusy(st, false);
								if (r && r.ok) {
									setCardMsg(st, haltNow ? _('Core halted') : _('Core started'), 'ok');
									refresh();
								} else {
									setCardMsg(st, (r && (r.error || r.__rpcError)) || _('Action failed'), 'err');
								}
							});
						}
					);
				}
			});

			st.root = E('section', { 'class': 'rnr-card rnr-card-compact rnr-core-card' }, [
				E('div', { 'class': 'rnr-card-head rnr-core-head' }, [
					E('div', { 'class': 'rnr-card-title-wrap' }, [
						E('span', { 'class': 'rnr-card-icon' }, [icon('cpu', 15)]),
						E('h3', { 'class': 'rnr-card-title rnr-num' }, [_('Core %d').format(rec.id)])
					]),
					st.rolePillSlot
				]),
				st.stateRow,
				st.thrWrap,
				E('div', { 'class': 'rnr-stack', style: 'gap:3px' }, [
					E('div', { 'class': 'rnr-between', style: 'gap:6px' }, [
						E('span', { style: 'font-size:11px;color:var(--rnr-text-3);text-transform:uppercase;letter-spacing:0.04em;white-space:nowrap' }, [_('Core Load')]),
						st.wdogStatus
					]),
					st.utilVal,
					st.sparkSlot
				]),
				st.kvSlot,
				E('div', { 'class': 'rnr-stack rnr-core-ctl', style: 'gap:8px' }, [
					E('div', { 'class': 'rnr-row', style: 'flex-wrap:nowrap' }, [st.select, st.applyBtn]),
					E('div', { 'class': 'rnr-row', style: 'gap:6px;flex-wrap:nowrap' }, [st.resetBtn, st.testBtn, st.powerBtn])
				]),
				st.msg
			]);

			cards[rec.id] = st;
			return st.root;
		}

		function updateCoreCard(st, rec, meta) {
			st.lastRec = rec;
			var isActiveRole = rec.online && rec.role_id !== 'idle';
			var roleTxt = roleLabel(rec.role_id, rec.role);
			dom.content(st.rolePillSlot, pill(roleTxt, isActiveRole ? 'accent' : '', { title: roleTxt }));

			var isBpcmOff = rec.id > 0 && rec.powered === false;
			var schTxt = rec.powered ? (rec.sch_name || '16SP') : _('Zero Leakage');
			var pcTxt = rec.online ? ('PC ' + (rec.pc || '0x0000')) : (isBpcmOff ? _('Gated') : _('Halted'));
			dom.content(st.stateRow, [
				pill(rec.online ? _('Online') : (isBpcmOff ? _('BPCM Off') : _('Offline')), rec.online ? 'ok' : (isBpcmOff ? 'accent' : '')),
				pill(schTxt, rec.online ? 'accent' : '', { dot: false, title: _('Hardware Scheduler Policy (RNR_SCH_CFG)') }),
				pill(pcTxt, '', { dot: false, title: _('Current HW Thread & Program Counter (RNR_PC_STS)') })
			]);

			/* Update clean single-line HW thread allocation strip (active tags + standby count + smooth 3px bar) */
			var tb = rec.threads_bound || 0;
			var chipNodes = [];
			if (!rec.powered) {
				chipNodes.push(E('span', { 'class': 'rnr-thr-rest' }, [_('16 HW Threads Gated')]));
				st.thrMeta.textContent = '0 / 16T';
				st.thrBarFill.style.width = '0%';
			} else {
				for (var t = 0; t < 16; t++) {
					if ((rec.tmask || 0) & (1 << t)) {
						var isRun = rec.online && (t === (rec.thr || 0) || (rec.id === 0 && t === 0));
						chipNodes.push(E('span', {
							'class': 'rnr-thr-tag ' + (isRun ? 'is-run' : 'is-bound'),
							title: threadTaskDesc(rec, t)
						}, ['T' + t]));
					}
				}
				var freeCnt = Math.max(0, 16 - tb);
				chipNodes.push(E('span', {
					'class': 'rnr-thr-rest',
					title: _('%d standby 96B CNTXT hardware slots ready for zero-cycle switch').format(freeCnt)
				}, [_('+%d standby').format(freeCnt)]));
				st.thrMeta.textContent = tb + ' / 16T';
				st.thrBarFill.style.width = Math.max(tb > 0 ? 8 : 0, (tb / 16) * 100).toFixed(1) + '%';
			}
			dom.content(st.thrChips, chipNodes);

			var utilPct = meta ? meta.utilPct : rec.util_pct;
			var wdogState = meta ? meta.wdogState : 'off';
			var pps = meta ? (meta.pps || 0) : 0;
			var pkts = rec.pkts;

			if (!rec.online || !rec.clock_on) {
				st.utilVal.textContent = '—';
				st.utilVal.style.color = 'var(--rnr-text-3)';
			} else if (utilPct != null) {
				st.utilVal.textContent = utilPct.toFixed(1) + '%';
				st.utilVal.style.color = 'var(--rnr-text)';
			} else {
				st.utilVal.textContent = '—';
				st.utilVal.style.color = 'var(--rnr-text-3)';
			}

			st.wdogStatus.setAttribute('title', _('Packets handled: %s').format(pkts != null ? fmtNum(pkts) : '—'));
			if (wdogState === 'active') {
				st.wdogStatus.style.color = 'var(--rnr-ok)';
				dom.content(st.wdogStatus, [dot('ok'), document.createTextNode(
					pps > 0 ? _('Processing · +%s/s').format(fmtNum(pps)) : _('Processing')
				)]);
			} else if (wdogState === 'ready') {
				st.wdogStatus.style.color = 'var(--rnr-ok)';
				dom.content(st.wdogStatus, [dot('ok'), document.createTextNode(_('Packet-Driven Ready'))]);
			} else if (wdogState === 'fault') {
				st.wdogStatus.style.color = 'var(--rnr-err)';
				dom.content(st.wdogStatus, [dot('err'), document.createTextNode(_('Engine Fault'))]);
			} else {
				st.wdogStatus.style.color = 'var(--rnr-text-3)';
				dom.content(st.wdogStatus, [dot(''), document.createTextNode(_('Stopped'))]);
			}

			var hist = coreUtilHistory[rec.id];
			if (!Array.isArray(hist)) {
				hist = [];
				coreUtilHistory[rec.id] = hist;
			}
			hist.push(utilPct != null ? utilPct : 0);
			if (hist.length > 18) hist.shift();
			var sparkPts = hist.length >= 2 ? hist : [hist[0], hist[0]];

			var strokeColor = wdogState === 'fault'
				? 'var(--rnr-err)'
				: (isActiveRole ? 'var(--rnr-accent)' : 'var(--rnr-text-3)');
			dom.content(st.sparkSlot, sparkline(sparkPts, { color: strokeColor, height: 36, min: 0, max: 100 }));

			var faultLabel = rec.id === 0 ? _('Stalls / Tail-Drops')
				: (rec.role_id === 'tx_qos_engine' ? _('Stalls / Red-Drops')
				: (rec.role_id === 'hash_l2_fdb' ? _('Stalls / Spoof Alerts')
				: (rec.role_id === 'dos_shield' ? _('Stalls / Mitigations')
				: _('Stalls / Faults'))));

			var stallTip = _('Pipeline Stalls (RNR_STALL_CNT1/2) · LD %s · ACC %s · IO %s · ST %s · JMP Miss %s').format(
				fmtNum(rec.ld_stall || 0), fmtNum(rec.acc_stall || 0),
				fmtNum(rec.ldio_stall || 0), fmtNum(rec.st_stall || 0),
				fmtNum(rec.jmp_miss || 0));
			var sramTip = _('Private Split SRAM: 32 KiB IMEM + 16 KiB DMEM + 1.5 KiB CNTXT (16×96B) + 1 KiB PRED = 50.5 KiB');

			dom.content(st.kvSlot, kvList([
				[_('Packets'), fmtNum(rec.pkts), 'rnr-num'],
				[faultLabel, E('span', { 'class': 'rnr-num', title: stallTip, style: 'cursor:help' }, [fmtNum(rec.stalls) + ' / ' + fmtNum(rec.faults)])],
				[_('Microcode'), E('span', { 'class': 'rnr-mono', title: sramTip, style: 'cursor:help' }, [String(rec.app || '—')])]
			]));

			if (!st.selectDirty && rec.role_id)
				st.select.value = rec.role_id;

			var isCore0 = rec.id === 0;
			st.resetBtn.disabled = st.busy || isCore0;
			st.testBtn.disabled = st.busy || isCore0;
			st.powerBtn.disabled = st.busy || isCore0;
			var pwrLabel = isCore0 ? _('Protected') : (rec.online ? _('Sleep') : _('Start'));
			dom.content(st.powerBtn, [icon('power', 13), document.createTextNode(pwrLabel)]);
			st.powerBtn.setAttribute('title', isCore0
				? _('Core 0 NATC fastpath cannot be halted')
				: (rec.online ? _('Halt worker core') : _('Start worker core')));
		}

		function ensureCards(cores, coreMeta, cluster) {
			var key = cores.map(function (c) { return String(c.id); }).join(',');
			if (key !== lastKey) {
				lastKey = key;
				cards = {};
				dom.content(quad0Grid, cores.slice(0, 4).map(function (c) { return buildCoreCard(c); }));
				dom.content(quad1Grid, cores.slice(4, 8).map(function (c) { return buildCoreCard(c); }));
			}
			cores.forEach(function (c) {
				if (cards[c.id]) updateCoreCard(cards[c.id], c, coreMeta[c.id]);
			});
			var q0 = (cluster && cluster.quads && cluster.quads[0]) || { cores_online: 0, threads_bound: 0 };
			var q1 = (cluster && cluster.quads && cluster.quads[1]) || { cores_online: 0, threads_bound: 0 };
			dom.content(quad0MetaSlot, [
				pill(_('Online %d / 4').format(q0.cores_online || 0), (q0.cores_online || 0) > 0 ? 'ok' : ''),
				pill(_('Bound %d / 64T').format(q0.threads_bound || 0), 'accent'),
				pill(_('Private SRAM 202 KiB'), '', { dot: false })
			]);
			dom.content(quad1MetaSlot, [
				pill(_('Online %d / 4').format(q1.cores_online || 0), (q1.cores_online || 0) > 0 ? 'ok' : ''),
				pill(_('Bound %d / 64T').format(q1.threads_bound || 0), (q1.threads_bound || 0) > 0 ? 'accent' : ''),
				pill(_('Private SRAM 202 KiB'), '', { dot: false })
			]);
		}

		/* Shared NATC HW Self-Test runner */
		function runNatcSelftest() {
			if (natcTestBusy) return;
			natcTestBusy = true;
			if (lastRes) renderAppStats(lastRes, normalizeCores(lastRes));
			callSafe(callSelftest).then(function (r) {
				natcTestBusy = false;
				if (!r || r.__rpcError) {
					natcTestOutcome = { tone: 'err', label: _('FAIL'), detail: (r && r.__rpcError) || _('Self-test failed') };
					showGlobalMsg(_('NATC hardware self-test failed'), 'err');
				} else if (r.passed) {
					natcTestOutcome = { tone: 'ok', label: _('PASS'), detail: r.output || _('NATC hardware self-test passed') };
					showGlobalMsg(_('NATC hardware self-test passed'), 'ok');
				} else if (r.skipped) {
					natcTestOutcome = { tone: 'warn', label: _('SKIP'), detail: r.output || _('Self-test skipped') };
					showGlobalMsg(_('NATC hardware self-test skipped'), 'warn');
				} else {
					natcTestOutcome = { tone: 'err', label: _('FAIL'), detail: r.output || r.error || _('Self-test failed') };
					showGlobalMsg(_('NATC hardware self-test failed'), 'err');
				}
				refresh();
			});
		}

		function doFlushFlows() {
			confirmModal(
				_('Flush NATC Flows'),
				_('Clear all active hardware-offloaded entries from NATC DDR table 0? Active connections will smoothly re-learn via TC_SETUP_FT.'),
				_('Flush Flows'),
				'danger',
				function () {
					showGlobalMsg(_('Flushing NATC hardware flow table…'), '');
					callSafe(callFlush).then(function (r) {
						if (r && r.ok) showGlobalMsg(_('NATC hardware flow table flushed'), 'ok');
						else showGlobalMsg((r && (r.error || r.__rpcError)) || _('Failed to flush flows'), 'err');
						refresh();
					});
				}
			);
		}

		/* 7. XRDP Hardware Accelerators & Buffer Pool Engine Card */
		function renderAccelerators(res) {
			var driverLoaded = !!(res && res.driver_loaded);
			var natc = (res && res.natc) || {};
			var fp = (res && res.fastpath) || {};
			var ft = (res && res.ft) || { bindings: 0, interfaces: [] };
			var ctrs0 = (res && res.natc_ctrs_tbl0) || {};
			var tcam = (res && res.tcam && res.tcam.parsed) || {};
			var cnpl = (res && res.cnpl && res.cnpl.parsed) || {};
			var sbpm = (res && res.sbpm && res.sbpm.parsed) || {};
			var qm = (res && res.qm && res.qm.parsed) || {};
			var fpm = (res && res.fpm && res.fpm.parsed) || {};

			var activeFlows = toNum(natc.active_flows) || 0;
			var boundCnt = toNum(ft.bindings) || 0;
			var glBat = toNum(sbpm.gl_bat) || 16384;
			var glBac = toNum(sbpm.gl_bac);
			var ug0Bac = toNum(sbpm.ug0_bac);
			var wredDrops = toNum(qm.wred_drops) || 0;
			var fpmDrops = toNum(qm.fpm_congest_drops) || 0;
			var fpmTok = toNum(fpm.pool1_tokens_avail);
			var bankMask = toNum(tcam.bank_en);
			var tcamBanks = bankMask !== null ? popcount8(bankMask) : 0;
			var cnplErr = toNum(cnpl.pl_up_err) || 0;

			var natcSwitch = toggleSwitch(!!(res && res.enabled), function (nextOn) {
				showGlobalMsg(nextOn ? _('Enabling NATC flow engine…') : _('Disabling NATC flow engine…'), '');
				callSafe(function () { return callSetEnabled(nextOn); }).then(function (r) {
					if (r && r.ok) showGlobalMsg(nextOn ? _('NATC flow engine enabled') : _('NATC flow engine disabled'), 'ok');
					else showGlobalMsg((r && (r.error || r.__rpcError)) || _('Toggle failed'), 'err');
					refresh();
				});
			}, { disabled: !driverLoaded });

			var ctrlBar = E('div', {
				'class': 'rnr-between',
				style: 'flex-wrap:wrap;gap:10px;padding:10px 12px;border-radius:8px;background:var(--rnr-elevated)'
			}, [
				E('div', { 'class': 'rnr-row', style: 'gap:8px;flex-wrap:wrap' }, [
					E('span', { style: 'font-size:12.5px;font-weight:600;color:var(--rnr-text)' }, [_('NATC Flow Engine')]),
					natcSwitch,
					pill(_('8K DDR Tables'), natc.tables_ready ? 'ok' : ''),
					pill(_('%d Bound Ports').format(boundCnt), boundCnt > 0 ? 'ok' : ''),
					pill(_('1K Cache Slots'), natc.hw_en ? 'accent' : '')
				]),
				E('div', { 'class': 'rnr-row', style: 'gap:8px;flex-wrap:wrap' }, [
					E('a', { 'class': 'rnr-btn rnr-btn-sm', href: L.url('admin/onu/status') }, [
						document.createTextNode(_('Open ONU Status')),
						icon('arrow-up-right', 13)
					]),
					button(natcTestBusy ? _('Running…') : _('Run NATC HW Self-Test'), {
						small: true,
						icon: 'activity',
						disabled: !driverLoaded || natcTestBusy,
						onClick: runNatcSelftest
					}),
					button(_('Flush Flows'), {
						small: true,
						kind: 'danger',
						icon: 'trash',
						disabled: !driverLoaded,
						onClick: doFlushFlows
					})
				])
			]);

			var accelKpis = E('div', { 'class': 'rnr-grid rnr-grid-4' }, [
				kpiCard({
					label: _('Active NATC Flows'),
					value: fmtNum(activeFlows),
					icon: 'layers',
					sub: _('Added +%s · Deleted -%s · Err %s').format(fmtNum(natc.added || 0), fmtNum(natc.deleted || 0), fmtNum(natc.errors || 0))
				}),
				kpiCard({
					label: _('Tbl0 Cache Hits'),
					value: fmtNum(ctrs0.cache_hit),
					icon: 'activity',
					sub: _('Miss %s · DDR Req %s · Evict %s').format(fmtNum(ctrs0.cache_miss), fmtNum(ctrs0.ddr_req), fmtNum(ctrs0.ddr_evict))
				}),
				kpiCard({
					label: _('SBPM On-Chip Buffers'),
					value: glBac !== null ? fmtNum(glBac) : '—',
					icon: 'server',
					sub: _('Global Used %s / %s · UG0 %s').format(glBac !== null ? fmtNum(glBac) : '—', fmtNum(glBat), ug0Bac !== null ? fmtNum(ug0Bac) : '—')
				}),
				kpiCard({
					label: _('FPM Tokens & QM'),
					value: fpmTok !== null ? fmtNum(fpmTok) : '—',
					icon: 'sliders',
					sub: _('FPM Avail Tokens · WRED Drops %s').format(fmtNum(wredDrops))
				})
			]);

			var blockRows = [
				[
					E('strong', {}, ['NATC']),
					'0x82e50000',
					pill(natc.tables_ready ? _('Active') : _('Standby'), natc.tables_ready ? 'ok' : ''),
					fmtNum(ctrs0.cache_hit),
					fmtNum(ctrs0.ddr_req),
					fmtNum(natc.errors || 0),
					E('span', { 'class': 'rnr-mono', style: 'font-size:11.5px;color:var(--rnr-text-2)' }, [
						'hw_en=' + (natc.hw_en != null ? natc.hw_en : '—') +
						' · ddr_en=' + (natc.ddr_en != null ? natc.ddr_en : '—') +
						' · evict=' + fmtNum(ctrs0.ddr_evict) +
						' · ctrl=' + fmtHex(natc.ctrl, 8)
					])
				],
				[
					E('strong', {}, ['TCAM']),
					'0x82e00000',
					pill(tcamBanks > 0 ? _('%d/8 Banks').format(tcamBanks) : _('Standby'), tcamBanks > 0 ? 'ok' : ''),
					fmtNum(tcam.hit_256),
					fmtNum(tcam.srch_256),
					'0',
					E('span', { 'class': 'rnr-mono', style: 'font-size:11.5px;color:var(--rnr-text-2)' }, [
						'bank_en=' + fmtHex(tcam.bank_en, 2) + ' · 512b=' + fmtNum(tcam.hit_512) + '/' + fmtNum(tcam.srch_512)
					])
				],
				[
					E('strong', {}, ['CNPL']),
					'0x82e48000',
					pill(driverLoaded && cnplErr === 0 ? _('Active') : (cnplErr > 0 ? _('Fault') : _('Offline')),
						driverLoaded && cnplErr === 0 ? 'ok' : (cnplErr > 0 ? 'err' : '')),
					fmtNum(cnpl.pm_tot_cyc),
					fmtNum(cnpl.pm_gnt_cyc),
					fmtNum(cnplErr),
					E('span', { 'class': 'rnr-mono', style: 'font-size:11.5px;color:var(--rnr-text-2)' }, [
						'arb=' + fmtCompactHex(cnpl.arb_prm) + ' · sw_stat=' + fmtCompactHex(cnpl.sw_stat)
					])
				],
				[
					E('strong', {}, ['SBPM']),
					'0x82d99000',
					pill((toNum(fp.hits) || 0) === (toNum(fp.freed) || 0) ? _('Zero-Leak') : _('Delta'),
						(toNum(fp.hits) || 0) === (toNum(fp.freed) || 0) ? 'ok' : 'warn'),
					glBac !== null ? fmtNum(glBac) : '—',
					ug0Bac !== null ? fmtNum(ug0Bac) : '—',
					fmtCompactHex(sbpm.isr),
					E('span', { 'class': 'rnr-mono', style: 'font-size:11.5px;color:var(--rnr-text-2)' }, [
						'BAT=' + fmtNum(glBat) + ' · BAC=' + fmtCompactHex(glBac) + ' · UG1=' + fmtNum(sbpm.ug1_bac)
					])
				],
				[
					E('strong', {}, ['QM']),
					'0x82100000',
					pill(toNum(qm.enable_ctrl) ? _('288 Queues') : _('Standby'), toNum(qm.enable_ctrl) ? 'ok' : ''),
					fmtNum(qm.good_lvl1_pkts),
					fmtBytes(qm.good_lvl1_bytes),
					fmtNum(wredDrops + fpmDrops),
					E('span', { 'class': 'rnr-mono', style: 'font-size:11.5px;color:var(--rnr-text-2)' }, [
						'ctrl=' + fmtCompactHex(qm.enable_ctrl) + ' · wred=' + fmtNum(wredDrops) + ' · fpm_drop=' + fmtNum(fpmDrops)
					])
				],
				[
					E('strong', {}, ['FPM']),
					'0x82a00000',
					pill(fpm.pool1_en ? _('Pool Active') : _('Standby'), fpm.pool1_en ? 'ok' : ''),
					fmtNum(fpmTok),
					fmtNum(fpm.low_wtmk),
					fmtNum((toNum(fpm.ovrfl) || 0) + (toNum(fpm.undrfl) || 0)),
					E('span', { 'class': 'rnr-mono', style: 'font-size:11.5px;color:var(--rnr-text-2)' }, [
						'pool1_en=' + (fpm.pool1_en != null ? fpm.pool1_en : '—') +
						' · ovrfl=' + fmtNum(fpm.ovrfl || 0) + ' · undrfl=' + fmtNum(fpm.undrfl || 0)
					])
				]
			];

			dom.content(accelSlot, card(_('XRDP Hardware Accelerators & Buffer Pool Engine'), [
				ctrlBar,
				accelKpis,
				table([
					{ label: _('Hardware Block') },
					{ label: _('MMIO Base'), mono: true },
					{ label: _('Status') },
					{ label: _('Primary Counter'), numeric: true },
					{ label: _('Secondary Counter'), numeric: true },
					{ label: _('Errors / Drops'), numeric: true },
					{ label: _('Live Detail') }
				], blockRows, { emptyText: _('No XRDP hardware telemetry available.') })
			], {
				compact: true,
				icon: 'layers',
				subtitle: _('BBUS parallel hardware accelerators (NATC / TCAM / CNPL / QM) and zero-copy PSRAM/DDR pools')
			}));
		}

		/* 6b. Live Packet-Plane Telemetry Panels (Core 2 DPI, Core 4 HASH FDB, Core 5 DoS, Core 6 M2U) */
		var dpiTypeMap = {
			tls_sni:   { label: 'TLS SNI',  tone: 'accent' },
			http_host: { label: 'HTTP',     tone: 'ok' },
			dns:       { label: 'DNS',      tone: 'warn' },
			quic:      { label: 'QUIC',     tone: 'accent' },
			ssh:       { label: 'SSH',      tone: 'ok' },
			p2p_stun:  { label: 'P2P/STUN', tone: '' }
		};

		var dosAlertNames = {
			1: _('Land Attack'),
			2: _('Blat Attack'),
			3: _('TCP Xmas'),
			4: _('TCP Null'),
			5: _('SYN+FIN/RST'),
			6: _('Bad IPv4 IHL/Frag'),
			7: _('ICMP Ping-of-Death'),
			8: _('Bogon Source IP'),
			9: _('SYN/Port Scan'),
			10: _('Smurf / Fraggle'),
			11: _('IPv6 Anomaly')
		};

		function renderPacketPlane(res) {
			var dpi = (res && res.dpi) || { active: false, audits: [], rules: [] };
			var fdb = (res && res.fdb) || { active: false, entries: [] };
			var dos = (res && res.dos) || { active: false };
			var m2u = (res && res.m2u) || { active: false };

			/* Panel A: Core 2 Real-Time L7 DPI Live Domain / SNI Audit (lean 8 KiB ring) */
			var dpiBody = [];
			if (dpi.active) {
				dpiBody.push(E('div', { 'class': 'rnr-row', style: 'gap:6px;flex-wrap:wrap' }, [
					pill(_('TLS SNI %s').format(fmtNum(dpi.tls_sni || 0)), 'accent'),
					pill(_('HTTP %s').format(fmtNum(dpi.http_host || 0)), 'ok'),
					pill(_('DNS %s').format(fmtNum(dpi.dns || 0)), 'warn'),
					pill(_('QUIC %s').format(fmtNum(dpi.quic || 0)), 'accent'),
					pill(_('SSH %s').format(fmtNum(dpi.ssh || 0)), 'ok'),
					pill(_('P2P/STUN %s').format(fmtNum(dpi.p2p || 0)), ''),
					pill(_('Rule Hits %s').format(fmtNum(dpi.rule_hits || 0)), (dpi.rule_hits || 0) > 0 ? 'ok' : '')
				]));

				var ruleBar = E('div', { 'class': 'rnr-between', style: 'flex-wrap:wrap;gap:8px;padding:8px 10px;border-radius:8px;background:var(--rnr-elevated)' }, [
					E('div', { 'class': 'rnr-row', style: 'gap:6px;flex-wrap:wrap' },
						(dpi.rules || []).length
							? dpi.rules.map(function (r) {
								return pill(r.pat + (r.hits > 0 ? (' ×' + fmtNum(r.hits)) : ''), r.hits > 0 ? 'ok' : '', { dot: false });
							})
							: [E('span', { style: 'font-size:12px;color:var(--rnr-text-3)' }, [_('No suffix rules configured')])]
					),
					E('div', { 'class': 'rnr-row', style: 'gap:6px;flex-wrap:nowrap' }, [
						dpiRuleInput,
						button(_('Add Rule'), {
							small: true,
							onClick: function () {
								var domStr = String(dpiRuleInput.value || '').trim();
								if (!domStr) return;
								callSafe(function () { return callDpiRule('add', domStr); }).then(function (r) {
									if (r && r.ok) {
										dpiRuleInput.value = '';
										showGlobalMsg(_('DPI suffix rule added: %s').format(domStr), 'ok');
									} else {
										showGlobalMsg((r && (r.error || r.__rpcError)) || _('Failed to add DPI rule'), 'err');
									}
									refresh();
								});
							}
						}),
						button(_('Clear'), {
							small: true,
							kind: 'danger',
							onClick: function () {
								callSafe(function () { return callDpiRule('clear', ''); }).then(function (r) {
									if (r && r.ok) showGlobalMsg(_('DPI suffix rules cleared'), 'ok');
									refresh();
								});
							}
						})
					])
				]);
				dpiBody.push(ruleBar);

				var auditRows = (dpi.audits || []).map(function (a) {
					var tm = dpiTypeMap[a.type] || { label: String(a.type || 'L7'), tone: '' };
					return [
						'#' + fmtNum(a.seq),
						pill(tm.label, tm.tone, { dot: false }),
						E('span', { 'class': 'rnr-mono', style: 'font-weight:600;color:var(--rnr-text)' }, [String(a.host || '—')]),
						E('span', { 'class': 'rnr-mono', style: 'font-size:11.5px;color:var(--rnr-text-2)' }, [
							String(a.src || '-') + ' → ' + String(a.dst || '-') + ':' + String(a.dport || 0)
						])
					];
				});
				dpiBody.push(table([
					{ label: _('Seq'), mono: true },
					{ label: _('Protocol') },
					{ label: _('Extracted Domain / SNI') },
					{ label: _('Flow Endpoints') }
				], auditRows, {
					emptyText: _('Core 2 L7 DPI is active and waiting for first-packet TLS ClientHello / DNS / HTTP / SSH traffic.')
				}));
			} else {
				dpiBody.push(E('div', { 'class': 'rnr-empty' }, [
					_('Core 2 (L7 DPI) is currently sleeping. Enable Core 2 or switch to Balanced / Performance profile to inspect live TLS SNI, HTTP Host & DNS QNAME in silicon.')
				]));
			}

			var dpiCard = card(_('Core 2 · Real-Time L7 DPI & Domain Audit'), dpiBody, {
				compact: true,
				icon: 'activity',
				badge: pill(dpi.active ? _('%s Inspected').format(fmtNum(dpi.pkts || 0)) : _('Sleeping'), dpi.active ? 'ok' : ''),
				subtitle: _('Pure Runner GEN4 first-packet 240B parser (TLS SNI / HTTP Host / DNS QNAME / QUIC / SSH / P2P) with 16-rule suffix matching')
			});

			/* Panel B: Core 4 Hardware HASH L2 FDB Learned MAC Table */
			var fdbBody = [];
			var fdbActions = [];
			if (fdb.active) {
				fdbActions.push(toggleSwitch(!!fdb.spoof_lock, function (nextOn) {
					callSafe(function () { return callFdbCtrl(nextOn ? 'spoof_lock 1' : 'spoof_lock 0'); }).then(function (r) {
						if (r && r.ok) showGlobalMsg(nextOn ? _('MAC Anti-Spoof Lock enabled') : _('MAC Anti-Spoof Lock disabled'), 'ok');
						refresh();
					});
				}, { label: _('Anti-Spoof') }));
				fdbActions.push(button(_('Flush'), {
					small: true,
					kind: 'danger',
					onClick: function () {
						callSafe(function () { return callFdbCtrl('flush'); }).then(function (r) {
							if (r && r.ok) showGlobalMsg(_('Core 4 HASH L2 FDB flushed'), 'ok');
							refresh();
						});
					}
				}));

				fdbBody.push(E('div', { 'class': 'rnr-row', style: 'gap:6px;flex-wrap:wrap' }, [
					pill(_('HASH Hits %s').format(fmtNum(fdb.hits || 0)), 'ok'),
					pill(_('Learned %s').format(fmtNum(fdb.learned || 0)), 'accent'),
					pill(_('Port Moves %s').format(fmtNum(fdb.moves || 0)), (fdb.moves || 0) > 0 ? 'warn' : ''),
					pill(_('Spoof Alerts %s').format(fmtNum(fdb.spoof_alerts || 0)), (fdb.spoof_alerts || 0) > 0 ? 'err' : 'ok'),
					pill(_('CAM %s / 48').format(fmtNum(fdb.cam_used || 0)), '')
				]));

				var fdbRows = (fdb.entries || []).map(function (e) {
					return [
						String(e.slot),
						E('span', { 'class': 'rnr-mono', style: 'font-weight:600' }, [String(e.mac)]),
						String(e.vid || 0),
						pill(String(e.ifname || ('p' + e.port)), 'accent', { dot: false }),
						fmtNum(e.hits),
						fmtNum(e.moves)
					];
				});
				fdbBody.push(table([
					{ label: _('CAM'), mono: true },
					{ label: _('MAC Address'), mono: true },
					{ label: _('VLAN'), numeric: true },
					{ label: _('Port') },
					{ label: _('HW Hits'), numeric: true },
					{ label: _('Moves'), numeric: true }
				], fdbRows, {
					emptyText: _('Core 4 HASH L2 FDB is active and waiting for ingress Ethernet frames from Core 0.')
				}));
			} else {
				fdbBody.push(E('div', { 'class': 'rnr-empty' }, [
					_('Core 4 (HASH L2 FDB) is currently sleeping. Enable Core 4 to learn and verify L2 MACs directly in the 0x82e20800 hardware HASH CAM.')
				]));
			}

			var fdbCard = card(_('Core 4 · Hardware HASH On-Chip L2 FDB'), fdbBody, {
				compact: true,
				icon: 'layers',
				badge: pill(fdb.active ? _('%s MACs').format(fmtNum((fdb.entries || []).length)) : _('Sleeping'), fdb.active ? 'ok' : ''),
				actions: fdbActions,
				subtitle: _('Zero-CPU ingress MAC learning, hardware CAM lookup (0x82e20800), port-move tracking & anti-spoof')
			});

			/* Panel C: Core 5 DoS Shield & Core 6 IPTV M2U / Tunnel Telemetry */
			var dosLastTxt = (dos.active && dos.last_code > 0)
				? ((dosAlertNames[dos.last_code] || ('Code ' + dos.last_code)) + ' · ' + dos.last_src + ':' + dos.last_sport + ' → ' + dos.last_dst + ':' + dos.last_dport)
				: _('Clean (no anomaly detected)');
			var dosCard = card(_('Core 5 · 14-Check Hardware DoS Shield'), dos.active ? [
				kvList([
					[_('Inspected / Alerts'), fmtNum(dos.pkts) + ' / ' + fmtNum(dos.alerts), 'rnr-num'],
					[_('SYN Seen / Scan Alerts'), fmtNum(dos.syn_seen) + ' / ' + fmtNum(dos.scan_alerts), 'rnr-num'],
					[_('Land+Blat / Xmas+Null / SYN+FIN'), fmtNum(dos.land_blat) + ' / ' + fmtNum(dos.xmas_null) + ' / ' + fmtNum(dos.syn_fin_rst), 'rnr-num'],
					[_('Bad Frag / PoD / Bogon / Smurf / v6'), fmtNum(dos.bad_frag_ihl) + ' / ' + fmtNum(dos.icmp_pod) + ' / ' + fmtNum(dos.bogon_src) + ' / ' + fmtNum(dos.smurf_fraggle) + ' / ' + fmtNum(dos.ipv6_anom), 'rnr-num'],
					[_('Last Alert'), dosLastTxt, 'rnr-mono']
				])
			] : [
				E('div', { 'class': 'rnr-empty' }, [_('Sleeping (enable Core 5 or switch to Full Performance profile for 14-check wire-speed anomaly inspection).')])
			], {
				compact: true,
				icon: 'alert',
				badge: pill(dos.active ? ((dos.alerts || 0) > 0 ? _('%s Alerts').format(fmtNum(dos.alerts)) : _('Clean')) : _('Sleeping'),
					dos.active ? ((dos.alerts || 0) > 0 ? 'err' : 'ok') : '')
			});

			var m2uCard = card(_('Core 6 · IPTV M2U & VXLAN/GRE Tunnel Engine'), m2u.active ? [
				kvList([
					[_('Tunnel & Mcast Packets'), fmtNum(m2u.pkts) + ' (' + fmtBytes(m2u.bytes) + ')', 'rnr-num'],
					[_('IPv4 Mcast / M2U Replicas / Subs'), fmtNum(m2u.mcast_v4) + ' / ' + fmtNum(m2u.m2u_replicas) + ' / ' + fmtNum(m2u.subs), 'rnr-num'],
					[_('IGMP / IPv6 Multicast'), fmtNum(m2u.igmp) + ' / ' + fmtNum(m2u.mcast_v6), 'rnr-num'],
					[_('VXLAN (UDP/4789) / GRE / 6in4'), fmtNum(m2u.vxlan) + ' / ' + fmtNum(m2u.gre) + ' / ' + fmtNum(m2u.mapt_6in4), 'rnr-num'],
					[_('Last Group / VNI'), String(m2u.last_grp || '0.0.0.0') + ' · VNI ' + fmtNum(m2u.last_vni || 0), 'rnr-mono']
				])
			] : [
				E('div', { 'class': 'rnr-empty' }, [_('Sleeping (enable Core 6 or switch to Full Performance profile for IPTV multicast & VXLAN/GRE/MAP-T classification).')])
			], {
				compact: true,
				icon: 'network',
				badge: pill(m2u.active ? _('%s Frames').format(fmtNum(m2u.pkts || 0)) : _('Sleeping'), m2u.active ? 'ok' : '')
			});

			dom.content(packetPlaneSlot, [
				E('div', { 'class': 'rnr-grid rnr-grid-2' }, [dpiCard, fdbCard]),
				E('div', { 'class': 'rnr-grid rnr-grid-2' }, [dosCard, m2uCard])
			]);
		}

		/* 8. Runner 8-Core Micro-App Live Telemetry Card + NATC Self-Test Bar */
		function renderAppStats(res, cores) {
			var fp = (res && res.fastpath) || {};
			var driverLoaded = !!(res && res.driver_loaded);

			var rows = cores.map(function (c) {
				var s = Array.isArray(c.stats) ? c.stats : [];
				var detail;
				if (c.id === 0) {
					detail = _('v4 %s · v6 %s · VLAN %s · PPPoE %s · Fake-IP %s · Freed %s').format(
						fmtNum(fp.hits || 0), fmtNum(fp.v6_hits || 0),
						fmtNum(fp.vlan || 0), fmtNum(fp.pppoe || 0),
						fmtNum(fp.fakeip || 0), fmtNum(fp.freed || 0));
				} else if (c.powered === false) {
					detail = _('BPCM power-gated OFF (zero leakage)');
				} else if (!c.online) {
					detail = _('Halted · PC %s · Ready for pure-source worker').format(c.pc || '0x0001');
				} else if (c.role_id === 'tx_qos_engine') {
					var txBytes = (s[7] || 0) + (s[8] || 0) * 4294967296;
					detail = _('Q0 %s · Q1 %s · Q2 %s · Q3 %s · CNPL G:%s Y:%s R:%s · %s').format(
						fmtNum(s[0] || 0), fmtNum(s[1] || 0), fmtNum(s[2] || 0), fmtNum(s[3] || 0),
						fmtNum(s[4] || 0), fmtNum(s[5] || 0), fmtNum(s[6] || 0), fmtBytes(txBytes));
				} else if (c.role_id === 'l7_dpi' || c.role_id === 'geoip_dpi') {
					detail = _('SNI %s · HTTP %s · DNS %s · QUIC %s · SSH %s · P2P %s · Rules %s').format(
						fmtNum(s[0] || 0), fmtNum(s[1] || 0), fmtNum(s[2] || 0),
						fmtNum(s[3] || 0), fmtNum(s[4] || 0), fmtNum(s[5] || 0), fmtNum(s[7] || 0));
				} else if (c.role_id === 'rx_dma_engine') {
					detail = _('RX Q0 %s · SBPM Blks %s · Freed %s · IRQs %s · MaxChain %s').format(
						fmtNum(s[0] || 0), fmtNum(s[1] || 0), fmtNum(s[2] || 0),
						fmtNum(s[6] || 0), fmtNum(s[7] || 0));
				} else if (c.role_id === 'rx_dma_rss') {
					detail = _('RX Q1 %s · SBPM Blks %s · Freed %s · IRQs %s · MaxChain %s').format(
						fmtNum(s[0] || 0), fmtNum(s[1] || 0), fmtNum(s[2] || 0),
						fmtNum(s[6] || 0), fmtNum(s[7] || 0));
				} else if (c.role_id === 'hash_l2_fdb') {
					detail = _('HASH Hits %s · Learned %s · Moves %s · Spoof %s · CAM %s/48').format(
						fmtNum(s[0] || 0), fmtNum(s[1] || 0), fmtNum(s[2] || 0),
						fmtNum(s[3] || 0), fmtNum(s[6] || 0));
				} else if (c.role_id === 'dos_shield') {
					detail = _('SYN %s · Land %s · Xmas/Null %s · BadFrag %s · Scan %s · Bogon %s').format(
						fmtNum(s[0] || 0), fmtNum(s[1] || 0), fmtNum(s[2] || 0),
						fmtNum(s[4] || 0), fmtNum(s[7] || 0), fmtNum(s[6] || 0));
				} else if (c.role_id === 'm2u_tunnel') {
					detail = _('Mcast %s · M2U %s · IGMP %s · VXLAN %s (VNI %s) · GRE %s').format(
						fmtNum(s[0] || 0), fmtNum(s[1] || 0), fmtNum(s[2] || 0),
						fmtNum(s[3] || 0), fmtNum(s[7] || 0), fmtNum(s[4] || 0));
				} else if (c.role_id === 'silicon_bench') {
					detail = _('On-Demand Silicon ALU & Dual-Stack NATC Verification');
				} else {
					detail = c.detail || ('PC=' + c.pc + ' · thr=' + c.thr);
				}
				return [
					'Q' + c.quad + ' · ' + _('Core %d').format(c.id),
					roleLabel(c.role_id, c.role),
					E('span', { 'class': 'rnr-mono', style: 'font-size:11.5px' }, [
						c.powered ? ('%d/16 · %s · T%d'.format(c.threads_bound || 0, c.sch_name || '16SP', c.thr || 0)) : _('0/16 · BPCM Off')
					]),
					pill(c.online ? _('Active') : (c.powered === false ? _('BPCM Off') : _('Sleeping')), c.online ? 'ok' : ''),
					fmtNum(c.pkts),
					fmtNum(c.stalls) + ' / ' + fmtNum(c.faults),
					E('span', { 'class': 'rnr-mono', style: 'font-size:11.5px;color:var(--rnr-text-2);overflow-wrap:anywhere' }, [detail])
				];
			});

			var stBadge, stDetail;
			if (natcTestBusy) {
				stBadge = pill(_('Running'), 'warn');
				stDetail = _('Executing NATC hardware table add / lookup / delete verification…');
			} else if (natcTestOutcome) {
				stBadge = pill(natcTestOutcome.label, natcTestOutcome.tone);
				stDetail = natcTestOutcome.detail;
			} else {
				stBadge = pill(_('Not Run'), '');
				stDetail = _('Click Run NATC HW Self-Test to verify NATC DDR table lookup and CACHE_FLUSH counter readback.');
			}

			var selftestBar = E('div', {
				'class': 'rnr-between',
				style: 'flex-wrap:wrap;gap:10px;padding:10px 12px;border-radius:8px;background:var(--rnr-elevated)'
			}, [
				E('div', { style: 'min-width:0;flex:1 1 260px;display:flex;flex-direction:column;gap:4px' }, [
					E('div', { 'class': 'rnr-row', style: 'gap:8px;flex-wrap:wrap' }, [
						E('span', { style: 'font-size:12.5px;font-weight:600;color:var(--rnr-text)' }, [_('NATC Hardware Flow Self-Test')]),
						stBadge
					]),
					E('span', { 'class': 'rnr-mono', style: 'font-size:11.5px;color:var(--rnr-text-2);overflow-wrap:anywhere' }, [stDetail])
				]),
				button(natcTestBusy ? _('Running…') : _('Run NATC HW Self-Test'), {
					small: true,
					icon: 'activity',
					disabled: !driverLoaded || natcTestBusy,
					onClick: runNatcSelftest
				})
			]);

			dom.content(appStatsSlot, card(_('Runner 2×Quad · 128-Thread Packet-Plane Telemetry'), [
				table([
					{ label: _('Quad / Core'), mono: true },
					{ label: _('Role') },
					{ label: _('Threads / Sched'), mono: true },
					{ label: _('Status') },
					{ label: _('Packets'), numeric: true },
					{ label: _('Stalls / Faults'), numeric: true },
					{ label: _('Live Detail') }
				], rows, { emptyText: _('No Runner core telemetry reported.') }),
				selftestBar
			], {
				compact: true,
				icon: 'activity',
				subtitle: _('Real-time per-Quad, per-core CNTXT thread binding, scheduler & packet-plane execution counters')
			}));
		}

		/* 9. Active NATC Hardware Flows & Physical Ports Card (toolbar built ONCE for zero focus loss) */
		var protoDefs = [
			{ id: 'all', label: _('All') },
			{ id: 'tcp', label: 'TCP' },
			{ id: 'udp', label: 'UDP' },
			{ id: 'gre', label: 'GRE' }
		];
		var protoTabBtns = {};
		var protoTabs = E('div', { 'class': 'rnr-tabs', role: 'tablist' }, protoDefs.map(function (t) {
			var b = E('button', {
				type: 'button',
				role: 'tab',
				'aria-selected': t.id === flowProto ? 'true' : 'false',
				'class': t.id === flowProto ? 'rnr-tab is-active' : 'rnr-tab',
				click: function () {
					flowProto = t.id;
					Object.keys(protoTabBtns).forEach(function (k) {
						var act = k === flowProto;
						protoTabBtns[k].setAttribute('aria-selected', act ? 'true' : 'false');
						if (protoTabBtns[k].classList) protoTabBtns[k].classList.toggle('is-active', act);
					});
					renderFlowTable();
				}
			}, [t.label]);
			protoTabBtns[t.id] = b;
			return b;
		}));

		var flowSearchInput = E('input', {
			type: 'search',
			placeholder: _('Filter IP / port / iface…'),
			style: 'width:210px;max-width:100%',
			input: function (ev) {
				flowQuery = ev.target.value || '';
				renderFlowTable();
			}
		});

		function renderFlowTable() {
			var q = String(flowQuery || '').trim().toLowerCase();
			var filtered = lastFlows.filter(function (f) {
				var ps = fmtProto(f.proto).toLowerCase();
				if (flowProto !== 'all' && ps !== flowProto) return false;
				if (q) {
					var hay = (ps + ' ' + String(f.tuple || '') + ' ' + fmtNatRewrite(f) + ' ' +
						String(f.egress_iface || '') + ' port ' + String(f.port != null ? f.port : '') +
						' ' + String(f.idx != null ? f.idx : '')).toLowerCase();
					if (hay.indexOf(q) === -1) return false;
				}
				return true;
			});

			dom.content(flowCountBadgeSlot, pill(_('%d / %d Flows').format(filtered.length, lastFlows.length), filtered.length > 0 ? 'accent' : ''));

			var fRows = filtered.map(function (f) {
				var eg = f.egress_iface ? (f.egress_iface + ' (p' + f.port + ')') : _('Port %s').format(f.port != null ? f.port : '—');
				return [
					pill(fmtProto(f.proto), 'accent', { dot: false }),
					E('span', { 'class': 'rnr-mono', style: 'font-size:12px' }, [String(f.tuple || '—')]),
					E('span', { 'class': 'rnr-mono', style: 'font-size:12px;color:var(--rnr-text-2)' }, [fmtNatRewrite(f)]),
					eg,
					String(f.idx != null ? f.idx : '—'),
					fmtNum(f.pkts) + ' / ' + (f.bytes != null ? fmtBytes(f.bytes) : '—')
				];
			});

			dom.content(flowTableSlot, table([
				{ label: _('Proto') },
				{ label: _('5-Tuple') },
				{ label: _('NAT / Rewrite') },
				{ label: _('Egress Port') },
				{ label: _('DDR Idx'), mono: true },
				{ label: _('HW Packets / Bytes'), numeric: true }
			], fRows, {
				emptyText: lastFlows.length
					? _('No active NATC hardware flows match the current filter.')
					: _('No active hardware-offloaded flows in NATC table 0. Flows appear automatically via nftables TC_SETUP_FT.')
			}));
		}

		function renderPortsAndCompanion(res) {
			var ft = (res && res.ft) || { interfaces: [] };
			var ftSet = {};
			(ft.interfaces || []).forEach(function (n) { ftSet[n] = true; });

			var ifaceMap = {};
			((res && res.unimac && res.unimac.interfaces) || []).forEach(function (it) {
				if (it && it.name) ifaceMap[it.name] = it;
			});

			var roles = {
				eth0: '2.5G YT8821C',
				eth1: '1G EGPHY',
				eth2: '1G EGPHY',
				eth3: '1G EGPHY'
			};

			var portTiles = ['eth0', 'eth1', 'eth2', 'eth3'].map(function (name) {
				var it = ifaceMap[name] || {};
				var up = !!it.carrier;
				var bound = !!ftSet[name];
				var spd = it.speed_mbps ? (it.speed_mbps >= 1000 ? (it.speed_mbps / 1000) + 'G' : it.speed_mbps + 'M') : 'UP';
				return E('div', { 'class': 'rnr-port-tile' + (up ? ' is-up' : '') }, [
					E('div', { 'class': 'rnr-between' }, [
						E('span', { 'class': 'rnr-mono', style: 'font-weight:600;font-size:13px' }, [name]),
						pill(up ? spd : _('Down'), up ? 'ok' : '')
					]),
					E('div', { 'class': 'rnr-between', style: 'font-size:11.5px;color:var(--rnr-text-3)' }, [
						E('span', {}, [roles[name] || 'UNIMAC']),
						E('span', { style: bound ? 'color:var(--rnr-accent);font-weight:500' : '' }, [bound ? _('FT Bound') : _('Unbound')])
					]),
					E('div', { 'class': 'rnr-num rnr-mono', style: 'font-size:11px;color:var(--rnr-text-2)' }, [
						'RX ' + fmtBytes(it.rx_bytes) + ' · TX ' + fmtBytes(it.tx_bytes)
					])
				]);
			});

			var opt = (res && res.optical) || {};
			var laserOff = opt.tx_disabled !== false;
			var optTemp = isSet(opt.temperature_c) ? (Number(opt.temperature_c).toFixed(1) + ' °C') : '—';
			var optVcc = isSet(opt.vcc_v) ? (Number(opt.vcc_v).toFixed(2) + ' V') : '—';
			var optTx = isSet(opt.tx_power_dbm) ? (Number(opt.tx_power_dbm).toFixed(2) + ' dBm') : _('OFF');
			var optRx = isSet(opt.rx_power_dbm) ? (Number(opt.rx_power_dbm).toFixed(2) + ' dBm') : _('No RX');

			var voice = (res && res.voice) || {};
			var pcmList = Array.isArray(voice.pcm_isi_gpios) ? voice.pcm_isi_gpios.join('/') : '45/46/47/75';

			var companion = E('div', { 'class': 'rnr-grid rnr-grid-2', style: 'gap:12px' }, [
				E('div', { 'class': 'rnr-port-tile' }, [
					E('div', { 'class': 'rnr-between', style: 'flex-wrap:wrap;gap:6px' }, [
						E('span', { style: 'font-size:12.5px;font-weight:600;color:var(--rnr-text)' }, [_('GN28L97B BoB Optical DDM')]),
						pill(laserOff ? _('Laser OFF (Safe)') : _('Laser ON'), laserOff ? 'ok' : 'warn')
					]),
					E('div', { 'class': 'rnr-mono', style: 'font-size:11.5px;color:var(--rnr-text-2)' }, [
						(opt.present ? (optTemp + ' · ' + optVcc) : _('No DDM')) +
						' · TX ' + optTx + ' · RX ' + optRx +
						' · LOS=' + (opt.los == null ? '—' : (opt.los ? '1' : '0'))
					])
				]),
				E('div', { 'class': 'rnr-port-tile' }, [
					E('div', { 'class': 'rnr-between', style: 'flex-wrap:wrap;gap:6px' }, [
						E('span', { style: 'font-size:12.5px;font-weight:600;color:var(--rnr-text)' }, [_('Si32192-FM1 FXS Voice')]),
						pill(voice.driver_bound ? _('Bound') : (voice.dt_present ? _('DT Ready') : _('Absent')),
							voice.driver_bound || voice.dt_present ? 'ok' : '')
					]),
					E('div', { 'class': 'rnr-mono', style: 'font-size:11.5px;color:var(--rnr-text-2)' }, [
						_('HSSPI CS1 · GPIO %s · PCM/ISI %s · IRQ %s · ROM DSP').format(
							String(voice.reset_gpio != null ? voice.reset_gpio : 24),
							pcmList,
							String(voice.irq_spi != null ? voice.irq_spi : 84)
						)
					])
				])
			]);

			dom.content(portStripSlot, E('div', { 'class': 'rnr-stack', style: 'gap:12px' }, [
				E('div', { 'class': 'rnr-port-strip' }, portTiles),
				companion
			]));
		}

		var flowsCard = card(_('Active NATC Hardware Flows & Physical Ports'), [
			E('div', { 'class': 'rnr-between', style: 'flex-wrap:wrap;gap:10px' }, [
				E('div', { 'class': 'rnr-row', style: 'gap:8px;flex-wrap:wrap' }, [protoTabs, flowSearchInput]),
				flowCountBadgeSlot
			]),
			flowTableSlot,
			portStripSlot
		], {
			compact: true,
			icon: 'network',
			subtitle: _('Live NATC DDR table 0 flow entries, UNIMAC physical links, and board companion hardware')
		});

		/* 10. Collapsible XRDP Registers & Diagnostic Telemetry Fold Drawer */
		function renderDiagnostics(res, cores) {
			var prevPre = diagSlot.querySelector ? diagSlot.querySelector('pre.rnr-pre') : null;
			var prevScroll = prevPre ? prevPre.scrollTop : 0;

			var diagRows = cores.map(function (c) {
				return [
					_('Core %d').format(c.id),
					roleLabel(c.role_id, c.role),
					pill(c.online ? _('Online') : _('Offline'), c.online ? 'ok' : ''),
					c.util_pct != null ? (c.util_pct.toFixed(1) + '%') : '—',
					fmtNum(c.pkts),
					String(c.pc || '—') + ' / ' + String(c.ret || '—'),
					fmtNum(c.stalls) + ' / ' + fmtNum(c.faults)
				];
			});

			var dlBtn = button(_('Download JSON Snapshot'), {
				small: true,
				icon: 'download',
				onClick: function () {
					var ts = new Date().toISOString().replace(/[:.]/g, '-');
					downloadJson({ captured_at: new Date().toISOString(), status: res }, 'bcm6856-rnr-' + ts + '.json');
				}
			});

			dom.content(diagSlot, fold(_('XRDP Registers & Diagnostic Telemetry'), 'bcm_rnr_diag', [
				E('div', { 'class': 'rnr-stack' }, [
					table([
						{ label: _('Core'), mono: true },
						{ label: _('Role') },
						{ label: _('State') },
						{ label: _('Core Load'), numeric: true },
						{ label: _('Packets'), numeric: true },
						{ label: _('PC / Ret'), mono: true },
						{ label: _('Stalls / Faults'), numeric: true }
					], diagRows, { emptyText: _('No core records reported.') }),
					E('div', { 'class': 'rnr-between' }, [
						E('span', { style: 'font-size:12px;color:var(--rnr-text-3)' }, [_('Full RPC JSON Telemetry Snapshot')]),
						dlBtn
					]),
					E('pre', { 'class': 'rnr-pre' }, [JSON.stringify(res, null, 2)])
				])
			], { icon: 'terminal', defaultOpen: false }));

			if (prevScroll > 0 && diagSlot.querySelector) {
				var nextPre = diagSlot.querySelector('pre.rnr-pre');
				if (nextPre) nextPre.scrollTop = prevScroll;
			}
		}

		/* Master apply(res) */
		function apply(res) {
			if (!res || res.__rpcError) {
				var emptyCores = normalizeCores({});
				var emptyCluster = normalizeCluster({}, emptyCores);
				renderHeader({}, emptyCluster);
				dom.content(alertSlot, notice(
					_('Unable to query luci.bcm6856-rnr RPC backend') + (res && res.__rpcError ? (': ' + res.__rpcError) : ''),
					'err'
				));
				return;
			}

			lastRes = res;
			if (!res.driver_loaded) {
				dom.content(alertSlot, notice(_('bcm6856_natc kernel module is not loaded. Hardware offload telemetry and controls are unavailable.'), 'warn'));
			} else {
				dom.content(alertSlot, '');
			}

			var cores = normalizeCores(res);
			var cluster = normalizeCluster(res, cores);
			var coreMeta = {};
			var wdogOkCount = 0;
			var activeCount = 0;

			cores.forEach(function (c) {
				if (c.online && c.clock_on) activeCount++;
				var wd = updateWatchdog(c);
				if (wd.state === 'active' || wd.state === 'ready') wdogOkCount++;
				coreMeta[c.id] = { wdogState: wd.state, pps: wd.pps, utilPct: c.util_pct };
			});

			lastFlows = Array.isArray(res.flows_parsed) ? res.flows_parsed : [];

			renderHeader(res, cluster);
			renderTopology(res, cluster, cores);
			renderKpis(res, cluster, wdogOkCount, activeCount);
			renderProfileBench(res, cores);
			ensureCards(cores, coreMeta, cluster);
			renderPacketPlane(res);
			renderFeatureStrip(res);
			renderAccelerators(res);
			renderAppStats(res, cores);
			renderFlowTable();
			renderPortsAndCompanion(res);
			renderDiagnostics(res, cores);
		}

		function refresh() {
			if (refreshInFlight)
				return refreshInFlight;
			refreshInFlight = callSafe(callStatus).then(function (res) {
				if (res && !res.__rpcError)
					cacheSet(CACHE_KEY, res);
				apply(res);
			}).finally(function () {
				refreshInFlight = null;
			});
			return refreshInFlight;
		}

		var pageRoot = E('div', { 'class': 'bcm-rnr-page' }, [
			headerSlot,
			alertSlot,
			msgSlot,
			topoSlot,
			kpiSlot,
			profileBenchSlot,
			quadsSlot,
			packetPlaneSlot,
			featSlot,
			accelSlot,
			appStatsSlot,
			flowsCard,
			diagSlot
		]);

		/* Render immediate cached state (if any) + start 3s live poll */
		var initialCores = normalizeCores({});
		renderHeader({}, normalizeCluster({}, initialCores));
		var cached = cacheGet(CACHE_KEY, 300000);
		if (cached) {
			try { apply(cached); } catch (e) {}
		}
		refresh();

		function stopPoll() {
			if (pollFn) {
				try { poll.remove(pollFn); } catch (e) {}
				pollFn = null;
			}
		}

		pollFn = function () {
			if (typeof document !== 'undefined') {
				if (document.hidden) return Promise.resolve();
				if (document.body && document.body.contains && !document.body.contains(pageRoot)) {
					stopPoll();
					return Promise.resolve();
				}
			}
			return refresh();
		};
		poll.add(pollFn, POLL_SECONDS);

		if (typeof document !== 'undefined' && document.addEventListener) {
			document.addEventListener('visibilitychange', function () {
				if (!document.hidden && pollFn)
					refresh();
			});
		}
		if (typeof window !== 'undefined' && window.addEventListener) {
			window.addEventListener('pagehide', stopPoll, { once: true });
			window.addEventListener('beforeunload', stopPoll, { once: true });
		}

		/* Expose apply for automated smoke tests without polluting production DOM */
		pageRoot._apply = apply;
		return pageRoot;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
