// SPDX-License-Identifier: GPL-2.0-or-later
// Broadcom BCM68560_B1 Phase A Platform Infrastructure, Thermal & BPCM Power-Gating Console
// (PMC v3.1/PVT hwmon, 19-domain BPCM gating, CCI-400 S3, Dying Gasp SPI 29, Si32192 SLIC, HW LAN LEDs, PMUv3).

'use strict';
'require view';
'require dom';
'require poll';
'require bcm6856-rnr.ui as rui';

var POLL_SECONDS = 3;
var CACHE_KEY = 'bcm6856_accel_sys_v1';

var DOMAIN_DESC = {
	periph:      _('UART / GPIO / SPI / NAND / I2C peripherals'),
	memc:        _('512 MiB DDR3 memory controller'),
	chip_clkrst: _('SoC master clock & reset fabric'),
	usb30:       _('USB 3.0 controller (unpopulated on board PCB)'),
	syspll:      _('System / Periph / HS-SPI PLL (200 / 400 MHz)'),
	rdppll:      _('XRDP / Runner 1400 MHz PLL'),
	pcie0:       _('PCIe Gen2 port 0 (unpopulated on PCB)'),
	pcie1:       _('PCIe Gen2 port 1 (unpopulated on PCB)'),
	pcie2:       _('PCIe Gen2 port 2 (unpopulated on PCB)'),
	xrdp:        _('XRDP shared NATC / SBPM / QM / BBH fabric'),
	xrdp_rc0:    _('Runner Core 0 — live Ethernet & NATC fastpath (Protected)'),
	xrdp_rc1:    _('Runner Core 1 — programmable coprocessor worker'),
	xrdp_rc2:    _('Runner Core 2 — programmable coprocessor worker'),
	xrdp_rc3:    _('Runner Core 3 — programmable coprocessor worker'),
	xrdp_rc4:    _('Runner Core 4 — programmable coprocessor worker'),
	xrdp_rc5:    _('Runner Core 5 — programmable coprocessor worker'),
	xrdp_rc6:    _('Runner Core 6 — programmable coprocessor worker'),
	xrdp_rc7:    _('Runner Core 7 — programmable coprocessor worker'),
	wan:         _('WAN / QEGPHY / SGMIIPLUS2 SerDes (feeds eth0..eth3 — Protected)')
};

return view.extend({
	load: function () {
		rui.loadCss();
		return Promise.resolve(null);
	},

	render: function () {
		rui.loadCss();

		var headerSlot = E('div');
		var alertSlot = E('div');
		var msgSlot = E('div');
		var kpiSlot = E('div');
		var clkSlot = E('div');
		var infraSlot = E('div');
		var bpcmSlot = E('div');

		var tempHist = [];
		var busy = false;
		var refreshInFlight = null;
		var pollFn = null;

		function flashMsg(text, tone) {
			dom.content(msgSlot, text ? rui.notice(text, tone || '') : '');
		}

		function toggleDomain(domRec, nextOn) {
			if (busy || !domRec.gateable) return;
			var msg = nextOn
				? _('Power ON BPCM hardware domain %s (%s)?').format(domRec.name, domRec.dev)
				: _('Power-gate OFF BPCM hardware domain %s (%s) to save power and reduce SoC temperature?').format(domRec.name, domRec.dev);
			rui.confirmModal(_('BPCM Domain Power Control'), msg, {
				confirmLabel: nextOn ? _('Power ON') : _('Power OFF'),
				danger: !nextOn
			}).then(function (ok) {
				if (!ok) return;
				busy = true;
				flashMsg(_('Updating BPCM domain %s…').format(domRec.name), '');
				rui.callSafe(function () { return rui.callSetBpcmGate(domRec.name, nextOn); }).then(function (r) {
					busy = false;
					if (!r || r.__rpcError || r.ok === false) {
						flashMsg(_('BPCM control failed') + ((r && (r.error || r.__rpcError)) ? (': ' + (r.error || r.__rpcError)) : ''), 'err');
					} else {
						flashMsg(_('BPCM domain %s -> %s').format(domRec.name, nextOn ? _('ON') : _('OFF')), 'ok');
					}
					return refresh();
				});
			});
		}

		function toggleSlic(nextHold) {
			if (busy) return;
			busy = true;
			rui.callSafe(function () { return rui.callSetSlicReset(nextHold); }).then(function (r) {
				busy = false;
				if (!r || r.__rpcError || r.ok === false) {
					flashMsg(_('Failed to toggle Si32192 SLIC reset'), 'err');
				} else {
					flashMsg(nextHold
						? _('Si32192 FXS SLIC held in HW reset (GPIO 24 LOW, -100V DC-DC off)')
						: _('Si32192 FXS SLIC released from reset (GPIO 24 HIGH)'), 'ok');
				}
				return refresh();
			});
		}

		function setCpuFreq(mhz) {
			if (busy) return;
			busy = true;
			flashMsg(_('Switching Brahma-B53 CPU clock to %d MHz…').format(mhz), '');
			rui.callSafe(function () { return rui.callSetCpuFreq(mhz); }).then(function (r) {
				busy = false;
				if (!r || r.__rpcError || r.ok === false) {
					flashMsg(_('CPU clock change failed') + ((r && (r.error || r.__rpcError)) ? (': ' + (r.error || r.__rpcError)) : ''), 'err');
				} else {
					flashMsg(_('Brahma-B53 CPU clock switched glitch-free to %d MHz (Runner 1400 MHz & CCI-400 750 MHz untouched)').format(mhz), 'ok');
				}
				return refresh();
			});
		}

		function renderHeader(sys) {
			var th = (sys && sys.thermals) || {};
			var bp = (sys && sys.bpcm_summary) || {};
			var dg = (sys && sys.dying_gasp) || {};
			var ck = (sys && sys.cpu_clock) || {};
			var dieStr = th.die_temp_c != null ? (th.die_temp_c.toFixed(1) + ' °C') : '—';
			var cpuStr = ck.active_mhz ? (ck.active_mhz + ' MHz') : '1500 MHz';

			dom.content(headerSlot, rui.header(_('Thermal & Power Gating'), {
				icon: 'thermometer',
				subtitle: _('BCM68560_B1 PMC v3.1 / PVT sensor telemetry, BIU_PLL CPU frequency scaling, 19-domain BPCM power gating, CCI-400 S3 & Dying Gasp'),
				badges: [
					rui.pill(_('CPU %s').format(cpuStr), ck.therm_throttled ? 'warn' : 'accent'),
					rui.pill(_('SoC Die') + ' ' + dieStr, rui.tempTone(th.die_temp_c)),
					rui.pill(_('BPCM Off %d/%d').format(bp.gateable_off || 0, bp.gateable_total || 11), (bp.gateable_off || 0) > 0 ? 'ok' : ''),
					rui.pill(dg.armed ? _('Dying Gasp Armed') : _('Dying Gasp Off'), dg.armed ? 'ok' : 'warn')
				],
				actions: [
					rui.button(_('Refresh'), { small: true, icon: 'refresh', onClick: refresh })
				]
			}));
		}

		function renderKpis(sys) {
			var th = (sys && sys.thermals) || {};
			var bp = (sys && sys.bpcm_summary) || {};
			var cci = (sys && sys.cci) || {};
			var dg = (sys && sys.dying_gasp) || {};
			var rst = (sys && sys.reset) || {};

			var dieC = th.die_temp_c;
			if (dieC != null && isFinite(dieC)) {
				tempHist.push(dieC);
				if (tempHist.length > 24) tempHist.shift();
			}
			var dieTone = rui.tempTone(dieC);
			var bosaC = th.bosa_temp_c;
			var bosaTone = rui.tempTone(bosaC);

			dom.content(kpiSlot, rui.kpiGrid([
				rui.kpiCard({
					label: _('SoC Die Temperature'),
					value: dieC != null ? dieC.toFixed(1) : '—',
					unit: '°C',
					badge: rui.pill(th.governor || 'step_wise', dieTone),
					sparkline: rui.sparkline(tempHist.length >= 2 ? tempHist : [dieC || 60, dieC || 60], {
						height: 36, min: 40, max: 95,
						color: dieTone === 'err' ? 'var(--rnr-err)' : (dieTone === 'warn' ? 'var(--rnr-warn)' : 'var(--rnr-ok)')
					}),
					sub: _('ADC %s · HOT 105°C · CRIT 130°C').format(th.die_adc != null ? String(th.die_adc) : '—')
				}),
				rui.kpiCard({
					label: _('Optical BOSA (GN28L97B)'),
					value: bosaC != null ? bosaC.toFixed(1) : '—',
					unit: '°C',
					badge: rui.pill(bosaC != null ? _('Online') : _('N/A'), bosaC != null ? bosaTone : ''),
					bar: rui.capacityBar(bosaC != null ? Math.min(100, Math.max(0, bosaC)) : 0, 100, {
						tone: bosaTone || 'ok',
						label: 'I2C0 0x51 · SFF-8472',
						rightText: bosaC != null ? (bosaC.toFixed(1) + ' °C') : '—'
					}),
					sub: _('Lock-free kernel sysfs telemetry')
				}),
				rui.kpiCard({
					label: _('BPCM Power-Gated Domains'),
					value: String(bp.gateable_off || 0),
					unit: '/ ' + String(bp.gateable_total || 11),
					badge: rui.pill(_('Total %d Domains').format(bp.total || 19), 'accent', { dot: false }),
					bar: rui.capacityBar(bp.gateable_off || 0, Math.max(1, bp.gateable_total || 11), {
						tone: 'ok',
						label: _('Zero-Leakage Power Savings'),
						rightText: Math.round(((bp.gateable_off || 0) * 100) / Math.max(1, bp.gateable_total || 11)) + '%'
					}),
					sub: _('Core & WAN (0x1013) hardware-protected')
				}),
				rui.kpiCard({
					label: _('Coherency & Power Protection'),
					value: cci.s3_snoop ? 'CCI-400' : _('Off'),
					unit: cci.s3_snoop ? 'S3' : '',
					badge: rui.pill(_('Reset: %s').format(rst.cause || '—'), rst.cause === 'HW_WDT' ? 'warn' : 'ok'),
					sub: _('Dying Gasp IRQ %s · Triggers %s').format(String(dg.irq || '—'), String(dg.count || 0)),
					delta: cci.s3_ctrl || '0x0'
				})
			], 4));
		}

		function renderCpuClock(sys) {
			var ck = (sys && sys.cpu_clock) || {};
			if (!ck.available) {
				dom.content(clkSlot, '');
				return;
			}
			var activeMhz = ck.active_mhz || 1500;
			var measMhz = ck.measured_khz != null ? (ck.measured_khz / 1000).toFixed(2) + ' MHz' : '—';
			var vcoMhz = ck.vco_khz != null ? Math.round(ck.vco_khz / 1000) + ' MHz' : '3000 MHz';
			var ch2Mhz = ck.ch2_khz != null ? Math.round(ck.ch2_khz / 1000) + ' MHz' : '750 MHz';
			var dacHex = ck.swreg_1p0d_dac != null ? ('0x' + ck.swreg_1p0d_dac.toString(16).padStart(2, '0')) : '—';
			var dacMv = ck.swreg_1p0d_mv != null ? (ck.swreg_1p0d_mv.toFixed(1) + ' mV') : '—';

			var presets = [
				{ mhz: 1500, label: '1500 MHz', sub: _('Full Performance (mdiv 2)') },
				{ mhz: 1000, label: '1000 MHz', sub: _('Balanced Cool (mdiv 3)') },
				{ mhz: 750,  label: '750 MHz',  sub: _('Eco Quiet (mdiv 4)') },
				{ mhz: 500,  label: '500 MHz',  sub: _('Ultra-Cool Idle (mdiv 6)') }
			];

			var btnRow = E('div', { 'class': 'rnr-row', style: 'flex-wrap:wrap;gap:8px;margin-top:4px' }, presets.map(function (p) {
				var isCur = activeMhz === p.mhz;
				return rui.button(p.label + ' · ' + p.sub, {
					kind: isCur ? 'primary' : 'secondary',
					small: true,
					disabled: busy || isCur,
					onClick: function () { setCpuFreq(p.mhz); }
				});
			}));

			var detailGrid = E('div', { 'class': 'rnr-grid rnr-grid-2', style: 'margin-bottom:10px' }, [
				rui.kvList([
					[_('Measured CPU Clock (PMCCNTR)'), E('span', { 'class': 'rnr-mono', style: 'font-weight:600' }, [measMhz])],
					[_('BIU_PLL (0x0026) VCO / Ch0'), E('span', { 'class': 'rnr-mono' }, ['%s / %d MHz (mdiv0=%s · %s)'.format(vcoMhz, activeMhz, ck.ch0_mdiv != null ? String(ck.ch0_mdiv) : '2', ck.lock ? _('Locked') : _('Unlocked'))])],
					[_('BIU_PLL Ch2 (CCI-400 / BIU Bus)'), E('span', { 'class': 'rnr-mono' }, ['%s (mdiv2=%s · %s)'.format(ch2Mhz, ck.ch2_mdiv != null ? String(ck.ch2_mdiv) : '4', _('Isolated'))])]
				]),
				rui.kvList([
					[_('Maestro PMC v3.1 Closed-Loop AVS'), rui.pill(ck.maestro_alive ? _('Active (Main Loop · State 6)') : _('Inactive (State %d)').format(ck.maestro_state || 0), ck.maestro_alive ? 'ok' : 'warn')],
					[_('On-Chip SWREG 0 (1.0D Vcore)'), E('span', { 'class': 'rnr-mono' }, ['DAC %s (%s) · %s'.format(dacHex, dacMv, _('AVS Auto-Undervolted'))])],
					[_('Auto Thermal Throttle Guard'), rui.pill(ck.therm_throttled ? _('Throttled Active') : _('Armed (88°C OC Exit · 95°C -> 750 · 102°C -> 500 MHz)'), ck.therm_throttled ? 'warn' : 'ok')]
				])
			]);

			var ocLinkBtn = E('a', {
				'class': 'rnr-btn rnr-btn-sm',
				href: L.url('admin/system/bcm685xx_oc'),
				style: 'text-decoration:none'
			}, [rui.icon('zap', 13), document.createTextNode(_('CPU Overclocking (Up to 1650 MHz)'))]);

			dom.content(clkSlot, rui.card(_('Brahma-B53 CPU Clock Scaling & PMC v3.1 AVS'), [
				detailGrid,
				E('div', { style: 'font-size:12px;color:var(--rnr-text-2);margin-bottom:6px' }, [
					_('Glitch-free BIU_PLL Ch0 post-divider scaling keeps VCO (3000 MHz), CCI-400 (750 MHz), all 8 Runner cores (1400 MHz RDPPLL), and PMC v3.1 AVS completely untouched — zero packet drop and zero PLL unlock.')
				]),
				btnRow
			], {
				compact: true,
				icon: 'cpu',
				badge: rui.pill(ck.therm_throttled ? _('Thermal Throttled · %d MHz').format(activeMhz) : _('BIU_PLL 0x0026 · %d MHz').format(activeMhz), ck.therm_throttled ? 'warn' : (activeMhz > 1500 ? 'accent' : 'ok')),
				actions: [ocLinkBtn],
				subtitle: _('Real-time ARMv8 PMUv3 clock verification, glitch-free Ch0 divider switching, and on-chip 1.0D SWREG AVS telemetry')
			}));
		}

		function renderInfra(sys) {
			var th = (sys && sys.thermals) || {};
			var rails = Array.isArray(th.rails) ? th.rails : [];
			var cci = (sys && sys.cci) || {};
			var dg = (sys && sys.dying_gasp) || {};
			var rst = (sys && sys.reset) || {};
			var slic = (sys && sys.slic) || {};
			var leds = (sys && sys.hw_lan_leds) || {};
			var pmu = (sys && sys.pmu) || {};
			var rng = (sys && sys.rng) || {};
			var crypto = (sys && sys.crypto) || {};
			var wdt = (sys && sys.watchdogs) || {};

			var railRows = rails.map(function (r) {
				var maxMv = r.mv > 2200 ? 3600 : (r.mv > 1200 ? 2000 : 1200);
				return [
					E('span', { 'class': 'rnr-mono', style: 'font-weight:600' }, [r.name]),
					(r.mv >= 1000 ? (r.mv / 1000).toFixed(3) + ' V' : r.mv + ' mV'),
					String(r.adc),
					rui.capacityBar(r.mv, maxMv, { tone: 'accent' })
				];
			});

			var railsCard = rui.card(_('PMC v3.1 / PVT Voltage Rails'), [
				rui.table([
					{ label: _('Rail') },
					{ label: _('Measured'), numeric: true, mono: true },
					{ label: _('ADC'), numeric: true, mono: true },
					{ label: _('Level') }
				], railRows, { emptyText: _('No active PVT voltage rails detected.') })
			], {
				compact: true,
				icon: 'activity',
				badge: rui.pill(_('Keyhole kh=2 (0xffb20130)'), '', { dot: false }),
				subtitle: _('Lock-free hardware ADC telemetry via PROCMON PMB keyhole 2')
			});

			var slicHeld = slic.held_reset === true;
			var infraCard = rui.card(_('Platform Hardware Infrastructure'), [
				rui.kvList([
					[_('ARM CCI-400 S3 Snoop'), rui.pill(cci.s3_snoop ? _('Active') : _('Disabled'), cci.s3_snoop ? 'ok' : 'warn')],
					[_('Dying Gasp (GIC_SPI 29)'), rui.pill(dg.armed ? _('Armed · IRQ %d · cnt=%d').format(dg.irq || 19, dg.count || 0) : _('Unarmed'), dg.armed ? 'ok' : 'warn')],
					[_('Last Boot Reset Cause'), E('span', { 'class': 'rnr-mono' }, [(rst.cause || '—') + ' (' + (rst.reset_status || '0x0') + ')'])],
					[_('3-Port HW LAN LED Offload'), rui.pill(leds.enabled ? _('Active (eth1..3 · 0x148)') : _('Disabled'), leds.enabled ? 'ok' : '')],
					[_('ARMv8 PMUv3 Counters'), rui.pill(pmu.available ? _('%d HW Counters (%s)').format(pmu.counters || 7, pmu.device || 'a53') : _('Disabled'), pmu.available ? 'ok' : 'warn')],
					[_('Kernel Crypto (AES-CE / ChaCha20)'), rui.pill((crypto.aes_ce && crypto.chacha20poly1305) ? _('AES-CE + ChaCha20-Poly1305 Ready') : (crypto.aes_ce ? _('AES-CE Only') : _('Software Fallback')), (crypto.aes_ce && crypto.chacha20poly1305) ? 'ok' : 'warn')],
					[_('Hardware Watchdogs (WDT0 / WDT1)'), rui.pill(wdt.count >= 2 ? _('Dual Watchdog (WDT0 + WDT1)') : (wdt.wdt0 ? _('WDT0 Only') : _('Disabled')), wdt.count >= 2 ? 'ok' : '')],
					[_('Hardware Entropy (RNG)'), rui.pill(rng.urngd_installed ? _('%s (+urngd)').format(rng.current || 'iproc-rng200') : _('%s (urngd removed)').format(rng.current || 'iproc-rng200'), rng.urngd_installed ? 'warn' : 'ok')],
					[_('Si32192 FXS SLIC Power-Down (GPIO 24)'), E('div', { 'class': 'rnr-row', style: 'justify-content:flex-end;gap:8px' }, [
						E('span', { style: 'font-size:12px;color:var(--rnr-text-2)' }, [slicHeld ? _('Reset Held (-100V Off)') : _('Released')]),
						rui.toggleSwitch(slicHeld, toggleSlic, { disabled: !sys.available || busy, label: _('Si32192 SLIC Reset') })
					])]
				])
			], {
				compact: true,
				icon: 'shield',
				subtitle: _('Phase A hardware offloads, brownout laser safety, and power-saving controls')
			});

			dom.content(infraSlot, E('div', { 'class': 'rnr-grid rnr-grid-2' }, [railsCard, infraCard]));
		}

		function renderBpcm(sys) {
			var list = (sys && sys.bpcm) || [];
			var rows = list.map(function (d) {
				var statePill = d.zones === 0
					? rui.pill(_('Always On'), '', { dot: false })
					: rui.pill(d.on ? _('ON (%d/%d)').format(d.on_zones, d.zones) : _('POWER-GATED OFF'), d.on ? 'ok' : 'accent');
				var ctlCell;
				if (!d.gateable) {
					ctlCell = rui.pill(_('Protected'), '', { dot: false, icon: 'lock' });
				} else if (d.rnr_en === true) {
					ctlCell = rui.pill(_('Runner Active'), 'warn');
				} else {
					ctlCell = rui.toggleSwitch(!!d.on, function (v) { toggleDomain(d, v); }, {
						disabled: busy, label: d.name
					});
				}
				return [
					E('span', { 'class': 'rnr-mono', style: 'font-weight:600' }, [d.name]),
					d.dev,
					statePill,
					d.z0,
					E('span', { style: 'font-size:12px;color:var(--rnr-text-2)' }, [DOMAIN_DESC[d.name] || '—']),
					ctlCell
				];
			});

			dom.content(bpcmSlot, rui.card(_('19-Domain BPCM Hardware Power Gating'), [
				rui.table([
					{ label: _('Power Domain') },
					{ label: _('PMB Addr'), mono: true },
					{ label: _('Power State') },
					{ label: _('Zone 0 Reg'), mono: true },
					{ label: _('Hardware Function') },
					{ label: _('Power Control') }
				], rows, { emptyText: _('BPCM domain table unavailable (bcm6856_sys not loaded).') })
			], {
				compact: true,
				icon: 'power',
				subtitle: _('Hardware island power-gating via PMC v3.1 PMB; core buses and WAN SerDes/QEGPHY (0x1013) are locked against gating')
			}));
		}

		function apply(sys) {
			if (!sys || sys.__rpcError) {
				renderHeader({});
				dom.content(alertSlot, rui.notice(_('Unable to query luci.bcm6856-rnr.sys_status'), 'err'));
				return;
			}
			dom.content(alertSlot, sys.available ? '' : rui.notice(_('bcm6856_sys kernel module is not loaded. Install kmod-bcm6856-sys to enable PVT/BPCM/CCI/Dying Gasp.'), 'warn'));
			renderHeader(sys);
			renderKpis(sys);
			renderCpuClock(sys);
			renderInfra(sys);
			renderBpcm(sys);
		}

		function refresh() {
			if (refreshInFlight) return refreshInFlight;
			refreshInFlight = rui.callSafe(rui.callSysStatus).then(function (sys) {
				if (sys && !sys.__rpcError) rui.cacheSet(CACHE_KEY, sys);
				apply(sys);
			}).finally(function () { refreshInFlight = null; });
			return refreshInFlight;
		}

		var pageRoot = E('div', { 'class': 'bcm-rnr-page' }, [
			headerSlot, alertSlot, msgSlot, kpiSlot, clkSlot, infraSlot, bpcmSlot
		]);

		renderHeader({});
		var cached = rui.cacheGet(CACHE_KEY, 300000);
		if (cached) { try { apply(cached); } catch (e) {} }
		refresh();

		function stopPoll() {
			if (pollFn) { try { poll.remove(pollFn); } catch (e) {} pollFn = null; }
			if (typeof window !== 'undefined' && window.removeEventListener)
				window.removeEventListener('pagehide', stopPoll);
		}
		pollFn = function () {
			if (typeof document !== 'undefined') {
				if (document.hidden) return Promise.resolve();
				if (document.body && !document.body.contains(pageRoot)) { stopPoll(); return Promise.resolve(); }
			}
			return refresh();
		};
		poll.add(pollFn, POLL_SECONDS);
		window.addEventListener('pagehide', stopPoll, { once: true });
		return pageRoot;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
