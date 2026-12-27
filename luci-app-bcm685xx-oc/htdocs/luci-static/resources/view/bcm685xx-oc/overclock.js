// SPDX-License-Identifier: GPL-2.0-or-later
// Broadcom BCM685xx (BCM68560_B1) CPU Overclocking & Maestro PMC v3.1 AVS Tuning Console

'use strict';
'require view';
'require dom';
'require poll';
'require rpc';
'require ui';
'require bcm685xx-ui.ui as bui';

var POLL_SECONDS = 3;
var CACHE_KEY = 'bcm685xx_oc_status_v1';

var callStatus = rpc.declare({
	object: 'luci.bcm685xx-oc',
	method: 'status'
});

var callApply = rpc.declare({
	object: 'luci.bcm685xx-oc',
	method: 'apply',
	params: ['mhz', 'vcore_mv', 'persist', 'wdt_guard']
});

var callResetDefault = rpc.declare({
	object: 'luci.bcm685xx-oc',
	method: 'reset_default'
});

var callStressTest = rpc.declare({
	object: 'luci.bcm685xx-oc',
	method: 'stress_test'
});

var callDismissWdtTrip = rpc.declare({
	object: 'luci.bcm685xx-oc',
	method: 'dismiss_wdt_trip'
});

var FREQ_GROUPS = [
	{
		id: 'eco',
		title: _('Power Saving (Post-Divider Ch0)'),
		items: [
			{ mhz: 500,  ndiv: 60, mdiv0: 6, ch2: 750,   tag: _('Ultra-Cool') },
			{ mhz: 750,  ndiv: 60, mdiv0: 4, ch2: 750,   tag: _('Eco') },
			{ mhz: 1000, ndiv: 60, mdiv0: 3, ch2: 750,   tag: _('Balanced') }
		]
	},
	{
		id: 'stock',
		title: _('Factory Default'),
		items: [
			{ mhz: 1500, ndiv: 60, mdiv0: 2, ch2: 750,   tag: _('Stock Default') }
		]
	},
	{
		id: 'oc',
		title: _('Hardware Overclock (BIU_PLL VCO · Hard Cap 1650 MHz)'),
		items: [
			{ mhz: 1525, ndiv: 61, mdiv0: 2, ch2: 762.5, tag: '+1.7%' },
			{ mhz: 1550, ndiv: 62, mdiv0: 2, ch2: 775,   tag: '+3.3%' },
			{ mhz: 1575, ndiv: 63, mdiv0: 2, ch2: 787.5, tag: '+5.0%' },
			{ mhz: 1600, ndiv: 64, mdiv0: 2, ch2: 800,   tag: _('Recommended') },
			{ mhz: 1625, ndiv: 65, mdiv0: 2, ch2: 812.5, tag: '+8.3%' },
			{ mhz: 1650, ndiv: 66, mdiv0: 2, ch2: 825,   tag: _('Max Limit') }
		]
	}
];

var VCORE_OPTIONS = [
	{ mv: 0,    label: _('Auto AVS Curve') },
	{ mv: 925,  label: '925 mV' },
	{ mv: 950,  label: '950 mV' },
	{ mv: 975,  label: '975 mV' },
	{ mv: 1000, label: '1000 mV' },
	{ mv: 1025, label: '1025 mV' },
	{ mv: 1035, label: _('1035 mV (Max)') }
];

function autoVcoreMv(mhz, bootMv) {
	var base = bootMv || 920;
	if (mhz <= 1500) return base;
	if (mhz <= 1550) return Math.max(base, 950);
	if (mhz <= 1600) return Math.max(base, 975);
	return Math.max(base, 1000);
}

function findFreqSpec(mhz) {
	for (var g = 0; g < FREQ_GROUPS.length; g++) {
		var items = FREQ_GROUPS[g].items;
		for (var i = 0; i < items.length; i++) {
			if (items[i].mhz === mhz)
				return items[i];
		}
	}
	return { mhz: mhz, ndiv: 60, mdiv0: 2, ch2: 750, tag: '' };
}

function tempTone(c) {
	if (c == null || !isFinite(c)) return '';
	if (c >= 90) return 'err';
	if (c >= 82) return 'warn';
	return 'ok';
}

function confirmAction(title, message, confirmLabel) {
	return new Promise(function (resolve) {
		var resolved = false;
		function done(val) {
			if (resolved) return;
			resolved = true;
			ui.hideModal();
			resolve(val);
		}
		ui.showModal(title, [
			E('p', { style: 'margin:0 0 14px;line-height:1.6' }, [message]),
			E('div', { 'class': 'right' }, [
				E('button', {
					type: 'button',
					'class': 'btn',
					click: function () { done(false); }
				}, [_('Cancel')]),
				' ',
				E('button', {
					type: 'button',
					'class': 'btn cbi-button-action important',
					click: function () { done(true); }
				}, [confirmLabel || _('Confirm')])
			])
		]);
	});
}

return view.extend({
	load: function () {
		bui.loadCss();
		return callStatus().catch(function () { return null; });
	},

	render: function (initialData) {
		bui.loadCss();

		var headerSlot = E('div');
		var alertSlot = E('div');
		var msgSlot = E('div');
		var kpiSlot = E('div');
		var ctrlSlot = E('div');
		var stressSlot = E('div');
		var hwSlot = E('div');

		var state = initialData || bui.cacheGet(CACHE_KEY, 15000) || {};
		var freqHist = [];
		var tempHist = [];
		var busy = false;
		var stressRunning = false;
		var stressResult = null;
		var refreshInFlight = null;

		var selInitialized = false;
		var selMhz = 1500;
		var selVcore = 0;
		var selPersist = false;
		var selWdtGuard = true;

		function syncSelectionFromState(st, force) {
			if (!st || !st.available) return;
			if (!selInitialized || force) {
				var ck = st.clock || {};
				var vc = st.vcore || {};
				var cfg = st.config || {};
				selMhz = ck.active_mhz || cfg.cpu_freq_mhz || 1500;
				selVcore = vc.user_mv != null ? vc.user_mv : (cfg.vcore_mv || 0);
				selPersist = !!cfg.persist;
				selWdtGuard = cfg.wdt_guard !== false;
				selInitialized = true;
			}
		}

		function flashMsg(text, tone) {
			dom.content(msgSlot, text ? bui.notice(text, tone || '') : '');
		}

		function doApply() {
			if (busy || stressRunning) return;
			var proceed = function () {
				busy = true;
				flashMsg(_('Applying %d MHz and Maestro PMC v3.1 AVS settings…').format(selMhz), '');
				renderControls();
				callApply(selMhz, selVcore, selPersist, selWdtGuard).then(function (r) {
					busy = false;
					if (!r || r.ok === false) {
						flashMsg(_('Apply failed') + ((r && r.error) ? (': ' + r.error) : ''), 'err');
					} else {
						if (r.status) {
							state = r.status;
							bui.cacheSet(CACHE_KEY, state);
						}
						syncSelectionFromState(state, true);
						var modeTxt = selPersist ? _('applied and persisted for boot') : _('applied for this session only');
						flashMsg(_('CPU clock set to %d MHz (%s).').format(selMhz, modeTxt), 'ok');
					}
					renderAll();
				}).catch(function (err) {
					busy = false;
					flashMsg(_('Apply failed') + ': ' + (err && err.message ? err.message : String(err)), 'err');
					renderAll();
				});
			};

			if (selMhz > 1500 && selPersist) {
				confirmAction(
					_('Enable Boot-Time Overclock Persistence'),
					_('Persist %d MHz overclock across reboots? Run the dual-core stability test first. If a hardware watchdog reset occurs, the anti-bootloop guard will automatically fall back to stock 1500 MHz.').format(selMhz),
					_('Apply & Persist')
				).then(function (ok) {
					if (ok) proceed();
				});
			} else {
				proceed();
			}
		}

		function doResetDefault() {
			if (busy || stressRunning) return;
			busy = true;
			flashMsg(_('Restoring factory stock 1500 MHz and auto AVS…'), '');
			renderControls();
			callResetDefault().then(function (r) {
				busy = false;
				if (!r || r.ok === false) {
					flashMsg(_('Failed to restore stock defaults') + ((r && r.error) ? (': ' + r.error) : ''), 'err');
				} else {
					if (r.status) {
						state = r.status;
						bui.cacheSet(CACHE_KEY, state);
					}
					syncSelectionFromState(state, true);
					flashMsg(_('Restored factory stock 1500 MHz, auto AVS voltage, and disabled boot overclock persistence.'), 'ok');
				}
				renderAll();
			}).catch(function (err) {
				busy = false;
				flashMsg(_('Failed to restore stock defaults') + ': ' + (err && err.message ? err.message : String(err)), 'err');
				renderAll();
			});
		}

		function doStressTest() {
			if (busy || stressRunning) return;
			stressRunning = true;
			flashMsg(_('Running 96 MiB dual-core SHA-256 bit-exact stability & throughput verification…'), '');
			renderStress();
			renderControls();
			callStressTest().then(function (r) {
				stressRunning = false;
				if (!r || r.ok === false) {
					flashMsg(_('Stability test failed to run') + ((r && r.error) ? (': ' + r.error) : ''), 'err');
				} else {
					stressResult = r;
					if (r.pass) {
						flashMsg(_('Dual-core bit-exact stress test PASSED at %d MHz (%.1f MB/s, peak %.1f °C).').format(
							r.active_mhz || 1500, r.throughput_mbs || 0, r.peak_temp_c || 0
						), 'ok');
					} else {
						flashMsg(_('Dual-core stress test FAILED — digest mismatch or non-zero exit! Lower clock or raise Vcore.'), 'err');
					}
				}
				return refresh();
			}).catch(function (err) {
				stressRunning = false;
				flashMsg(_('Stability test failed to run') + ': ' + (err && err.message ? err.message : String(err)), 'err');
				renderAll();
			});
		}

		function doDismissTrip() {
			callDismissWdtTrip().then(function () {
				return refresh();
			});
		}

		function renderHeader() {
			var ck = state.clock || {};
			var vc = state.vcore || {};
			var th = state.thermal || {};
			var activeMhz = ck.active_mhz || 1500;
			var vinStr = vc.vin_mv != null ? (vc.vin_mv + ' mV') : (vc.swreg_mv != null ? (vc.swreg_mv.toFixed(0) + ' mV') : '—');
			var dieStr = th.die_temp_c != null ? (th.die_temp_c.toFixed(1) + ' °C') : '—';
			var freqTone = ck.therm_throttled ? 'warn' : (activeMhz > 1500 ? 'accent' : 'ok');

			dom.content(headerSlot, bui.header(_('CPU Overclocking'), {
				icon: 'zap',
				subtitle: _('Broadcom BCM685xx Brahma-B53 BIU_PLL frequency scaling, Maestro PMC v3.1 closed-loop AVS tuning, and thermal/watchdog guards'),
				badges: [
					bui.pill(_('CPU %d MHz').format(activeMhz), freqTone),
					bui.pill(_('1.0D %s').format(vinStr), (vc.vin_mv || 0) >= 1015 ? 'warn' : 'accent'),
					bui.pill(_('Die %s').format(dieStr), tempTone(th.die_temp_c)),
					bui.pill(_('Cap %d MHz').format(state.oc_max_mhz || 1650), '', { dot: false })
				],
				actions: [
					bui.button(_('Refresh'), {
						small: true,
						icon: 'refresh',
						disabled: busy || stressRunning,
						onClick: function () { refresh(); }
					})
				]
			}));
		}

		function renderAlerts() {
			var notices = [];
			var ck = state.clock || {};

			if (state.available === false) {
				notices.push(bui.notice(_('Kernel module bcm6856_sys is not loaded. CPU overclocking and AVS telemetry are unavailable.'), 'err'));
			}
			if (state.wdt_tripped) {
				notices.push(bui.notice(E('div', { 'class': 'bcm-between', style: 'gap:12px;width:100%' }, [
					E('div', {}, [
						E('strong', {}, [_('Hardware Watchdog Anti-Bootloop Guard Triggered')]),
						E('div', { style: 'margin-top:4px;font-size:12px' }, [
							_('Last reboot was caused by HW_WDT. Persisted overclock was automatically skipped and CPU stayed safely at stock 1500 MHz.')
						])
					]),
					bui.button(_('Dismiss'), { small: true, onClick: doDismissTrip })
				]), 'warn'));
			}
			if (ck.therm_throttled) {
				notices.push(bui.notice(_('Thermal guard is currently active: SoC temperature exceeded the protection threshold and CPU clock was stepped down automatically until DieTemp cools to <= 80 °C.'), 'warn'));
			}

			dom.content(alertSlot, notices.length ? E('div', { 'class': 'bcm-stack', style: 'gap:8px' }, notices) : '');
		}

		function renderKpis() {
			var ck = state.clock || {};
			var vc = state.vcore || {};
			var th = state.thermal || {};
			var rst = state.reset || {};
			var cfg = state.config || {};

			var measMhz = ck.measured_khz != null ? (ck.measured_khz / 1000) : (ck.active_mhz || 1500);
			var dieC = th.die_temp_c;
			var vinMv = vc.vin_mv != null ? vc.vin_mv : (vc.swreg_mv != null ? Math.round(vc.swreg_mv) : 920);
			var maxMv = vc.max_mv || 1035;
			var vcoMhz = ck.vco_khz != null ? Math.round(ck.vco_khz / 1000) : 3000;
			var ch2Mhz = ck.ch2_khz != null ? (ck.ch2_khz / 1000).toFixed(1).replace(/\.0$/, '') : '750';
			var activeMhz = ck.active_mhz || 1500;
			var dieTone = tempTone(dieC);

			dom.content(kpiSlot, bui.kpiGrid([
				bui.kpiCard({
					label: _('Measured CPU Clock'),
					value: measMhz.toFixed(1),
					unit: 'MHz',
					badge: bui.pill(
						activeMhz > 1500 ? _('Overclocked') : (activeMhz < 1500 ? _('Power Saving') : _('Stock')),
						ck.therm_throttled ? 'warn' : (activeMhz > 1500 ? 'accent' : 'ok')
					),
					sparkline: bui.sparkline(freqHist.length >= 2 ? freqHist : [measMhz, measMhz], {
						height: 34, min: 500, max: 1700,
						color: activeMhz > 1500 ? 'var(--bcm-accent)' : 'var(--bcm-ok)'
					}),
					sub: _('VCO %d MHz · CCI-400 %s MHz · ndiv %s').format(vcoMhz, ch2Mhz, ck.ndiv_int != null ? String(ck.ndiv_int) : '60')
				}),
				bui.kpiCard({
					label: _('1.0D Core Voltage'),
					value: String(vinMv),
					unit: 'mV',
					badge: bui.pill(vc.user_mv ? _('Manual AVS') : _('Auto AVS'), vc.user_mv ? 'accent' : 'ok'),
					bar: bui.capacityBar(Math.max(0, vinMv - 850), Math.max(1, maxMv - 850), {
						tone: vinMv >= 1015 ? 'warn' : 'accent',
						label: _('DAC %s · %smV').format(vc.swreg_dac_hex || '—', vc.swreg_mv != null ? vc.swreg_mv.toFixed(0) : '—'),
						rightText: _('Cap %dmV').format(maxMv)
					}),
					sub: _('Stock %d mV · Maestro Closed-Loop').format(vc.boot_mv || 920)
				}),
				bui.kpiCard({
					label: _('SoC Die Temperature'),
					value: dieC != null ? dieC.toFixed(1) : '—',
					unit: '°C',
					badge: bui.pill(ck.therm_throttled ? _('Throttled') : _('Thermal Guard On'), dieTone || 'ok'),
					sparkline: bui.sparkline(tempHist.length >= 2 ? tempHist : [dieC || 70, dieC || 70], {
						height: 34, min: 45, max: 100,
						color: dieTone === 'err' ? 'var(--bcm-err)' : (dieTone === 'warn' ? 'var(--bcm-warn)' : 'var(--bcm-ok)')
					}),
					sub: _('OC Exit 88°C · 750M 95°C · 500M 102°C')
				}),
				bui.kpiCard({
					label: _('Boot & WDT Guard'),
					value: cfg.persist ? (cfg.cpu_freq_mhz + ' MHz') : _('Session Only'),
					unit: '',
					badge: bui.pill(
						cfg.wdt_guard !== false ? _('WDT Armed') : _('WDT Off'),
						cfg.wdt_guard !== false ? 'ok' : 'warn'
					),
					sub: _('Last Reset: %s · Cap %d MHz').format(rst.cause || '—', state.oc_max_mhz || 1650),
					delta: ck.pmc_dqm_ok ? _('PMC DQM OK') : _('SSBM Mode')
				})
			], 4));
		}

		function renderControls() {
			var ck = state.clock || {};
			var vc = state.vcore || {};
			var activeMhz = ck.active_mhz || 1500;
			var spec = findFreqSpec(selMhz);
			var effVcore = selVcore ? selVcore : autoVcoreMv(selMhz, vc.boot_mv);
			var isDirty = (selMhz !== activeMhz) ||
				(selVcore !== (vc.user_mv || 0)) ||
				(selPersist !== !!(state.config && state.config.persist)) ||
				(selWdtGuard !== ((state.config && state.config.wdt_guard) !== false));

			var groupNodes = FREQ_GROUPS.map(function (grp) {
				var btns = grp.items.map(function (item) {
					var isSel = (selMhz === item.mhz);
					var isLive = (activeMhz === item.mhz);
					var label = item.mhz + ' MHz' + (item.tag ? (' · ' + item.tag) : '') + (isLive ? (' [' + _('Active') + ']') : '');
					return bui.button(label, {
						kind: isSel ? 'primary' : 'secondary',
						small: true,
						disabled: busy || stressRunning || state.available === false,
						onClick: function () {
							selMhz = item.mhz;
							renderControls();
						}
					});
				});

				return E('div', { 'class': 'bcm-stack', style: 'gap:6px' }, [
					E('div', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [grp.title]),
					E('div', { 'class': 'bcm-row', style: 'flex-wrap:wrap;gap:6px' }, btns)
				]);
			});

			var vcoreBtns = E('div', { 'class': 'bcm-row', style: 'flex-wrap:wrap;gap:6px' }, VCORE_OPTIONS.map(function (opt) {
				var isSel = (selVcore === opt.mv);
				return bui.button(opt.label, {
					kind: isSel ? 'primary' : 'secondary',
					small: true,
					disabled: busy || stressRunning || state.available === false,
					onClick: function () {
						selVcore = opt.mv;
						renderControls();
					}
				});
			}));

			var previewBox = E('div', {
				style: 'padding:10px 12px;border-radius:8px;border:1px solid var(--bcm-border);background:var(--bcm-surface-2);font-size:12px;color:var(--bcm-text-2);line-height:1.6'
			}, [
				E('div', { style: 'font-weight:600;color:var(--bcm-text);margin-bottom:4px' }, [
					_('Target Hardware Profile: %d MHz').format(selMhz)
				]),
				E('div', { 'class': 'bcm-mono' }, [
					_('BIU_PLL VCO %d MHz (ndiv=%d, mdiv0=%d) · CCI-400 %s MHz · 1.0D Target ~%d mV · Runner 1400 MHz Isolated').format(
						spec.ndiv * 50, spec.ndiv, spec.mdiv0, String(spec.ch2), effVcore
					)
				])
			]);

			var switches = E('div', { 'class': 'bcm-stack', style: 'gap:10px;padding-top:4px' }, [
				E('div', { 'class': 'bcm-between', style: 'gap:12px' }, [
					E('div', {}, [
						E('div', { style: 'font-size:13px;font-weight:500;color:var(--bcm-text)' }, [_('Apply automatically on boot')]),
						E('div', { style: 'font-size:12px;color:var(--bcm-text-3)' }, [_('Leave off while testing; a reboot always falls back safely to stock 1500 MHz.')])
					]),
					bui.toggleSwitch(selPersist, function (val) {
						selPersist = val;
						renderControls();
					}, { disabled: busy || stressRunning || state.available === false })
				]),
				E('div', { 'class': 'bcm-between', style: 'gap:12px' }, [
					E('div', {}, [
						E('div', { style: 'font-size:13px;font-weight:500;color:var(--bcm-text)' }, [_('Hardware watchdog anti-bootloop guard')]),
						E('div', { style: 'font-size:12px;color:var(--bcm-text-3)' }, [_('Automatically skips boot overclock and stays at 1500 MHz if last reset cause was HW_WDT.')])
					]),
					bui.toggleSwitch(selWdtGuard, function (val) {
						selWdtGuard = val;
						renderControls();
					}, { disabled: busy || stressRunning || state.available === false })
				])
			]);

			var applyLabel = selPersist
				? _('Apply & Persist (%d MHz)').format(selMhz)
				: _('Apply Live (%d MHz · Session Only)').format(selMhz);

			var actionRow = E('div', { 'class': 'bcm-row', style: 'flex-wrap:wrap;gap:8px;padding-top:6px' }, [
				bui.button(busy ? _('Applying…') : applyLabel, {
					kind: 'primary',
					icon: 'zap',
					disabled: busy || stressRunning || state.available === false,
					onClick: doApply
				}),
				bui.button(_('Restore Stock 1500 MHz'), {
					kind: 'secondary',
					icon: 'refresh',
					disabled: busy || stressRunning || state.available === false,
					onClick: doResetDefault
				})
			]);

			dom.content(ctrlSlot, bui.card(_('Frequency & Voltage Tuning'), [
				E('div', { 'class': 'bcm-stack', style: 'gap:12px' }, groupNodes.concat([
					E('div', { 'class': 'bcm-stack', style: 'gap:6px;padding-top:4px;border-top:1px solid var(--bcm-border)' }, [
						E('div', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [
							_('1.0D Core Voltage (Maestro Closed-Loop AVS · Hard Cap 1035 mV)')
						]),
						vcoreBtns
					]),
					previewBox,
					switches,
					actionRow
				]))
			], {
				icon: 'sliders',
				badge: bui.pill(isDirty ? _('Pending Changes') : _('Synced · %d MHz').format(activeMhz), isDirty ? 'warn' : 'ok'),
				subtitle: _('Zero-dip voltage-first ramp · 25 MHz glitch-free BIU_PLL stepping')
			}));
		}

		function renderStress() {
			var bodyKids = [
				E('div', { style: 'font-size:12px;color:var(--bcm-text-2);line-height:1.6' }, [
					_('Runs two parallel 48 MiB SHA-256 workers (96 MiB total) across both Brahma-B53 cores and verifies bit-exact digest equality against the mathematical reference to detect silent CPU/L2/CCI-400 errors.')
				]),
				E('div', { 'class': 'bcm-row', style: 'gap:8px' }, [
					bui.button(stressRunning ? _('Running Stress Test…') : _('Run Dual-Core Stress Test (~2s)'), {
						kind: 'primary',
						icon: 'play',
						disabled: busy || stressRunning || state.available === false,
						onClick: doStressTest
					})
				])
			];

			if (stressResult) {
				var r = stressResult;
				var tempDelta = (r.start_temp_c != null && r.peak_temp_c != null)
					? ('%s -> %s °C'.format(r.start_temp_c.toFixed(1), r.peak_temp_c.toFixed(1)))
					: '—';
				bodyKids.push(bui.kvList([
					[_('Verification Verdict'), bui.pill(r.pass ? _('PASS · Bit-Exact Match') : _('FAIL · Checksum Mismatch'), r.pass ? 'ok' : 'err')],
					[_('Measured Clock Under Test'), r.measured_mhz != null ? (_('%.2f MHz (Target %d MHz)').format(r.measured_mhz, r.active_mhz || 1500)) : '—', 'bcm-mono'],
					[_('Dual-Core SHA-256 Throughput'), _('%.1f MB/s (%d MiB in %d ms)').format(r.throughput_mbs || 0, r.total_mib || 96, r.duration_ms || 0), 'bcm-mono'],
					[_('Die Temperature (Start -> Peak)'), tempDelta, 'bcm-mono'],
					[_('Core Voltage (PVT VIN)'), r.vcore_vin_mv != null ? (r.vcore_vin_mv + ' mV') : '—', 'bcm-mono']
				]));
			} else {
				bodyKids.push(E('div', {
					style: 'padding:12px;border-radius:8px;border:1px dashed var(--bcm-border);font-size:12px;color:var(--bcm-text-3);text-align:center'
				}, [_('No stability test run yet in this session.')]));
			}

			bodyKids.push(E('div', { style: 'padding-top:8px;border-top:1px solid var(--bcm-border)' }, [
				E('div', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2);margin-bottom:6px' }, [_('Hardware Protection Rules')]),
				bui.kvList([
					[_('CPU Overclock Hard Ceiling'), _('1650 MHz (ndiv <= 66, VCO <= 3300 MHz)'), 'bcm-mono'],
					[_('1.0D Vcore Hard Ceiling'), _('1035 mV (Broadcom pmc_avs.c spec)'), 'bcm-mono'],
					[_('Stage 1 Thermal Guard (>= 88 °C)'), _('Auto-exit overclock -> stock 1500 MHz + AVS')],
					[_('Stage 2 / 3 Thermal Guard'), _('95 °C -> 750 MHz · 102 °C -> 500 MHz · Release <= 80 °C')],
					[_('Independent Clock Domains'), _('Runner 1400 MHz (RDPPLL), DDR3 & 50 MHz timer unaffected')]
				])
			]));

			dom.content(stressSlot, bui.card(_('Dual-Core Stability & Safety Guards'), [
				E('div', { 'class': 'bcm-stack', style: 'gap:12px' }, bodyKids)
			], {
				icon: 'shield',
				badge: stressResult
					? bui.pill(stressResult.pass ? _('Last Test: PASS') : _('Last Test: FAIL'), stressResult.pass ? 'ok' : 'err')
					: bui.pill(_('96 MiB Bit-Exact'), '', { dot: false }),
				subtitle: _('Validate stability before enabling boot persistence')
			}));
		}

		function renderHardwareDetails() {
			var ck = state.clock || {};
			var vc = state.vcore || {};
			var th = state.thermal || {};
			var swregs = Array.isArray(vc.swregs) ? vc.swregs : [];
			var rails = Array.isArray(th.rails) ? th.rails : [];

			var pllKv = bui.kvList([
				[_('BIU_PLL Lock / Status'), bui.pill(ck.lock ? _('Locked (%s)').format(ck.stat_hex || '0x80000000') : _('Unlocked'), ck.lock ? 'ok' : 'err')],
				[_('NDIV / PDIV Registers'), '%s / %s (ndiv=%s, pdiv=%s)'.format(ck.ndiv_hex || '—', ck.pdiv_hex || '—', ck.ndiv_int != null ? String(ck.ndiv_int) : '—', String(ck.pdiv || 1)), 'bcm-mono'],
				[_('VCO / Ch0 (CPU) / Ch2 (CCI-400)'), '%s / %s / %s MHz'.format(
					ck.vco_khz != null ? Math.round(ck.vco_khz / 1000) : '—',
					ck.ch0_khz != null ? Math.round(ck.ch0_khz / 1000) : '—',
					ck.ch2_khz != null ? (ck.ch2_khz / 1000).toFixed(1).replace(/\.0$/, '') : '—'
				), 'bcm-mono'],
				[_('Maestro PMC v3.1 Firmware'), ck.pmc_dqm_ok ? _('DQM Online · State %d · Rev %s').format(ck.maestro_state || 6, ck.pmc_rev || '—') : _('State %d (DQM Offline)').format(ck.maestro_state || 0), 'bcm-mono'],
				[_('SWREG 0 (1.0D) DAC / Target'), '%s (%s mV) · PVT VIN %s mV'.format(
					vc.swreg_dac_hex || '—',
					vc.swreg_mv != null ? vc.swreg_mv.toFixed(2) : '—',
					vc.vin_mv != null ? String(vc.vin_mv) : '—'
				), 'bcm-mono']
			]);

			var railRows = rails.map(function (r) {
				return [
					E('span', { 'class': 'bcm-mono', style: 'font-weight:600' }, [r.name]),
					r.mv >= 1000 ? ((r.mv / 1000).toFixed(3) + ' V') : (r.mv + ' mV'),
					String(r.adc)
				];
			});

			var swrRows = swregs.map(function (s) {
				return [
					E('span', { 'class': 'bcm-mono', style: 'font-weight:600' }, ['SWREG' + s.index + ' (' + s.rail + ')']),
					s.r6,
					s.target_mv != null ? (s.target_mv.toFixed(2) + ' mV') : '—'
				];
			});

			var grid = E('div', { 'class': 'bcm-grid bcm-grid-2' }, [
				E('div', { 'class': 'bcm-stack', style: 'gap:10px' }, [
					E('div', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [_('BIU_PLL (PMB 0x0026) & Maestro PMC')]),
					pllKv
				]),
				E('div', { 'class': 'bcm-stack', style: 'gap:10px' }, [
					E('div', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [_('SWREG Power Regulators & PVT ADC Rails')]),
					bui.table([
						{ label: _('Regulator') },
						{ label: _('Reg 6'), mono: true },
						{ label: _('Target'), numeric: true, mono: true }
					], swrRows, { emptyText: _('No SWREG telemetry.') }),
					bui.table([
						{ label: _('PVT Rail') },
						{ label: _('Measured'), numeric: true, mono: true },
						{ label: _('ADC'), numeric: true, mono: true }
					], railRows, { emptyText: _('No PVT voltage rails.') })
				])
			]);

			dom.content(hwSlot, bui.fold(_('Low-Level BIU_PLL, Maestro PMC & SWREG Telemetry'), 'bcm685xx_oc_hw', [grid], {
				icon: 'cpu',
				defaultOpen: false,
				badge: bui.pill(ck.lock ? _('PMB 0x0026 · Locked') : 'PMB 0x0026', ck.lock ? 'ok' : '', { dot: false })
			}));
		}

		function recordHistory(st) {
			var ck = (st && st.clock) || {};
			var th = (st && st.thermal) || {};
			var meas = ck.measured_khz != null ? (ck.measured_khz / 1000) : ck.active_mhz;
			if (meas != null && isFinite(meas)) {
				freqHist.push(meas);
				if (freqHist.length > 24) freqHist.shift();
			}
			if (th.die_temp_c != null && isFinite(th.die_temp_c)) {
				tempHist.push(th.die_temp_c);
				if (tempHist.length > 24) tempHist.shift();
			}
		}

		function renderAll() {
			renderHeader();
			renderAlerts();
			renderKpis();
			renderControls();
			renderStress();
			renderHardwareDetails();
		}

		function refresh() {
			if (refreshInFlight) return refreshInFlight;
			refreshInFlight = callStatus().then(function (st) {
				refreshInFlight = null;
				if (st) {
					state = st;
					bui.cacheSet(CACHE_KEY, st);
					syncSelectionFromState(st, false);
					recordHistory(st);
				}
				renderAll();
			}).catch(function () {
				refreshInFlight = null;
			});
			return refreshInFlight;
		}

		syncSelectionFromState(state, true);
		recordHistory(state);
		renderAll();

		poll.add(function () {
			if (typeof document !== 'undefined' && document.hidden)
				return;
			if (!busy && !stressRunning)
				return refresh();
		}, POLL_SECONDS);

		bui.onVisible(function () {
			if (!busy && !stressRunning)
				refresh();
		});

		return bui.page([
			headerSlot,
			alertSlot,
			msgSlot,
			kpiSlot,
			E('div', { 'class': 'bcm-grid bcm-grid-2' }, [ctrlSlot, stressSlot]),
			hwSlot
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
