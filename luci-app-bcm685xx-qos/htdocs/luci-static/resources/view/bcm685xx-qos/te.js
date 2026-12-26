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

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	render: function() {
		var liveMount = E('div');
		var rnrBadgeMount = E('span', { style: 'display:inline-flex;align-items:center' });
		var refreshRnrBadge = rnrHook.mountBadge(rnrBadgeMount, ['qos', 'natc', 'dpi'], _('Runner Core 1'));
		var canWrite = L.hasViewPermission();
		var lastRefresh = null;

		function renderLive(data) {
			var d = data || {};
			var rnr = d.rnr || {};
			var cnpl = d.rnr_qos || {};
			var cores = d.rnr_cores || {};
			var tq = cores.tx_qos || {};
			var preset = d.queue_preset || 'smart_default';

			var kpiNatc = q.card(
				_('Runner Core 0 NATC Fastpath'),
				q.badge(rnr.available ? (rnr.enabled ? _('Active') : _('Standby')) : _('Unavailable'),
					rnr.available ? (rnr.enabled ? 'good' : 'warn') : ''),
				[
					E('div', { class: 'bcm-qos-kpi' }, [_('%s flows').format(fmtNum(rnr.active_flows || 0))]),
					E('p', { class: 'bcm-qos-note' }, [
						_('NATC Hits: %s · Misses: %s · Policy: FakeIP=%s IPv6=%s').format(
							fmtNum(rnr.natc_hits || 0),
							fmtNum(rnr.natc_misses || 0),
							rnr.fakeip_bypass ? _('On') : _('Off'),
							rnr.ipv6_fastpath ? _('On') : _('Off')
						)
					])
				]
			);

			var kpiTxQos = q.card(
				_('Runner Core 1 TX QoS Engine'),
				q.badge(tq.active ? _('Active') : _('Standby'), tq.active ? 'good' : ''),
				[
					E('div', { class: 'bcm-qos-kpi' }, [_('%s pkts').format(fmtNum(tq.pkts || 0))]),
					E('p', { class: 'bcm-qos-note' }, [
						_('Q0=%s · Q1=%s · Q2=%s · Q3=%s · Drops=%s').format(
							fmtNum(tq.q0 || 0), fmtNum(tq.q1 || 0), fmtNum(tq.q2 || 0), fmtNum(tq.q3 || 0), fmtNum(tq.drops || 0)
						)
					])
				]
			);

			var kpiCnpl = q.card(
				_('Hardware CNPL trTCM Policers'),
				q.badge(cnpl.ready ? _('%d / %d active').format(cnpl.active_count || 0, cnpl.total_policers || 96) : _('Standby'),
					cnpl.ready ? 'good' : 'warn'),
				[
					E('div', { class: 'bcm-qos-kpi' }, [
						_('G %s · Y %s · R %s').format(
							fmtNum(cnpl.green_total || 0),
							fmtNum(cnpl.yellow_total || 0),
							fmtNum(cnpl.red_total || 0)
						)
					]),
					E('p', { class: 'bcm-qos-note' }, [
						_('Mode: %s · 96 hardware token-bucket policers across 6 UNIMAC/PON ports.').format(cnpl.mode || 'trTCM')
					])
				]
			);

			var kpiQm = q.card(
				_('QM 160-Queue & Buffer Pools'),
				q.badge(rnr.available ? _('XRDP Live') : _('Unavailable'), rnr.available ? 'info' : ''),
				[
					E('div', { class: 'bcm-qos-kpi' }, [
						_('Preset: %s').format(preset)
					]),
					E('p', { class: 'bcm-qos-note' }, [
						_('TX Volume: %s · QM / FPM / SBPM / TCAM / HASH telemetry below.').format(q.formatBytes(tq.tx_bytes || 0))
					])
				]
			);

			var selftestBtn = canWrite ? E('button', {
				type: 'button',
				class: 'btn cbi-button bcm-qos-btn-sm',
				click: function() {
					selftestBtn.disabled = true;
					q.callRunCnplSelftest().then(function(res) {
						selftestBtn.disabled = false;
						var msg = (res && res.ok)
							? _('CNPL hardware policer selftest passed.') + (res.raw ? (' ' + res.raw.slice(0, 180)) : '')
							: _('CNPL selftest failed: %s').format((res && (res.error || res.raw)) || _('Unknown error'));
						luciUi.addNotification(null, E('p', {}, [msg]), (res && res.ok) ? 'info' : 'warning');
						if (lastRefresh) lastRefresh();
					}).catch(function(err) {
						selftestBtn.disabled = false;
						luciUi.addNotification(null, E('p', {}, [err && err.message ? err.message : String(err)]), 'error');
					});
				}
			}, [_('Run CNPL Selftest')]) : null;

			var clearAllBtn = canWrite ? E('button', {
				type: 'button',
				class: 'btn cbi-button cbi-button-remove bcm-qos-btn-sm',
				click: function() {
					clearAllBtn.disabled = true;
					q.callSetCnplPolicer(0, 0, 0, 64, true).then(function(res) {
						clearAllBtn.disabled = false;
						luciUi.addNotification(null, E('p', {}, [
							(res && res.ok) ? _('Cleared all hardware CNPL port policers.') : _('Failed: %s').format((res && res.error) || '')
						]), (res && res.ok) ? 'info' : 'warning');
						if (lastRefresh) lastRefresh();
					}).catch(function(err) {
						clearAllBtn.disabled = false;
						luciUi.addNotification(null, E('p', {}, [err && err.message ? err.message : String(err)]), 'error');
					});
				}
			}, [_('Clear All Policers')]) : null;

			function openPolicerModal(p) {
				var cirInp = E('input', { type: 'number', min: '0', max: '10000000', value: String(p.cir_kbps || 0), class: 'cbi-input-text' });
				var pirInp = E('input', { type: 'number', min: '0', max: '10000000', value: String(p.pir_kbps || p.cir_kbps || 0), class: 'cbi-input-text' });
				var burstInp = E('input', { type: 'number', min: '1', max: '4096', value: String(p.burst_kb || 64), class: 'cbi-input-text' });

				luciUi.showModal(_('Configure CNPL Policer · Port %d (%s)').format(p.port, p.ifname), [
					E('p', { class: 'bcm-qos-note' }, [
						_('Set CIR = 0 to disable hardware policing on this UNIMAC port. PIR defaults to CIR when smaller.')
					]),
					E('div', { class: 'cbi-value' }, [
						E('label', { class: 'cbi-value-title' }, [_('CIR (kbps)')]),
						E('div', { class: 'cbi-value-field' }, [cirInp])
					]),
					E('div', { class: 'cbi-value' }, [
						E('label', { class: 'cbi-value-title' }, [_('PIR (kbps)')]),
						E('div', { class: 'cbi-value-field' }, [pirInp])
					]),
					E('div', { class: 'cbi-value' }, [
						E('label', { class: 'cbi-value-title' }, [_('Burst (KB)')]),
						E('div', { class: 'cbi-value-field' }, [burstInp])
					]),
					E('div', { class: 'right', style: 'margin-top:14px;display:flex;justify-content:flex-end;gap:8px' }, [
						E('button', { type: 'button', class: 'btn', click: luciUi.hideModal }, [_('Cancel')]),
						E('button', {
							type: 'button',
							class: 'btn cbi-button-apply',
							click: function() {
								var cir = parseInt(cirInp.value, 10) || 0;
								var pir = parseInt(pirInp.value, 10) || cir;
								var burst = parseInt(burstInp.value, 10) || 64;
								q.callSetCnplPolicer(p.port, cir, pir, burst, false).then(function(res) {
									luciUi.hideModal();
									luciUi.addNotification(null, E('p', {}, [
										(res && res.ok)
											? _('Updated CNPL policer on port %d (%s).').format(p.port, p.ifname)
											: _('CNPL update failed: %s').format((res && res.error) || '')
									]), (res && res.ok) ? 'info' : 'warning');
									if (lastRefresh) lastRefresh();
								});
							}
						}, [_('Apply to Hardware')])
					])
				]);
			}

			var portRows = (cnpl.ports || []).map(function(p) {
				return E('tr', {}, [
					E('td', { class: 'bcm-qos-mono' }, [E('strong', {}, ['port' + p.port + ' (' + p.ifname + ')'])]),
					E('td', {}, [q.badge(p.enabled ? _('Active') : _('Unlimited'), p.enabled ? 'good' : '')]),
					E('td', { class: 'bcm-qos-mono' }, [p.enabled ? q.formatKbpsLimit(p.cir_kbps) : '—']),
					E('td', { class: 'bcm-qos-mono' }, [p.enabled ? q.formatKbpsLimit(p.pir_kbps) : '—']),
					E('td', { class: 'bcm-qos-mono' }, [p.enabled ? (p.burst_kb + ' KB') : '—']),
					E('td', { class: 'bcm-qos-mono' }, [fmtNum(p.green) + ' / ' + fmtNum(p.yellow) + ' / ' + fmtNum(p.red)]),
					E('td', {}, [canWrite ? E('button', {
						type: 'button',
						class: 'btn cbi-button bcm-qos-btn-sm',
						click: function() { openPolicerModal(p); }
					}, [_('Configure')]) : '—'])
				]);
			});
			if (!portRows.length) {
				portRows.push(E('tr', {}, [
					E('td', { colspan: 7, class: 'bcm-qos-note' }, [_('CNPL sysfs (/sys/kernel/bcm6856_rnr/qos_policer) is not present on this kernel.')])
				]));
			}

			var cardCnpl = q.card(
				_('BCM6856 Hardware CNPL Port Policers (trTCM)'),
				E('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, [selftestBtn, clearAllBtn]),
				[
					E('div', { class: 'bcm-qos-table-wrap' }, [
						E('table', { class: 'bcm-qos-table' }, [
							E('thead', {}, [E('tr', {}, [
								E('th', {}, [_('UNIMAC Port')]),
								E('th', {}, [_('State')]),
								E('th', {}, [_('CIR')]),
								E('th', {}, [_('PIR')]),
								E('th', {}, [_('Burst')]),
								E('th', {}, [_('Green / Yellow / Red')]),
								E('th', {}, [_('Action')])
							])]),
							E('tbody', {}, portRows)
						])
					])
				]
			);

			var coreRows = (cores.cores || []).map(function(c) {
				return E('tr', {}, [
					E('td', { class: 'bcm-qos-mono' }, [E('strong', {}, ['Core ' + c.id])]),
					E('td', { class: 'bcm-qos-mono' }, [c.role || '—']),
					E('td', {}, [q.badge(c.active ? _('Active') : _('Idle'), c.active ? 'good' : '')]),
					E('td', { class: 'bcm-qos-mono' }, [fmtNum(c.pkts || 0)]),
					E('td', { class: 'bcm-qos-mono' }, [fmtNum(c.drops || 0)])
				]);
			});
			if (!coreRows.length) {
				coreRows.push(E('tr', {}, [
					E('td', { colspan: 5, class: 'bcm-qos-note' }, [_('Runner per-core telemetry (/sys/kernel/bcm6856_rnr/cores_detail) unavailable.')])
				]));
			}

			var cardCores = q.card(
				_('BCM6856 8-Core XRDP Runner Telemetry'),
				q.badge(cores.available ? _('%d cores').format((cores.cores || []).length) : _('Unavailable'), cores.available ? 'info' : ''),
				[
					E('div', { class: 'bcm-qos-table-wrap' }, [
						E('table', { class: 'bcm-qos-table' }, [
							E('thead', {}, [E('tr', {}, [
								E('th', {}, [_('Core')]),
								E('th', {}, [_('Firmware Role')]),
								E('th', {}, [_('State')]),
								E('th', {}, [_('Packets')]),
								E('th', {}, [_('Drops')])
							])]),
							E('tbody', {}, coreRows)
						])
					])
				]
			);

			var hwBlocks = [
				{ name: _('QM (160 Queues)'), raw: rnr.qm_raw },
				{ name: _('FPM (Free Pool Manager)'), raw: rnr.fpm_raw },
				{ name: _('SBPM (SRAM Buffer Pool)'), raw: rnr.sbpm_raw },
				{ name: _('CNPL (Counter/Policer)'), raw: rnr.cnpl_raw },
				{ name: _('TCAM Engine'), raw: rnr.tcam_raw },
				{ name: _('HASH / L2 FDB Engine'), raw: rnr.hash_raw }
			];
			var cardBlocks = q.card(
				_('XRDP Hardware Subsystems (QM / FPM / SBPM / TCAM / HASH)'),
				q.badge(rnr.available ? 'debugfs' : _('Unavailable'), ''),
				[
					E('div', { class: 'bcm-qos-table-wrap' }, [
						E('table', { class: 'bcm-qos-table' }, [
							E('thead', {}, [E('tr', {}, [
								E('th', {}, [_('Hardware Block')]),
								E('th', {}, [_('Live Status Snapshot')])
							])]),
							E('tbody', {}, hwBlocks.map(function(b) {
								return E('tr', {}, [
									E('td', { style: 'white-space:nowrap' }, [E('strong', {}, [b.name])]),
									E('td', { class: 'bcm-qos-mono bcm-qos-wrap', style: 'font-size:12px' }, [b.raw || '—'])
								]);
							}))
						])
					])
				]
			);

			var navCard = q.card(_('Related Hardware & QoS Views'), null, [
				E('div', { style: 'display:flex;flex-wrap:wrap;gap:8px' }, [
					E('a', { href: L.url('admin/network/bcm685xx_qos/ports'), class: 'btn cbi-button bcm-qos-btn-sm' }, [_('Port Shaping (CAKE / ETS) & Autorate')]),
					E('a', { href: L.url('admin/network/bcm685xx_qos/dos'), class: 'btn cbi-button bcm-qos-btn-sm' }, [_('DoS Shield (Core 5 + Netfilter)')]),
					E('a', { href: L.url('admin/network/bcm685xx_qos/offload'), class: 'btn cbi-button bcm-qos-btn-sm' }, [_('NATC Offload & Tuning')]),
					E('a', { href: L.url('admin/network/bcm6856_accel/runner'), class: 'btn cbi-button bcm-qos-btn-sm' }, [_('Runner Offload Control ↗')])
				])
			]);

			dom.content(liveMount, [
				q.guideCard(_('BCM6856 Runner Core 1 CNPL & XRDP Hardware Pipeline'), [
					_('1. Runner Core 1 (tx_qos_engine) drives hardware Q0–Q3 queues and 96 CNPL trTCM token-bucket policers across UNIMAC ports 0–5 at 0% CPU load.'),
					_('2. Click Configure on any port to program live CIR/PIR/Burst hardware policing, or run CNPL Selftest to verify token-bucket marking.'),
					_('3. Hardware subsystems (QM 160 queues, FPM, SBPM, TCAM, HASH) are read directly from /sys/kernel/debug/bcm6856_rnr/.')
				]),
				E('div', { class: 'bcm-qos-grid' }, [kpiNatc, kpiTxQos, kpiCnpl, kpiQm]),
				cardCnpl,
				cardCores,
				cardBlocks,
				navCard
			]);
		}

		return q.setupLivePage(
			_('Runner CNPL Policers & QM Hardware Pipeline'),
			_('Live Broadcom BCM68560_B1 Runner Core 1 tx_qos_engine, 96-slot CNPL trTCM hardware policers, 160-queue QM, FPM, SBPM, TCAM, and HASH telemetry.'),
			liveMount,
			function(next) { renderLive(next); refreshRnrBadge(); },
			null,
			{
				hideApply: true,
				statusScope: 'te',
				extraControls: [
					function(refreshFn) { lastRefresh = refreshFn; return rnrBadgeMount; }
				]
			}
		);
	}
});
