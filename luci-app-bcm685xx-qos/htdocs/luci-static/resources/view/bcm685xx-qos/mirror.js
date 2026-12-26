// SPDX-License-Identifier: GPL-2.0-or-later
'use strict';
'require view';
'require dom';
'require form';
'require rpc';
'require ui as luciUi';
'require uci';
'require bcm685xx-ui.ui as ui';
'require bcm685xx-qos.common as q';

var callMirrorCmd = rpc.declare({
	object: 'luci.bcm685xx-qos',
	method: 'mirror_cmd',
	params: ['cmd'],
	expect: { '': {} },
	reject: true
});

var UNIMAC_PORTS = [
	['eth0', 'eth0 (2.5G WAN / YT8821C)'],
	['eth1', 'eth1 (LAN3 / EGPHY 1G)'],
	['eth2', 'eth2 (LAN2 / EGPHY 1G)'],
	['eth3', 'eth3 (LAN1 / EGPHY 1G)']
];

return view.extend({
	load: function() {
		return uci.load('bcm685xx_qos');
	},

	render: function() {
		var liveMount = E('div');
		var lastRefresh = null;
		var canWrite = L.hasViewPermission();

		function renderLiveMirror(data) {
			var mirror = (data && data.mirror) || {};
			var enabled = !!mirror.enabled;
			var monitorPort = mirror.monitor_port || null;
			var sources = Array.isArray(mirror.sources) ? mirror.sources : [];

			var clearBtn = canWrite ? E('button', {
				type: 'button',
				class: 'btn cbi-button cbi-button-remove bcm-qos-btn-sm',
				click: function() {
					clearBtn.disabled = true;
					callMirrorCmd('clear').then(function(res) {
						clearBtn.disabled = false;
						if (res && res.ok === false) {
							luciUi.addNotification(null, E('p', {}, [_('Clear failed: %s').format(res.error || _('Unknown error'))]), 'warning');
							return;
						}
						luciUi.addNotification(null, E('p', {}, [_('Cleared BCM6856 port mirror rules.')]), 'info');
						if (lastRefresh) lastRefresh();
					}).catch(function(err) {
						clearBtn.disabled = false;
						luciUi.addNotification(null, E('p', {}, [err && err.message ? err.message : String(err)]), 'error');
					});
				}
			}, [_('Clear Mirror Rules')]) : null;

			var rows = sources.map(function(s) {
				var dirs = [];
				if (s.ingress) dirs.push(q.badge(_('Ingress (RX)'), 'info'));
				if (s.egress) dirs.push(q.badge(_('Egress (TX)'), 'info'));
				if (!dirs.length) dirs.push(q.badge(_('None'), ''));

				return E('tr', {}, [
					E('td', { class: 'bcm-qos-mono' }, [E('strong', {}, [s.dev || '—'])]),
					E('td', {}, [E('div', { style: 'display:flex;flex-wrap:wrap;gap:6px' }, dirs)]),
					E('td', { class: 'bcm-qos-mono' }, [s.target || monitorPort || '—']),
					E('td', {}, [s.in_hw ? q.badge(_('HW Offload'), 'good') : q.badge(_('tc mirred'), 'info')])
				]);
			});
			if (!rows.length) {
				rows.push(E('tr', {}, [
					E('td', { colspan: 4, class: 'bcm-qos-note' }, [_('No active tc mirred rules installed.')])
				]));
			}

			dom.content(liveMount, [
				q.guideCard(_('How BCM6856 UNIMAC Port Mirroring Works'), [
					_('1. Mirrors traffic from selected BCM6856 UNIMAC ports (eth0–eth3) to a dedicated monitor port using Linux tc clsact + matchall mirred rules.'),
					_('2. The target monitor port is automatically excluded from source ports to prevent loopback storms.'),
					_('3. Disable mirroring or click "Clear Mirror Rules" after packet capture to avoid consuming monitor port bandwidth.')
				]),
				E('div', { class: 'bcm-qos-grid' }, [
					q.card(
						_('Mirror Session Status'),
						q.badge(enabled ? _('Mirroring Active') : _('Disabled'), enabled ? 'warn' : 'good'),
						[
							E('div', { class: 'bcm-qos-kpi' }, [
								enabled ? _('%d source port(s)').format(sources.length) : _('Inactive')
							]),
							E('p', { class: 'bcm-qos-note' }, [
								_('Backend: %s').format(mirror.backend || 'bcm6856_tc_mirred')
							])
						]
					),
					q.card(
						_('Target Monitor Port'),
						q.badge(monitorPort ? _('Assigned') : _('None'), monitorPort ? 'info' : ''),
						[
							E('div', { class: 'bcm-qos-kpi bcm-qos-mono' }, [monitorPort || '—']),
							E('p', { class: 'bcm-qos-note' }, [
								_('Connect your capture host running Wireshark or tcpdump to this Ethernet port.')
							])
						]
					)
				]),
				q.card(
					_('Active Port Mirror Rules'),
					clearBtn || q.badge(enabled ? _('Active') : _('Idle'), ''),
					[
						E('div', { class: 'bcm-qos-table-wrap' }, [
							E('table', { class: 'bcm-qos-table' }, [
								E('thead', {}, [E('tr', {}, [
									E('th', {}, [_('Source Port')]),
									E('th', {}, [_('Direction')]),
									E('th', {}, [_('Target Port')]),
									E('th', {}, [_('Engine')])
								])]),
								E('tbody', {}, rows)
							])
						])
					]
				)
			]);
		}

		var m = new form.Map('bcm685xx_qos', null, null);
		var sg = m.section(form.NamedSection, 'global', 'global', _('BCM6856 Port Mirroring Settings'));
		sg.anonymous = true;
		sg.addremove = false;

		var o;
		o = sg.option(form.Flag, 'mirror_enabled', _('Enable Port Mirroring'),
			_('Installs tc clsact + matchall mirred rules to copy selected UNIMAC port frames to the target monitor port.'));
		o.default = '0';
		o.rmempty = false;

		o = sg.option(form.MultiValue, 'mirror_src', _('Source Ports to Mirror'),
			_('Select one or more UNIMAC ports to mirror. The target monitor port is automatically excluded from sources.'));
		o.depends('mirror_enabled', '1');
		o.rmempty = true;
		UNIMAC_PORTS.forEach(function(p) { o.value(p[0], p[1]); });

		o = sg.option(form.ListValue, 'mirror_dir', _('Mirror Direction'));
		o.depends('mirror_enabled', '1');
		o.default = 'both';
		o.value('both', _('Ingress + Egress (RX + TX)'));
		o.value('ingress', _('Ingress (RX) only'));
		o.value('egress', _('Egress (TX) only'));

		o = sg.option(form.ListValue, 'mirror_port', _('Target Monitor Port'),
			_('Packets copied from source ports are transmitted out of this Ethernet port.'));
		o.depends('mirror_enabled', '1');
		o.default = 'eth3';
		UNIMAC_PORTS.forEach(function(p) { o.value(p[0], p[1]); });

		return m.render().then(function(formNode) {
			return q.setupLivePage(
				_('BCM6856 UNIMAC Port Mirroring'),
				_('Mirror selected Broadcom BCM6856 UNIMAC ports (eth0–eth3) to a dedicated capture port via tc matchall mirred.'),
				liveMount,
				function(next) { renderLiveMirror(next); },
				formNode,
				{
					statusScope: 'mirror',
					extraControls: [
						function(refreshFn) { lastRefresh = refreshFn; return null; }
					]
				}
			);
		});
	}
});
