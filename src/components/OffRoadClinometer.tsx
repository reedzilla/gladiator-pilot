import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  Compass,
  Crosshair,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import { useGladiator } from '../context/GladiatorContext';
import { playAlertChime } from '../lib/gladiator/telemetryLogger';

const CALIBRATION_STORAGE_KEY = 'gladiator_clinometer_zero_v1';
const HOLD_DURATION_MS = 1500;
const EMA_ALPHA = 0.2;
const SENSOR_UPDATE_INTERVAL_MS = 50;
const ROLLOVER_CHIME_COOLDOWN_MS = 6000;
const MAX_CLAMP_DEG = 45;

// Lifted Gladiator JT thresholds
const PITCH_WARN_DEG = 20;
const PITCH_DANGER_DEG = 30;
const ROLL_WARN_DEG = 18;
const ROLL_DANGER_DEG = 25;

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface ClinometerCalibration {
  zeroPitch: number;
  zeroRoll: number;
  refUp?: Vec3;
  gravitySign?: 1 | -1;
  calibratedAt: number;
}

export interface OffRoadClinometerProps {
  /** Optional vehicle speed override; defaults to live speedMph from GladiatorContext. */
  speedMph?: number | null;
  /** Whether audible danger chimes are permitted (honors Cockpit mute / silence). */
  audioAlertsOn?: boolean;
}

function getScreenOrientationAngle(): 0 | 90 | 180 | 270 {
  if (typeof window === 'undefined') return 0;
  const raw =
    window.screen?.orientation?.angle ??
    (window as unknown as { orientation?: number }).orientation ??
    0;
  const norm = ((Math.round(raw / 90) * 90) % 360 + 360) % 360;
  if (norm === 90 || norm === 180 || norm === 270) return norm;
  return 0;
}

/**
 * Transform hardware-axis acceleration vector into screen-aligned coordinates:
 * +x = screen right, +y = screen up, +z = out of screen toward driver.
 */
function deviceToScreenVec(ax: number, ay: number, az: number, angle: 0 | 90 | 180 | 270): Vec3 {
  switch (angle) {
    case 90:
      return { x: -ay, y: ax, z: az };
    case 180:
      return { x: -ax, y: -ay, z: az };
    case 270:
      return { x: ay, y: -ax, z: az };
    default:
      return { x: ax, y: ay, z: az };
  }
}

function mapOrientationAxes(beta: number, gamma: number, angle: 0 | 90 | 180 | 270): {
  pitch: number;
  roll: number;
} {
  switch (angle) {
    case 90:
      return { pitch: -gamma, roll: beta };
    case 180:
      return { pitch: -beta, roll: -gamma };
    case 270:
      return { pitch: gamma, roll: -beta };
    default:
      return { pitch: beta, roll: gamma };
  }
}

function normalizeVec(v: Vec3): Vec3 | null {
  const len = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(len) || len < 1e-4) return null;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function dotVec(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function crossVec(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

/**
 * Compute gimbal-lock-free vehicle pitch & roll (degrees) from a live screen-aligned gravity
 * vector against a calibrated vehicle-level UP unit vector (works flat, tilted, or upright 90°).
 */
function computeAnglesFromGravity(
  screenAccel: Vec3,
  refUp: Vec3,
  gravitySign: 1 | -1
): { pitch: number; roll: number } | null {
  const unitLive = normalizeVec({
    x: screenAccel.x * gravitySign,
    y: screenAccel.y * gravitySign,
    z: screenAccel.z * gravitySign,
  });
  if (!unitLive) return null;

  const u = normalizeVec(refUp);
  if (!u) return null;

  // Orthonormal vehicle right axis perpendicular to calibrated UP (gram-schmidt from screen +x)
  const rRaw: Vec3 = {
    x: 1 - u.x * u.x,
    y: -u.x * u.y,
    z: -u.x * u.z,
  };
  const r = normalizeVec(rRaw) ?? { x: 0, y: 1, z: 0 };
  // Vehicle forward axis = u x r (into screen for upright dash mount; screen-top for flat console)
  const f = normalizeVec(crossVec(u, r));
  if (!f) return null;

  const vu = dotVec(unitLive, u);
  const vf = dotVec(unitLive, f);
  const vr = dotVec(unitLive, r);

  const pitchDenom = vu >= 0 ? Math.hypot(vu, vr) : -Math.hypot(vu, vr);
  const rollDenom = vu >= 0 ? Math.hypot(vu, vf) : -Math.hypot(vu, vf);

  const pitch = Math.atan2(vf, pitchDenom) * (180 / Math.PI);
  const roll = Math.atan2(-vr, rollDenom) * (180 / Math.PI);
  return { pitch, roll };
}

function loadSavedCalibration(): ClinometerCalibration | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(CALIBRATION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ClinometerCalibration>;
    if (typeof parsed.zeroPitch !== 'number' || typeof parsed.zeroRoll !== 'number') return null;
    const refUp =
      parsed.refUp &&
      typeof parsed.refUp.x === 'number' &&
      typeof parsed.refUp.y === 'number' &&
      typeof parsed.refUp.z === 'number'
        ? parsed.refUp
        : undefined;
    const gravitySign =
      parsed.gravitySign === 1 || parsed.gravitySign === -1 ? parsed.gravitySign : undefined;
    return {
      zeroPitch: parsed.zeroPitch,
      zeroRoll: parsed.zeroRoll,
      refUp,
      gravitySign,
      calibratedAt: typeof parsed.calibratedAt === 'number' ? parsed.calibratedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

function saveCalibration(cal: ClinometerCalibration | null): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (cal === null) {
      window.localStorage.removeItem(CALIBRATION_STORAGE_KEY);
    } else {
      window.localStorage.setItem(CALIBRATION_STORAGE_KEY, JSON.stringify(cal));
    }
  } catch {
    // Ignore private browsing / quota failures
  }
}

function supportsPermissionRequest(): boolean {
  const hasMotionReq =
    typeof DeviceMotionEvent !== 'undefined' &&
    typeof (DeviceMotionEvent as unknown as { requestPermission?: unknown }).requestPermission ===
      'function';
  const hasOrientReq =
    typeof DeviceOrientationEvent !== 'undefined' &&
    typeof (DeviceOrientationEvent as unknown as { requestPermission?: unknown })
      .requestPermission === 'function';
  return hasMotionReq || hasOrientReq;
}

export const OffRoadClinometer: React.FC<OffRoadClinometerProps> = ({
  speedMph: speedMphProp,
  audioAlertsOn = true,
}) => {
  const { speedMph: ctxSpeedMph } = useGladiator();
  const effectiveSpeedMph = speedMphProp !== undefined ? speedMphProp : ctxSpeedMph;
  const isMoving = effectiveSpeedMph !== null && effectiveSpeedMph > 0.5;

  const pitchSliderId = useId();
  const rollSliderId = useId();

  const [calibration, setCalibration] = useState<ClinometerCalibration | null>(() =>
    loadSavedCalibration()
  );
  const [livePitch, setLivePitch] = useState<number | null>(null);
  const [liveRoll, setLiveRoll] = useState<number | null>(null);
  const [sensorActive, setSensorActive] = useState<boolean>(false);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [permissionGrantedPending, setPermissionGrantedPending] = useState<boolean>(false);

  // Separate bench-test simulation state so Test Tilt never pollutes live calibration or trail peaks
  const [showBenchSliders, setShowBenchSliders] = useState<boolean>(false);
  const [simPitch, setSimPitch] = useState<number>(0);
  const [simRoll, setSimRoll] = useState<number>(0);

  // Peak trail angles (real sensor only)
  const [peakPitch, setPeakPitch] = useState<number>(0);
  const [peakRoll, setPeakRoll] = useState<number>(0);

  // 1.5s press-and-hold safety zeroing state
  const [holdProgress, setHoldProgress] = useState<number>(0);
  const [keyboardConfirmPending, setKeyboardConfirmPending] = useState<boolean>(false);
  const holdStartRef = useRef<number | null>(null);
  const holdRafRef = useRef<number | null>(null);
  const keyboardConfirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Refs for sensor pipeline (zero effect churn)
  const calibrationRef = useRef<ClinometerCalibration | null>(calibration);
  const showBenchRef = useRef<boolean>(showBenchSliders);
  const motionActiveRef = useRef<boolean>(false);
  const lastRawGravityRef = useRef<Vec3 | null>(null);
  const lastRawOrientRef = useRef<{ pitch: number; roll: number }>({ pitch: 0, roll: 0 });
  const smoothedPitchRef = useRef<number | null>(null);
  const smoothedRollRef = useRef<number | null>(null);
  const lastEmitAtRef = useRef<number>(0);
  const lastTiltChimeAtRef = useRef<number>(0);

  useEffect(() => {
    calibrationRef.current = calibration;
  }, [calibration]);

  useEffect(() => {
    showBenchRef.current = showBenchSliders;
  }, [showBenchSliders]);

  const ingestSmoothedSample = useCallback((rawPitchDeg: number, rawRollDeg: number) => {
    setSensorActive(true);
    setPermissionGrantedPending(false);
    setPermissionError(null);

    if (showBenchRef.current) return;

    const now = Date.now();
    if (now - lastEmitAtRef.current < SENSOR_UPDATE_INTERVAL_MS) return;
    lastEmitAtRef.current = now;

    const nextPitch =
      smoothedPitchRef.current === null
        ? rawPitchDeg
        : smoothedPitchRef.current + EMA_ALPHA * (rawPitchDeg - smoothedPitchRef.current);
    const nextRoll =
      smoothedRollRef.current === null
        ? rawRollDeg
        : smoothedRollRef.current + EMA_ALPHA * (rawRollDeg - smoothedRollRef.current);

    smoothedPitchRef.current = nextPitch;
    smoothedRollRef.current = nextRoll;

    setLivePitch(nextPitch);
    setLiveRoll(nextRoll);

    const absP = Math.round(Math.abs(nextPitch));
    const absR = Math.round(Math.abs(nextRoll));
    setPeakPitch((prev) => (absP > prev ? absP : prev));
    setPeakRoll((prev) => (absR > prev ? absR : prev));
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleMotion = (e: DeviceMotionEvent) => {
      const acc = e.accelerationIncludingGravity;
      if (!acc || acc.x === null || acc.y === null || acc.z === null) return;
      const mag = Math.hypot(acc.x, acc.y, acc.z);
      if (!Number.isFinite(mag) || mag < 2.0) return;

      motionActiveRef.current = true;
      const angle = getScreenOrientationAngle();
      const screenVec = deviceToScreenVec(acc.x, acc.y, acc.z, angle);
      lastRawGravityRef.current = screenVec;

      const cal = calibrationRef.current;
      let refUp: Vec3;
      let sign: 1 | -1;

      if (cal?.refUp && cal.gravitySign) {
        refUp = cal.refUp;
        sign = cal.gravitySign;
      } else {
        // Default uncalibrated reference: auto-select upright dash mount vs flat console
        sign = screenVec.y + screenVec.z < 0 ? -1 : 1;
        refUp =
          Math.abs(screenVec.y) >= Math.abs(screenVec.z)
            ? { x: 0, y: 1, z: 0 }
            : { x: 0, y: 0, z: 1 };
      }

      const computed = computeAnglesFromGravity(screenVec, refUp, sign);
      if (computed) {
        ingestSmoothedSample(computed.pitch, computed.roll);
      }
    };

    const handleOrientation = (e: DeviceOrientationEvent) => {
      if (e.beta === null && e.gamma === null) return;
      const angle = getScreenOrientationAngle();
      const mapped = mapOrientationAxes(e.beta ?? 0, e.gamma ?? 0, angle);
      lastRawOrientRef.current = mapped;

      // Prefer 3D gravity vector when DeviceMotion is actively delivering samples
      if (motionActiveRef.current) return;

      const cal = calibrationRef.current;
      const pitch = mapped.pitch - (cal?.zeroPitch ?? 0);
      const roll = mapped.roll - (cal?.zeroRoll ?? 0);
      ingestSmoothedSample(pitch, roll);
    };

    if (typeof DeviceMotionEvent !== 'undefined') {
      window.addEventListener('devicemotion', handleMotion);
    }
    if (typeof DeviceOrientationEvent !== 'undefined') {
      window.addEventListener('deviceorientation', handleOrientation);
    }

    return () => {
      if (typeof DeviceMotionEvent !== 'undefined') {
        window.removeEventListener('devicemotion', handleMotion);
      }
      if (typeof DeviceOrientationEvent !== 'undefined') {
        window.removeEventListener('deviceorientation', handleOrientation);
      }
    };
  }, [ingestSmoothedSample]);

  const requestGyroPermission = async () => {
    setPermissionError(null);
    let grantedAny = false;
    let deniedAny = false;

    try {
      if (typeof DeviceMotionEvent !== 'undefined') {
        const DME = DeviceMotionEvent as unknown as {
          requestPermission?: () => Promise<'granted' | 'denied'>;
        };
        if (typeof DME.requestPermission === 'function') {
          const res = await DME.requestPermission();
          if (res === 'granted') grantedAny = true;
          else deniedAny = true;
        }
      }

      if (typeof DeviceOrientationEvent !== 'undefined') {
        const DOE = DeviceOrientationEvent as unknown as {
          requestPermission?: () => Promise<'granted' | 'denied'>;
        };
        if (typeof DOE.requestPermission === 'function') {
          const res = await DOE.requestPermission();
          if (res === 'granted') grantedAny = true;
          else deniedAny = true;
        }
      }

      if (grantedAny) {
        setPermissionGrantedPending(true);
      } else if (deniedAny) {
        setPermissionError('Motion sensor denied — check Safari Settings & HTTPS');
      }
    } catch {
      setPermissionError('Motion sensor denied — check Safari Settings & HTTPS');
    }
  };

  const commitZeroCalibration = useCallback(() => {
    if (isMoving || !sensorActive || showBenchSliders) return;
    const orient = lastRawOrientRef.current;
    const rawG = lastRawGravityRef.current;

    let nextCal: ClinometerCalibration;
    if (motionActiveRef.current && rawG) {
      const sign: 1 | -1 = rawG.y + rawG.z < 0 ? -1 : 1;
      const refUp = normalizeVec({
        x: rawG.x * sign,
        y: rawG.y * sign,
        z: rawG.z * sign,
      });
      nextCal = {
        zeroPitch: orient.pitch,
        zeroRoll: orient.roll,
        refUp: refUp ?? undefined,
        gravitySign: refUp ? sign : undefined,
        calibratedAt: Date.now(),
      };
    } else {
      nextCal = {
        zeroPitch: orient.pitch,
        zeroRoll: orient.roll,
        calibratedAt: Date.now(),
      };
    }

    setCalibration(nextCal);
    saveCalibration(nextCal);
    smoothedPitchRef.current = 0;
    smoothedRollRef.current = 0;
    setLivePitch(0);
    setLiveRoll(0);
    setKeyboardConfirmPending(false);
  }, [isMoving, sensorActive, showBenchSliders]);

  const cancelHold = useCallback(() => {
    if (holdRafRef.current !== null) {
      window.cancelAnimationFrame(holdRafRef.current);
      holdRafRef.current = null;
    }
    holdStartRef.current = null;
    setHoldProgress(0);
  }, []);

  useEffect(() => {
    return () => {
      if (holdRafRef.current !== null) window.cancelAnimationFrame(holdRafRef.current);
      if (keyboardConfirmTimerRef.current) clearTimeout(keyboardConfirmTimerRef.current);
    };
  }, []);

  // Cancel any in-progress hold immediately if vehicle starts moving or sensor stops
  useEffect(() => {
    if (isMoving || !sensorActive || showBenchSliders) {
      cancelHold();
      setKeyboardConfirmPending(false);
    }
  }, [cancelHold, isMoving, sensorActive, showBenchSliders]);

  const startHold = () => {
    if (isMoving || !sensorActive || showBenchSliders) return;
    cancelHold();
    holdStartRef.current = performance.now();

    const step = (now: number) => {
      if (holdStartRef.current === null) return;
      const elapsed = now - holdStartRef.current;
      const pct = Math.min(100, (elapsed / HOLD_DURATION_MS) * 100);
      setHoldProgress(pct);
      if (elapsed >= HOLD_DURATION_MS) {
        holdStartRef.current = null;
        holdRafRef.current = null;
        setHoldProgress(0);
        commitZeroCalibration();
      } else {
        holdRafRef.current = window.requestAnimationFrame(step);
      }
    };
    holdRafRef.current = window.requestAnimationFrame(step);
  };

  const handleZeroKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    if (isMoving || !sensorActive || showBenchSliders) return;
    if (keyboardConfirmPending) {
      if (keyboardConfirmTimerRef.current) clearTimeout(keyboardConfirmTimerRef.current);
      commitZeroCalibration();
    } else {
      setKeyboardConfirmPending(true);
      if (keyboardConfirmTimerRef.current) clearTimeout(keyboardConfirmTimerRef.current);
      keyboardConfirmTimerRef.current = setTimeout(() => {
        setKeyboardConfirmPending(false);
      }, 4000);
    }
  };

  const handleResetCalibration = () => {
    setCalibration(null);
    saveCalibration(null);
    smoothedPitchRef.current = null;
    smoothedRollRef.current = null;
  };

  const handleToggleBenchSliders = () => {
    setShowBenchSliders((prev) => {
      const next = !prev;
      if (!next) {
        setSimPitch(0);
        setSimRoll(0);
      }
      return next;
    });
  };

  const activeReading = showBenchSliders || (sensorActive && livePitch !== null && liveRoll !== null);
  const rawDisplayPitch = showBenchSliders ? simPitch : livePitch;
  const rawDisplayRoll = showBenchSliders ? simRoll : liveRoll;

  const clampedPitch =
    rawDisplayPitch === null
      ? 0
      : Math.max(-MAX_CLAMP_DEG, Math.min(MAX_CLAMP_DEG, Math.round(rawDisplayPitch)));
  const clampedRoll =
    rawDisplayRoll === null
      ? 0
      : Math.max(-MAX_CLAMP_DEG, Math.min(MAX_CLAMP_DEG, Math.round(rawDisplayRoll)));

  const absPitchRaw = rawDisplayPitch === null ? 0 : Math.abs(rawDisplayPitch);
  const absRollRaw = rawDisplayRoll === null ? 0 : Math.abs(rawDisplayRoll);

  const pitchText = !activeReading
    ? '—°'
    : absPitchRaw >= MAX_CLAMP_DEG
      ? `${MAX_CLAMP_DEG}°+`
      : `${Math.round(absPitchRaw)}°`;
  const rollText = !activeReading
    ? '—°'
    : absRollRaw >= MAX_CLAMP_DEG
      ? `${MAX_CLAMP_DEG}°+`
      : `${Math.round(absRollRaw)}°`;

  const gradePct = !activeReading
    ? null
    : Math.round(Math.tan((Math.min(MAX_CLAMP_DEG, absPitchRaw) * Math.PI) / 180) * 100);

  const pitchDanger = activeReading && absPitchRaw >= PITCH_DANGER_DEG;
  const pitchWarn = activeReading && !pitchDanger && absPitchRaw >= PITCH_WARN_DEG;

  const rollDanger = activeReading && absRollRaw >= ROLL_DANGER_DEG;
  const rollWarn = activeReading && !rollDanger && absRollRaw >= ROLL_WARN_DEG;

  // Throttled rollover / steep-grade audible chime every 6 seconds while in danger zone
  const isTiltDanger = pitchDanger || rollDanger;
  useEffect(() => {
    if (!audioAlertsOn || !isTiltDanger) return;
    const tryChime = () => {
      const now = Date.now();
      if (now - lastTiltChimeAtRef.current >= ROLLOVER_CHIME_COOLDOWN_MS) {
        lastTiltChimeAtRef.current = now;
        playAlertChime(true);
      }
    };
    tryChime();
    const timer = setInterval(tryChime, ROLLOVER_CHIME_COOLDOWN_MS);
    return () => clearInterval(timer);
  }, [audioAlertsOn, isTiltDanger]);

  const canZero = sensorActive && !isMoving && !showBenchSliders;
  const zeroDisabledTitle = isMoving
    ? 'Stop vehicle (<0.5 MPH) before zeroing dash mount'
    : showBenchSliders
      ? 'Close Test Tilt before zeroing dash mount'
      : !sensorActive
        ? 'Waiting for live phone motion sensor'
        : 'Press and hold 1.5s to zero your dash mount to 0° Pitch / 0° Roll';

  const statusBadge = showBenchSliders
    ? {
        label: 'TEST SIMULATION',
        cls: 'border-sky-500/45 bg-sky-500/15 text-sky-200',
      }
    : sensorActive
      ? {
          label: 'MEMS GYRO LIVE',
          cls: 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200',
        }
      : {
          label: 'GYRO INACTIVE',
          cls: 'border-slate-700/80 bg-slate-900/80 text-slate-300',
        };

  return (
    <div className="uconnect-card rounded-2xl border border-slate-800/90 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Compass className="h-4 w-4 text-orange-400" aria-hidden="true" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
            Uconnect Pitch &amp; Roll Inclinometer
          </h3>
          <span
            className={`rounded border px-2 py-0.5 font-mono text-[10px] font-bold ${statusBadge.cls}`}
          >
            {statusBadge.label}
          </span>
          {calibration && (
            <button
              type="button"
              onClick={handleResetCalibration}
              title="Mount zero calibration saved — tap to reset"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 font-mono text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-500/20"
            >
              <span>Zeroed</span>
              <span className="text-emerald-400">·</span>
              <span className="underline decoration-emerald-400/70 underline-offset-2">Reset</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!sensorActive && supportsPermissionRequest() && (
            <button
              type="button"
              onClick={requestGyroPermission}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-orange-500/55 bg-orange-500/15 px-3 py-1.5 text-xs font-bold text-orange-200 transition hover:bg-orange-500/25"
            >
              Enable Phone Gyro
            </button>
          )}

          <button
            type="button"
            disabled={!canZero}
            onPointerDown={startHold}
            onPointerUp={cancelHold}
            onPointerLeave={cancelHold}
            onPointerCancel={cancelHold}
            onKeyDown={handleZeroKeyDown}
            title={zeroDisabledTitle}
            aria-label={
              keyboardConfirmPending
                ? 'Press Enter again to confirm zeroing dash mount'
                : 'Hold 1.5 seconds to zero dash mount'
            }
            className="relative inline-flex min-h-[44px] select-none items-center gap-1.5 overflow-hidden rounded-lg border border-slate-700 bg-slate-800/90 px-3 py-1.5 text-xs font-bold text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {holdProgress > 0 && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 left-0 bg-orange-500/35 transition-[width] duration-75"
                style={{ width: `${holdProgress}%` }}
              />
            )}
            <Crosshair className="relative z-10 h-3.5 w-3.5 text-orange-400" aria-hidden="true" />
            <span className="relative z-10">
              {holdProgress > 0
                ? `Hold… ${Math.ceil(((100 - holdProgress) / 100) * 1.5)}s`
                : keyboardConfirmPending
                  ? 'Confirm Zero'
                  : isMoving
                    ? 'Stop to Zero'
                    : 'Zero Dash Mount'}
            </span>
          </button>

          {(peakPitch > 0 || peakRoll > 0) && (
            <button
              type="button"
              onClick={() => {
                setPeakPitch(0);
                setPeakRoll(0);
              }}
              title="Reset recorded peak pitch and roll angles"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900/80 px-3 py-1.5 text-xs font-semibold text-slate-300 transition hover:bg-slate-800 hover:text-slate-100"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reset Peaks
            </button>
          )}

          <button
            type="button"
            onClick={handleToggleBenchSliders}
            aria-pressed={showBenchSliders}
            className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
              showBenchSliders
                ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
                : 'border-slate-700 bg-slate-900/80 text-slate-300 hover:bg-slate-800 hover:text-slate-100'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            {showBenchSliders ? 'Close Test' : 'Test Tilt'}
          </button>
        </div>
      </div>

      {permissionError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-red-500/50 bg-red-950/40 px-3.5 py-2.5 text-xs font-semibold text-red-200"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
          <span>{permissionError}</span>
        </div>
      )}

      {permissionGrantedPending && !sensorActive && !permissionError && (
        <div className="rounded-xl border border-sky-500/40 bg-sky-950/30 px-3.5 py-2 text-xs text-sky-200">
          Motion permission granted — waiting for live accelerometer/gyro events (requires mobile
          device sensors over HTTPS).
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* Side Pitch Inclinometer */}
        <div
          className={`flex flex-col items-start justify-between gap-4 rounded-xl border p-4 sm:flex-row sm:items-center ${
            pitchDanger
              ? 'border-red-500/70 bg-red-950/30'
              : pitchWarn
                ? 'border-amber-400/60 bg-amber-950/25'
                : 'border-slate-800/90 bg-slate-950/70'
          }`}
        >
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Pitch (Climb / Descent)
              </span>
              {peakPitch > 0 && (
                <span className="rounded border border-slate-700/80 bg-slate-900/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-300">
                  Peak {peakPitch >= MAX_CLAMP_DEG ? `${MAX_CLAMP_DEG}°+` : `${peakPitch}°`}
                </span>
              )}
            </div>
            <div
              className={`font-mono text-3xl font-extrabold ${
                pitchDanger ? 'text-red-300' : pitchWarn ? 'text-amber-300' : 'text-slate-100'
              }`}
            >
              {pitchText}{' '}
              <span className="text-xs font-bold text-orange-300">
                {!activeReading
                  ? 'INACTIVE'
                  : clampedPitch > 1
                    ? 'NOSE UP'
                    : clampedPitch < -1
                      ? 'NOSE DOWN'
                      : 'LEVEL'}
              </span>
            </div>
            <div className="flex items-center gap-1.5 font-mono text-xs text-slate-300">
              {pitchDanger ? (
                <>
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-400" aria-hidden="true" />
                  <span className="font-bold text-red-200">
                    STEEP GRADE LIMIT · {gradePct ?? 0}%
                  </span>
                </>
              ) : pitchWarn ? (
                <span className="font-semibold text-amber-200">
                  Steep Grade Caution · {gradePct ?? 0}%
                </span>
              ) : (
                <span className="text-slate-400">
                  Slope Grade:{' '}
                  <strong className="text-slate-200">
                    {gradePct !== null ? `${gradePct}%` : '—'}
                  </strong>
                </span>
              )}
            </div>
          </div>

          {/* Rotating Side Gladiator JT Silhouette — positive clockwise pitch tilts left-facing hood UP */}
          <svg
            viewBox="0 0 130 86"
            className="h-20 w-32 shrink-0 self-center"
            aria-hidden="true"
          >
            <circle
              cx="65"
              cy="43"
              r="38"
              fill="#0a0e14"
              stroke="#1e293b"
              strokeWidth="2"
              strokeDasharray="3 3"
            />
            <line x1="18" y1="43" x2="112" y2="43" stroke="#334155" strokeWidth="1" />
            <g transform={`rotate(${clampedPitch} 65 43)`}>
              {/* Ground Horizon under tires */}
              <line
                x1="22"
                y1="56"
                x2="108"
                y2="56"
                stroke={pitchDanger ? '#ef4444' : pitchWarn ? '#f59e0b' : '#f97316'}
                strokeWidth="1.8"
              />
              {/* JT Pickup Body + Bed (left-facing front hood at x=30..50) */}
              <path
                d="M30 48 L34 38 L50 38 L57 29 L78 29 L78 39 L100 39 L100 48 Z"
                fill="#1e293b"
                stroke={pitchDanger ? '#ef4444' : pitchWarn ? '#f59e0b' : '#f97316'}
                strokeWidth="1.6"
              />
              {/* Front & Rear 35" Tires */}
              <circle cx="43" cy="50" r="6.5" fill="#090c10" stroke="#e2e8f0" strokeWidth="2" />
              <circle cx="88" cy="50" r="6.5" fill="#090c10" stroke="#e2e8f0" strokeWidth="2" />
            </g>
          </svg>
        </div>

        {/* Rear Roll / Camber Inclinometer */}
        <div
          className={`flex flex-col items-start justify-between gap-4 rounded-xl border p-4 sm:flex-row sm:items-center ${
            rollDanger
              ? 'border-red-500/70 bg-red-950/30'
              : rollWarn
                ? 'border-amber-400/60 bg-amber-950/25'
                : 'border-slate-800/90 bg-slate-950/70'
          }`}
        >
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Roll (Side Camber)
              </span>
              {peakRoll > 0 && (
                <span className="rounded border border-slate-700/80 bg-slate-900/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-300">
                  Peak {peakRoll >= MAX_CLAMP_DEG ? `${MAX_CLAMP_DEG}°+` : `${peakRoll}°`}
                </span>
              )}
            </div>
            <div
              className={`font-mono text-3xl font-extrabold ${
                rollDanger ? 'text-red-300' : rollWarn ? 'text-amber-300' : 'text-slate-100'
              }`}
            >
              {rollText}{' '}
              <span className="text-xs font-bold text-sky-300">
                {!activeReading
                  ? 'INACTIVE'
                  : clampedRoll > 1
                    ? 'RIGHT'
                    : clampedRoll < -1
                      ? 'LEFT'
                      : 'LEVEL'}
              </span>
            </div>
            <div className="flex items-center gap-1.5 font-mono text-xs text-slate-300">
              {rollDanger ? (
                <>
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-400" aria-hidden="true" />
                  <span className="font-bold text-red-200">SIDE-SLOPE ROLLOVER RISK</span>
                </>
              ) : rollWarn ? (
                <span className="font-semibold text-amber-200">Caution · High Off-Camber</span>
              ) : !activeReading ? (
                <span className="text-slate-400">Move device or open Test Tilt</span>
              ) : (
                <span className="text-slate-400">Safe Track Stability</span>
              )}
            </div>
          </div>

          {/* Rotating Rear Gladiator Axle/Cab Silhouette */}
          <svg
            viewBox="0 0 130 86"
            className="h-20 w-32 shrink-0 self-center"
            aria-hidden="true"
          >
            <circle
              cx="65"
              cy="43"
              r="38"
              fill="#0a0e14"
              stroke="#1e293b"
              strokeWidth="2"
              strokeDasharray="3 3"
            />
            <line x1="18" y1="43" x2="112" y2="43" stroke="#334155" strokeWidth="1" />
            <g transform={`rotate(${clampedRoll} 65 43)`}>
              <line
                x1="25"
                y1="58"
                x2="105"
                y2="58"
                stroke={rollDanger ? '#ef4444' : rollWarn ? '#f59e0b' : '#38bdf8'}
                strokeWidth="1.8"
              />
              {/* Rear Cab + Bed Tailgate */}
              <rect
                x="45"
                y="26"
                width="40"
                height="22"
                rx="3"
                fill="#1e293b"
                stroke={rollDanger ? '#ef4444' : rollWarn ? '#f59e0b' : '#38bdf8'}
                strokeWidth="1.6"
              />
              {/* Dana 44 Wide-Track Rear Tires */}
              <rect x="39" y="42" width="8" height="15" rx="2" fill="#e2e8f0" />
              <rect x="83" y="42" width="8" height="15" rx="2" fill="#e2e8f0" />
              {/* Pumpkin / Diff */}
              <circle cx="65" cy="50" r="4" fill="#f97316" />
            </g>
          </svg>
        </div>
      </div>

      {showBenchSliders && (
        <div className="grid grid-cols-1 gap-4 border-t border-slate-800/80 pt-3 sm:grid-cols-2">
          <div>
            <div className="flex justify-between font-mono text-xs text-slate-300">
              <label htmlFor={pitchSliderId} className="font-semibold">
                Simulate Pitch (Warn {PITCH_WARN_DEG}° / Limit {PITCH_DANGER_DEG}°)
              </label>
              <span className="font-bold text-orange-300">{simPitch}°</span>
            </div>
            <input
              id={pitchSliderId}
              type="range"
              min={-45}
              max={45}
              value={simPitch}
              onChange={(e) => setSimPitch(parseInt(e.target.value, 10))}
              className="w-full accent-orange-500"
            />
          </div>
          <div>
            <div className="flex justify-between font-mono text-xs text-slate-300">
              <label htmlFor={rollSliderId} className="font-semibold">
                Simulate Roll (Warn {ROLL_WARN_DEG}° / Limit {ROLL_DANGER_DEG}°)
              </label>
              <span className="font-bold text-sky-300">{simRoll}°</span>
            </div>
            <input
              id={rollSliderId}
              type="range"
              min={-45}
              max={45}
              value={simRoll}
              onChange={(e) => setSimRoll(parseInt(e.target.value, 10))}
              className="w-full accent-sky-500"
            />
          </div>
        </div>
      )}
    </div>
  );
};
