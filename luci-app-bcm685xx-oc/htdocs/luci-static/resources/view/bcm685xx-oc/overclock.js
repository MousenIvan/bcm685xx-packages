// SPDX-License-Identifier: GPL-2.0-or-later
// Broadcom BCM685xx (BCM68560_B1) Dynamic cpufreq, 1.7 GHz PL2 Turbo Boost & Maestro AVS Console

'use strict';
'require view';
'require dom';
'require poll';
'require rpc';
'require ui';
'require bcm685xx-ui.ui as bui';

var POLL_SECONDS = 3;
var CACHE_KEY = 'bcm685xx_oc_status_v2';

var callStatus = rpc.declare({
	object: 'luci.bcm685xx-oc',
	method: 'status'
});

var callApply = rpc.declare({
	object: 'luci.bcm685xx-oc',
	method: 'apply',
	params: [
		'mode', 'governor', 'min_mhz', 'max_mhz', 'boost',
		'turbo_auto', 'turbo_up_pct', 'turbo_down_pct',
		'turbo_engage_ms', 'turbo_cooldown_ms',
		'vcore_mv', 'persist', 'wdt_guard'
	]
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

var ALL_FREQ_SPECS = [
	{ mhz: 500,  ndiv: 60, mdiv0: 6, ch2: 750,   group: 'eco',   tag: _('Ultra-Cool') },
	{ mhz: 750,  ndiv: 60, mdiv0: 4, ch2: 750,   group: 'eco',   tag: _('Eco') },
	{ mhz: 1000, ndiv: 60, mdiv0: 3, ch2: 750,   group: 'eco',   tag: _('Balanced') },
	{ mhz: 1500, ndiv: 60, mdiv0: 2, ch2: 750,   group: 'stock', tag: _('Stock') },
	{ mhz: 1525, ndiv: 61, mdiv0: 2, ch2: 762.5, group: 'oc',    tag: '+1.7%' },
	{ mhz: 1550, ndiv: 62, mdiv0: 2, ch2: 775,   group: 'oc',    tag: '+3.3%' },
	{ mhz: 1575, ndiv: 63, mdiv0: 2, ch2: 787.5, group: 'oc',    tag: '+5.0%' },
	{ mhz: 1600, ndiv: 64, mdiv0: 2, ch2: 800,   group: 'oc',    tag: '+6.7%' },
	{ mhz: 1625, ndiv: 65, mdiv0: 2, ch2: 812.5, group: 'oc',    tag: '+8.3%' },
	{ mhz: 1650, ndiv: 66, mdiv0: 2, ch2: 825,   group: 'oc',    tag: _('Sweet Spot') },
	{ mhz: 1675, ndiv: 67, mdiv0: 2, ch2: 837.5, group: 'oc',    tag: '+11.7%' },
	{ mhz: 1700, ndiv: 68, mdiv0: 2, ch2: 850,   group: 'oc',    tag: _('Turbo Cap') }
];

var DYNAMIC_MIN_OPTS = [500, 750, 1000];
var DYNAMIC_MAX_PRESETS = [1500, 1550, 1600, 1650, 1675, 1700];

var ECO_MAX_OPTS = [
	{ mhz: 750,  label: '750 MHz' },
	{ mhz: 1000, label: _('1000 MHz · Cool') },
	{ mhz: 1500, label: _('1500 MHz · Stock') }
];

function snapToValidMhz(val, hardCap) {
	var cap = hardCap || 1700;
	var n = parseInt(val, 10);
	if (!isFinite(n)) return 1500;
	if (n > cap) n = cap;
	if (n < 500) n = 500;
	for (var i = ALL_FREQ_SPECS.length - 1; i >= 0; i--) {
		if (ALL_FREQ_SPECS[i].mhz <= n)
			return ALL_FREQ_SPECS[i].mhz;
	}
	return 500;
}

var TURBO_PRESETS = [
	{ id: 'snappy',   label: _('Snappy (0.5s / 5s)'),     up: 65, down: 30, engage: 500,  cooldown: 5000 },
	{ id: 'balanced', label: _('Balanced (0.75s / 8s)'),  up: 75, down: 35, engage: 750,  cooldown: 8000 },
	{ id: 'calm',     label: _('Calm (1.5s / 12s)'),      up: 85, down: 40, engage: 1500, cooldown: 12000 }
];

var VCORE_OPTIONS = [
	{ mv: 0,    label: _('Auto AVS Curve') },
	{ mv: 950,  label: '950 mV' },
	{ mv: 975,  label: '975 mV' },
	{ mv: 1000, label: '1000 mV' },
	{ mv: 1020, label: '1020 mV' },
	{ mv: 1035, label: _('1035 mV (Max)') }
];

function freqDeltaMv(mhz) {
	if (mhz <= 1500) return 0;
	if (mhz <= 1525) return 18;
	if (mhz <= 1550) return 30;
	if (mhz <= 1575) return 42;
	if (mhz <= 1600) return 55;
	if (mhz <= 1625) return 68;
	if (mhz <= 1650) return 80;
	if (mhz <= 1675) return 95;
	return 110;
}

function autoVcoreMv(mhz, bootMv) {
	var base = bootMv || 919;
	return Math.min(base + freqDeltaMv(mhz), 1034);
}

function siliconMeta(sil) {
	var sp = (sil && sil.sp_score != null) ? sil.sp_score : 75;
	var bin = (sil && sil.bin) || (sp >= 85 ? 'FF+' : (sp >= 70 ? 'FF' : (sp >= 52 ? 'TT' : 'SS')));
	if (sp >= 85)
		return { sp: sp, bin: bin, grade: _('Golden Silicon (FF+)'), tone: 'ok' };
	if (sp >= 70)
		return { sp: sp, bin: bin, grade: _('Excellent Silicon (FF)'), tone: 'ok' };
	if (sp >= 52)
		return { sp: sp, bin: bin, grade: _('Standard Silicon (TT)'), tone: 'accent' };
	return { sp: sp, bin: bin, grade: _('Conservative Silicon (SS)'), tone: 'warn' };
}

function findFreqSpec(mhz) {
	for (var i = 0; i < ALL_FREQ_SPECS.length; i++) {
		if (ALL_FREQ_SPECS[i].mhz === mhz)
			return ALL_FREQ_SPECS[i];
	}
	return { mhz: mhz, ndiv: 60, mdiv0: 2, ch2: 750, tag: '' };
}

function tempTone(c) {
	if (c == null || !isFinite(c)) return '';
	if (c >= 90) return 'err';
	if (c >= 82) return 'warn';
	return 'ok';
}

function formatDurationMs(ms) {
	if (!ms || ms < 1000) return (ms || 0) + ' ms';
	var s = Math.floor(ms / 1000);
	if (s < 60) return s + 's';
	var m = Math.floor(s / 60);
	if (m < 60) return m + 'm ' + (s % 60) + 's';
	var h = Math.floor(m / 60);
	return h + 'h ' + (m % 60) + 'm';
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
		var ctrlSlot = E('div', { style: 'display:flex;flex-direction:column;min-width:0;height:100%' });
		var stressSlot = E('div', { style: 'display:flex;flex-direction:column;min-width:0;flex:1' });
		var silSlot = E('div', { style: 'min-width:0' });
		var hwSlot = E('div');

		var state = initialData || bui.cacheGet(CACHE_KEY, 15000) || {};
		var freqHist = [];
		var tempHist = [];
		var busy = false;
		var stressRunning = false;
		var stressResult = null;
		var refreshInFlight = null;

		var selInitialized = false;
		var selMode = 'dynamic';
		var selGov = 'schedutil';
		var selMinMhz = 500;
		var selMaxMhz = 1500;
		var selRawInput = '';
		var selTurboAuto = true;
		var selUpPct = 75;
		var selDownPct = 35;
		var selEngageMs = 750;
		var selCooldownMs = 8000;
		var selVcore = 0;
		var selPersist = false;
		var selWdtGuard = true;

		function syncSelectionFromState(st, force) {
			if (!st || !st.available) return;
			if (!selInitialized || force) {
				var ck = st.clock || {};
				var cf = st.cpufreq || {};
				var tb = st.turbo || {};
				var vc = st.vcore || {};
				var cfg = st.config || {};

				if (cf.available) {
					var liveGov = cf.governor || 'schedutil';
					if (liveGov === 'userspace' || liveGov === 'performance') {
						selMode = 'fixed';
						selGov = 'userspace';
						selMinMhz = 500;
						selMaxMhz = cf.setspeed_mhz || cf.user_max_mhz || ck.active_mhz || 1500;
					} else if (!cf.boost && (cf.user_max_mhz || 1500) <= 1000) {
						selMode = 'eco';
						selGov = 'schedutil';
						selMinMhz = cf.scaling_min_mhz || 500;
						selMaxMhz = cf.user_max_mhz || 1000;
					} else {
						selMode = 'dynamic';
						selGov = (liveGov === 'ondemand' || liveGov === 'conservative') ? liveGov : 'schedutil';
						var liveMin = cf.scaling_min_mhz || 500;
						selMinMhz = (tb.engaged || liveMin > 1000) ? (cfg.min_freq_mhz || 500) : liveMin;
						selMaxMhz = cf.boost ? (cf.user_max_mhz || 1700) : 1500;
					}
				} else {
					selMode = 'fixed';
					selMaxMhz = ck.active_mhz || cfg.cpu_freq_mhz || 1500;
					selMinMhz = 500;
				}

				selTurboAuto = tb.auto !== false;
				selUpPct = tb.up_pct || cfg.turbo_up_pct || 75;
				selDownPct = tb.down_pct || cfg.turbo_down_pct || 35;
				selEngageMs = tb.engage_ms || cfg.turbo_engage_ms || 750;
				selCooldownMs = tb.cooldown_ms || cfg.turbo_cooldown_ms || 8000;
				selVcore = vc.user_mv != null ? vc.user_mv : (cfg.vcore_mv || 0);
				selPersist = !!cfg.persist;
				selWdtGuard = cfg.wdt_guard !== false;
				selRawInput = '';
				selInitialized = true;
			}
		}

		function flashMsg(text, tone) {
			dom.content(msgSlot, text ? bui.notice(text, tone || '') : '');
		}

		function doApply() {
			if (busy || stressRunning) return;
			var effBoost = (selMode !== 'eco') && (selMaxMhz > 1500);
			var effGov = (selMode === 'fixed') ? 'userspace' : ((selMode === 'eco') ? 'schedutil' : selGov);
			var effMin = (selMode === 'fixed') ? 500 : selMinMhz;

			var proceed = function () {
				busy = true;
				flashMsg(_('Applying CPU cpufreq & Maestro AVS profile…'), '');
				renderControls();
				callApply(
					selMode, effGov, effMin, selMaxMhz, effBoost,
					selTurboAuto, selUpPct, selDownPct, selEngageMs, selCooldownMs,
					selVcore, selPersist, selWdtGuard
				).then(function (r) {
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
						if (selMode === 'dynamic') {
							flashMsg(_('Dynamic cpufreq (%s) set to %d–%d MHz (%s).').format(effGov, effMin, selMaxMhz, modeTxt), 'ok');
						} else if (selMode === 'eco') {
							flashMsg(_('Cool Eco scaling set to %d–%d MHz (%s).').format(effMin, selMaxMhz, modeTxt), 'ok');
						} else {
							flashMsg(_('CPU clock locked to %d MHz (%s).').format(selMaxMhz, modeTxt), 'ok');
						}
					}
					renderAll();
				}).catch(function (err) {
					busy = false;
					flashMsg(_('Apply failed') + ': ' + (err && err.message ? err.message : String(err)), 'err');
					renderAll();
				});
			};

			if (selMaxMhz > 1500 && selPersist) {
				confirmAction(
					_('Enable Boot-Time Turbo / Overclock Persistence'),
					_('Persist up to %d MHz across reboots? Run the dual-core stability test first. If a hardware watchdog reset occurs, the anti-bootloop guard will automatically fall back to stock 500–1500 MHz.').format(selMaxMhz),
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
			flashMsg(_('Restoring stock dynamic 500–1500 MHz (schedutil) and auto AVS…'), '');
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
					flashMsg(_('Restored stock dynamic 500–1500 MHz (schedutil, boost off) and auto AVS voltage.'), 'ok');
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
			flashMsg(_('Running 128 MiB dual-core SHA-256 bit-exact stability & Turbo Boost verification…'), '');
			renderStress();
			renderControls();
			callStressTest().then(function (r) {
				stressRunning = false;
				if (!r || r.ok === false) {
					flashMsg(_('Stability test failed to run') + ((r && r.error) ? (': ' + r.error) : ''), 'err');
				} else {
					stressResult = r;
					if (r.pass) {
						flashMsg(_('Dual-core 128 MiB bit-exact test PASSED at %d MHz (%.1f MB/s, peak %.1f °C).').format(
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
			var cf = state.cpufreq || {};
			var tb = state.turbo || {};
			var vc = state.vcore || {};
			var th = state.thermal || {};
			var activeMhz = ck.active_mhz || 1500;
			var vinStr = vc.vin_mv != null ? (vc.vin_mv + ' mV') : (vc.swreg_mv != null ? (vc.swreg_mv.toFixed(0) + ' mV') : '—');
			var dieStr = th.die_temp_c != null ? (th.die_temp_c.toFixed(1) + ' °C') : '—';
			var freqTone = ck.therm_throttled ? 'warn' : (activeMhz > 1500 ? 'accent' : 'ok');
			var sm = siliconMeta(state.silicon);

			dom.content(headerSlot, bui.header(_('CPU Dynamic Turbo & Overclocking'), {
				icon: 'zap',
				subtitle: _('Linux cpufreq (schedutil) glitch-free scaling, 1.7 GHz PL2 Dynamic Turbo Boost, Maestro PMC v3.1 AVS & 5-stage Precision Boost thermal ladder'),
				badges: [
					bui.pill(_('CPU %d MHz').format(activeMhz), freqTone),
					bui.pill(tb.engaged ? _('Turbo Active') : (cf.available ? (cf.governor || 'schedutil') : _('Manual')), tb.engaged ? 'accent' : 'ok'),
					bui.pill(_('SP %d · %s').format(sm.sp, sm.bin), sm.tone),
					bui.pill(_('1.0D %s').format(vinStr), (vc.vin_mv || 0) >= 1015 ? 'warn' : 'accent'),
					bui.pill(_('Die %s').format(dieStr), tempTone(th.die_temp_c))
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
			var tb = state.turbo || {};

			if (state.available === false) {
				notices.push(bui.notice(_('Kernel module bcm6856_sys is not loaded. CPU cpufreq and AVS telemetry are unavailable.'), 'err'));
			}
			if (state.wdt_tripped) {
				notices.push(bui.notice(E('div', { 'class': 'bcm-between', style: 'gap:12px;width:100%' }, [
					E('div', {}, [
						E('strong', {}, [_('Hardware Watchdog Anti-Bootloop Guard Triggered')]),
						E('div', { style: 'margin-top:4px;font-size:12px' }, [
							_('Last reboot was caused by HW_WDT. Persisted Turbo/overclock was automatically skipped and CPU stayed safely at stock 500–1500 MHz.')
						])
					]),
					bui.button(_('Dismiss'), { small: true, onClick: doDismissTrip })
				]), 'warn'));
			}
			if (ck.therm_throttled || (tb.therm_stage || 0) > 0) {
				notices.push(bui.notice(_('Precision Boost thermal ladder active (Stage %d): CPU frequency ceiling automatically limited to %d MHz until SoC cools.').format(
					tb.therm_stage || ck.therm_stage || 1,
					tb.therm_cap_mhz || ck.therm_cap_mhz || 1500
				), 'warn'));
			}

			dom.content(alertSlot, notices.length ? E('div', { 'class': 'bcm-stack', style: 'gap:8px' }, notices) : '');
		}

		function renderKpis() {
			var ck = state.clock || {};
			var cf = state.cpufreq || {};
			var tb = state.turbo || {};
			var vc = state.vcore || {};
			var th = state.thermal || {};

			var measMhz = ck.measured_khz != null ? (ck.measured_khz / 1000) : (ck.active_mhz || 1500);
			var dieC = th.die_temp_c;
			var vinMv = vc.vin_mv != null ? vc.vin_mv : (vc.swreg_mv != null ? Math.round(vc.swreg_mv) : 920);
			var maxMv = vc.max_mv || 1035;
			var vcoMhz = ck.vco_khz != null ? Math.round(ck.vco_khz / 1000) : 3000;
			var ch2Mhz = ck.ch2_khz != null ? (ck.ch2_khz / 1000).toFixed(1).replace(/\.0$/, '') : '750';
			var activeMhz = ck.active_mhz || 1500;
			var dieTone = tempTone(dieC);

			var freqStateTxt = tb.engaged
				? _('Turbo Boost')
				: (activeMhz > 1500 ? _('Overclocked') : (activeMhz < 1500 ? _('Eco Idle') : _('Base Full')));
			var freqStateTone = ck.therm_throttled ? 'warn' : (activeMhz > 1500 ? 'accent' : 'ok');

			var maxUtil = tb.max_util != null ? tb.max_util : 0;
			var turboBadgeTxt = tb.engaged
				? _('Engaged')
				: (cf.boost ? _('Turbo Armed') : _('Boost Off'));
			var turboBadgeTone = tb.engaged ? 'accent' : (cf.boost ? 'ok' : '');

			var thermStage = tb.therm_stage != null ? tb.therm_stage : (ck.therm_stage || 0);
			var thermCap = tb.therm_cap_mhz || ck.therm_cap_mhz || (state.oc_max_mhz || 1700);

			dom.content(kpiSlot, bui.kpiGrid([
				bui.kpiCard({
					label: _('Live CPU Clock'),
					value: measMhz.toFixed(1),
					unit: 'MHz',
					badge: bui.pill(freqStateTxt, freqStateTone),
					sparkline: bui.sparkline(freqHist.length >= 2 ? freqHist : [measMhz, measMhz], {
						height: 34, min: 500, max: 1725,
						color: activeMhz > 1500 ? 'var(--bcm-accent)' : 'var(--bcm-ok)'
					}),
					sub: _('VCO %d MHz · CCI %s MHz · ndiv %s').format(vcoMhz, ch2Mhz, ck.ndiv_int != null ? String(ck.ndiv_int) : '60')
				}),
				bui.kpiCard({
					label: _('CPU Load & Turbo Engine'),
					value: String(maxUtil),
					unit: '%',
					badge: bui.pill(turboBadgeTxt, turboBadgeTone),
					bar: bui.capacityBar(maxUtil, 100, {
						tone: tb.engaged ? 'accent' : (maxUtil >= (tb.up_pct || 75) ? 'warn' : 'ok'),
						label: _('C0 %d%% · C1 %d%%').format(tb.cpu0_util || 0, tb.cpu1_util || 0),
						rightText: _('Trig >=%d%%').format(tb.up_pct || 75)
					}),
					sub: _('%s · %d bursts · %s').format(cf.governor || 'schedutil', tb.entries || 0, formatDurationMs(tb.active_ms || 0))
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
					label: _('SoC Die Temp & PB Ladder'),
					value: dieC != null ? dieC.toFixed(1) : '—',
					unit: '°C',
					badge: bui.pill(thermStage > 0 ? _('Stage %d · <=%dM').format(thermStage, thermCap) : _('Full Headroom'), dieTone || 'ok'),
					sparkline: bui.sparkline(tempHist.length >= 2 ? tempHist : [dieC || 70, dieC || 70], {
						height: 34, min: 45, max: 100,
						color: dieTone === 'err' ? 'var(--bcm-err)' : (dieTone === 'warn' ? 'var(--bcm-warn)' : 'var(--bcm-ok)')
					}),
					sub: _('82°->1650 · 86°->1600 · 90°->1500')
				})
			], 4));
		}

		function renderSiliconCard() {
			var sil = state.silicon || {};
			var vc = state.vcore || {};
			var bootMv = sil.boot_mv || vc.boot_mv || 919;
			var headroom = sil.headroom_mv != null ? sil.headroom_mv : Math.max(0, 1034 - bootMv);
			var recMax = sil.rec_max_mhz || 1700;
			var sm = siliconMeta(sil);

			var scoreBlock = E('div', { 'class': 'bcm-stack', style: 'gap:10px' }, [
				E('div', { 'class': 'bcm-between', style: 'gap:10px;flex-wrap:wrap;align-items:center' }, [
					E('div', { 'class': 'bcm-row', style: 'gap:10px;align-items:center' }, [
						E('div', { style: 'display:flex;align-items:baseline;gap:4px' }, [
							E('span', { style: 'font-size:12px;font-weight:700;color:var(--bcm-text-3);letter-spacing:0.04em' }, ['SP']),
							E('span', { 'class': 'bcm-mono', style: 'font-size:28px;font-weight:700;line-height:1;color:var(--bcm-text)' }, [String(sm.sp)]),
							E('span', { 'class': 'bcm-mono', style: 'font-size:12px;color:var(--bcm-text-3)' }, ['/ 100'])
						]),
						bui.pill(sm.grade, sm.tone)
					]),
					E('div', { 'class': 'bcm-mono', style: 'font-size:12px;color:var(--bcm-text-2)' }, [
						_('Boot AVS %d mV · Headroom +%d mV').format(bootMv, headroom)
					])
				]),
				bui.capacityBar(Math.max(0, sm.sp - 20), 80, {
					tone: sm.tone,
					label: _('SS (20) · TT (55) · FF (75) · FF+ (90+)'),
					rightText: 'SP ' + sm.sp
				}),
				E('div', { style: 'font-size:12px;color:var(--bcm-text-3);line-height:1.5' }, [
					_('Measured live from 16 on-die ARS ring oscillators (Maestro PMC v3.1). Adaptive V/F adds +dV relative to this chip\'s own AVS baseline (capped at 1034 mV).')
				])
			]);

			dom.content(silSlot, bui.card(_('Silicon Quality Prediction (SP Score)'), [scoreBlock], {
				icon: 'cpu',
				badge: bui.pill(_('Adaptive V/F · Rec <= %d MHz').format(recMax), sm.tone, { dot: false })
			}));
		}

		function renderControls() {
			var ck = state.clock || {};
			var cf = state.cpufreq || {};
			var vc = state.vcore || {};
			var activeMhz = ck.active_mhz || 1500;
			var spec = findFreqSpec(selMaxMhz);
			var bootMv = (state.silicon && state.silicon.boot_mv) || vc.boot_mv || 919;
			var deltaMv = freqDeltaMv(selMaxMhz);
			var rawTargetMv = bootMv + deltaMv;
			var effVcore = selVcore ? selVcore : autoVcoreMv(selMaxMhz, bootMv);
			var vcoreClamped = (!selVcore && rawTargetMv > 1034);
			var recMax = (state.silicon && state.silicon.rec_max_mhz) || 1700;

			var modeRow = E('div', { 'class': 'bcm-stack', style: 'gap:6px' }, [
				E('div', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [_('Operating Mode')]),
				E('div', { 'class': 'bcm-row', style: 'flex-wrap:wrap;gap:6px' }, [
					bui.button(_('Dynamic Turbo (Recommended)'), {
						kind: selMode === 'dynamic' ? 'primary' : 'secondary',
						small: true,
						disabled: busy || stressRunning || !cf.available,
						onClick: function () {
							selMode = 'dynamic';
							if (selMaxMhz < 1500) selMaxMhz = 1700;
							if (selMinMhz > 1000) selMinMhz = 500;
							renderControls();
						}
					}),
					bui.button(_('Fixed Manual Clock'), {
						kind: selMode === 'fixed' ? 'primary' : 'secondary',
						small: true,
						disabled: busy || stressRunning || state.available === false,
						onClick: function () {
							selMode = 'fixed';
							renderControls();
						}
					}),
					bui.button(_('Quiet Eco'), {
						kind: selMode === 'eco' ? 'primary' : 'secondary',
						small: true,
						disabled: busy || stressRunning || !cf.available,
						onClick: function () {
							selMode = 'eco';
							selMinMhz = 500;
							if (selMaxMhz > 1500) selMaxMhz = 1000;
							renderControls();
						}
					})
				])
			]);

			var modeBody = [];

			if (selMode === 'dynamic') {
				var govs = ['schedutil', 'ondemand', 'conservative'];
				modeBody.push(E('div', { 'class': 'bcm-stack', style: 'gap:6px' }, [
					E('div', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [_('Linux cpufreq Governor (Base 500–1500 MHz Instant Ch0 Scaling)')]),
					E('div', { 'class': 'bcm-row', style: 'flex-wrap:wrap;gap:6px' }, govs.map(function (g) {
						return bui.button(g === 'schedutil' ? _('schedutil (Recommended)') : g, {
							kind: selGov === g ? 'primary' : 'secondary',
							small: true,
							disabled: busy || stressRunning,
							onClick: function () { selGov = g; renderControls(); }
						});
					}))
				]));

				modeBody.push(E('div', { 'class': 'bcm-stack', style: 'gap:6px' }, [
					E('div', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [_('Idle Floor Frequency (Cool Standby at Stock AVS ~0.92V)')]),
					E('div', { 'class': 'bcm-row', style: 'flex-wrap:wrap;gap:6px' }, DYNAMIC_MIN_OPTS.map(function (m) {
						return bui.button(m + ' MHz', {
							kind: selMinMhz === m ? 'primary' : 'secondary',
							small: true,
							disabled: busy || stressRunning,
							onClick: function () { selMinMhz = m; renderControls(); }
						});
					}))
				]));

				var ocCap = state.oc_max_mhz || 1700;
				var customMaxInput = E('input', {
					type: 'number',
					min: '500',
					max: String(ocCap),
					step: '25',
					value: selRawInput || String(selMaxMhz),
					disabled: (busy || stressRunning || state.available === false) ? '' : null,
					style: 'width:92px;padding:4px 8px;border-radius:6px;border:1px solid var(--bcm-line);background:var(--bcm-surface-2);color:var(--bcm-text);font-family:var(--bcm-font-mono);font-size:12px',
					change: function (ev) {
						var raw = parseInt(ev.target.value, 10);
						var snapped = snapToValidMhz(raw, ocCap);
						selRawInput = (isFinite(raw) && raw !== snapped) ? String(raw) : '';
						selMaxMhz = snapped;
						if (selMinMhz > selMaxMhz) selMinMhz = Math.min(1000, selMaxMhz);
						renderControls();
					},
					keydown: function (ev) {
						if (ev.key === 'Enter') {
							ev.preventDefault();
							ev.target.blur();
						}
					}
				});

				var snapHint = (selRawInput && parseInt(selRawInput, 10) !== selMaxMhz)
					? _('Snapped to hardware PLL step: %d MHz (ndiv=%d)').format(selMaxMhz, spec.ndiv)
					: _('Any <= %d MHz · 25 MHz PLL steps (ndiv=%d)').format(ocCap, spec.ndiv);

				modeBody.push(E('div', { 'class': 'bcm-stack', style: 'gap:6px' }, [
					E('div', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [_('Dynamic Turbo Boost Ceiling (Up to 1700 MHz Hard Cap)')]),
					E('div', { 'class': 'bcm-row', style: 'flex-wrap:wrap;gap:6px' }, DYNAMIC_MAX_PRESETS.map(function (m) {
						var lbl = m + ' MHz';
						if (m === 1500) lbl += ' · ' + _('Stock');
						else if (m === recMax) lbl += ' · ' + _('Recommended');
						else if (m === ocCap) lbl += ' · ' + _('Hard Cap');
						return bui.button(lbl, {
							kind: selMaxMhz === m ? 'primary' : 'secondary',
							small: true,
							disabled: busy || stressRunning,
							onClick: function () {
								selRawInput = '';
								selMaxMhz = m;
								renderControls();
							}
						});
					})),
					E('div', { 'class': 'bcm-row', style: 'gap:8px;align-items:center;flex-wrap:wrap;padding-top:2px' }, [
						E('span', { style: 'font-size:12px;color:var(--bcm-text-3)' }, [_('Custom Ceiling:')]),
						customMaxInput,
						E('span', { 'class': 'bcm-mono', style: 'font-size:12px;color:var(--bcm-text-2)' }, ['MHz']),
						E('span', { 'class': 'bcm-mono', style: 'font-size:11px;color:var(--bcm-text-3)' }, [snapHint])
					])
				]));

				if (selMaxMhz > 1500) {
					modeBody.push(E('div', { 'class': 'bcm-stack', style: 'gap:6px' }, [
						E('div', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [_('PL2 Turbo Hysteresis Profile (Engage Delay / Cooldown Hold)')]),
						E('div', { 'class': 'bcm-row', style: 'flex-wrap:wrap;gap:6px' }, TURBO_PRESETS.map(function (p) {
							var isSel = (selEngageMs === p.engage && selCooldownMs === p.cooldown);
							return bui.button(p.label, {
								kind: isSel ? 'primary' : 'secondary',
								small: true,
								disabled: busy || stressRunning,
								onClick: function () {
									selTurboAuto = true;
									selUpPct = p.up;
									selDownPct = p.down;
									selEngageMs = p.engage;
									selCooldownMs = p.cooldown;
									renderControls();
								}
							});
						}))
					]));
				}
			} else if (selMode === 'eco') {
				modeBody.push(E('div', { 'class': 'bcm-stack', style: 'gap:6px' }, [
					E('div', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [_('Quiet Eco Ceiling (Runner 1400 MHz Hardware Offload Unaffected)')]),
					E('div', { 'class': 'bcm-row', style: 'flex-wrap:wrap;gap:6px' }, ECO_MAX_OPTS.map(function (o) {
						return bui.button(o.label, {
							kind: selMaxMhz === o.mhz ? 'primary' : 'secondary',
							small: true,
							disabled: busy || stressRunning,
							onClick: function () { selMaxMhz = o.mhz; renderControls(); }
						});
					}))
				]));
			} else {
				var groups = [
					{ id: 'eco',   title: _('Power Saving (Post-Divider Ch0)') },
					{ id: 'stock', title: _('Factory Default') },
					{ id: 'oc',    title: _('Fixed Overclock (BIU_PLL VCO · Hard Cap 1700 MHz)') }
				];
				groups.forEach(function (g) {
					var items = ALL_FREQ_SPECS.filter(function (x) { return x.group === g.id; });
					modeBody.push(E('div', { 'class': 'bcm-stack', style: 'gap:6px' }, [
						E('div', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [g.title]),
						E('div', { 'class': 'bcm-row', style: 'flex-wrap:wrap;gap:6px' }, items.map(function (item) {
							var isLive = (activeMhz === item.mhz);
							var lbl = item.mhz + ' MHz' + (item.tag ? (' · ' + item.tag) : '') + (isLive ? (' [' + _('Active') + ']') : '');
							return bui.button(lbl, {
								kind: selMaxMhz === item.mhz ? 'primary' : 'secondary',
								small: true,
								disabled: busy || stressRunning || state.available === false,
								onClick: function () { selMaxMhz = item.mhz; renderControls(); }
							});
						}))
					]));
				});
			}

			var vcoreSection = E('div', { 'class': 'bcm-stack', style: 'gap:6px;padding-top:4px;border-top:1px solid var(--bcm-border)' }, [
				E('div', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [
					_('1.0D Core Voltage Policy (Maestro Closed-Loop AVS · Hard Cap 1035 mV)')
				]),
				E('div', { 'class': 'bcm-row', style: 'flex-wrap:wrap;gap:6px' }, VCORE_OPTIONS.map(function (opt) {
					return bui.button(opt.label, {
						kind: selVcore === opt.mv ? 'primary' : 'secondary',
						small: true,
						disabled: busy || stressRunning || state.available === false,
						onClick: function () { selVcore = opt.mv; renderControls(); }
					});
				}))
			]);

			var vcoreNote = selVcore
				? _('Manual %d mV').format(selVcore)
				: (deltaMv > 0
					? (vcoreClamped
						? _('Adaptive %d+%d -> Capped 1034 mV (Rec <= %d MHz)').format(bootMv, deltaMv, recMax)
						: _('Adaptive %d+%d = %d mV').format(bootMv, deltaMv, effVcore))
					: _('Stock AVS %d mV').format(bootMv));

			var previewDesc = (selMode === 'dynamic' && selMaxMhz > 1500)
				? _('Idle %d–1500 MHz @ %d mV (<50 us mdiv0) -> Load >=%d%% (%dms) Boosts %d MHz (%s) -> Cooldown %ds').format(
					selMinMhz, bootMv, selUpPct, selEngageMs, selMaxMhz, vcoreNote, Math.round(selCooldownMs / 1000)
				)
				: (selMode === 'fixed'
					? _('Fixed %d MHz · VCO %d MHz (ndiv=%d, mdiv0=%d) · CCI %s MHz · 1.0D %s').format(
						selMaxMhz, spec.ndiv * 50, spec.ndiv, spec.mdiv0, String(spec.ch2), vcoreNote
					)
					: _('Dynamic %d–%d MHz (%s) · Stock AVS %d mV · Zero VCO/Voltage Switching').format(
						selMinMhz, selMaxMhz, selMode === 'eco' ? 'schedutil' : selGov, bootMv
					));

			var previewBox = E('div', {
				style: 'padding:10px 12px;border-radius:8px;border:1px solid var(--bcm-border);background:var(--bcm-surface-2);font-size:12px;color:var(--bcm-text-2);line-height:1.6'
			}, [
				E('div', { style: 'font-weight:600;color:var(--bcm-text);margin-bottom:4px' }, [_('Active Target Behavior Preview')]),
				E('div', { 'class': 'bcm-mono' }, [previewDesc])
			]);

			var switches = E('div', { 'class': 'bcm-stack', style: 'gap:10px;padding-top:4px' }, [
				E('div', { 'class': 'bcm-between', style: 'gap:12px' }, [
					E('div', {}, [
						E('div', { style: 'font-size:13px;font-weight:500;color:var(--bcm-text)' }, [_('Apply automatically on boot')]),
						E('div', { style: 'font-size:12px;color:var(--bcm-text-3)' }, [_('Leave off while testing; a reboot always falls back safely to stock 500–1500 MHz.')])
					]),
					bui.toggleSwitch(selPersist, function (val) {
						selPersist = val;
						renderControls();
					}, { disabled: busy || stressRunning || state.available === false })
				]),
				E('div', { 'class': 'bcm-between', style: 'gap:12px' }, [
					E('div', {}, [
						E('div', { style: 'font-size:13px;font-weight:500;color:var(--bcm-text)' }, [_('Hardware watchdog anti-bootloop guard')]),
						E('div', { style: 'font-size:12px;color:var(--bcm-text-3)' }, [_('Automatically skips boot Turbo/OC if last reset cause was HW_WDT.')])
					]),
					bui.toggleSwitch(selWdtGuard, function (val) {
						selWdtGuard = val;
						renderControls();
					}, { disabled: busy || stressRunning || state.available === false })
				])
			]);

			var applyLabel = selPersist
				? _('Apply & Persist (%d MHz Cap)').format(selMaxMhz)
				: _('Apply Live (%d MHz Cap · Session)').format(selMaxMhz);

			var actionRow = E('div', { 'class': 'bcm-row', style: 'flex-wrap:wrap;gap:8px;padding-top:6px' }, [
				bui.button(busy ? _('Applying…') : applyLabel, {
					kind: 'primary',
					icon: 'zap',
					disabled: busy || stressRunning || state.available === false,
					onClick: doApply
				}),
				bui.button(_('Restore Stock Dynamic (500–1500 MHz)'), {
					kind: 'secondary',
					icon: 'refresh',
					disabled: busy || stressRunning || state.available === false,
					onClick: doResetDefault
				})
			]);

			var ctrlFooter = E('div', { 'class': 'bcm-stack', style: 'gap:10px;margin-top:auto' }, [
				switches,
				actionRow
			]);

			var ctrlCard = bui.card(_('Dynamic Turbo & Frequency Policy'), [
				E('div', { 'class': 'bcm-stack', style: 'gap:12px;flex:1' }, [modeRow].concat(modeBody).concat([
					vcoreSection,
					previewBox,
					ctrlFooter
				]))
			], {
				icon: 'sliders',
				badge: bui.pill(cf.available ? ('%s · %d MHz'.format(cf.governor || 'schedutil', activeMhz)) : ('%d MHz'.format(activeMhz)), activeMhz > 1500 ? 'accent' : 'ok'),
				subtitle: _('Instant <50 us mdiv0 scaling in base band · Hysteresis-gated PL2 VCO Turbo up to 1700 MHz')
			});
			ctrlCard.style.flex = '1';
			dom.content(ctrlSlot, ctrlCard);
		}

		function renderStress() {
			var cf = state.cpufreq || {};
			var tis = Array.isArray(cf.time_in_state) ? cf.time_in_state : [];
			var nonZeroTis = tis.filter(function (x) { return x.ticks > 0; });

			var bodyKids = [
				E('div', { style: 'font-size:12px;color:var(--bcm-text-2);line-height:1.6' }, [
					_('Runs two parallel 64 MiB SHA-256 workers (128 MiB total, ~1.5–2s) across both Brahma-B53 cores. Long enough to auto-trigger PL2 Dynamic Turbo Boost while verifying bit-exact CPU/L2/CCI-400 integrity.')
				]),
				E('div', { 'class': 'bcm-row', style: 'gap:8px' }, [
					bui.button(stressRunning ? _('Running Stress Test…') : _('Run Dual-Core 128 MiB Stress Test'), {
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
					[_('Peak Clock Under Test'), r.measured_mhz != null ? (_('%.2f MHz (Target %d MHz)').format(r.measured_mhz, r.active_mhz || 1500)) : '—', 'bcm-mono'],
					[_('Dual-Core SHA-256 Throughput'), _('%.1f MB/s (%d MiB in %d ms)').format(r.throughput_mbs || 0, r.total_mib || 128, r.duration_ms || 0), 'bcm-mono'],
					[_('Die Temperature (Start -> Peak)'), tempDelta, 'bcm-mono'],
					[_('Core Voltage (PVT VIN)'), r.vcore_vin_mv != null ? (r.vcore_vin_mv + ' mV') : '—', 'bcm-mono']
				]));
			} else {
				bodyKids.push(E('div', {
					style: 'padding:10px;border-radius:8px;border:1px dashed var(--bcm-border);font-size:12px;color:var(--bcm-text-3);text-align:center'
				}, [_('No stability test run yet in this session.')]));
			}

			/* Frequency Residency Breakdown from Linux cpufreq_stats */
			if (nonZeroTis.length > 0) {
				var bars = nonZeroTis.map(function (row) {
					var tone = row.mhz > 1500 ? 'accent' : (row.mhz < 1500 ? 'ok' : '');
					return bui.capacityBar(row.pct, 100, {
						tone: tone,
						label: row.mhz + ' MHz',
						rightText: row.pct.toFixed(1) + '% (' + formatDurationMs(row.ms) + ')'
					});
				});
				bodyKids.push(E('div', { style: 'padding-top:8px;border-top:1px solid var(--bcm-border)' }, [
					E('div', { 'class': 'bcm-between', style: 'margin-bottom:6px' }, [
						E('span', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [_('Frequency Residency (cpufreq_stats)')]),
						E('span', { 'class': 'bcm-mono', style: 'font-size:11px;color:var(--bcm-text-3)' }, [_('%d transitions').format(cf.total_trans || 0)])
					]),
					E('div', { 'class': 'bcm-stack', style: 'gap:6px' }, bars)
				]));
			}

			bodyKids.push(E('div', { style: 'padding-top:8px;border-top:1px solid var(--bcm-border)' }, [
				E('div', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2);margin-bottom:6px' }, [_('5-Stage Precision Boost Thermal Ladder & Guards')]),
				bui.kvList([
					[_('Dynamic Turbo Hard Ceiling'), _('1700 MHz (ndiv <= 68, VCO <= 3400 MHz)'), 'bcm-mono'],
					[_('1.0D Vcore Hard Ceiling'), _('1035 mV (Broadcom pmc_avs.c spec)'), 'bcm-mono'],
					[_('Precision Boost Step-Down'), _('82°C -> 1650 MHz · 86°C -> 1600 MHz · 90°C -> 1500 MHz')],
					[_('High-Temp Protection'), _('96°C -> 750 MHz · 102°C -> 500 MHz (hysteresis release)')],
					[_('Isolated Clock Domains'), _('Runner 1400 MHz (RDPPLL), DDR3 & 50 MHz timer unaffected')]
				])
			]));

			var stressCard = bui.card(_('Stability Test & Residency Telemetry'), [
				E('div', { 'class': 'bcm-stack', style: 'gap:12px;flex:1' }, bodyKids)
			], {
				icon: 'shield',
				badge: stressResult
					? bui.pill(stressResult.pass ? _('Last Test: PASS') : _('Last Test: FAIL'), stressResult.pass ? 'ok' : 'err')
					: bui.pill(_('128 MiB Bit-Exact'), '', { dot: false }),
				subtitle: _('Validate stability and observe real cpufreq residency distribution')
			});
			stressCard.style.flex = '1';
			dom.content(stressSlot, stressCard);
		}

		function renderHardwareDetails() {
			var ck = state.clock || {};
			var vc = state.vcore || {};
			var th = state.thermal || {};
			var rst = state.reset || {};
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
				), 'bcm-mono'],
				[_('Last Boot Reset Cause'), rst.cause || '—', 'bcm-mono']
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
			renderSiliconCard();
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
			E('div', { 'class': 'bcm-grid bcm-grid-2' }, [
				ctrlSlot,
				E('div', { 'class': 'bcm-stack', style: 'gap:var(--bcm-sp-4);height:100%' }, [stressSlot, silSlot])
			]),
			hwSlot
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
