import { EcoDieselSnapshot } from './ecodieselPids';

export interface LoggedTelemetryRow extends EcoDieselSnapshot {
  gpsMph: number | null;
}

/**
 * Single source of truth for Stage 2 & Stock 3.0L EcoDiesel gauge colors and cabin alerts.
 */
export const VITAL_THRESHOLDS = {
  rpm: { warn: 4000, critical: 4400 },
  boostStage2: { warn: 34, critical: 39 },
  boostStock: { warn: 26, critical: 30 },
  egt1: { warn: 1275, critical: 1400 },
  coolant: { warn: 225, critical: 242 },
  oil: { warn: 240, critical: 255 },
  trans: { warn: 220, critical: 238 },
  dpfSoot: { warn: 75, critical: 90 },
  dpfDiffPsi: { warn: 3.5, critical: 5.0 },
  battery: { criticalLow: 11.5, warnLow: 11.8, runningAltLow: 12.5, high: 15.2 },
} as const;

export function exportTelemetryCsv(rows: LoggedTelemetryRow[]): string {
  const header = [
    'iso_time',
    'elapsed_sec',
    'rpm',
    'obd_mph',
    'gps_mph',
    'boost_psi',
    'egt1_pre_turbo_f',
    'rail_pressure_psi',
    'engine_load_pct',
    'intake_iat_f',
    'coolant_f',
    'oil_temp_f',
    'trans_8hp75_f',
    'battery_volts',
    'dpf_soot_pct',
    'egt2_doc_out_f',
    'egt3_dpf_in_f',
    'egt4_dpf_out_f',
    'dpf_diff_psi',
    'regen_active',
    'odometer_mi',
    'baro_kpa',
  ].join(',');

  if (rows.length === 0) return header + '\n';
  const t0 = rows[0].updatedAt;

  const lines = rows.map((r) => {
    const iso = new Date(r.updatedAt).toISOString();
    const elapsed = ((r.updatedAt - t0) / 1000).toFixed(2);
    const vals = [
      iso,
      elapsed,
      r.rpm ?? '',
      r.speedMph ?? '',
      r.gpsMph ?? '',
      r.boostPsi ?? '',
      r.egt1PreTurboF ?? '',
      r.railPressurePsi ?? '',
      r.engineLoadPct ?? '',
      r.intakeTempF ?? '',
      r.coolantF ?? '',
      r.oilTempF ?? '',
      r.transFluidF ?? '',
      r.batteryVolts ?? '',
      r.dpfSootPct ?? '',
      r.egt2DocOutF ?? '',
      r.egt3DpfInF ?? '',
      r.egt4DpfOutF ?? '',
      r.dpfDiffPsi ?? '',
      r.regenActive === null ? '' : r.regenActive ? 1 : 0,
      r.odometerMi ?? '',
      r.baroKpa ?? '',
    ];
    return vals.join(',');
  });

  return [header, ...lines].join('\n');
}

export interface Stage2AlertItem {
  id: string;
  severity: 'warn' | 'critical';
  message: string;
}

export function evaluateStage2Alerts(snap: EcoDieselSnapshot | null): Stage2AlertItem[] {
  if (!snap) return [];
  const alerts: Stage2AlertItem[] = [];

  if (snap.egt1PreTurboF !== null) {
    if (snap.egt1PreTurboF >= VITAL_THRESHOLDS.egt1.critical) {
      alerts.push({
        id: 'egt1_crit',
        severity: 'critical',
        message: `CRITICAL EGT 1 (${snap.egt1PreTurboF}°F >= ${VITAL_THRESHOLDS.egt1.critical.toLocaleString()}°F) — Lift throttle / downshift!`,
      });
    } else if (snap.egt1PreTurboF >= VITAL_THRESHOLDS.egt1.warn) {
      alerts.push({
        id: 'egt1_warn',
        severity: 'warn',
        message: `High Pre-Turbo EGT 1 (${snap.egt1PreTurboF}°F) — Heavy grade/tow thermal load`,
      });
    }
  }

  if (snap.oilTempF !== null && snap.oilTempF >= VITAL_THRESHOLDS.oil.warn) {
    const crit = snap.oilTempF >= VITAL_THRESHOLDS.oil.critical;
    alerts.push({
      id: crit ? 'oil_crit' : 'oil_warn',
      severity: crit ? 'critical' : 'warn',
      message: crit
        ? `CRITICAL 3.0D Oil Temp (${snap.oilTempF}°F) — Reduce load / downshift to raise oil flow!`
        : `3.0D Oil Temp Climbing (${snap.oilTempF}°F) — Watch grade load`,
    });
  }

  if (snap.transFluidF !== null && snap.transFluidF >= VITAL_THRESHOLDS.trans.warn) {
    const crit = snap.transFluidF >= VITAL_THRESHOLDS.trans.critical;
    alerts.push({
      id: 'tft_warn',
      severity: crit ? 'critical' : 'warn',
      message: crit
        ? `CRITICAL 8HP75 Trans Fluid (${snap.transFluidF}°F) — Shift to Park/Neutral & idle to cool!`
        : `8HP75 Trans Fluid Hot (${snap.transFluidF}°F) — Ease load or lock lower gear`,
    });
  }

  if (snap.coolantF !== null && snap.coolantF >= VITAL_THRESHOLDS.coolant.warn) {
    const crit = snap.coolantF >= VITAL_THRESHOLDS.coolant.critical;
    alerts.push({
      id: 'ect_warn',
      severity: crit ? 'critical' : 'warn',
      message: crit
        ? `CRITICAL 3.0D Coolant (${snap.coolantF}°F) — Pull over / engage Trail Box Fan Override!`
        : `3.0D Coolant Hot (${snap.coolantF}°F) — Consider Trail Box Fan Override`,
    });
  }

  if (snap.dpfSootPct !== null && snap.dpfSootPct >= VITAL_THRESHOLDS.dpfSoot.warn) {
    const crit = snap.dpfSootPct >= VITAL_THRESHOLDS.dpfSoot.critical;
    alerts.push({
      id: crit ? 'dpf_crit' : 'dpf_warn',
      severity: crit ? 'critical' : 'warn',
      message: crit
        ? `DPF Soot Critical (${snap.dpfSootPct}%) — Drive 40+ mph steadily to complete regen`
        : `DPF Soot High (${snap.dpfSootPct}%) — Plan a 20-min highway drive`,
    });
  }

  if (snap.dpfDiffPsi !== null && snap.dpfDiffPsi >= VITAL_THRESHOLDS.dpfDiffPsi.warn) {
    alerts.push({
      id: 'dpf_diff_warn',
      severity: snap.dpfDiffPsi >= VITAL_THRESHOLDS.dpfDiffPsi.critical ? 'critical' : 'warn',
      message: `High DPF Backpressure (${snap.dpfDiffPsi.toFixed(2)} PSI) — Check exhaust restriction`,
    });
  }

  if (snap.batteryVolts !== null) {
    if (snap.batteryVolts < VITAL_THRESHOLDS.battery.warnLow) {
      alerts.push({
        id: 'volt_warn',
        severity: snap.batteryVolts < VITAL_THRESHOLDS.battery.criticalLow ? 'critical' : 'warn',
        message: `Low Battery Voltage (${snap.batteryVolts.toFixed(1)}V < 11.8V) — Reduce winch/aux load & check alternator`,
      });
    } else if (snap.rpm !== null && snap.rpm > 550 && snap.batteryVolts < VITAL_THRESHOLDS.battery.runningAltLow) {
      alerts.push({
        id: 'alt_warn',
        severity: 'warn',
        message: `Alternator Low While Running (${snap.batteryVolts.toFixed(1)}V) — Check charging system`,
      });
    } else if (snap.batteryVolts > VITAL_THRESHOLDS.battery.high) {
      alerts.push({
        id: 'volt_high',
        severity: 'warn',
        message: `High Charging Voltage (${snap.batteryVolts.toFixed(1)}V > 15.2V) — Check voltage regulator`,
      });
    }
  }

  return alerts;
}

let sharedAudioCtx: AudioContext | null = null;

function getOrCreateAudioCtx(): AudioContext | null {
  try {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtx();
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function unlockAudioChime(): 'ready' | 'suspended' | 'unsupported' {
  const ctx = getOrCreateAudioCtx();
  if (!ctx) return 'unsupported';
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => undefined);
  }
  return ctx.state === 'running' ? 'ready' : 'suspended';
}

export function getAudioChimeState(): 'ready' | 'suspended' | 'unsupported' {
  if (typeof window === 'undefined') return 'unsupported';
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return 'unsupported';
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') return 'suspended';
  return sharedAudioCtx.state === 'running' ? 'ready' : 'suspended';
}

/**
 * Synthesize an audible in-cab alert chime via a shared Web Audio API context.
 * Critical alerts play a loud 3-pulse burst (plus haptic vibration on mobile); returns true if played.
 */
export function playAlertChime(critical = false): boolean {
  try {
    if (critical && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate([180, 90, 180]);
    }
    const ctx = getOrCreateAudioCtx();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => undefined);
      if (ctx.state === 'suspended') return false;
    }

    const now = ctx.currentTime;
    const pulses = critical ? [0, 0.17, 0.34] : [0];
    const peakGain = critical ? 0.38 : 0.22;
    const dur = critical ? 0.14 : 0.18;

    for (const offset of pulses) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = critical ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(critical ? 920 : 660, now + offset);
      gain.gain.setValueAtTime(peakGain, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.01);
    }
    return true;
  } catch {
    return false;
  }
}
