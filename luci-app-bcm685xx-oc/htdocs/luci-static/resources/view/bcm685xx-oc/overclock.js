// SPDX-License-Identifier: GPL-2.0-or-later
// Broadcom BCM685xx (BCM68560_B1) Dynamic cpufreq, 1.7 GHz PL2 Turbo Boost, V/F & Efficiency Console

'use strict';
'require view';
'require dom';
'require poll';
'require rpc';
'require ui';
'require bcm685xx-ui.ui as bui';

var POLL_SECONDS = 3;
var CACHE_KEY = 'bcm685xx_oc_status_v3';
var SVG_NS = 'http://www.w3.org/2000/svg';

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
	{ mhz: 500,  ndiv: 60, mdiv0: 6, ch2: 750,   delta: 0,   tier: 'eco',   tag: _('Ultra-Cool') },
	{ mhz: 750,  ndiv: 60, mdiv0: 4, ch2: 750,   delta: 0,   tier: 'eco',   tag: _('Eco') },
	{ mhz: 1000, ndiv: 60, mdiv0: 3, ch2: 750,   delta: 0,   tier: 'eco',   tag: _('Balanced') },
	{ mhz: 1500, ndiv: 60, mdiv0: 2, ch2: 750,   delta: 0,   tier: 'stock', tag: _('Stock') },
	{ mhz: 1525, ndiv: 61, mdiv0: 2, ch2: 762.5, delta: 18,  tier: 'turbo', tag: '+1.7%' },
	{ mhz: 1550, ndiv: 62, mdiv0: 2, ch2: 775,   delta: 30,  tier: 'turbo', tag: '+3.3%' },
	{ mhz: 1575, ndiv: 63, mdiv0: 2, ch2: 787.5, delta: 42,  tier: 'turbo', tag: '+5.0%' },
	{ mhz: 1600, ndiv: 64, mdiv0: 2, ch2: 800,   delta: 55,  tier: 'turbo', tag: '+6.7%' },
	{ mhz: 1625, ndiv: 65, mdiv0: 2, ch2: 812.5, delta: 68,  tier: 'turbo', tag: '+8.3%' },
	{ mhz: 1650, ndiv: 66, mdiv0: 2, ch2: 825,   delta: 80,  tier: 'turbo', tag: _('Sweet Spot') },
	{ mhz: 1675, ndiv: 67, mdiv0: 2, ch2: 837.5, delta: 95,  tier: 'turbo', tag: '+11.7%' },
	{ mhz: 1700, ndiv: 68, mdiv0: 2, ch2: 850,   delta: 110, tier: 'turbo', tag: _('Hard Cap') }
];

var DYNAMIC_MAX_PRESETS = [1500, 1550, 1600, 1650, 1675, 1700];
var ECO_MAX_PRESETS = [750, 1000, 1500];

var TURBO_PRESETS = [
	{ id: 'snappy',   label: _('Snappy (0.5s / 5s · >=65%)'),    up: 65, down: 30, engage: 500,  cooldown: 5000 },
	{ id: 'balanced', label: _('Balanced (0.75s / 8s · >=75%)'), up: 75, down: 35, engage: 750,  cooldown: 8000 },
	{ id: 'calm',     label: _('Calm (1.5s / 12s · >=85%)'),     up: 85, down: 40, engage: 1500, cooldown: 12000 }
];

var VCORE_OPTIONS = [
	{ mv: 0,    label: _('Adaptive Relative V/F (Recommended)') },
	{ mv: 950,  label: '950 mV' },
	{ mv: 975,  label: '975 mV' },
	{ mv: 1000, label: '1000 mV' },
	{ mv: 1020, label: '1020 mV' },
	{ mv: 1035, label: _('1035 mV (Spec Ceiling)') }
];

var SELECT_STYLE = 'width:100%;height:32px;padding:0 10px;border-radius:7px;border:1px solid var(--bcm-line);background:var(--bcm-surface-2);color:var(--bcm-text);font-size:12px;outline:none;cursor:pointer';
var NUM_INPUT_STYLE = 'width:86px;height:30px;padding:0 8px;border-radius:7px;border:1px solid var(--bcm-line);background:var(--bcm-surface-2);color:var(--bcm-text);font-family:var(--bcm-font-mono);font-size:12px;outline:none';

function svgEl(tag, attrs, kids) {
	var el = document.createElementNS(SVG_NS, tag);
	if (attrs) {
		Object.keys(attrs).forEach(function (k) {
			if (attrs[k] != null)
				el.setAttribute(k, String(attrs[k]));
		});
	}
	if (kids) {
		for (var i = 0; i < kids.length; i++) {
			var c = kids[i];
			if (c == null) continue;
			el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
		}
	}
	return el;
}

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

function freqDeltaMv(mhz) {
	for (var i = 0; i < ALL_FREQ_SPECS.length; i++) {
		if (ALL_FREQ_SPECS[i].mhz === mhz)
			return ALL_FREQ_SPECS[i].delta;
	}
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
	return Math.min((bootMv || 919) + freqDeltaMv(mhz), 1034);
}

function buildLocalVfTable(bootMv, manualMv, recMax) {
	var base = bootMv || 919;
	var cap = 1034;
	return ALL_FREQ_SPECS.map(function (s) {
		var rawMv = manualMv ? manualMv : (base + s.delta);
		var vMv = Math.min(rawMv, cap);
		var clamped = (!manualMv && rawMv > cap);
		var vr = vMv / base;
		var fr = s.mhz / 1500.0;
		var relPower = vr * vr * (0.55 + 0.45 * fr);
		var cpuEff = 100.0 / (vr * vr);
		var socEff = (fr / relPower) * 100.0;
		return {
			mhz: s.mhz,
			ndiv: s.ndiv,
			mdiv0: s.mdiv0,
			vco_mhz: s.ndiv * 50,
			ch2_mhz: s.ch2,
			tier: s.tier,
			delta_mv: vMv - base,
			req_delta_mv: s.delta,
			vcore_mv: vMv,
			clamped: clamped,
			recommended: s.mhz === recMax,
			rel_power: Math.round(relPower * 100) / 100,
			cpu_eff_pct: Math.round(cpuEff * 10) / 10,
			soc_eff_pct: Math.round(socEff * 10) / 10
		};
	});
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
	return { mhz: mhz, ndiv: 60, mdiv0: 2, ch2: 750, delta: 0, tier: 'stock', tag: '' };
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

function buildVfEfficiencySvg(rows, opts, W, H) {
	W = Math.max(320, Math.round(W || 560));
	H = Math.max(230, Math.round(H || 280));
	var padL = 46, padR = 46, padT = 24, padB = 32;
	var plotW = W - padL - padR;
	var plotH = H - padT - padB;
	var n = rows.length;
	if (!n) return svgEl('svg', { viewBox: '0 0 10 10' });

	var bootMv = opts.bootMv || 919;
	var activeMhz = opts.activeMhz || 1500;
	var targetMhz = opts.targetMhz || 1500;
	var recMax = opts.recMax || 1675;

	var vMin = Math.max(840, Math.floor((Math.min(bootMv, 880) - 20) / 20) * 20);
	var vMax = 1050;
	var pMin = 60, pMax = 140;

	function xAt(i) {
		return padL + (n > 1 ? (i / (n - 1)) * plotW : plotW / 2);
	}
	function yVolt(mv) {
		var t = (mv - vMin) / (vMax - vMin);
		return padT + plotH - Math.max(0, Math.min(1, t)) * plotH;
	}
	function yPct(pct) {
		var t = (pct - pMin) / (pMax - pMin);
		return padT + plotH - Math.max(0, Math.min(1, t)) * plotH;
	}

	var kids = [];

	/* Defs: subtle gradient for Voltage area */
	kids.push(svgEl('defs', {}, [
		svgEl('linearGradient', { id: 'bcmVfGrad', x1: '0', y1: '0', x2: '0', y2: '1' }, [
			svgEl('stop', { offset: '0%', 'stop-color': 'var(--bcm-accent)', 'stop-opacity': '0.22' }),
			svgEl('stop', { offset: '100%', 'stop-color': 'var(--bcm-accent)', 'stop-opacity': '0.01' })
		])
	]));

	/* Shaded Turbo zone (> 1500 MHz, indices 3..11) */
	var xStock = xAt(3);
	var xTurboStart = (xAt(3) + xAt(4)) / 2;
	kids.push(svgEl('rect', {
		x: xTurboStart.toFixed(1),
		y: padT,
		width: (padL + plotW - xTurboStart).toFixed(1),
		height: plotH,
		fill: 'var(--bcm-accent)',
		'fill-opacity': '0.06',
		rx: '4'
	}));
	kids.push(svgEl('line', {
		x1: xTurboStart.toFixed(1), y1: padT,
		x2: xTurboStart.toFixed(1), y2: padT + plotH,
		stroke: 'var(--bcm-line)', 'stroke-dasharray': '3 3', 'stroke-width': '1'
	}));
	kids.push(svgEl('text', {
		x: (xStock - 8).toFixed(1), y: padT + 14,
		'text-anchor': 'end', fill: 'var(--bcm-text-3)', 'font-size': '10.5'
	}, [_('Base mdiv0 (0-dip)')]));
	kids.push(svgEl('text', {
		x: (xTurboStart + 8).toFixed(1), y: padT + 30,
		'text-anchor': 'start', fill: 'var(--bcm-accent)', 'font-size': '10.5', 'font-weight': '600'
	}, [_('PL2 VCO Turbo')]));

	/* Horizontal gridlines + left (mV) and right (%) axis labels */
	var vTicks = [880, 920, 960, 1000, 1040].filter(function (v) { return v >= vMin && v <= vMax; });
	vTicks.forEach(function (v) {
		var y = yVolt(v);
		kids.push(svgEl('line', {
			x1: padL, y1: y.toFixed(1), x2: padL + plotW, y2: y.toFixed(1),
			stroke: 'var(--bcm-line)', 'stroke-opacity': '0.55', 'stroke-width': '1'
		}));
		kids.push(svgEl('text', {
			x: padL - 7, y: (y + 3.5).toFixed(1),
			'text-anchor': 'end', fill: 'var(--bcm-text-3)', 'font-size': '10.5', 'font-family': 'var(--bcm-font-mono)'
		}, [String(v)]));
	});

	[60, 80, 100, 120, 140].forEach(function (p) {
		var y = yPct(p);
		kids.push(svgEl('text', {
			x: padL + plotW + 7, y: (y + 3.5).toFixed(1),
			'text-anchor': 'start', fill: 'var(--bcm-text-3)', 'font-size': '10.5', 'font-family': 'var(--bcm-font-mono)'
		}, [p + '%']));
	});

	/* 1034 mV AVS ceiling dashed reference */
	var yCap = yVolt(1034);
	kids.push(svgEl('line', {
		x1: padL, y1: yCap.toFixed(1), x2: padL + plotW, y2: yCap.toFixed(1),
		stroke: 'var(--bcm-err)', 'stroke-opacity': '0.75', 'stroke-dasharray': '4 3', 'stroke-width': '1.2'
	}));
	kids.push(svgEl('text', {
		x: padL + plotW - 4, y: (yCap - 5).toFixed(1),
		'text-anchor': 'end', fill: 'var(--bcm-err)', 'font-size': '10', 'font-family': 'var(--bcm-font-mono)'
	}, ['AVS 1034mV']));

	/* Axis unit header (left mV; right ticks already carry '%') */
	kids.push(svgEl('text', {
		x: padL - 7, y: padT - 8,
		'text-anchor': 'end', fill: 'var(--bcm-accent)', 'font-size': '10', 'font-weight': '600'
	}, ['mV']));

	/* Target frequency vertical guide */
	var tgtIdx = -1;
	for (var ti = 0; ti < n; ti++) {
		if (rows[ti].mhz === targetMhz) tgtIdx = ti;
	}
	if (tgtIdx >= 0) {
		var xt = xAt(tgtIdx);
		kids.push(svgEl('line', {
			x1: xt.toFixed(1), y1: padT, x2: xt.toFixed(1), y2: padT + plotH,
			stroke: 'var(--bcm-accent)', 'stroke-opacity': '0.45', 'stroke-width': '1.5'
		}));
	}

	/* Build polylines: Voltage (area + line), CPU Efficiency (green), Relative Power (amber dashed) */
	var vPts = [], effPts = [], pwrPts = [];
	for (var i = 0; i < n; i++) {
		var x = xAt(i);
		vPts.push(x.toFixed(1) + ',' + yVolt(rows[i].vcore_mv).toFixed(1));
		effPts.push(x.toFixed(1) + ',' + yPct(rows[i].cpu_eff_pct).toFixed(1));
		pwrPts.push(x.toFixed(1) + ',' + yPct(rows[i].rel_power * 100).toFixed(1));
	}

	var areaPath = 'M ' + xAt(0).toFixed(1) + ',' + (padT + plotH) +
		' L ' + vPts.join(' L ') +
		' L ' + xAt(n - 1).toFixed(1) + ',' + (padT + plotH) + ' Z';
	kids.push(svgEl('path', { d: areaPath, fill: 'url(#bcmVfGrad)' }));

	kids.push(svgEl('polyline', {
		points: pwrPts.join(' '), fill: 'none',
		stroke: 'var(--bcm-warn)', 'stroke-width': '1.9', 'stroke-dasharray': '4 3',
		'stroke-linejoin': 'round', 'stroke-linecap': 'round'
	}));
	kids.push(svgEl('polyline', {
		points: effPts.join(' '), fill: 'none',
		stroke: 'var(--bcm-ok)', 'stroke-width': '2.3',
		'stroke-linejoin': 'round', 'stroke-linecap': 'round'
	}));
	kids.push(svgEl('polyline', {
		points: vPts.join(' '), fill: 'none',
		stroke: 'var(--bcm-accent)', 'stroke-width': '2.5',
		'stroke-linejoin': 'round', 'stroke-linecap': 'round'
	}));

	/* Data points & X-axis frequency labels (adaptive density for wide vs narrow screens) */
	var showAll = (W >= 620);
	var showLabel = { 500: true, 1000: true, 1500: true, 1550: true, 1600: true, 1650: true, 1675: true, 1700: true };
	for (var j = 0; j < n; j++) {
		var r = rows[j];
		var cx = xAt(j);
		var cyV = yVolt(r.vcore_mv);
		var cyE = yPct(r.cpu_eff_pct);
		var isAct = (r.mhz === activeMhz);
		var isRec = (r.mhz === recMax);

		if (isAct) {
			kids.push(svgEl('circle', {
				cx: cx.toFixed(1), cy: cyV.toFixed(1), r: '7.5',
				fill: 'var(--bcm-accent)', 'fill-opacity': '0.24'
			}));
		}
		if (isRec) {
			kids.push(svgEl('circle', {
				cx: cx.toFixed(1), cy: cyE.toFixed(1), r: '6',
				fill: 'none', stroke: 'var(--bcm-ok)', 'stroke-width': '1.6'
			}));
		}

		kids.push(svgEl('circle', {
			cx: cx.toFixed(1), cy: cyV.toFixed(1), r: isAct ? '4' : '3',
			fill: r.clamped ? 'var(--bcm-warn)' : 'var(--bcm-accent)',
			stroke: 'var(--bcm-surface)', 'stroke-width': '1.2'
		}, [svgEl('title', {}, [
			'%d MHz · %d mV (%s%d mV) · P=%.2fx · Eff=%.1f%%'.format(
				r.mhz, r.vcore_mv, r.delta_mv >= 0 ? '+' : '', r.delta_mv, r.rel_power, r.cpu_eff_pct
			)
		])]));

		kids.push(svgEl('circle', {
			cx: cx.toFixed(1), cy: cyE.toFixed(1), r: isRec ? '3.4' : '2.4',
			fill: 'var(--bcm-ok)', stroke: 'var(--bcm-surface)', 'stroke-width': '1'
		}));

		if (showAll || showLabel[r.mhz]) {
			var lblTxt = r.mhz >= 1000 ? (r.mhz / 1000).toFixed(r.mhz % 100 === 0 ? 1 : (r.mhz % 50 === 0 ? 2 : 3)).replace(/0+$/, '').replace(/\.$/, '') + 'G' : (r.mhz + 'M');
			if (r.mhz === 1675 && !showAll) lblTxt = '1.68G';
			kids.push(svgEl('text', {
				x: cx.toFixed(1), y: (padT + plotH + 19).toFixed(1),
				'text-anchor': 'middle',
				fill: isAct ? 'var(--bcm-accent)' : (isRec ? 'var(--bcm-ok)' : 'var(--bcm-text-3)'),
				'font-size': '10',
				'font-weight': (isAct || isRec) ? '700' : '400',
				'font-family': 'var(--bcm-font-mono)'
			}, [lblTxt]));
		}
	}

	return svgEl('svg', {
		width: String(W),
		height: String(H),
		viewBox: '0 0 ' + W + ' ' + H,
		style: 'position:absolute;inset:0;width:100%;height:100%;display:block;overflow:visible'
	}, kids);
}

function renderVfEfficiencyChart(rows, opts, onObserver) {
	var legend = E('div', { 'class': 'bcm-row', style: 'gap:14px;flex-wrap:wrap;font-size:11.5px;color:var(--bcm-text-2)' }, [
		E('span', { style: 'display:inline-flex;align-items:center;gap:5px' }, [
			E('span', { style: 'width:10px;height:3px;border-radius:2px;background:var(--bcm-accent);display:inline-block' }),
			_('1.0D Vcore (mV, Left)')
		]),
		E('span', { style: 'display:inline-flex;align-items:center;gap:5px' }, [
			E('span', { style: 'width:10px;height:3px;border-radius:2px;background:var(--bcm-ok);display:inline-block' }),
			_('CPU Efficiency (%, Right)')
		]),
		E('span', { style: 'display:inline-flex;align-items:center;gap:5px' }, [
			E('span', { style: 'width:10px;height:0;border-top:2px dashed var(--bcm-warn);display:inline-block' }),
			_('1.0D Rel. Power (%, Right)')
		])
	]);

	var svgHost = E('div', {
		style: 'flex:1;min-height:250px;width:100%;position:relative'
	});

	var lastW = 0, lastH = 0;
	function redraw() {
		var w = Math.round(svgHost.clientWidth);
		var h = Math.round(svgHost.clientHeight);
		if (w < 100 || h < 100) return;
		if (Math.abs(w - lastW) < 2 && Math.abs(h - lastH) < 2) return;
		lastW = w;
		lastH = h;
		dom.content(svgHost, buildVfEfficiencySvg(rows, opts, w, h));
	}

	/* Immediate placeholder before layout measurement */
	dom.content(svgHost, buildVfEfficiencySvg(rows, opts, 560, 270));

	if (typeof ResizeObserver !== 'undefined') {
		var ro = new ResizeObserver(function () { redraw(); });
		ro.observe(svgHost);
		if (onObserver) onObserver(ro);
	}
	if (typeof requestAnimationFrame === 'function') {
		requestAnimationFrame(redraw);
	}

	return E('div', {
		style: 'flex:1;display:flex;flex-direction:column;gap:8px;padding:12px 14px 8px;border:1px solid var(--bcm-line);border-radius:8px;background:var(--bcm-surface-2)'
	}, [legend, svgHost]);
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
		var stressSlot = E('div', { style: 'display:flex;flex-direction:column;min-width:0;height:100%' });
		var vfSlot = E('div');
		var hwSlot = E('div');

		var state = initialData || bui.cacheGet(CACHE_KEY, 15000) || {};
		var freqHist = [];
		var tempHist = [];
		var busy = false;
		var stressRunning = false;
		var stressResult = null;
		var refreshInFlight = null;
		var vfResizeObserver = null;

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

		function currentPresetId() {
			for (var i = 0; i < TURBO_PRESETS.length; i++) {
				if (TURBO_PRESETS[i].engage === selEngageMs && TURBO_PRESETS[i].cooldown === selCooldownMs)
					return TURBO_PRESETS[i].id;
			}
			return 'balanced';
		}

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
				subtitle: _('Linux cpufreq (schedutil) glitch-free scaling, 1.7 GHz PL2 Dynamic Turbo Boost, Maestro PMC v3.1 AVS & V/F efficiency analytics'),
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

		function renderControls() {
			var ck = state.clock || {};
			var cf = state.cpufreq || {};
			var vc = state.vcore || {};
			var activeMhz = ck.active_mhz || 1500;
			var spec = findFreqSpec(selMaxMhz);
			var ocCap = state.oc_max_mhz || 1700;
			var bootMv = (state.silicon && state.silicon.boot_mv) || vc.boot_mv || 919;
			var recMax = (state.silicon && state.silicon.rec_max_mhz) || 1675;
			var deltaMv = freqDeltaMv(selMaxMhz);
			var rawTargetMv = bootMv + deltaMv;
			var effVcore = selVcore ? selVcore : autoVcoreMv(selMaxMhz, bootMv);
			var vcoreClamped = (!selVcore && rawTargetMv > 1034);
			var disabledAttr = (busy || stressRunning || state.available === false) ? '' : null;

			/* 1. Mode Switcher */
			var modeRow = E('div', { 'class': 'bcm-row', style: 'gap:6px;flex-wrap:wrap' }, [
				bui.button(_('Dynamic Turbo (Recommended)'), {
					kind: selMode === 'dynamic' ? 'primary' : 'secondary',
					small: true,
					disabled: busy || stressRunning || !cf.available,
					onClick: function () {
						selMode = 'dynamic';
						selRawInput = '';
						if (selMaxMhz < 1500) selMaxMhz = recMax;
						if (selMinMhz > 1000) selMinMhz = 500;
						renderControls();
						renderVfCard();
					}
				}),
				bui.button(_('Fixed Manual Clock'), {
					kind: selMode === 'fixed' ? 'primary' : 'secondary',
					small: true,
					disabled: busy || stressRunning || state.available === false,
					onClick: function () {
						selMode = 'fixed';
						selRawInput = '';
						renderControls();
						renderVfCard();
					}
				}),
				bui.button(_('Quiet Eco'), {
					kind: selMode === 'eco' ? 'primary' : 'secondary',
					small: true,
					disabled: busy || stressRunning || !cf.available,
					onClick: function () {
						selMode = 'eco';
						selRawInput = '';
						selMinMhz = 500;
						if (selMaxMhz > 1500) selMaxMhz = 1000;
						renderControls();
						renderVfCard();
					}
				})
			]);

			/* 2. Frequency Target Selector (Hero Control) */
			var freqSection;
			var customInput = E('input', {
				type: 'number',
				min: '500',
				max: String(selMode === 'eco' ? 1500 : ocCap),
				step: '25',
				value: selRawInput || String(selMaxMhz),
				disabled: disabledAttr,
				style: NUM_INPUT_STYLE,
				change: function (ev) {
					var raw = parseInt(ev.target.value, 10);
					var cap = (selMode === 'eco') ? 1500 : ocCap;
					var snapped = snapToValidMhz(raw, cap);
					selRawInput = (isFinite(raw) && raw !== snapped) ? String(raw) : '';
					selMaxMhz = snapped;
					if (selMinMhz > selMaxMhz) selMinMhz = Math.min(1000, selMaxMhz);
					renderControls();
					renderVfCard();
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
				: _('Any <= %d MHz · 25 MHz PLL steps (ndiv=%d)').format(selMode === 'eco' ? 1500 : ocCap, spec.ndiv);

			if (selMode === 'dynamic') {
				freqSection = E('div', { 'class': 'bcm-stack', style: 'gap:6px' }, [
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
								renderVfCard();
							}
						});
					})),
					E('div', { 'class': 'bcm-row', style: 'gap:8px;align-items:center;flex-wrap:wrap' }, [
						E('span', { style: 'font-size:12px;color:var(--bcm-text-3)' }, [_('Custom Ceiling:')]),
						customInput,
						E('span', { 'class': 'bcm-mono', style: 'font-size:12px;color:var(--bcm-text-2)' }, ['MHz']),
						E('span', { 'class': 'bcm-mono', style: 'font-size:11px;color:var(--bcm-text-3)' }, [snapHint])
					])
				]);
			} else if (selMode === 'eco') {
				freqSection = E('div', { 'class': 'bcm-stack', style: 'gap:6px' }, [
					E('div', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [_('Quiet Eco Ceiling (Runner 1400 MHz Hardware Offload Unaffected)')]),
					E('div', { 'class': 'bcm-row', style: 'flex-wrap:wrap;gap:6px' }, ECO_MAX_PRESETS.map(function (m) {
						return bui.button(m + ' MHz', {
							kind: selMaxMhz === m ? 'primary' : 'secondary',
							small: true,
							disabled: busy || stressRunning,
							onClick: function () {
								selRawInput = '';
								selMaxMhz = m;
								renderControls();
								renderVfCard();
							}
						});
					}))
				]);
			} else {
				freqSection = E('div', { 'class': 'bcm-stack', style: 'gap:6px' }, [
					E('div', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [_('Fixed Clock Frequency (500–1700 MHz · Hard Cap 1700 MHz)')]),
					E('div', { 'class': 'bcm-row', style: 'flex-wrap:wrap;gap:5px' }, ALL_FREQ_SPECS.map(function (item) {
						var lbl = item.mhz + (item.mhz === activeMhz ? ' *' : '');
						return bui.button(lbl, {
							kind: selMaxMhz === item.mhz ? 'primary' : 'secondary',
							small: true,
							disabled: busy || stressRunning || state.available === false,
							onClick: function () {
								selRawInput = '';
								selMaxMhz = item.mhz;
								renderControls();
								renderVfCard();
							}
						});
					})),
					E('div', { 'class': 'bcm-row', style: 'gap:8px;align-items:center;flex-wrap:wrap' }, [
						E('span', { style: 'font-size:12px;color:var(--bcm-text-3)' }, [_('Custom Ceiling:')]),
						customInput,
						E('span', { 'class': 'bcm-mono', style: 'font-size:12px;color:var(--bcm-text-2)' }, ['MHz']),
						E('span', { 'class': 'bcm-mono', style: 'font-size:11px;color:var(--bcm-text-3)' }, [snapHint])
					])
				]);
			}

			/* 3. Compact 2x2 Secondary Parameter Grid (Dropdowns -> Clean & Uncluttered) */
			var formFields = [];

			if (selMode === 'dynamic') {
				var govSelect = E('select', {
					style: SELECT_STYLE,
					disabled: disabledAttr,
					change: function (ev) { selGov = ev.target.value; renderControls(); }
				}, [
					E('option', { value: 'schedutil', selected: selGov === 'schedutil' ? '' : null }, [_('schedutil (Recommended)')]),
					E('option', { value: 'ondemand', selected: selGov === 'ondemand' ? '' : null }, ['ondemand']),
					E('option', { value: 'conservative', selected: selGov === 'conservative' ? '' : null }, ['conservative'])
				]);
				formFields.push(E('div', { 'class': 'bcm-stack', style: 'gap:4px' }, [
					E('label', { style: 'font-size:11px;font-weight:600;color:var(--bcm-text-3)' }, [_('cpufreq Governor')]),
					govSelect
				]));

				var minSelect = E('select', {
					style: SELECT_STYLE,
					disabled: disabledAttr,
					change: function (ev) { selMinMhz = parseInt(ev.target.value, 10) || 500; renderControls(); }
				}, [500, 750, 1000].map(function (m) {
					return E('option', { value: String(m), selected: selMinMhz === m ? '' : null }, [m + ' MHz']);
				}));
				formFields.push(E('div', { 'class': 'bcm-stack', style: 'gap:4px' }, [
					E('label', { style: 'font-size:11px;font-weight:600;color:var(--bcm-text-3)' }, [_('Idle Floor Frequency')]),
					minSelect
				]));

				var curP = currentPresetId();
				var turboSelect = E('select', {
					style: SELECT_STYLE,
					disabled: (busy || stressRunning || selMaxMhz <= 1500) ? '' : null,
					change: function (ev) {
						for (var i = 0; i < TURBO_PRESETS.length; i++) {
							if (TURBO_PRESETS[i].id === ev.target.value) {
								selTurboAuto = true;
								selUpPct = TURBO_PRESETS[i].up;
								selDownPct = TURBO_PRESETS[i].down;
								selEngageMs = TURBO_PRESETS[i].engage;
								selCooldownMs = TURBO_PRESETS[i].cooldown;
								break;
							}
						}
						renderControls();
					}
				}, TURBO_PRESETS.map(function (p) {
					return E('option', { value: p.id, selected: curP === p.id ? '' : null }, [p.label]);
				}));
				formFields.push(E('div', { 'class': 'bcm-stack', style: 'gap:4px' }, [
					E('label', { style: 'font-size:11px;font-weight:600;color:var(--bcm-text-3)' }, [_('PL2 Turbo Hysteresis')]),
					turboSelect
				]));
			}

			var vcoreSelect = E('select', {
				style: SELECT_STYLE,
				disabled: disabledAttr,
				change: function (ev) {
					selVcore = parseInt(ev.target.value, 10) || 0;
					renderControls();
					renderVfCard();
				}
			}, VCORE_OPTIONS.map(function (opt) {
				return E('option', { value: String(opt.mv), selected: selVcore === opt.mv ? '' : null }, [opt.label]);
			}));
			formFields.push(E('div', { 'class': 'bcm-stack', style: 'gap:4px' }, [
				E('label', { style: 'font-size:11px;font-weight:600;color:var(--bcm-text-3)' }, [_('1.0D Voltage Policy (Cap 1035 mV)')]),
				vcoreSelect
			]));

			var paramsGrid = E('div', {
				style: 'display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;padding-top:4px;border-top:1px solid var(--bcm-line)'
			}, formFields);

			/* 4. Target Behavior Preview */
			var vcoreNote = selVcore
				? _('Manual %d mV').format(selVcore)
				: (deltaMv > 0
					? (vcoreClamped
						? _('Adaptive %d+%d -> Capped 1034 mV (Rec <= %d MHz)').format(bootMv, deltaMv, recMax)
						: _('Adaptive %d+%d = %d mV').format(bootMv, deltaMv, effVcore))
					: _('Stock AVS %d mV').format(bootMv));

			var previewDesc = (selMode === 'dynamic' && selMaxMhz > 1500)
				? _('Idle %d–1500 MHz @ %d mV -> Load >=%d%% (%dms) Boosts %d MHz (%s) -> Cooldown %ds').format(
					selMinMhz, bootMv, selUpPct, selEngageMs, selMaxMhz, vcoreNote, Math.round(selCooldownMs / 1000)
				)
				: (selMode === 'fixed'
					? _('Fixed %d MHz · VCO %d MHz (ndiv=%d) · CCI %s MHz · 1.0D %s').format(
						selMaxMhz, spec.ndiv * 50, spec.ndiv, String(spec.ch2), vcoreNote
					)
					: _('Dynamic %d–%d MHz (%s) · Stock AVS %d mV · Zero VCO Switching').format(
						selMinMhz, selMaxMhz, selMode === 'eco' ? 'schedutil' : selGov, bootMv
					));

			var previewBox = E('div', {
				'class': 'bcm-mono',
				style: 'padding:9px 11px;border-radius:8px;border:1px solid var(--bcm-line);background:var(--bcm-surface-2);font-size:11.5px;color:var(--bcm-text-2);line-height:1.55'
			}, [previewDesc]);

			/* 5. Compact Boot & WDT Switches + Actions anchored at bottom */
			var switches = E('div', { 'class': 'bcm-stack', style: 'gap:8px;padding-top:4px' }, [
				E('div', { 'class': 'bcm-between', style: 'gap:12px' }, [
					E('div', {}, [
						E('div', { style: 'font-size:12.5px;font-weight:500;color:var(--bcm-text)' }, [_('Apply automatically on boot')]),
						E('div', { style: 'font-size:11.5px;color:var(--bcm-text-3)' }, [_('Leave off while testing; reboot falls back to stock 500–1500 MHz.')])
					]),
					bui.toggleSwitch(selPersist, function (val) {
						selPersist = val;
						renderControls();
					}, { disabled: busy || stressRunning || state.available === false })
				]),
				E('div', { 'class': 'bcm-between', style: 'gap:12px' }, [
					E('div', {}, [
						E('div', { style: 'font-size:12.5px;font-weight:500;color:var(--bcm-text)' }, [_('HW_WDT anti-bootloop guard')]),
						E('div', { style: 'font-size:11.5px;color:var(--bcm-text-3)' }, [_('Skips boot Turbo/OC automatically if last reset was HW_WDT.')])
					]),
					bui.toggleSwitch(selWdtGuard, function (val) {
						selWdtGuard = val;
						renderControls();
					}, { disabled: busy || stressRunning || state.available === false })
				])
			]);

			var applyLabel = selPersist
				? _('Apply & Persist (%d MHz)').format(selMaxMhz)
				: _('Apply Live (%d MHz)').format(selMaxMhz);

			var actionRow = E('div', { 'class': 'bcm-row', style: 'flex-wrap:wrap;gap:8px;padding-top:2px' }, [
				bui.button(busy ? _('Applying…') : applyLabel, {
					kind: 'primary',
					icon: 'zap',
					disabled: busy || stressRunning || state.available === false,
					onClick: doApply
				}),
				bui.button(_('Restore Stock'), {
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
				E('div', { 'class': 'bcm-stack', style: 'gap:11px;flex:1' }, [
					modeRow,
					freqSection,
					paramsGrid,
					previewBox,
					ctrlFooter
				])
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
				E('div', { 'class': 'bcm-between', style: 'gap:10px;flex-wrap:wrap;align-items:center' }, [
					E('div', { style: 'font-size:12px;color:var(--bcm-text-2);flex:1;min-width:190px;line-height:1.5' }, [
						_('Parallel 2x64 MiB (128 MiB) SHA-256 bit-exact test to trigger PL2 Turbo and verify CPU/L2/CCI-400 integrity.')
					]),
					bui.button(stressRunning ? _('Testing…') : _('Run 128 MiB Stress Test'), {
						kind: 'primary',
						icon: 'play',
						small: true,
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
				bodyKids.push(E('div', {
					style: 'display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:10px 12px;border-radius:8px;border:1px solid var(--bcm-line);background:var(--bcm-surface-2);font-size:12px'
				}, [
					E('div', {}, [
						E('div', { style: 'font-size:11px;color:var(--bcm-text-3)' }, [_('Verdict & Clock')]),
						E('div', { 'class': 'bcm-row', style: 'gap:6px;margin-top:2px' }, [
							bui.pill(r.pass ? _('PASS') : _('FAIL'), r.pass ? 'ok' : 'err'),
							E('span', { 'class': 'bcm-mono', style: 'font-weight:600' }, [r.measured_mhz != null ? (r.measured_mhz.toFixed(1) + ' MHz') : '—'])
						])
					]),
					E('div', {}, [
						E('div', { style: 'font-size:11px;color:var(--bcm-text-3)' }, [_('Throughput')]),
						E('div', { 'class': 'bcm-mono', style: 'font-weight:600;margin-top:3px' }, [_('%.1f MB/s (%d ms)').format(r.throughput_mbs || 0, r.duration_ms || 0)])
					]),
					E('div', {}, [
						E('div', { style: 'font-size:11px;color:var(--bcm-text-3)' }, [_('Die Temp')]),
						E('div', { 'class': 'bcm-mono', style: 'margin-top:2px' }, [tempDelta])
					]),
					E('div', {}, [
						E('div', { style: 'font-size:11px;color:var(--bcm-text-3)' }, [_('1.0D VIN')]),
						E('div', { 'class': 'bcm-mono', style: 'margin-top:2px' }, [r.vcore_vin_mv != null ? (r.vcore_vin_mv + ' mV') : '—'])
					])
				]));
			}

			/* Frequency Residency Breakdown */
			if (nonZeroTis.length > 0) {
				var bars = nonZeroTis.map(function (row) {
					var tone = row.mhz > 1500 ? 'accent' : (row.mhz < 1500 ? 'ok' : '');
					return bui.capacityBar(row.pct, 100, {
						tone: tone,
						label: row.mhz + ' MHz',
						rightText: row.pct.toFixed(1) + '% (' + formatDurationMs(row.ms) + ')'
					});
				});
				bodyKids.push(E('div', { style: 'padding-top:8px;border-top:1px solid var(--bcm-line)' }, [
					E('div', { 'class': 'bcm-between', style: 'margin-bottom:6px' }, [
						E('span', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [_('Frequency Residency (cpufreq_stats)')]),
						E('span', { 'class': 'bcm-mono', style: 'font-size:11px;color:var(--bcm-text-3)' }, [_('%d transitions').format(cf.total_trans || 0)])
					]),
					E('div', { 'class': 'bcm-stack', style: 'gap:6px' }, bars)
				]));
			}

			/* Compact Thermal & Guard Summary anchored at bottom */
			bodyKids.push(E('div', {
				style: 'margin-top:auto;padding-top:8px;border-top:1px solid var(--bcm-line)'
			}, [
				E('div', { style: 'font-size:11.5px;font-weight:600;color:var(--bcm-text-2);margin-bottom:5px' }, [_('5-Stage Precision Boost Thermal Ladder & Guards')]),
				E('div', { 'class': 'bcm-mono', style: 'font-size:11.5px;color:var(--bcm-text-3);line-height:1.7' }, [
					E('div', {}, [_('PB Step-Down: 82°->1650 · 86°->1600 · 90°->1500 · 96°->750 · 102°->500 MHz')]),
					E('div', {}, [_('Hard Caps: 1700 MHz / 1035 mV · Isolated: Runner 1400 MHz & 50 MHz timer')])
				])
			]));

			var stressCard = bui.card(_('Stability Test & Residency Telemetry'), [
				E('div', { 'class': 'bcm-stack', style: 'gap:11px;flex:1' }, bodyKids)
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

		function renderVfCard() {
			var ck = state.clock || {};
			var sil = state.silicon || {};
			var vc = state.vcore || {};
			var bootMv = sil.boot_mv || vc.boot_mv || 919;
			var headroom = sil.headroom_mv != null ? sil.headroom_mv : Math.max(0, 1034 - bootMv);
			var recMax = sil.rec_max_mhz || 1675;
			var activeMhz = ck.active_mhz || 1500;
			var sm = siliconMeta(sil);

			/* Build live V/F table matching current UI manual/auto selection */
			var rows = (selVcore === (vc.user_mv || 0) && Array.isArray(state.vf_table) && state.vf_table.length)
				? state.vf_table
				: buildLocalVfTable(bootMv, selVcore, recMax);

			/* 1. Compact Silicon SP Strip across top of card */
			var spStrip = E('div', {
				style: 'display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;padding:10px 12px;border-radius:8px;border:1px solid var(--bcm-line);background:var(--bcm-surface-2)'
			}, [
				E('div', { 'class': 'bcm-row', style: 'gap:10px;align-items:center;flex-wrap:wrap' }, [
					E('div', { style: 'display:flex;align-items:baseline;gap:4px' }, [
						E('span', { style: 'font-size:11px;font-weight:700;color:var(--bcm-text-3);letter-spacing:0.05em' }, ['SP']),
						E('span', { 'class': 'bcm-mono', style: 'font-size:26px;font-weight:700;line-height:1;color:var(--bcm-text)' }, [String(sm.sp)]),
						E('span', { 'class': 'bcm-mono', style: 'font-size:11px;color:var(--bcm-text-3)' }, ['/ 100'])
					]),
					bui.pill(sm.grade, sm.tone),
					E('span', { 'class': 'bcm-mono', style: 'font-size:12px;color:var(--bcm-text-2)' }, [
						_('Boot AVS %d mV · Headroom +%d mV · Rec Max %d MHz').format(bootMv, headroom, recMax)
					])
				]),
				E('div', { style: 'min-width:200px;flex:0 1 250px' }, [
					bui.capacityBar(Math.max(0, sm.sp - 20), 80, {
						tone: sm.tone,
						label: _('SS 20 · TT 55 · FF 75 · FF+ 90+'),
						rightText: 'SP ' + sm.sp
					})
				])
			]);

			if (vfResizeObserver) {
				try { vfResizeObserver.disconnect(); } catch (e) {}
				vfResizeObserver = null;
			}

			/* 2. Left: Dual-Axis V/F + Efficiency Curve SVG */
			var chartPanel = E('div', { 'class': 'bcm-stack', style: 'gap:6px;min-width:0;height:100%' }, [
				E('div', { 'class': 'bcm-between', style: 'gap:8px' }, [
					E('span', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [_('Adaptive V/F & Efficiency Curve')]),
					E('span', { 'class': 'bcm-mono', style: 'font-size:11px;color:var(--bcm-text-3)' }, [
						selVcore ? _('Manual %d mV').format(selVcore) : _('Maestro 16x ARS ROSC Baseline')
					])
				]),
				renderVfEfficiencyChart(rows, {
					bootMv: bootMv,
					activeMhz: activeMhz,
					targetMhz: selMaxMhz,
					recMax: recMax
				}, function (ro) { vfResizeObserver = ro; }),
				E('div', { style: 'font-size:11.5px;color:var(--bcm-text-3);line-height:1.45' }, [
					_('500–1500 MHz stays at stock AVS (~100% CPU energy efficiency, lower idle heat); >1500 MHz scales Vcore by +dV with diminishing efficiency above the SP recommended knee.')
				])
			]);

			/* 3. Right: Compact Clickable 12-OPP V/F & Efficiency Table */
			var tbodyRows = rows.map(function (r) {
				var isLive = (r.mhz === activeMhz);
				var isSel = (r.mhz === selMaxMhz);
				var canPick = (selMode === 'fixed') || (selMode === 'dynamic' && r.mhz >= 1500) || (selMode === 'eco' && r.mhz <= 1500);

				var statusBadge;
				if (isLive)
					statusBadge = bui.pill(_('Live'), 'accent', { dot: false });
				else if (r.recommended)
					statusBadge = bui.pill(_('Recommended'), 'ok', { dot: false });
				else if (r.clamped)
					statusBadge = bui.pill(_('Capped'), 'warn', { dot: false });
				else if (r.tier === 'stock')
					statusBadge = E('span', { style: 'font-size:11px;color:var(--bcm-text-3)' }, [_('Stock')]);
				else if (r.tier === 'eco')
					statusBadge = E('span', { style: 'font-size:11px;color:var(--bcm-ok)' }, [_('Eco')]);
				else
					statusBadge = E('span', { style: 'font-size:11px;color:var(--bcm-text-3)' }, ['Turbo']);

				var vStr = r.vcore_mv + ' mV' + (r.delta_mv > 0 ? (' (+' + r.delta_mv + ')') : '');
				var rowBg = isSel ? 'background:rgba(99,102,241,0.12);' : (isLive ? 'background:rgba(16,185,129,0.07);' : '');

				return E('tr', {
					style: rowBg + (canPick ? 'cursor:pointer;' : ''),
					title: canPick ? _('Click to select %d MHz').format(r.mhz) : '',
					click: canPick ? function () {
						if (busy || stressRunning) return;
						selRawInput = '';
						selMaxMhz = r.mhz;
						renderControls();
						renderVfCard();
					} : null
				}, [
					E('td', { 'class': 'bcm-mono', style: 'padding:4px 8px;font-weight:600;white-space:nowrap' }, [r.mhz + ' MHz']),
					E('td', { 'class': 'bcm-mono', style: 'padding:4px 6px;color:var(--bcm-text-3);white-space:nowrap' }, [r.ndiv + ' / ' + r.mdiv0]),
					E('td', { 'class': 'bcm-mono', style: 'padding:4px 6px;text-align:right;white-space:nowrap;color:' + (r.clamped ? 'var(--bcm-warn)' : 'var(--bcm-text)') }, [vStr]),
					E('td', { 'class': 'bcm-mono', style: 'padding:4px 6px;text-align:right;white-space:nowrap;color:var(--bcm-text-2)' }, [r.rel_power.toFixed(2) + 'x']),
					E('td', { 'class': 'bcm-mono', style: 'padding:4px 6px;text-align:right;white-space:nowrap;color:' + (r.cpu_eff_pct >= 95 ? 'var(--bcm-ok)' : 'var(--bcm-text-2)') }, [r.cpu_eff_pct.toFixed(1) + '%']),
					E('td', { style: 'padding:4px 8px;text-align:right;white-space:nowrap' }, [statusBadge])
				]);
			});

			var vfTableEl = E('div', { style: 'flex:1;overflow-x:auto;border:1px solid var(--bcm-line);border-radius:8px;background:var(--bcm-surface-2);display:flex;flex-direction:column' }, [
				E('table', { style: 'width:100%;height:100%;border-collapse:collapse;font-size:11.5px' }, [
					E('thead', {}, [
						E('tr', { style: 'border-bottom:1px solid var(--bcm-line);color:var(--bcm-text-3);font-size:11px' }, [
							E('th', { style: 'padding:6px 8px;text-align:left;font-weight:600' }, [_('Clock')]),
							E('th', { style: 'padding:6px 6px;text-align:left;font-weight:600' }, ['ndiv/m0']),
							E('th', { style: 'padding:6px 6px;text-align:right;font-weight:600' }, [_('Vcore (+dV)')]),
							E('th', { style: 'padding:6px 6px;text-align:right;font-weight:600' }, [_('Power')]),
							E('th', { style: 'padding:6px 6px;text-align:right;font-weight:600' }, [_('Eff.')]),
							E('th', { style: 'padding:6px 8px;text-align:right;font-weight:600' }, [_('State')])
						])
					]),
					E('tbody', {}, tbodyRows)
				])
			]);

			var tablePanel = E('div', { 'class': 'bcm-stack', style: 'gap:6px;min-width:0;height:100%' }, [
				E('div', { 'class': 'bcm-between', style: 'gap:8px' }, [
					E('span', { style: 'font-size:12px;font-weight:600;color:var(--bcm-text-2)' }, [_('Hardware V/F & Efficiency Table (12 OPPs)')]),
					E('span', { style: 'font-size:11px;color:var(--bcm-text-3)' }, [_('Click row to select target')])
				]),
				vfTableEl
			]);

			var analyticsGrid = E('div', {
				'class': 'bcm-grid bcm-grid-2'
			}, [chartPanel, tablePanel]);

			dom.content(vfSlot, bui.card(_('Silicon Quality (SP), V/F Table & Efficiency Curve'), [
				E('div', { 'class': 'bcm-stack', style: 'gap:12px' }, [spStrip, analyticsGrid])
			], {
				icon: 'cpu',
				badge: bui.pill(_('SP %d · %s · Rec <= %d MHz').format(sm.sp, sm.bin, recMax), sm.tone, { dot: false }),
				subtitle: _('Calibrated per-die from cold-boot Maestro ARS ring oscillators · Relative power & CMOS energy efficiency normalized to stock 1500 MHz')
			}));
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
			renderControls();
			renderStress();
			renderVfCard();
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
			vfSlot,
			hwSlot
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
