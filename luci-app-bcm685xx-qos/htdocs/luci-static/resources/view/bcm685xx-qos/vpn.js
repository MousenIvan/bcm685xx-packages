// SPDX-License-Identifier: GPL-2.0-or-later
'use strict';
'require view';
'require dom';
'require bcm685xx-ui.ui as ui';
'require bcm685xx-qos.common as q';
'require bcm685xx-qos.rnr_hook as rnrHook';

function fmtNum(n) {
	if (n == null || !isFinite(Number(n)))
		return '—';
	return Number(n).toLocaleString();
}

function makeTable(headers, rows, emptyText) {
	if (!rows.length)
		return E('p', { class: 'bcm-qos-note' }, [emptyText]);
	return E('div', { class: 'bcm-qos-table-wrap' }, [
		E('table', { class: 'bcm-qos-table' }, [
			E('thead', {}, [E('tr', {}, headers.map(function(h) { return E('th', {}, [h]); }))]),
			E('tbody', {}, rows)
		])
	]);
}

function renderLiveVpn(container, data) {
	var vpn = (data && data.vpn) || {};
	var kmods = vpn.kmods || [];
	var tools = vpn.tools || [];
	var ifaces = vpn.interfaces || [];
	var crypto = vpn.crypto || {};
	var tunnel = vpn.tunnel || {};
	var feats = crypto.features || {};

	var kmodReady = kmods.filter(function(m) { return m.loaded; }).length;
	var toolReady = tools.filter(function(t) { return t.present; }).length;
	var upIfaces = ifaces.filter(function(i) { return i.operstate === 'up' || i.operstate === 'unknown'; }).length;

	var envRows = [];
	kmods.forEach(function(m) {
		envRows.push(E('tr', {}, [
			E('td', { class: 'bcm-qos-mono' }, [m.name]),
			E('td', {}, [_('Kernel Module')]),
			E('td', {}, [m.loaded ? q.badge(_('Loaded (ref %d)').format(m.refcnt), 'good') : q.badge(_('Not loaded'), '')]),
			E('td', { class: 'bcm-qos-wrap' }, [m.role ? _(m.role) : '—'])
		]));
	});
	tools.forEach(function(t) {
		var sb = !t.present ? q.badge(_('Not installed'), '')
			: (t.running === true ? q.badge(_('Running'), 'good') : q.badge(_('Installed'), 'info'));
		envRows.push(E('tr', {}, [
			E('td', { class: 'bcm-qos-mono' }, [t.name]),
			E('td', {}, [_('Userspace Tool')]),
			E('td', {}, [sb]),
			E('td', { class: 'bcm-qos-wrap' }, [(t.role ? _(t.role) : '') + (t.path ? (' (' + t.path + ')') : '')])
		]));
	});

	var ifaceRows = ifaces.map(function(i) {
		var isUp = (i.operstate === 'up' || i.operstate === 'unknown');
		return E('tr', {}, [
			E('td', { class: 'bcm-qos-mono' }, [E('strong', {}, [i.name])]),
			E('td', { class: 'bcm-qos-mono' }, [String(i.mtu || '—')]),
			E('td', { class: 'bcm-qos-mono' }, [q.formatBytes(i.rx_bytes || 0) + ' / ' + q.formatBytes(i.tx_bytes || 0)]),
			E('td', {}, [q.badge(isUp ? _('Active') : (i.operstate || _('Down')), isUp ? 'good' : 'warn')])
		]);
	});

	var algos = crypto.algorithms || [];
	var bestByAlgo = {};
	algos.forEach(function(a) {
		if (a.selftest === 'passed' && (bestByAlgo[a.name] == null || a.priority > bestByAlgo[a.name]))
			bestByAlgo[a.name] = a.priority;
	});
	var cryptoRows = algos.map(function(a) {
		var isDefault = a.selftest === 'passed' && bestByAlgo[a.name] === a.priority;
		return E('tr', {}, [
			E('td', { class: 'bcm-qos-mono' }, [a.name]),
			E('td', { class: 'bcm-qos-mono' }, [a.driver]),
			E('td', {}, [a.hw_engine ? q.badge(_('ARMv8 Crypto CE'), 'good') : q.badge(_('ARMv8 NEON SIMD'), 'info')]),
			E('td', { class: 'bcm-qos-mono' }, [String(a.priority)]),
			E('td', {}, [
				a.selftest === 'passed'
					? q.badge(isDefault ? _('Passed · Kernel Default') : _('Passed'), isDefault ? 'good' : '')
					: q.badge(a.selftest || _('unknown'), 'warn')
			])
		]);
	});

	var ceFlags = [];
	if (feats.aes) ceFlags.push('AES-CE');
	if (feats.pmull) ceFlags.push('PMULL');
	if (feats.sha2) ceFlags.push('SHA2');
	if (feats.sha1) ceFlags.push('SHA1');
	if (feats.crc32) ceFlags.push('CRC32');

	dom.content(container, [
		q.guideCard(_('BCM6856 ARMv8 Crypto Extensions, TRNG & Runner Core 6 Tunnels'), [
			_('1. Broadcom BCM68560_B1 dual-core Cortex-A53 provides hardware ARMv8 AES-CE, PMULL, SHA2, and NEON ChaCha20-Poly1305 acceleration for WireGuard, IPsec, OpenVPN, and kTLS.'),
			_('2. Broadcom iproc-rng200 hardware TRNG feeds kernel entropy directly alongside urngd.'),
			_('3. Runner Core 6 (m2u_tunnel) tracks VXLAN, GRE, MAP-T/6in4, and IPv4/IPv6 multicast-to-unicast offload counters.')
		]),
		E('div', { class: 'bcm-qos-grid' }, [
			q.card(
				_('ARMv8 Crypto Extensions (Cortex-A53)'),
				q.badge(crypto.available ? _('CE Active') : _('NEON / SW'), crypto.available ? 'good' : 'warn'),
				[
					E('div', { class: 'bcm-qos-kpi' }, [ceFlags.length ? ceFlags.join(' · ') : _('NEON SIMD')]),
					E('p', { class: 'bcm-qos-note' }, [
						_('HW CE drivers: %d · NEON drivers: %d').format(
							(crypto.hw_algos || []).length, (crypto.sw_algos || []).length
						)
					])
				]
			),
			q.card(
				_('Broadcom Hardware TRNG (iproc-rng200)'),
				q.badge(crypto.has_trng ? _('Active') : _('Unavailable'), crypto.has_trng ? 'good' : 'warn'),
				[
					E('div', { class: 'bcm-qos-kpi bcm-qos-mono' }, [crypto.trng || '—']),
					E('p', { class: 'bcm-qos-note' }, [
						_('Crypto / RNG IRQs: %s').format(fmtNum(crypto.irq_total || 0))
					])
				]
			),
			q.card(
				_('Runner Core 6 M2U & Tunnel Offload'),
				q.badge(tunnel.available ? (tunnel.active ? _('Active') : _('Standby')) : _('Unavailable'),
					tunnel.available ? (tunnel.active ? 'good' : 'info') : ''),
				[
					E('div', { class: 'bcm-qos-kpi' }, [_('%s pkts').format(fmtNum(tunnel.pkts || 0))]),
					E('p', { class: 'bcm-qos-note' }, [
						_('VXLAN %s · GRE %s · MAP-T %s · M2U Replicas %s').format(
							fmtNum(tunnel.vxlan || 0), fmtNum(tunnel.gre || 0),
							fmtNum(tunnel.mapt_6in4 || 0), fmtNum(tunnel.m2u_replicas || 0)
						)
					])
				]
			),
			q.card(
				_('Active VPN / Tunnel Interfaces'),
				upIfaces > 0 ? q.badge(_('%d active').format(upIfaces), 'good') : q.badge(_('None active'), ''),
				[
					E('div', { class: 'bcm-qos-kpi' }, [_('%d interfaces').format(ifaces.length)]),
					E('p', { class: 'bcm-qos-note' }, [
						_('Modules %d / %d · Tools %d / %d').format(kmodReady, kmods.length, toolReady, tools.length)
					])
				]
			)
		]),
		q.card(
			_('Active Tunnel & VPN Network Interfaces'),
			q.badge(_('%d detected').format(ifaces.length), ifaces.length ? 'good' : ''),
			[makeTable(
				[_('Interface'), _('MTU'), _('RX / TX Volume'), _('State')],
				ifaceRows,
				_('No active WireGuard, TUN/TAP, L2TP, PPTP, GRE, or VXLAN interfaces detected.')
			)]
		),
		q.card(
			_('Crypto & Tunnel Kernel Modules / Tools'),
			q.badge(_('Live Check'), ''),
			[makeTable(
				[_('Component'), _('Category'), _('Status'), _('Role / Path')],
				envRows,
				_('Unable to read module and daemon status.')
			)]
		),
		q.card(
			_('Kernel Crypto Priority Table (/proc/crypto)'),
			q.badge('/proc/crypto', ''),
			[makeTable(
				[_('Algorithm'), _('Driver'), _('Execution Unit'), _('Priority'), _('Self-Test & Selection')],
				cryptoRows,
				_('Unable to read /proc/crypto algorithm list.')
			)]
		)
	]);
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	render: function() {
		var liveMount = E('div');
		var rnrMount = E('div');
		var refreshRnr = rnrHook.mount(rnrMount, ['m2u', 'natc'], _('BCM6856 Runner Core 6 Tunnel & Multicast Offload'), false);
		var combinedLive = E('div', {}, [liveMount, rnrMount]);

		return q.setupLivePage(
			_('ARMv8 Crypto, VPN & Tunnel Acceleration'),
			_('Live Broadcom BCM6856 ARMv8 AES-CE/PMULL/SHA2, ChaCha20-Poly1305 NEON, iproc-rng200 TRNG, Runner Core 6 VXLAN/GRE/MAP-T/M2U, and VPN interfaces.'),
			combinedLive,
			function(next) {
				renderLiveVpn(liveMount, next);
				refreshRnr();
			},
			null,
			{ hideApply: true, statusScope: 'vpn' }
		);
	}
});
