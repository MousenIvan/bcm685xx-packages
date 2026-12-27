// SPDX-License-Identifier: GPL-2.0-or-later
'use strict';
'require dom';
'require rpc';
'require ui as luciUi';
'require view';
'require bcm685xx-qos.common as qos';

var callRnrTcamAddRule = (qos && typeof qos.callRnrTcamAddRule === 'function')
	? qos.callRnrTcamAddRule
	: rpc.declare({
		object: 'luci.bcm6856-rnr',
		method: 'tcam_add_rule',
		params: ['slot', 'enabled', 'action', 'q', 'dscp_rmk', 'port', 'vlan', 'et', 'proto', 'dscp', 'src', 'dst', 'sport', 'dport', 'smac', 'dmac', 'name'],
		expect: { '': {} },
		reject: true
	});

function isIpv4Flow(f) {
	if (!f) return false;
	if (Number(f.family) === 4) return true;
	var s = String(f.src || ''), d = String(f.dst || '');
	return s.indexOf('.') > 0 && s.indexOf(':') < 0 && d.indexOf('.') > 0 && d.indexOf(':') < 0;
}

function makeTcamRuleName(prefix, flow) {
	var raw = String(flow.host || flow.app_name || flow.dst || 'flow').replace(/[^A-Za-z0-9_.-]/g, '');
	return (prefix + (raw || 'flow')).slice(0, 30);
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load: function() {
		return qos.callHostHints().catch(function() { return {}; });
	},

	render: function(rawHints) {
		var hints = qos.normalizeHints(rawHints);
		var liveMount = E('div');
		var initQuery = '';
		try {
			var sp = new URLSearchParams(window.location.search || '');
			initQuery = sp.get('q') || '';
		} catch (e) {}
		var searchQuery = initQuery;
		var queueFilter = 'all';
		var sortBy = 'rate';
		var prevBytes = {};
		var prevPkts = {};
		var prevTsMs = 0;
		var lastData = null;
		var lastRefresh = null;

		function resolveClient(flow) {
			var srcIp = String(flow.src || '').toLowerCase();
			var dstIp = String(flow.dst || '').toLowerCase();
			var mac = String(flow.mac || '').toLowerCase();
			var rec = (mac && hints[mac]) || hints._byIp[srcIp] || hints._byIp[dstIp];
			return {
				mac: mac || (rec ? rec.mac : ''),
				name: rec && rec.name ? rec.name : '',
				ip: hints._byIp[srcIp] ? flow.src : (hints._byIp[dstIp] ? flow.dst : flow.src)
			};
		}

		function doTcamQuickAction(flow, action) {
			if (!isIpv4Flow(flow)) {
				luciUi.addNotification(null, E('p', {}, [_('Core 0 TCAM IPv4 quick actions apply to IPv4 flows only.')]), 'warning');
				return;
			}
			var protoNum = Number(flow.proto_num || (flow.proto === 'udp' ? 17 : (flow.proto === 'tcp' ? 6 : 0)));
			var protoStr = protoNum > 0 ? String(protoNum) : '';
			var isDrop = action === 'hw_drop';
			var qVal = 6;
			var dscpRmk = isDrop ? -1 : 46;
			var dportStr = Number(flow.dport || 0) > 0 ? String(flow.dport) : '';
			var ruleName = makeTcamRuleName(isDrop ? 'ct_drop_' : 'ct_q6_', flow);

			function execRule() {
				callRnrTcamAddRule(
					-1, true, action, qVal, dscpRmk,
					'', '', '0x0800', protoStr, '',
					flow.src + '/32', flow.dst + '/32', '', dportStr,
					'', '', ruleName
				).then(function(res) {
					if (res && res.ok) {
						var slotTxt = res.slot != null ? ('#' + res.slot) : '';
						luciUi.addNotification(null, E('p', {}, [
							isDrop
								? _('Programmed Core 0 TCAM HW Drop rule %s for %s → %s:%s (0% CPU). ').format(slotTxt, flow.src, flow.dst, dportStr || '*')
								: _('Programmed Core 0 TCAM Q6 RT Boost rule %s (EF remark) for %s → %s:%s. ').format(slotTxt, flow.src, flow.dst, dportStr || '*'),
							E('a', { href: L.url(qos.ROUTES.accel_tcam) }, [_('Manage in Core 0 TCAM ↗')])
						]), 'info');
					} else {
						luciUi.addNotification(null, E('p', {}, [
							_('TCAM rule programming failed: %s').format((res && res.error) ? res.error : _('unknown error'))
						]), 'warning');
					}
					if (lastRefresh) lastRefresh();
				}).catch(function(err) {
					luciUi.addNotification(null, E('p', {}, [err && err.message ? err.message : String(err)]), 'error');
				});
			}

			if (isDrop) {
				luciUi.showModal(_('Confirm Core 0 TCAM Hardware Drop'), [
					E('div', { class: 'bcm-qos-cat-modal' }, [
						E('p', { class: 'bcm-qos-note', style: 'margin:0' }, [
							_('Install a persistent 0% CPU wire-speed HW Drop entry in BCM6856 Core 0 TCAM matching this IPv4 flow?')
						]),
						E('div', { class: 'bcm-qos-notice bcm-qos-mono', style: 'margin:0' }, [
							'%s %s/32 → %s/32%s'.format(
								String(flow.proto || 'ip').toUpperCase(),
								flow.src,
								flow.dst,
								dportStr ? (':' + dportStr) : ''
							)
						]),
						E('div', { class: 'bcm-qos-cat-footer' }, [
							E('button', { type: 'button', class: 'btn cbi-button', click: luciUi.hideModal }, [_('Cancel')]),
							E('button', {
								type: 'button',
								class: 'btn cbi-button cbi-button-remove',
								click: function() {
									luciUi.hideModal();
									execRule();
								}
							}, [_('Confirm TCAM HW Drop')])
						])
					])
				]);
			} else {
				execRule();
			}
		}

		function doConsoleBoost(client) {
			qos.callQuickConsoleBoost(client.ip, client.mac, client.name || client.ip, 6, false).then(function(res) {
				if (res && res.ok)
					luciUi.addNotification(null, E('p', {}, [_('Console Game UDP Boost (UDP ≠ 80,443 → Q6) activated for %s.').format(client.name || client.ip)]), 'info');
				else
					luciUi.addNotification(null, E('p', {}, [_('Console boost failed: %s').format(res ? res.error : '')]), 'warning');
				if (lastRefresh) lastRefresh();
			}).catch(function(err) {
				luciUi.addNotification(null, E('p', {}, [err.message || String(err)]), 'error');
			});
		}

		function openHostLimitModal(client) {
			var inpMac = E('input', { type: 'text', value: client.mac || '', placeholder: 'aa:bb:cc:dd:ee:ff' });
			var inpName = E('input', { type: 'text', value: client.name || '' });
			var inpDown = E('input', { type: 'number', min: '0', max: '32767999', step: '1000', value: '50000', placeholder: '0 = unlimited' });
			var inpUp = E('input', { type: 'number', min: '0', max: '32767999', step: '1000', value: '10000', placeholder: '0 = unlimited' });

			luciUi.showModal(_('Quick Per-Device Rate Limit (Core 0 TCAM + nftables MAC)'), [
				E('div', { class: 'bcm-qos-cat-modal' }, [
					E('p', { class: 'bcm-qos-note', style: 'margin:0' }, [
						_('Enforces per-device bandwidth caps via BCM6856 Core 0 TCAM proxy_bypass + nftables per-MAC metering (persists across reboot). Set 0 for unlimited (stats only).')
					]),
					E('div', { class: 'bcm-qos-cat-form-grid' }, [
						E('div', { class: 'bcm-qos-cat-field' }, [E('label', {}, [_('Device MAC')]), inpMac]),
						E('div', { class: 'bcm-qos-cat-field' }, [E('label', {}, [_('Remark / Hostname')]), inpName]),
						E('div', { class: 'bcm-qos-cat-field' }, [E('label', {}, [_('Download Limit (kbps)')]), inpDown]),
						E('div', { class: 'bcm-qos-cat-field' }, [E('label', {}, [_('Upload Limit (kbps)')]), inpUp])
					]),
					E('div', { class: 'bcm-qos-cat-footer' }, [
						E('button', {
							type: 'button', class: 'btn cbi-button cbi-button-remove',
							click: function() {
								var v = qos.validUnicastMac(inpMac.value);
								if (v !== true) { luciUi.addNotification(null, E('p', {}, [v]), 'warning'); return; }
								qos.callQuickHostLimit(inpMac.value.trim(), inpName.value.trim(), 0, 0, true).then(function(res) {
									luciUi.hideModal();
									if (res && res.ok === false)
										luciUi.addNotification(null, E('p', {}, [_('Failed: %s').format(res.error || '')]), 'warning');
									else
										luciUi.addNotification(null, E('p', {}, [_('Removed per-MAC rate limit for %s.').format(inpMac.value.trim())]), 'info');
								}).catch(function(err) {
									luciUi.hideModal();
									luciUi.addNotification(null, E('p', {}, [_('Failed: %s').format(err && err.message ? err.message : String(err))]), 'error');
								});
							}
						}, [_('Remove Limit')]),
						E('button', { type: 'button', class: 'btn cbi-button', click: luciUi.hideModal }, [_('Cancel')]),
						E('button', {
							type: 'button', class: 'btn cbi-button cbi-button-apply',
							click: function() {
								var v = qos.validUnicastMac(inpMac.value);
								if (v !== true) { luciUi.addNotification(null, E('p', {}, [v]), 'warning'); return; }
								qos.callQuickHostLimit(inpMac.value.trim(), inpName.value.trim(),
									parseInt(inpUp.value, 10) || 0, parseInt(inpDown.value, 10) || 0, false)
									.then(function(res) {
										luciUi.hideModal();
										if (res && res.ok)
											luciUi.addNotification(null, E('p', {}, [_('Per-MAC rate limit applied to %s.').format(inpMac.value.trim())]), 'info');
										else
											luciUi.addNotification(null, E('p', {}, [_('Failed: %s').format(res ? res.error : '')]), 'warning');
									}).catch(function(err) {
										luciUi.hideModal();
										luciUi.addNotification(null, E('p', {}, [_('Failed: %s').format(err && err.message ? err.message : String(err))]), 'error');
									});
							}
						}, [_('Apply MAC Limit')])
					])
				])
			]);
		}

		function setFilter(val) {
			queueFilter = val;
			filterSel.value = val;
			if (lastData) renderTable(lastData);
		}

		var searchInput = E('input', {
			type: 'search',
			value: initQuery,
			placeholder: _('Multi-token filter: IP, port, SNI, app, MAC, natc, tbl0, tbl1, eth0, Q6…'),
			input: function(ev) { searchQuery = ev.target.value; if (lastData) renderTable(lastData); }
		});
		var filterSel = E('select', {
			change: function(ev) { queueFilter = ev.target.value; if (lastData) renderTable(lastData); }
		}, [
			E('option', { value: 'all' }, [_('All Connections')]),
			E('option', { value: 'natc' }, [_('NATC HW Only')]),
			E('option', { value: 'hw' }, [_('All Offloaded (NATC + Flowtable)')]),
			E('option', { value: 'dpi' }, [_('DPI / SNI Matched')]),
			E('option', { value: 'bt' }, [_('BT / P2P Detected')]),
			E('option', { value: 'q7' }, ['Q7']),
			E('option', { value: 'q6' }, ['Q6']),
			E('option', { value: 'q5' }, ['Q5']),
			E('option', { value: 'q4' }, ['Q4']),
			E('option', { value: 'q3' }, ['Q3']),
			E('option', { value: 'q2' }, ['Q2']),
			E('option', { value: 'q1' }, ['Q1']),
			E('option', { value: 'q0' }, ['Q0'])
		]);
		var sortSel = E('select', {
			change: function(ev) { sortBy = ev.target.value; if (lastData) renderTable(lastData); }
		}, [
			E('option', { value: 'rate' }, [_('Sort: Live Rate')]),
			E('option', { value: 'bytes' }, [_('Sort: Total Bytes')]),
			E('option', { value: 'pps' }, [_('Sort: Live PPS')]),
			E('option', { value: 'cos' }, [_('Sort: Queue Priority')])
		]);

		var natcSummaryMount = E('div');
		var filterChipsMount = E('div', { style: 'margin-bottom:10px' });
		var tableWrap = E('div');
		var summaryBadge = E('span', { class: 'bcm-qos-badge' }, ['0']);
		var tipNote = E('p', { class: 'bcm-qos-note', style: 'margin-top:10px' }, [
			_('Tip: NATC Tbl0 (IPv4) / Tbl1 (IPv6) badges identify flows accelerated directly in BCM6856 Runner NATC hardware tables. For IPv4 flows, TCAM Q6 Boost programs a Core 0 hardware TCAM entry into Core 1 Q6 (Games / Voice / EF 46) and TCAM HW Drop installs a wire-speed 0% CPU drop rule. Game boosts Console UDP traffic and Limit applies Core 0 TCAM proxy_bypass + nftables per-MAC metering.')
		]);

		function syncDpiControls(dpiAvail, hasTagged) {
			var showDpi = dpiAvail || hasTagged;
			Array.prototype.forEach.call(filterSel.options, function(opt) {
				if (opt.value === 'dpi' || opt.value === 'bt') {
					opt.hidden = !showDpi;
					opt.disabled = !showDpi;
				}
			});
			if (!showDpi && (queueFilter === 'dpi' || queueFilter === 'bt')) {
				queueFilter = 'all';
				filterSel.value = 'all';
			}
			tipNote.textContent = dpiAvail
				? _('Tip: NATC Tbl0 (IPv4) / Tbl1 (IPv6) badges identify flows accelerated directly in BCM6856 Runner NATC hardware tables. For IPv4 flows, TCAM Q6 Boost programs a Core 0 hardware TCAM entry into Core 1 Q6 (Games / Voice / EF 46) and TCAM HW Drop installs a wire-speed 0% CPU drop rule. Game boosts Console UDP traffic and Limit applies Core 0 TCAM proxy_bypass + nftables per-MAC metering.')
				: _('Tip: Runner Core 2 L7 DPI is currently standby/unavailable. NATC Tbl0/Tbl1 hardware offload detection, IPv4 Core 0 TCAM Q6 Boost / HW Drop, Console UDP boost, and per-MAC rate limiting remain active.');
		}
		syncDpiControls(false, false);

		function renderNatcStrip(data, counts) {
			var natc = (data && data.natc_summary) || { available: false, total: 0, v4: 0, v6: 0, matched: 0 };
			var ctTotal = counts.total;
			var matched = natc.matched != null ? Number(natc.matched) : counts.natc;
			var matchPct = ctTotal > 0 ? Math.round((matched / ctTotal) * 100) : 0;
			var dpiAvail = !!(data && data.dpi_available);

			dom.content(natcSummaryMount, [
				qos.card(
					_('BCM6856 NATC Dual-Stack Hardware Offload'),
					E('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' }, [
						qos.badge(
							natc.available
								? (natc.total > 0 ? _('NATC Active') : _('NATC Ready'))
								: _('NATC Unavailable'),
							natc.available ? (natc.total > 0 ? 'good' : 'info') : 'warn'
						),
						E('a', {
							href: L.url(qos.ROUTES.accel_offload),
							class: 'btn cbi-button bcm-qos-btn-sm'
						}, [_('NATC Hardware Table ↗')])
					]),
					[
						E('div', { class: 'bcm-qos-drill-kpis' }, [
							E('div', { class: 'bcm-qos-drill-kpi' }, [
								E('div', { class: 'bcm-qos-drill-kpi-lbl' }, [_('NATC HW Flows')]),
								E('div', { class: 'bcm-qos-drill-kpi-val' }, [String(natc.total || 0)]),
								E('div', { class: 'bcm-qos-drill-kpi-sub' }, [
									_('%d IPv4 (Tbl0) · %d IPv6 (Tbl1)').format(natc.v4 || 0, natc.v6 || 0)
								])
							]),
							E('div', { class: 'bcm-qos-drill-kpi' }, [
								E('div', { class: 'bcm-qos-drill-kpi-lbl' }, [_('Matched in Conntrack')]),
								E('div', { class: 'bcm-qos-drill-kpi-val', style: matched > 0 ? 'color:var(--bcm-qos-good)' : '' }, [String(matched)]),
								E('div', { class: 'bcm-qos-drill-kpi-sub' }, [
									_('%d%% of displayed conntrack flows').format(matchPct)
								])
							]),
							E('div', { class: 'bcm-qos-drill-kpi' }, [
								E('div', { class: 'bcm-qos-drill-kpi-lbl' }, [_('Total Conntrack')]),
								E('div', { class: 'bcm-qos-drill-kpi-val' }, [String(ctTotal)]),
								E('div', { class: 'bcm-qos-drill-kpi-sub' }, [
									_('%d NATC · %d Flowtable · %d CPU').format(counts.natc, counts.ft, counts.cpu)
								])
							]),
							E('div', { class: 'bcm-qos-drill-kpi' }, [
								E('div', { class: 'bcm-qos-drill-kpi-lbl' }, [_('Runner Core 2 L7 DPI')]),
								E('div', { class: 'bcm-qos-drill-kpi-val' }, [
									dpiAvail ? _('%d Tagged').format(counts.dpi) : _('Standby')
								]),
								E('div', { class: 'bcm-qos-drill-kpi-sub' }, [
									dpiAvail ? _('SNI / Host / App joined') : _('Enable Core 2 for L7 tagging')
								])
							])
						])
					]
				)
			]);
		}

		function renderFilterChips(counts, showDpi) {
			var defs = [
				{ val: 'all', lbl: _('All (%d)').format(counts.total) },
				{ val: 'natc', lbl: _('NATC HW Only (%d)').format(counts.natc) },
				{ val: 'hw', lbl: _('All Offloaded (%d)').format(counts.natc + counts.ft) }
			];
			if (showDpi) {
				defs.push({ val: 'dpi', lbl: _('DPI / SNI (%d)').format(counts.dpi) });
				defs.push({ val: 'bt', lbl: _('BT / P2P (%d)').format(counts.bt) });
			}
			dom.content(filterChipsMount, [
				E('div', { class: 'bcm-qos-applim-pills', style: 'margin-top:0' }, defs.map(function(d) {
					return E('button', {
						type: 'button',
						class: 'bcm-qos-applim-pill' + (queueFilter === d.val ? ' is-active' : ''),
						click: function() { setFilter(d.val); }
					}, [d.lbl]);
				}))
			]);
		}

		function renderTable(data) {
			lastData = data;
			var dpiAvail = !!(data && data.dpi_available);
			var nowMs = data.uptime_ms || Date.now();
			var dtSec = (prevTsMs > 0 && nowMs > prevTsMs) ? ((nowMs - prevTsMs) / 1000) : 0;
			var nextBytes = {}, nextPkts = {};
			var tokens = String(searchQuery || '').trim().toLowerCase().split(/\s+/).filter(Boolean);

			var counts = { total: 0, natc: 0, ft: 0, cpu: 0, dpi: 0, bt: 0 };

			var enriched = (data.flows || []).map(function(f) {
				var fid = f.id || (f.family + '|' + f.proto_num + '|' + f.src + '|' + f.sport + '|' + f.dst + '|' + f.dport);
				var effBytes = Math.max(Number(f.bytes_total || 0), Number(f.natc_bytes || 0));
				var effPkts = Math.max(Number(f.pkts_total || 0), Number(f.natc_pkts || 0));
				nextBytes[fid] = effBytes;
				nextPkts[fid] = effPkts;
				var bps = 0, pps = 0;
				if (dtSec > 0.2 && prevBytes[fid] != null) {
					var db = Math.max(0, effBytes - prevBytes[fid]);
					var dp = Math.max(0, effPkts - prevPkts[fid]);
					bps = (db * 8) / dtSec;
					pps = dp / dtSec;
				}
				counts.total++;
				if (f.natc_offloaded) counts.natc++;
				else if (f.offloaded) counts.ft++;
				else counts.cpu++;
				if (f.app_name || f.host) counts.dpi++;
				if (f.bt) counts.bt++;

				var cli = resolveClient(f);
				return { flow: f, cli: cli, bps: bps, pps: pps, effBytes: effBytes, effPkts: effPkts };
			});

			syncDpiControls(dpiAvail, counts.dpi > 0 || counts.bt > 0);
			renderNatcStrip(data, counts);
			renderFilterChips(counts, dpiAvail || counts.dpi > 0 || counts.bt > 0);

			prevBytes = nextBytes;
			prevPkts = nextPkts;
			prevTsMs = nowMs;

			var filtered = enriched.filter(function(item) {
				var f = item.flow;
				if (queueFilter === 'natc' && !f.natc_offloaded) return false;
				if (queueFilter === 'dpi' && !f.app_name && !f.host) return false;
				if (queueFilter === 'hw' && !f.offloaded && !f.natc_offloaded) return false;
				if (queueFilter === 'bt' && !f.bt) return false;
				if (/^q[0-7]$/.test(queueFilter) && f.cos !== parseInt(queueFilter.slice(1), 10)) return false;

				if (tokens.length) {
					var isV6 = (Number(f.natc_tbl) === 1) || (Number(f.family) === 6);
					var offloadTokens = f.natc_offloaded
						? ('hw offload natc ' + (isV6 ? 'tbl1 ipv6' : 'tbl0 ipv4') + ' ' + (f.natc_iface || '') + ' ddr#' + (f.natc_idx != null ? f.natc_idx : ''))
						: (f.offloaded ? 'hw offload flowtable linux' : 'cpu');
					var hay = [
						f.proto, f.src, f.sport, f.dst, f.dport,
						item.cli.name, item.cli.mac, f.app_name, f.host, f.source,
						f.cos >= 0 ? ('q' + f.cos) : '',
						offloadTokens,
						f.bt ? 'bt p2p' : ''
					].join(' ').toLowerCase();
					for (var i = 0; i < tokens.length; i++) {
						if (hay.indexOf(tokens[i]) < 0) return false;
					}
				}
				return true;
			});

			filtered.sort(function(a, b) {
				if (sortBy === 'rate') return (b.bps - a.bps) || (b.effBytes - a.effBytes);
				if (sortBy === 'pps') return (b.pps - a.pps) || (b.effPkts - a.effPkts);
				if (sortBy === 'cos') return (b.flow.cos - a.flow.cos) || (b.effBytes - a.effBytes);
				return b.effBytes - a.effBytes;
			});

			summaryBadge.textContent = _('%d / %d flows').format(filtered.length, (data.flows || []).length);

			var canWrite = L.hasViewPermission();
			var rows = filtered.slice(0, 160).map(function(item) {
				var f = item.flow;
				var cli = item.cli;
				var isV4 = isIpv4Flow(f);
				var protoNum = Number(f.proto_num || (f.proto === 'udp' ? 17 : (f.proto === 'tcp' ? 6 : 0)));
				var canTcam = isV4 && (protoNum === 6 || protoNum === 17);

				var offloadCell;
				if (f.natc_offloaded) {
					var isTbl1 = (Number(f.natc_tbl) === 1) || (Number(f.family) === 6);
					var iface = f.natc_iface || (f.natc_port != null ? ('port' + f.natc_port) : '—');
					var idxStr = f.natc_idx != null ? String(f.natc_idx) : '—';
					var hwTip = _('DDR #%s · %s · %d pkts / %s').format(
						idxStr, iface, Number(f.natc_pkts || 0), qos.formatBytes(Number(f.natc_bytes || 0))
					);
					var natcBadge = qos.badge(isTbl1 ? _('NATC Tbl1 (IPv6)') : _('NATC Tbl0 (IPv4)'), 'good');
					natcBadge.setAttribute('title', hwTip);
					offloadCell = E('div', {}, [
						natcBadge,
						E('div', { class: 'bcm-qos-mono bcm-qos-note', style: 'margin:2px 0 0;font-size:11px', title: hwTip }, [
							'DDR #' + idxStr + ' · ' + iface + ' · ' + Number(f.natc_pkts || 0) + 'p / ' + qos.formatBytes(Number(f.natc_bytes || 0))
						])
					]);
				} else if (f.offloaded) {
					offloadCell = qos.badge(_('Linux Flowtable'), 'info');
				} else {
					offloadCell = qos.badge(_('CPU'), '');
				}

				var flags = [];
				if (f.bt) flags.push(qos.badge('BT', 'danger'));

				var appLine = [];
				if (f.app_name) appLine.push(E('strong', {}, [f.app_name]));
				if (f.host) appLine.push(E('span', { class: 'bcm-qos-mono', style: 'color:var(--bcm-qos-accent)' }, [f.host]));

				return E('tr', {}, [
					E('td', { class: 'bcm-qos-wrap' }, [
						E('div', { style: 'font-weight:600' }, [cli.name || f.src]),
						E('div', { class: 'bcm-qos-mono bcm-qos-note', style: 'margin:0' }, [
							f.src + ':' + f.sport + (cli.mac ? (' · ' + cli.mac) : '')
						])
					]),
					E('td', { class: 'bcm-qos-wrap' }, [
						E('div', { class: 'bcm-qos-mono' }, [String(f.proto || 'ip').toUpperCase() + ' ' + f.dst + ':' + f.dport]),
						appLine.length ? E('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;margin-top:2px;font-size:11.5px' }, appLine) : null
					]),
					E('td', { class: 'bcm-qos-wrap' }, [offloadCell]),
					E('td', {}, [
						E('div', { style: 'display:flex;align-items:center;gap:5px;flex-wrap:wrap' }, [
							qos.queueTag(f.cos, ((f.cos == null || Number(f.cos) < 0) && (!f.source || f.source === 'none')) ? { unclassified: true } : null),
							E('span', { class: 'bcm-qos-note', style: 'margin:0' }, [qos.sourceLabel(f.source)])
						].concat(flags))
					]),
					E('td', { class: 'bcm-qos-mono' }, [
						E('div', { style: 'font-weight:600' }, [item.bps > 0 ? qos.formatBps(item.bps) : '0 bps']),
						E('div', { class: 'bcm-qos-note', style: 'margin:0' }, [
							'%s pps · %s'.format(item.pps.toFixed(1), qos.formatBytes(item.effBytes))
						])
					]),
					E('td', {}, [
						canWrite ? E('div', { class: 'bcm-qos-inline-acts' }, [
							canTcam ? E('button', {
								type: 'button',
								class: 'bcm-qos-btn-xs',
								title: _('Program Core 0 TCAM Q6 Boost rule (Games/Voice · DSCP EF 46)'),
								click: function() { doTcamQuickAction(f, 'qos_classify'); }
							}, [_('TCAM Q6 Boost')]) : null,
							canTcam ? E('button', {
								type: 'button',
								class: 'bcm-qos-btn-xs',
								style: 'color:var(--bcm-qos-danger)',
								title: _('Program Core 0 TCAM wire-speed HW Drop rule (0% CPU)'),
								click: function() { doTcamQuickAction(f, 'hw_drop'); }
							}, [_('TCAM HW Drop')]) : null,
							E('button', { type: 'button', class: 'bcm-qos-btn-xs', title: _('One-Click Console Game UDP Boost (≠80,443 → Q6)'), click: function() { doConsoleBoost(cli); } }, [_('Game')]),
							cli.mac ? E('button', { type: 'button', class: 'bcm-qos-btn-xs', title: _('Per-MAC Rate Limit (Core 0 TCAM + nftables)'), click: function() { openHostLimitModal(cli); } }, [_('HW Rate Limit')]) : null
						]) : '—'
					])
				]);
			});

			dom.content(tableWrap, [
				E('div', { class: 'bcm-qos-table-wrap' }, [
					E('table', { class: 'bcm-qos-table' }, [
						E('thead', {}, [E('tr', {}, [
							E('th', {}, [_('LAN Client')]),
							E('th', {}, [_('Remote Endpoint / App & SNI')]),
							E('th', {}, [_('Offload / Path')]),
							E('th', {}, [_('Queue / Engine')]),
							E('th', {}, [_('Live Rate / Total')]),
							E('th', {}, [_('Instant Actions')])
						])]),
						E('tbody', {}, rows.length ? rows : [
							E('tr', {}, [E('td', { colspan: '6', class: 'bcm-qos-note' }, [_('No matching active connections.')])])
						])
					])
				])
			]);
		}

		dom.content(liveMount, [
			natcSummaryMount,
			qos.card(
				_('Active Conntrack & NATC Hardware Flow Inspector'),
				E('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' }, [
					summaryBadge,
					E('a', {
						href: L.url(qos.ROUTES.accel_tcam),
						class: 'btn cbi-button bcm-qos-btn-sm'
					}, [_('Core 0 TCAM ↗')])
				]),
				[
					E('div', { class: 'bcm-qos-toolbar' }, [searchInput, filterSel, sortSel]),
					filterChipsMount,
					tableWrap,
					tipNote
				]
			)
		]);

		return qos.setupLivePage(
			_('Live Connection & L7 DPI Inspector'),
			_('Linux nf_conntrack + BCM6856 NATC Dual-Stack Hardware Flow Table + Runner Core 2 L7 DPI inspection with Core 0 TCAM hardware actions, console UDP game boost, and per-MAC rate limiting.'),
			liveMount,
			function(data) { renderTable(data); },
			null,
			{
				interval: 2,
				cacheKey: 'bcm_qos_s_v1_conntrack',
				fetcher: function() { return qos.callConntrack(120); },
				extraControls: [
					function(refreshFn) { lastRefresh = refreshFn; return null; }
				]
			}
		);
	}
});
