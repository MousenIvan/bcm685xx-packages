// SPDX-License-Identifier: GPL-2.0-or-later
'use strict';
'require dom';
'require ui as luciUi';
'require view';
'require bcm685xx-ui.ui as ui';
'require bcm685xx-qos.common as qos';
'require bcm685xx-qos.rnr_hook as rnrHook';

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	render: function() {
		var liveMount = E('div');
		var npuBadgeMount = E('span', { style: 'display:inline-flex;align-items:center' });
		var refreshNpuBadge = rnrHook.mountBadge(npuBadgeMount, ['qos', 'dpi'], _('BCM6856 Runner SQM'));
		var strictSel = null;

		function applyQueuePreset(presetId, refreshFn) {
			var sb = strictSel ? parseInt(strictSel.value, 10) : -1;
			qos.callApplyQueuePreset(presetId, sb, []).then(function(res) {
				if (res && res.ok)
					luciUi.addNotification(null, E('p', {}, [_('Hardware 8-VoQ weight preset "%s" applied with zero reboot.').format(presetId)]), 'info');
				else
					luciUi.addNotification(null, E('p', {}, [_('Failed to apply queue preset: %s').format(res ? res.error : '')]), 'warning');
				if (refreshFn) refreshFn();
			}).catch(function(err) {
				luciUi.addNotification(null, E('p', {}, [err.message || String(err)]), 'error');
			});
		}

		function applyScenario(presetId, label, refreshFn) {
			qos.callApplyPreset(presetId).then(function(res) {
				if (res && res.ok)
					luciUi.addNotification(null, E('p', {}, [_('Scenario "%s" applied to DPI, nftables, and 8-VoQ Runner QM/CNPL/ETS scheduler.').format(label)]), 'info');
				else
					luciUi.addNotification(null, E('p', {}, [_('Failed to apply scenario: %s').format(res ? res.error : '')]), 'warning');
				if (refreshFn) refreshFn();
			}).catch(function(err) {
				luciUi.addNotification(null, E('p', {}, [err.message || String(err)]), 'error');
			});
		}

		var lastRefresh = null;
		var canWrite = L.hasViewPermission();

		function renderLive(data) {
			var dpi = data.dpi || {};
			var rnr = data.rnr || {};
			var rnrQos = data.rnr_qos || {};
			var rnrCores = data.rnr_cores || {};
			var rnrDpi = data.rnr_dpi || {};
			var tq = rnrCores.tx_qos || {};
			var fe = data.fe_summary || { queues: [] };
			var hp = data.hostpol || {};
			var ar = data.autorate || {};
			var nft = data.nft || {};
			var roles = data.queue_roles || [];
			var curPreset = data.queue_preset || 'smart_default';

			/* 1. Top 4 KPI Cards (Broadcom BCM68560_B1 Runner Core 0 / Core 1 / Core 2 / Autorate) */
			var dpiAvail = !!(dpi.available || rnrDpi.available);
			var dpiTone = !dpiAvail ? 'info' : ((dpi.enabled || rnrDpi.active) ? 'good' : 'warn');
			var dpiText = !dpiAvail ? _('Software Only') : ((dpi.enabled || rnrDpi.active) ? _('Runner Core 2 Active') : _('Standby'));
			var dpiCard = qos.card(_('Runner Core 2 L7 DPI'), qos.badge(dpiText, dpiTone), dpiAvail ? [
				E('div', { class: 'bcm-qos-kpi' }, [_('%s pkts inspected').format(Number(rnrDpi.pkts || dpi.total_pkts || 0).toLocaleString())]),
				E('p', { class: 'bcm-qos-note' }, [
					_('SNI %d · HTTP %d · DNS %d · QUIC %d · P2P %d · SSH %d').format(
						rnrDpi.tls_sni || dpi.sni_hits || 0,
						rnrDpi.http_host || dpi.http_hits || 0,
						rnrDpi.dns || dpi.dns_hits || 0,
						rnrDpi.quic || dpi.quic_hits || 0,
						rnrDpi.p2p || dpi.bt_hits || 0,
						rnrDpi.ssh || dpi.ssh_hits || 0)
				]),
				E('p', { class: 'bcm-qos-note' }, [
					_('HW Rules %d/16 · Rule Hits %d · FakeIP %d · Audit Seq %d').format(
						(rnrDpi.rules || []).length || dpi.dom_rules || 0,
						rnrDpi.rule_hits || dpi.rule_hits || 0,
						rnrDpi.fakeip || dpi.fakeip_hits || 0,
						rnrDpi.audit_seq || dpi.audit_seq || 0)
				])
			] : [
				E('div', { class: 'bcm-qos-kpi' }, [_('Linux CAKE + nftables')]),
				E('p', { class: 'bcm-qos-note' }, [
					_('DiffServ8 DSCP marking, dnsmasq nftset app matching, per-host rate limits, and CAKE/ETS port shaping are active.')
				])
			]);

			var natcFlows = Number(rnr.active_flows || 0);
			var natcHits = Number(rnr.natc_hits || 0);
			var feCard = qos.card(_('Runner Core 0 NATC Offload'), qos.badge(rnr.enabled ? _('0% Steady CPU') : _('Standby'), rnr.enabled ? 'good' : 'warn'), [
				E('div', { class: 'bcm-qos-kpi' }, [_('%s NATC flows').format(natcFlows.toLocaleString())]),
				qos.meterBar(natcFlows, 16384, true),
				E('p', { class: 'bcm-qos-note' }, [
					_('NATC Hits %s · FakeIP Lock %s · Host limits %d/%d').format(
						natcHits.toLocaleString(),
						rnr.fakeip_bypass ? _('On') : _('Off'),
						hp.entries_used || 0,
						hp.entries_max || 128)
				])
			]);

			var cnplBadge = rnrQos.ready
				? qos.badge(_('%d CNPL Active').format(rnrQos.active_count || 0), 'good')
				: qos.badge(tq.active ? _('Core 1 Active') : _('Standby'), tq.active ? 'good' : '');
			var pipeCard = qos.card(_('Runner Core 1 QoS & CNPL'), cnplBadge, [
				E('div', { class: 'bcm-qos-kpi' }, [
					_('Q0–Q3: %s pkts').format(Number(tq.pkts || 0).toLocaleString())
				]),
				E('p', { class: 'bcm-qos-note' }, [
					_('Q0 %d · Q1 %d · Q2 %d · Q3 %d · TX %s').format(
						tq.q0 || 0, tq.q1 || 0, tq.q2 || 0, tq.q3 || 0, qos.formatBytes(tq.tx_bytes || 0))
				]),
				E('p', { class: 'bcm-qos-note' }, [
					_('CNPL Green %d · Yellow %d · Red %d · Policers %d/%d').format(
						rnrQos.green_total || tq.cnpl_green || 0,
						rnrQos.yellow_total || tq.cnpl_yellow || 0,
						rnrQos.red_total || tq.cnpl_red || 0,
						rnrQos.active_count || 0,
						rnrQos.total_policers || 96)
				])
			]);

			var arTone = ar.running ? (ar.action === 'decay' ? 'warn' : 'good') : '';
			var arBadge = ar.running ? _('%s · %s').format(ar.action || 'active', ar.backend || 'auto') : _('Standby');
			var arCard = qos.card(_('RTT Autorate Shaper'), qos.badge(arBadge, arTone), [
				E('div', { class: 'bcm-qos-kpi' }, [
					ar.running ? qos.formatKbpsLimit(ar.up_kbps) : _('Not Enabled')
				]),
				E('p', { class: 'bcm-qos-note' }, [
					ar.running
						? _('RTT %sms · EWMA %sms · Dev %s (%s)').format(
							ar.rtt_ms != null ? ar.rtt_ms : '—',
							ar.rtt_ewma_ms != null ? ar.rtt_ewma_ms : '—',
							ar.wan_dev || 'eth0',
							ar.reflector || '—')
						: _('Enable RTT Autorate in Port Shaping & Autorate to dynamically adapt CAKE / CNPL uplink rate against ISP bufferbloat.')
				])
			]);

			/* 2. 8-Queue Telemetry (Runner Core 1 Q0..Q3 + fw4 DiffServ8 / CoS counters) */
			var qMap = {};
			var totalQPkts = 0;
			(fe.queues || []).forEach(function(item) {
				var c = Number(item.cos);
				var pkts = Number(item.packets || 0);
				qMap[c] = item;
				totalQPkts += pkts;
			});
			var qRows = [];
			for (var c = 7; c >= 0; c--) {
				var role = roles.filter(function(r) { return r.cos === c; })[0] || { tag: 'Q' + c, name: 'Queue ' + c };
				var qRec = qMap[c] || { packets: 0, rnr_pkts: 0, nft_pkts: 0 };
				var pkts = Number(qRec.packets || 0);
				var pct = totalQPkts > 0 ? Math.round((pkts / totalQPkts) * 100) : 0;
				var pktStr = pkts >= 10000 ? ((pkts / 1000).toFixed(1) + 'kp') : (pkts + 'p');
				qRows.push(E('div', { class: 'bcm-qos-q-row' }, [
					qos.queueTag(c),
					E('span', { class: 'bcm-qos-q-name', style: 'font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, [_(role.name)]),
					E('div', { class: 'bcm-qos-q-bar', title: pktStr + ' (' + pct + '%)' }, [
						E('span', { class: 'q' + c, style: 'width:' + pct + '%' })
					]),
					E('span', { class: 'bcm-qos-mono', style: 'text-align:right;color:var(--bcm-qos-muted)' }, [
						'%s (%d%%)'.format(pktStr, pct)
					])
				]));
			}

			strictSel = E('select', { class: 'bcm-qos-sel', disabled: !canWrite ? 'disabled' : null, title: _('Strict Priority Top Bands') }, [
				E('option', { value: '-1', selected: 'selected' }, _('Preset Default SP')),
				E('option', { value: '0' }, _('0 SP (All WRR)')),
				E('option', { value: '1' }, _('1 SP (Q7)')),
				E('option', { value: '2' }, _('2 SP (Q7-Q6)')),
				E('option', { value: '3' }, _('3 SP (Q7-Q5)')),
				E('option', { value: '8' }, _('8 SP (All Strict)'))
			]);

			var qPresets = [
				{ id: 'smart_default', label: _('Smart Default') },
				{ id: 'esports', label: _('Esports Ultra-Low') },
				{ id: 'media_priority', label: _('Media Priority') },
				{ id: 'fair_all', label: _('Fair All-Queue') }
			];

			var qCard = qos.card(_('8-VoQ Hardware Queue Telemetry & Hot Weight Tuning'), qos.badge(_('Preset: %s').format(curPreset), 'info'), [
				E('div', { class: 'bcm-qos-q-list' }, qRows),
				E('div', { class: 'bcm-qos-toolbar', style: 'margin:4px 0 0;padding-top:10px;border-top:1px solid var(--bcm-qos-border)' }, [
					E('span', { class: 'bcm-qos-note', style: 'margin:0 4px 0 0;font-weight:600' }, [_('Hot-Apply 8-VoQ Weights:')]),
					strictSel
				].concat(qPresets.map(function(p) {
					return E('button', {
						type: 'button',
						class: 'btn cbi-button bcm-qos-btn-sm bcm-qos-preset-chip' + (curPreset === p.id ? ' is-active' : ''),
						disabled: !canWrite ? 'disabled' : null,
						click: function() { applyQueuePreset(p.id, lastRefresh); }
					}, [p.label]);
				})).concat([
					E('a', { href: L.url('admin/network/bcm685xx_qos/conntrack'), class: 'btn cbi-button bcm-qos-btn-sm', style: 'margin-left:auto' }, [_('Inspect Live Connections ↗')])
				]))
			]);

			/* 3. Per-App & Rule Hit Pills */
			var pills = [];
			(data.dpi_apps || []).slice(0, 24).forEach(function(a) {
				pills.push(E('span', { class: 'bcm-qos-hit-pill', title: a.app_id + ' · ' + qos.sourceLabel(a.source) + ' · ' + qos.formatBytes(a.bytes) }, [
					E('strong', {}, [a.app_name || a.app_id]),
					E('span', {}, ['→']),
					qos.queueTag(a.cos),
					E('span', { class: 'bcm-qos-pill-cnt' }, ['(' + a.hits + ')'])
				]));
			});

			var specialNft = [
				{ k: '__pure_ack', name: _('Pure TCP ACK'), cos: 6 },
				{ k: '__web_jhash', name: _('Web Multi-Queue Hash'), cos: 4 },
				{ k: '__small_pkt', name: _('Small Interactive'), cos: 6 },
				{ k: '__dscp_scrub', name: _('WAN DSCP Scrubbed'), cos: 2 }
			];
			specialNft.forEach(function(sp) {
				var r = (nft.rules || {})[sp.k];
				if (r && r.packets > 0) {
					pills.push(E('span', { class: 'bcm-qos-hit-pill' }, [
						E('strong', {}, [sp.name]),
						E('span', {}, ['→']),
						qos.queueTag(sp.cos),
						E('span', { class: 'bcm-qos-pill-cnt' }, ['(' + r.packets + 'p)'])
					]));
				}
			});

			var auditMib = data.audit_mib || {};
			var pol2Pills = [];
			if (auditMib.available && auditMib.enabled) {
				(auditMib.groups || []).filter(function(g) { return (g.total_bytes || 0) > 0; }).slice(0, 8).forEach(function(g) {
					pol2Pills.push(E('span', { class: 'bcm-qos-hit-pill', title: _('Group #%d').format(g.grp) + ' · ↑' + qos.formatBytes(g.ul_bytes || 0) + ' ↓' + qos.formatBytes(g.dl_bytes || 0) }, [
						E('span', { class: 'bcm-qos-hw-tag' }, ['DPI']),
						E('strong', {}, [_(g.label || ('#' + g.grp))]),
						E('span', { class: 'bcm-qos-pill-cnt' }, [qos.formatBytes(g.total_bytes || 0)])
					]));
				});
			}

			var pillCard = qos.card(_('Live App & Classification Hit Pills'), qos.badge(_('%d active signatures').format(pills.length), pills.length ? 'good' : ''), [
				pills.length
					? E('div', { class: 'bcm-qos-pill-cloud' }, pills)
					: E('p', { class: 'bcm-qos-note' }, [_('No L7 DPI or nftables classification hits yet. Open a game, video, or website to watch real-time per-app hits appear here.')]),
				pol2Pills.length ? E('div', { style: 'margin-top:10px;padding-top:10px;border-top:1px solid var(--bcm-qos-border)' }, [
					E('div', { style: 'display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:4px' }, [
						E('span', { class: 'bcm-qos-note', style: 'margin:0;font-weight:600' }, [
							_('Group Meter Traffic (%s total):').format(qos.formatBytes(auditMib.total_bytes || 0))
						]),
						dpiAvail ? E('a', { href: L.url('admin/network/bcm685xx_qos/audit'), class: 'btn cbi-button bcm-qos-btn-sm' }, [_('Open Network Behavior Audit ↗')]) : null
					]),
					E('div', { class: 'bcm-qos-pill-cloud' }, pol2Pills)
				]) : (dpiAvail ? E('div', { class: 'bcm-qos-actions-row' }, [
					E('a', { href: L.url('admin/network/bcm685xx_qos/audit'), class: 'btn cbi-button bcm-qos-btn-sm' }, [_('Open Network Behavior Audit ↗')])
				]) : null)
			]);

			/* 4. One-Click Scenario Presets */
			var scenarios = [
				{
					id: 'gaming',
					title: _('Esports Gaming & Anti-Bloat'),
					tag: dpiAvail ? _('3-SP · DPI + Anti-BT + Elephant + ACK') : _('3-SP · ETS + Port & DNS Rules + ACK'),
					desc: dpiAvail
						? _('Prioritizes mobile/PC/console games, voice, and pure ACKs into Q6 while demoting BT/P2P & large downloads to Q0/Q1.')
						: _('Prioritizes game/voice ports, dnsmasq app domains, and pure ACKs into Q6 on BCM685xx Runner QM/CNPL 8-VoQ queues.')
				},
				{
					id: 'office',
					title: _('Remote Work & Meetings'),
					tag: dpiAvail ? _('2-SP · Voice + Remote + Web Hash') : _('2-SP · ETS + Voice/Remote & Web Hash'),
					desc: dpiAvail
						? _('Guarantees smooth video meetings, RDP/SSH, and balanced multi-tab browsing across Q4/Q3/Q2 while keeping bulk downloads in Q0.')
						: _('Guarantees smooth voice/remote ports and balanced multi-tab browsing across Q4/Q3/Q2 in pure hardware QoS mode.')
				},
				{ id: 'small_only', title: _('Lightweight Small-Packet'), tag: _('Zero DPI · Pure ACK + Small UDP'), desc: _('Minimal rule footprint: prioritizes small interactive packets and pure TCP ACKs without first-packet DPI delay.') },
				{ id: 'clear', title: _('Reset to Clean Defaults'), tag: _('Disable QoS Rules & DPI'), desc: _('Clears custom SQM rules, disables DPI delayed offload gate, and restores standard wire-speed hardware forwarding.') }
			];

			var scenarioCard = qos.card(_('One-Click Smart SQM Scenarios'), qos.badge(_('Zero Reboot'), 'good'), [
				E('div', { class: 'bcm-qos-preset-grid' }, scenarios.map(function(sc) {
					return E('div', { class: 'bcm-qos-card bcm-qos-preset-card' }, [
						E('div', { class: 'bcm-qos-card-head' }, [E('h3', {}, [sc.title])]),
						E('div', { class: 'bcm-qos-card-body' }, [
							E('p', { class: 'bcm-qos-note bcm-qos-preset-tagline' }, [sc.tag]),
							E('p', { class: 'bcm-qos-note bcm-qos-preset-desc' }, [sc.desc]),
							E('button', {
								type: 'button',
								class: 'btn cbi-button bcm-qos-preset-action' + (sc.id === 'clear' ? ' is-danger' : ''),
								disabled: !canWrite ? 'disabled' : null,
								click: function() { applyScenario(sc.id, sc.title, lastRefresh); }
							}, [sc.id === 'clear' ? _('Reset Now') : _('Apply Scenario')])
						])
					]);
				}))
			]);

			dom.content(liveMount, [
				E('div', { class: 'bcm-qos-grid' }, [dpiCard, feCard, pipeCard, arCard]),
				qCard,
				pillCard,
				scenarioCard
			]);
		}

		return qos.setupLivePage(
			_('Live Smart Hardware SQM Cockpit'),
			_('Real-time 8-VoQ ASIC telemetry, First-Packet L7 DPI (TLS SNI / OAF / Anti-BT), Elephant & PPS Guard protection, and RTT Autorate status with zero steady-state CPU overhead.'),
			liveMount,
			function(data) { renderLive(data); refreshNpuBadge(); },
			null,
			{
				statusScope: 'cockpit',
				extraControls: [
					function() { return npuBadgeMount; },
					function(refreshFn) {
						lastRefresh = refreshFn;
						if (!canWrite)
							return null;
						return E('button', {
							type: 'button',
							class: 'btn cbi-button',
							click: function() {
								qos.callResetCounters().then(function(res) {
									if (res && res.ok === false) {
										luciUi.addNotification(null, E('p', {}, [_('Failed: %s').format(res.error || _('Unknown error'))]), 'warning');
										return;
									}
									luciUi.addNotification(null, E('p', {}, [_('DPI & nftables hit counters reset.')]), 'info');
									refreshFn();
								}).catch(function(err) {
									luciUi.addNotification(null, E('p', {}, [_('Failed: %s').format(err && err.message ? err.message : String(err))]), 'error');
								});
							}
						}, [_('Reset Counters')]);
					}
				]
			}
		);
	}
});
