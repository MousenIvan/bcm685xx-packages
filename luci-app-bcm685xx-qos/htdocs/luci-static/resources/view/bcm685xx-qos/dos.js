// SPDX-License-Identifier: GPL-2.0-or-later
'use strict';
'require view';
'require dom';
'require form';
'require ui as luciUi';
'require uci';
'require bcm685xx-ui.ui as ui';
'require bcm685xx-qos.common as q';
'require bcm685xx-qos.rnr_hook as rnrHook';

var DOS_RULES = [
	{ id: 'null_scan', label: _('TCP NULL Scan (all TCP flags zero)') },
	{ id: 'xma_scan', label: _('TCP Xmas Scan (FIN+URG+PSH flags set)') },
	{ id: 'syn_fin_scan', label: _('TCP SYN+FIN Scan (illegal combined flags)') },
	{ id: 'blat_attacks', label: _('Blat Attack (SYN+RST illegal flags)') },
	{ id: 'icmp_fragment', label: _('ICMP Fragment Attack (fragmented ICMP packets)') },
	{ id: 'syn_flood', label: _('TCP SYN Flood (rate-limited half-open bursts)') },
	{ id: 'fin_flood', label: _('TCP FIN Flood (rate-limited teardown bursts)') },
	{ id: 'icmp_flood', label: _('ICMP / ICMPv6 Flood (rate-limited ping bursts)') }
];

function fmtNum(n) {
	if (n == null || !isFinite(Number(n)))
		return '—';
	return Number(n).toLocaleString();
}

return view.extend({
	load: function() {
		return uci.load('bcm685xx_qos');
	},

	render: function() {
		var liveMount = E('div');
		var rnrBadgeMount = E('span', { style: 'display:inline-flex;align-items:center' });
		var refreshRnrBadge = rnrHook.mountBadge(rnrBadgeMount, ['dos'], _('Runner Core 5 DoS'));
		var lastRefresh = null;
		var canWrite = L.hasViewPermission();

		function renderLiveDos(data) {
			var dos = (data && data.dos) || {};
			var rdos = (data && data.rnr_dos) || {};
			var enabled = !!dos.enabled;
			var disabledList = Array.isArray(dos.disabled_types) ? dos.disabled_types : [];
			var disabledSet = {};
			disabledList.forEach(function(id) { disabledSet[id] = true; });

			var byId = {};
			(dos.types || []).forEach(function(t) {
				var key = t.id || t.name;
				if (key) byId[key] = t;
			});

			var activeCount = 0;
			var rows = DOS_RULES.map(function(meta) {
				var live = byId[meta.id] || {};
				var isOn = (live.enabled != null) ? !!live.enabled : (enabled && !disabledSet[meta.id]);
				if (isOn) activeCount++;
				var statusBadge = !enabled
					? q.badge(_('Inactive'), '')
					: (isOn ? q.badge(_('Enabled'), 'good') : q.badge(_('Exempted'), 'warn'));
				var drops = Number(live.drops || 0);
				var bytes = Number(live.bytes || 0);
				return E('tr', {}, [
					E('td', { class: 'bcm-qos-mono' }, [meta.id]),
					E('td', {}, [live.label ? _(live.label) : meta.label]),
					E('td', {}, [statusBadge]),
					E('td', { class: 'bcm-qos-mono', style: drops > 0 ? 'color:var(--bcm-qos-warn);font-weight:600' : '' }, [fmtNum(drops)]),
					E('td', { class: 'bcm-qos-mono' }, [q.formatBytes(bytes)])
				]);
			});

			var totalDrops = dos.total_drops != null ? Number(dos.total_drops) : 0;

			var resetBtn = canWrite ? E('button', {
				type: 'button',
				class: 'btn cbi-button bcm-qos-btn-sm',
				click: function() {
					resetBtn.disabled = true;
					q.callClearDosFlood({}).then(function(res) {
						resetBtn.disabled = false;
						if (res && res.ok === false) {
							luciUi.addNotification(null, E('p', {}, [_('Reset failed: %s').format(res.error || _('Unknown error'))]), 'warning');
							return;
						}
						luciUi.addNotification(null, E('p', {}, [_('Netfilter DoS drop counters reset.')]), 'info');
						if (lastRefresh) lastRefresh();
					}).catch(function(err) {
						resetBtn.disabled = false;
						luciUi.addNotification(null, E('p', {}, [err && err.message ? err.message : String(err)]), 'error');
					});
				}
			}, [_('Reset Counters')]) : null;

			var hwCard = q.card(
				_('Runner Core 5 Hardware DoS Shield'),
				q.badge(rdos.available ? (rdos.active ? _('HW Active') : _('Standby')) : _('Unavailable'),
					rdos.available ? (rdos.active ? (rdos.alerts > 0 ? 'warn' : 'good') : '') : ''),
				[
					E('div', { class: 'bcm-qos-kpi' }, [
						_('%s alerts / %s checks').format(fmtNum(rdos.alerts || 0), fmtNum(rdos.checks || 0))
					]),
					E('p', { class: 'bcm-qos-note' }, [
						_('LAND/Blat %s · Xmas/NULL %s · SYN+FIN/RST %s · BadFrag %s · Pod %s · Bogon %s · Scan %s · IPv6 Anom %s').format(
							fmtNum(rdos.land_blat || 0), fmtNum(rdos.xmas_null || 0), fmtNum(rdos.syn_fin_rst || 0),
							fmtNum(rdos.bad_frag_ihl || 0), fmtNum(rdos.icmp_pod || 0), fmtNum(rdos.bogon_src || 0),
							fmtNum(rdos.scan_alerts || 0), fmtNum(rdos.ipv6_anom || 0)
						)
					]),
					(rdos.last_src && rdos.last_src !== '' && rdos.last_src !== '0.0.0.0') ? E('p', { class: 'bcm-qos-note bcm-qos-mono' }, [
						_('Last hardware alert #%d: %s:%d → %s:%d').format(
							rdos.last_code || 0, rdos.last_src, rdos.last_sport || 0, rdos.last_dst || '—', rdos.last_dport || 0
						)
					]) : null
				]
			);

			dom.content(liveMount, [
				q.guideCard(_('Dual-Layer DoS Protection (Runner Core 5 + Netfilter)'), [
					_('1. Runner Core 5 (dos_shield) inspects forwarded packets directly in BCM6856 silicon for LAND/Blat, Xmas/NULL, bad fragments, bogons, and IPv6 anomalies.'),
					_('2. Netfilter chain "inet fw4 bcm685xx_qos_dos" enforces 8 configurable prerouting drop & flood rate-limit rules before connection tracking.'),
					_('3. If speed tests or local diagnostics trigger false positives, exempt individual rules or raise the flood thresholds below.')
				]),
				E('div', { class: 'bcm-qos-grid' }, [
					hwCard,
					q.card(
						_('Netfilter Protection Engine'),
						q.badge(enabled ? _('%d / 8 Active').format(activeCount) : _('Disabled'), enabled ? 'good' : ''),
						[
							E('div', { class: 'bcm-qos-kpi' }, [
								enabled ? _('inet fw4 bcm685xx_qos_dos') : _('Not Enabled')
							]),
							E('p', { class: 'bcm-qos-note' }, [
								_('Dropped: %s · Thresholds: ICMP %s · SYN %s · FIN %s (pkt/s)').format(
									fmtNum(totalDrops),
									fmtNum(dos.icmp_th != null ? dos.icmp_th : 1000),
									fmtNum(dos.syn_th != null ? dos.syn_th : 2000),
									fmtNum(dos.fin_th != null ? dos.fin_th : 2000)
								)
							])
						]
					)
				]),
				q.card(
					_('Live Netfilter DoS Rules (8 Rules)'),
					resetBtn || q.badge(enabled ? _('Monitoring') : _('Inactive'), ''),
					[
						E('div', { class: 'bcm-qos-table-wrap' }, [
							E('table', { class: 'bcm-qos-table' }, [
								E('thead', {}, [E('tr', {}, [
									E('th', {}, [_('Rule ID')]),
									E('th', {}, [_('Protection Check')]),
									E('th', {}, [_('Status')]),
									E('th', {}, [_('Dropped Packets')]),
									E('th', {}, [_('Dropped Bytes')])
								])]),
								E('tbody', {}, rows)
							])
						])
					]
				)
			]);
		}

		var m = new form.Map('bcm685xx_qos', null, null);
		var sg = m.section(form.NamedSection, 'global', 'global', _('Netfilter DoS & Flood Protection Settings'));
		sg.anonymous = true;
		sg.addremove = false;

		var o;
		o = sg.option(form.Flag, 'dos_enabled', _('Enable Netfilter DoS & Flood Protection'),
			_('Installs the 8 nftables prerouting rules in "inet fw4 bcm685xx_qos_dos" before connection tracking and NATC offload.'));
		o.rmempty = false;
		o.default = '0';

		o = sg.option(form.Value, 'dos_icmp_th', _('ICMP Flood Threshold (1–65535 pkt/s)'),
			_('Maximum allowed ICMP rate before flood packets are dropped (leave blank for default 1000).'));
		o.depends('dos_enabled', '1');
		o.datatype = 'range(1,65535)';
		o.placeholder = '1000';
		o.rmempty = true;

		o = sg.option(form.Value, 'dos_syn_th', _('TCP SYN Flood Threshold (1–65535 pkt/s)'),
			_('Maximum allowed TCP SYN rate before flood packets are dropped (leave blank for default 2000).'));
		o.depends('dos_enabled', '1');
		o.datatype = 'range(1,65535)';
		o.placeholder = '2000';
		o.rmempty = true;

		o = sg.option(form.Value, 'dos_fin_th', _('TCP FIN Flood Threshold (1–65535 pkt/s)'),
			_('Maximum allowed TCP FIN rate before flood packets are dropped (leave blank for default 2000).'));
		o.depends('dos_enabled', '1');
		o.datatype = 'range(1,65535)';
		o.placeholder = '2000';
		o.rmempty = true;

		o = sg.option(form.MultiValue, 'dos_disabled_types', _('Exempted (Disabled) Attack Types'),
			_('All 8 rules are active when DoS protection is enabled. Select any individual rule here to exempt it if false positives occur.'));
		o.depends('dos_enabled', '1');
		o.rmempty = true;
		DOS_RULES.forEach(function(r) { o.value(r.id, r.label); });

		return m.render().then(function(formNode) {
			return q.setupLivePage(
				_('DoS Shield (Runner Core 5 + Netfilter)'),
				_('Live BCM6856 Runner Core 5 hardware anomaly detection combined with 8 configurable nftables prerouting flood/scan rules.'),
				liveMount,
				function(next) { renderLiveDos(next); refreshRnrBadge(); },
				formNode,
				{
					statusScope: 'dos',
					extraControls: [
						function(refreshFn) { lastRefresh = refreshFn; return rnrBadgeMount; }
					]
				}
			);
		});
	}
});
