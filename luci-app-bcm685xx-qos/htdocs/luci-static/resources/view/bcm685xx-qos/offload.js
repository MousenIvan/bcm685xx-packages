// SPDX-License-Identifier: GPL-2.0-or-later
'use strict';
'require view';
'require dom';
'require ui as luciUi';
'require bcm685xx-ui.ui as ui';
'require bcm685xx-qos.common as q';
'require bcm685xx-qos.rnr_hook as rnrHook';

function fmtNum(n) {
	if (n == null || !isFinite(Number(n)))
		return '—';
	return Number(n).toLocaleString();
}

function featBadge(val) {
	if (val === true || val === 1 || val === 'on')
		return q.badge(_('On'), 'good');
	if (val === false || val === 0 || val === 'off')
		return q.badge(_('Off'), '');
	return q.badge(_('Unavailable'), 'warn');
}

function renderLiveOffload(container, data, onRefresh) {
	var txOffload = (data && data.tx_offload) || {};
	var rnr = (data && data.rnr) || txOffload.rnr || {};
	var fw4Off = (data && data.fw4_offload) || {};
	var bcmDp = (data && data.bcm_dp) || {};
	var tcpCc = bcmDp.tcp_cc || {};
	var ccAvail = Array.isArray(tcpCc.available) ? tcpCc.available : [];
	var canWrite = L.hasViewPermission();

	function runRnrAction(btn, action, enabled, cc) {
		if (btn) btn.disabled = true;
		q.callSetRnrTuning(action, enabled ? 1 : 0, cc || '').then(function(res) {
			if (res && res.ok) {
				luciUi.addNotification(null, E('p', {}, [_('Applied BCM6856 Runner tuning: %s').format(action)]), 'info');
				if (onRefresh) onRefresh();
			} else {
				luciUi.addNotification(null, E('p', {}, [(res && res.error) ? res.error : _('Operation failed')]), 'warning');
			}
		}).catch(function(err) {
			luciUi.addNotification(null, E('p', {}, [(err && err.message) ? err.message : _('RPC failed')]), 'error');
		}).finally(function() {
			if (btn) btn.disabled = false;
		});
	}

	var natcCard = q.card(
		_('BCM6856 Runner Core 0 NATC & fw4 Flow Offload'),
		q.badge(rnr.available ? (rnr.enabled ? _('NATC Active') : _('Standby')) : _('Unavailable'),
			rnr.available ? (rnr.enabled ? 'good' : 'warn') : ''),
		[
			E('div', { class: 'bcm-qos-kpi' }, [_('%s active flows').format(fmtNum(rnr.active_flows || 0))]),
			E('p', { class: 'bcm-qos-note' }, [
				_('NATC Hits: %s · Misses: %s · XRDP Fastpath: %s · Features: %s').format(
					fmtNum(rnr.natc_hits || 0),
					fmtNum(rnr.natc_misses || 0),
					rnr.xrdp_offload_enabled ? _('Enabled') : _('Off'),
					rnr.features_hex || '0x0'
				)
			]),
			E('p', { class: 'bcm-qos-note' }, [
				_('fw4 flowtable: %s · SW offload: %s · HW offload: %s · FullCone: %s · WAN: %s').format(
					fw4Off.flowtable_ft ? _('On') : _('Off'),
					fw4Off.flow_offloading ? _('On') : _('Off'),
					fw4Off.flow_offloading_hw ? _('On') : _('Off'),
					fw4Off.fullcone ? _('On') : _('Off'),
					fw4Off.wan_dev || 'eth0'
				)
			]),
			E('div', { class: 'bcm-qos-actions-row' }, [
				canWrite ? E('button', {
					type: 'button',
					class: 'btn cbi-button bcm-qos-btn-sm',
					click: function(ev) { runRnrAction(ev.currentTarget, 'flush_natc', 1, ''); }
				}, [_('Flush NATC Flow Table')]) : null,
				E('a', { href: L.url('admin/network/firewall'), class: 'btn cbi-button bcm-qos-btn-sm' }, [_('Firewall')]),
				E('a', { href: L.url('admin/network/bcm685xx_qos/te'), class: 'btn cbi-button bcm-qos-btn-sm' }, [_('CNPL & QM Pipeline')]),
				E('a', { href: L.url('admin/network/bcm685xx_qos/vpn'), class: 'btn cbi-button bcm-qos-btn-sm' }, [_('ARMv8 Crypto & VPN')])
			])
		]
	);

	var nic = txOffload.nic_features || null;
	var nicDev = (nic && nic.dev) || fw4Off.wan_dev || 'eth0';
	var nicRows = [
		[_('RX Checksum Offload'), 'rx_csum', nic ? nic.rx_csum : null],
		[_('TX Checksum Offload'), 'tx_csum', nic ? nic.tx_csum : null],
		[_('Scatter-Gather'), 'sg', nic ? nic.sg : null],
		[_('TCP Segmentation Offload (TSO)'), 'tso', nic ? nic.tso : null],
		[_('Generic Segmentation Offload (GSO)'), 'gso', nic ? nic.gso : null],
		[_('Generic Receive Offload (GRO)'), 'gro', nic ? nic.gro : null]
	];
	var nicEnabledCnt = nicRows.filter(function(r) { return r[2] === true; }).length;
	var nicCard = q.card(
		_('Live NIC Offload Features (ethtool -k)'),
		q.badge(nic ? _('%d / %d on · %s').format(nicEnabledCnt, nicRows.length, nicDev) : _('Unavailable'), nic ? 'good' : 'warn'),
		[
			E('div', { class: 'bcm-qos-table-wrap' }, [
				E('table', { class: 'bcm-qos-table' }, [
					E('thead', {}, [E('tr', {}, [
						E('th', {}, [_('Feature')]),
						E('th', {}, [_('Key')]),
						E('th', {}, [_('State')])
					])]),
					E('tbody', {}, nicRows.map(function(r) {
						return E('tr', {}, [
							E('td', {}, [r[0]]),
							E('td', { class: 'bcm-qos-mono' }, [r[1]]),
							E('td', {}, [featBadge(r[2])])
						]);
					}))
				])
			])
		]
	);

	var policyRows = [
		{
			key: 'fakeip_bypass',
			label: _('Fake-IP & DNS Protection Lock (198.18.0.0/15 Bypass)'),
			desc: _('Keeps proxy Fake-IP and DNS control flows on CPU so Mihomo/Clash/Sing-box never break under NATC fastpath.'),
			state: !!rnr.fakeip_bypass
		},
		{
			key: 'ipv6_fastpath',
			label: _('NATC IPv6 Hardware Fastpath'),
			desc: _('Accelerates native IPv6 routed flows through Runner Core 0 NATC hardware hash tables.'),
			state: !!rnr.ipv6_fastpath
		},
		{
			key: 'drop_quic',
			label: _('Fastpath QUIC (UDP/443) Drop / Downgrade Guard'),
			desc: _('Optionally drops QUIC UDP/443 in fastpath to force TLS/TCP fallback for strict proxy or L7 DPI inspection.'),
			state: !!rnr.drop_quic
		}
	];

	var policyCard = q.card(
		_('XRDP Fastpath Policy & TCP Congestion Control (BBR)'),
		q.badge('fp_policy=0x' + Number(rnr.fp_policy || 0).toString(16), 'info'),
		[
			E('div', { class: 'bcm-qos-table-wrap' }, [
				E('table', { class: 'bcm-qos-table' }, [
					E('thead', {}, [E('tr', {}, [
						E('th', {}, [_('Policy Control')]),
						E('th', {}, [_('State')]),
						E('th', {}, [_('Action')])
					])]),
					E('tbody', {}, policyRows.map(function(row) {
						var btn = E('button', {
							type: 'button',
							class: 'btn cbi-button bcm-qos-btn-sm' + (row.state ? '' : ' cbi-button-action'),
							disabled: !canWrite || !rnr.available,
							click: function() { runRnrAction(btn, row.key, !row.state, ''); }
						}, [row.state ? _('Disable') : _('Enable')]);
						return E('tr', {}, [
							E('td', {}, [
								E('strong', {}, [row.label]),
								E('div', { class: 'bcm-qos-note', style: 'margin:2px 0 0' }, [row.desc])
							]),
							E('td', {}, [featBadge(rnr.available ? row.state : null)]),
							E('td', {}, [btn])
						]);
					}))
				])
			]),
			E('div', { class: 'bcm-qos-actions-row', style: 'margin-top:12px;align-items:center' }, [
				E('strong', { style: 'margin-right:8px' }, [_('TCP Congestion Control:')]),
				ccAvail.length ? E('span', {}, ccAvail.map(function(cc) {
					var isCur = cc === tcpCc.current;
					return E('button', {
						type: 'button',
						class: 'btn cbi-button bcm-qos-btn-sm' + (isCur ? ' cbi-button-action' : ''),
						disabled: !canWrite || isCur,
						style: 'margin-right:6px',
						click: function(ev) { runRnrAction(ev.currentTarget, 'tcp_cc', 0, cc); }
					}, [cc.toUpperCase() + (isCur ? ' ✓' : '')]);
				})) : E('span', { class: 'bcm-qos-note' }, [tcpCc.current || '—']),
				tcpCc.default_qdisc ? E('span', { class: 'bcm-qos-note', style: 'margin-left:8px' }, [_('Default qdisc: %s').format(tcpCc.default_qdisc)]) : null
			])
		]
	);

	var steer = txOffload.steering || {};
	var steerDevs = steer.devices || [];
	var steerCard = q.card(
		_('SMP Packet Steering (RPS / XPS on Cortex-A53)'),
		q.badge(steer.rps_flow_entries > 0 ? _('RFS %s').format(fmtNum(steer.rps_flow_entries)) : _('Standard'), steer.rps_flow_entries > 0 ? 'good' : ''),
		[
			E('div', { class: 'bcm-qos-table-wrap' }, [
				E('table', { class: 'bcm-qos-table' }, [
					E('thead', {}, [E('tr', {}, [
						E('th', {}, [_('Interface')]),
						E('th', {}, [_('RPS CPUs Mask')]),
						E('th', {}, [_('XPS CPUs Mask')])
					])]),
					E('tbody', {}, steerDevs.length ? steerDevs.map(function(d) {
						return E('tr', {}, [
							E('td', { class: 'bcm-qos-mono' }, [E('strong', {}, [d.dev || '—'])]),
							E('td', { class: 'bcm-qos-mono' }, [d.rps_cpus || '—']),
							E('td', { class: 'bcm-qos-mono' }, [d.xps_cpus || '—'])
						]);
					}) : [E('tr', {}, [E('td', { colspan: 3, class: 'bcm-qos-note' }, [_('No RPS/XPS device queues reported.')])])])
				])
			])
		]
	);

	dom.content(container, [
		q.guideCard(_('BCM68560_B1 Hardware Offload & XRDP Fastpath'), [
			_('1. Monitors Broadcom BCM6856 Runner Core 0 NATC hardware flow offload alongside Linux fw4 flowtable and NIC ethtool flags.'),
			_('2. Fake-IP Protection Lock prevents proxy 198.18.0.0/15 and DNS flows from bypassing software proxy rules while accelerating normal WAN traffic.'),
			_('3. TCP BBR / CUBIC switching adjusts host-terminated TCP congestion control live without interrupting active Runner flows.')
		]),
		E('div', { class: 'bcm-qos-grid' }, [natcCard, nicCard]),
		policyCard,
		steerCard
	]);
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	render: function() {
		var liveMount = E('div');
		var rnrMount = E('div');
		var refreshRnr = rnrHook.mount(rnrMount, ['natc', 'qos', 'dpi', 'dos', 'm2u'], _('BCM6856 XRDP 8-Core Runner Summary'), true);
		var combinedLive = E('div', {}, [liveMount, rnrMount]);

		function triggerRefresh() {
			q.callStatusScoped('offload').then(function(next) {
				if (next) renderLiveOffload(liveMount, next, triggerRefresh);
			});
		}

		return q.setupLivePage(
			_('Hardware Offload & XRDP NATC Fastpath'),
			_('Live Broadcom BCM6856 Runner Core 0 NATC offload, Fake-IP protection lock, fw4 flowtable, NIC ethtool features, TCP BBR, and RPS/XPS steering.'),
			combinedLive,
			function(next) {
				renderLiveOffload(liveMount, next, triggerRefresh);
				refreshRnr();
			},
			null,
			{ hideApply: true, statusScope: 'offload' }
		);
	}
});
