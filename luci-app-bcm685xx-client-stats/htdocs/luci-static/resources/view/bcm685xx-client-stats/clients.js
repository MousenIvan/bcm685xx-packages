// SPDX-License-Identifier: GPL-2.0-or-later
// Dedicated BCM685xx Client Traffic & NATC Offload Monitor (admin/status/bcm685xx_client_stats).

'use strict';
'require view';
'require dom';
'require poll';
'require rpc';
'require uci';
'require ui as luciUi';
'require bcm685xx-ui.ui as ui';

var callStats = rpc.declare({
	object: 'luci.bcm685xx-client-stats',
	method: 'stats',
	expect: { '': {} },
	reject: true
});

var callReset = rpc.declare({
	object: 'luci.bcm685xx-client-stats',
	method: 'reset',
	expect: { '': {} },
	reject: true
});

var callHostHints = rpc.declare({
	object: 'luci-rpc',
	method: 'getHostHints',
	expect: { '': {} }
});

function pickV6(hint, fallbackList) {
	var arr = [];
	if (hint && Array.isArray(hint.ip6addrs))
		arr = arr.concat(hint.ip6addrs);
	if (Array.isArray(fallbackList))
		arr = arr.concat(fallbackList);
	var seen = {};
	var out = [];
	arr.forEach(function (raw) {
		var addr = String(raw || '').replace(/\/128$/, '');
		if (!addr) return;
		var low = addr.toLowerCase();
		var key = low.indexOf('fe80') === 0 ? 'll'
			: ((low.indexOf('fd') === 0 || low.indexOf('fc') === 0) ? 'ula' : low.split(':').slice(0, 4).join(':'));
		if (!seen[key]) {
			seen[key] = true;
			out.push(addr);
		}
	});
	return out;
}

function fmtRateBps(bytesPerSec) {
	return ui.fmtBps((Number(bytesPerSec) || 0) * 8);
}

return view.extend({
	load: function () {
		return Promise.all([
			callStats().catch(function () { return {}; }),
			callHostHints().catch(function () { return {}; }),
			uci.load('luci').then(function () {
				return uci.get('luci', 'main', 'hide_client_ipv6');
			}).catch(function () { return null; })
		]).then(function (res) {
			return {
				stats: res[0] || {},
				hints: res[1] || {},
				showV6: res[2] != '1'
			};
		});
	},

	render: function (initialData) {
		var curData = initialData || { stats: {}, hints: {}, showV6: true };
		var searchText = '';
		var sortBy = 'total';
		var hwOnly = false;
		var rxHistory = [0, 0];
		var txHistory = [0, 0];
		var inFlight = false;

		function recordHistorySample(statsObj) {
			var hosts = (statsObj && statsObj.hosts) || {};
			var sumRxBps = 0;
			var sumTxBps = 0;
			Object.keys(hosts).forEach(function (m) {
				var st = hosts[m];
				if (!st) return;
				sumRxBps += (Number(st.rx_rate) || 0) * 8;
				sumTxBps += (Number(st.tx_rate) || 0) * 8;
			});
			rxHistory.push(sumRxBps);
			txHistory.push(sumTxBps);
			if (rxHistory.length > 24) rxHistory.shift();
			if (txHistory.length > 24) txHistory.shift();
		}

		var kpiSlot = E('div', {});
		var tableSlot = E('div', {});
		var badgeSlot = E('div', { 'class': 'bcm-row' });

		var fSearch = E('input', {
			type: 'text',
			placeholder: _('Filter by hostname, IP, or MAC...'),
			style: 'max-width:260px'
		});
		fSearch.addEventListener('input', function () {
			searchText = String(fSearch.value || '').trim().toLowerCase();
			draw();
		});

		var fSort = E('select', { style: 'max-width:200px' }, [
			E('option', { value: 'total' }, _('Sort: Total Traffic')),
			E('option', { value: 'dl' }, _('Sort: Download Speed')),
			E('option', { value: 'ul' }, _('Sort: Upload Speed')),
			E('option', { value: 'flows' }, _('Sort: Active Flows')),
			E('option', { value: 'name' }, _('Sort: Hostname'))
		]);
		fSort.addEventListener('change', function () {
			sortBy = fSort.value;
			draw();
		});

		var fHwOnly = ui.toggleSwitch(false, function (on) {
			hwOnly = !!on;
			draw();
		}, { label: _('HW Offloaded Only') });

		function draw() {
			var stats = curData.stats || {};
			var hosts = stats.hosts || {};
			var natc = stats.natc || {};
			var hints = curData.hints || {};
			var showV6 = curData.showV6 !== false;

			var macSet = {};
			Object.keys(hosts).forEach(function (m) { macSet[m.toLowerCase()] = true; });
			Object.keys(hints).forEach(function (m) {
				var h = hints[m];
				if (h && (Array.isArray(h.ipaddrs) && h.ipaddrs.length || Array.isArray(h.ip6addrs) && h.ip6addrs.length))
					macSet[m.toLowerCase()] = true;
			});

			var clients = [];
			var sumRxBps = 0;
			var sumTxBps = 0;
			var sumTotalBytes = 0;
			var sumFlows = 0;
			var sumHwFlows = 0;
			var hwClients = 0;

			Object.keys(macSet).forEach(function (mac) {
				var st = hosts[mac] || { rx: 0, tx: 0, rx_rate: 0, tx_rate: 0, flows: 0, hw_flows: 0, hw_offload: false };
				var h = hints[mac.toUpperCase()] || hints[mac] || {};
				var rxBytes = Number(st.rx) || 0;
				var txBytes = Number(st.tx) || 0;
				var rxRate = Number(st.rx_rate) || 0;
				var txRate = Number(st.tx_rate) || 0;
				var flows = Number(st.flows) || 0;
				var hwFlows = Number(st.hw_flows) || 0;
				var hwOffload = !!st.hw_offload || hwFlows > 0;
				var total = rxBytes + txBytes;

				sumRxBps += rxRate * 8;
				sumTxBps += txRate * 8;
				sumTotalBytes += total;
				sumFlows += flows;
				sumHwFlows += hwFlows;
				if (hwOffload)
					hwClients++;

				clients.push({
					mac: mac,
					name: h.name || st.name || '',
					ip4: (Array.isArray(h.ipaddrs) && h.ipaddrs.length) ? String(h.ipaddrs[0]) : (st.ip4 || '-'),
					ip6: showV6 ? pickV6(h, st.ip6) : [],
					rxRate: rxRate,
					txRate: txRate,
					rxBytes: rxBytes,
					txBytes: txBytes,
					totalBytes: total,
					flows: flows,
					hwFlows: hwFlows,
					hwOffload: hwOffload
				});
			});

			var filtered = clients.filter(function (c) {
				if (hwOnly && !c.hwOffload)
					return false;
				if (!searchText)
					return true;
				var hay = (c.name + ' ' + c.ip4 + ' ' + c.ip6.join(' ') + ' ' + c.mac).toLowerCase();
				return hay.indexOf(searchText) >= 0;
			});

			filtered.sort(function (a, b) {
				if (sortBy === 'dl') {
					if (b.txRate !== a.txRate) return b.txRate - a.txRate;
				} else if (sortBy === 'ul') {
					if (b.rxRate !== a.rxRate) return b.rxRate - a.rxRate;
				} else if (sortBy === 'flows') {
					if (b.flows !== a.flows) return b.flows - a.flows;
				} else if (sortBy === 'name') {
					var na = (a.name || a.mac).toLowerCase();
					var nb = (b.name || b.mac).toLowerCase();
					if (na !== nb) return na < nb ? -1 : 1;
				}
				if (b.totalBytes !== a.totalBytes) return b.totalBytes - a.totalBytes;
				return a.mac < b.mac ? -1 : (a.mac > b.mac ? 1 : 0);
			});

			var modeLabel = stats.mode === 'natc+conntrack' ? _('NATC + Conntrack')
				: stats.mode === 'natc_flows' ? _('NATC Flows')
				: stats.mode === 'conntrack' ? _('Conntrack')
				: _('Unavailable');
			var modeTone = stats.mode === 'unavailable' ? 'warn'
				: (stats.mode === 'natc+conntrack' || stats.mode === 'natc_flows' ? 'ok' : 'accent');

			dom.content(badgeSlot, [
				ui.pill(modeLabel, modeTone)
			]);

			var natcActive = Math.max(Number(natc.active_flows) || 0, sumHwFlows);
			dom.content(kpiSlot, ui.kpiGrid([
				ui.kpiCard({
					label: _('Online Clients'),
					value: String(clients.length),
					icon: 'network',
					sub: _('HW Offloaded') + ': ' + hwClients,
					delta: _('Flows') + ': ' + ui.fmtNum(sumFlows)
				}),
				ui.kpiCard({
					label: _('Aggregate Download'),
					value: ui.fmtBps(sumTxBps),
					icon: 'download',
					sparkline: ui.sparkline(txHistory, { height: 34, color: 'var(--bcm-ok)' }),
					sub: _('Session Total'),
					delta: ui.fmtBytes(sumTotalBytes)
				}),
				ui.kpiCard({
					label: _('Aggregate Upload'),
					value: ui.fmtBps(sumRxBps),
					icon: 'upload',
					sparkline: ui.sparkline(rxHistory, { height: 34, color: 'var(--bcm-accent)' }),
					sub: _('Live Sampling'),
					delta: '3s'
				}),
				ui.kpiCard({
					label: _('BCM6856 NATC Offload'),
					value: ui.fmtNum(natcActive),
					unit: _('flows'),
					icon: 'zap',
					badge: ui.pill(natc.enabled ? _('Active') : _('Standby'), natc.enabled ? 'ok' : ''),
					sub: 'IPv4 ' + ui.fmtNum(natc.active_v4 || 0) + ' · IPv6 ' + ui.fmtNum(natc.active_v6 || 0)
				})
			], 4));

			var maxTotal = filtered.reduce(function (m, c) { return c.totalBytes > m ? c.totalBytes : m; }, 1);
			var cols = [
				{ label: _('Client') },
				{ label: showV6 ? _('IPv4 / IPv6') : _('IPv4'), mono: true },
				{ label: _('MAC'), mono: true },
				{ label: _('Active Flows'), numeric: true },
				{ label: _('Uplink Rate'), numeric: true },
				{ label: _('Downlink Rate'), numeric: true },
				{ label: _('Total Traffic') }
			];

			var rows = filtered.map(function (c) {
				var nameKids = [
					c.name
						? E('span', { style: 'font-weight:600' }, c.name)
						: E('span', { style: 'color:var(--bcm-text-3)' }, _('Unnamed'))
				];
				if (c.hwOffload) {
					nameKids.push(ui.pill(_('HW NATC') + ' ' + c.hwFlows, 'ok', { dot: false }));
				}

				var addrKids = [E('div', { 'class': 'bcm-mono' }, c.ip4)];
				if (showV6 && c.ip6.length) {
					c.ip6.slice(0, 2).forEach(function (v6) {
						addrKids.push(E('div', { 'class': 'bcm-mono', style: 'font-size:11px;color:var(--bcm-text-3)' }, v6));
					});
				}

				var shareBar = ui.capacityBar(c.totalBytes, maxTotal, {
					label: ui.fmtBytes(c.rxBytes) + ' / ' + ui.fmtBytes(c.txBytes),
					rightText: sumTotalBytes > 0 ? ((c.totalBytes / sumTotalBytes) * 100).toFixed(1) + '%' : '0.0%'
				});

				return [
					E('div', { 'class': 'bcm-row', style: 'gap:6px' }, nameKids),
					E('div', {}, addrKids),
					c.mac,
					ui.fmtNum(c.flows),
					fmtRateBps(c.rxRate),
					fmtRateBps(c.txRate),
					E('div', { style: 'min-width:170px' }, [shareBar])
				];
			});

			var contentKids = [];
			if (stats.mode === 'unavailable') {
				contentKids.push(ui.notice(
					_('Conntrack accounting (/proc/net/nf_conntrack) and BCM6856 NATC flow debugfs are unavailable. Verify net.netfilter.nf_conntrack_acct=1.'),
					'warn'
				));
			}
			contentKids.push(ui.table(cols, rows, { emptyText: _('No active clients recorded.') }));
			dom.content(tableSlot, contentKids);
		}

		function refresh(force) {
			if (inFlight)
				return Promise.resolve();
			if (!force && typeof document !== 'undefined' && document.hidden)
				return Promise.resolve();
			inFlight = true;
			return Promise.all([
				callStats().catch(function () { return {}; }),
				callHostHints().catch(function () { return {}; })
			]).then(function (res) {
				inFlight = false;
				curData.stats = res[0] || {};
				curData.hints = res[1] || {};
				recordHistorySample(curData.stats);
				draw();
			}).catch(function () {
				inFlight = false;
			});
		}

		var canWrite = L.hasViewPermission();
		var btnReset = canWrite ? ui.button(_('Reset Counters'), {
			icon: 'refresh',
			small: true,
			onClick: function () {
				callReset().then(function () {
					rxHistory = [0, 0];
					txHistory = [0, 0];
					luciUi.addNotification(null, E('p', _('Session client traffic counters reset.')), 'info');
					return refresh(true);
				}, function (err) {
					luciUi.addNotification(null, E('p', String(err && err.message ? err.message : err)), 'error');
				});
			}
		}) : null;

		var root = ui.page([
			ui.header(_('Client Traffic & Hardware Offload'), {
				icon: 'activity',
				subtitle: _('Real-time per-client throughput, session traffic, active flows, and Broadcom BCM6856 NATC hardware offload status.'),
				badges: [badgeSlot],
				actions: btnReset ? [btnReset] : []
			}),
			kpiSlot,
			ui.card(_('Active Clients'), [
				E('div', { 'class': 'bcm-between', style: 'flex-wrap:wrap' }, [
					E('div', { 'class': 'bcm-row' }, [fSearch, fSort]),
					E('div', { 'class': 'bcm-row' }, [fHwOnly])
				]),
				tableSlot
			], { icon: 'network' })
		]);

		var cleaned = false;
		var pollFn = null;
		function cleanup() {
			if (cleaned)
				return;
			cleaned = true;
			if (pollFn)
				poll.remove(pollFn);
			if (typeof window !== 'undefined' && window.removeEventListener)
				window.removeEventListener('pagehide', cleanup);
		}
		if (typeof window !== 'undefined' && window.addEventListener)
			window.addEventListener('pagehide', cleanup);

		recordHistorySample(curData.stats);
		draw();
		pollFn = function () {
			if (!root.isConnected) {
				cleanup();
				return Promise.resolve();
			}
			return refresh(false);
		};
		poll.add(pollFn, 3);
		ui.onVisible(root, function () { refresh(true); });

		return root;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
