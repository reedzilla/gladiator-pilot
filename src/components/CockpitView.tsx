import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BatteryCharging,
  BellOff,
  CircleDot,
  Download,
  Eye,
  EyeOff,
  Flame,
  Gauge,
  LayoutGrid,
  Lock,
  Mountain,
  Navigation,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Thermometer,
  Trash2,
  Volume2,
  VolumeX,
  Wrench,
} from 'lucide-react';
import { useGladiator } from '../context/GladiatorContext';
import { EcoDieselSnapshot, pollEcoDieselFastFrame } from '../lib/gladiator/ecodieselPids';
import {
  evaluateStage2Alerts,
  exportTelemetryCsv,
  getAudioChimeState,
  LoggedTelemetryRow,
  playAlertChime,
  unlockAudioChime,
  VITAL_THRESHOLDS,
} from '../lib/gladiator/telemetryLogger';
import { ConfirmDialog } from './ConfirmDialog';
import { GarageLaunchpad } from './GarageLaunchpad';
import { OffRoadClinometer } from './OffRoadClinometer';

const LAYOUT_STORAGE_KEY = 'gladiator_cockpit_layout';
const SILENCE_DURATION_MS = 60_000;
const CHIME_COOLDOWN_MS = 8_000;

type CockpitLayoutMode = 'compact' | 'dials';

type AlwaysSlowKey =
  | 'intakeTempF'
  | 'coolantF'
  | 'oilTempF'
  | 'batteryVolts'
  | 'transFluidF'
  | 'odometerMi'
  | 'odometerSource';

type StockSlowKey = 'dpfSootPct' | 'dpfDiffPsi' | 'regenActive';
type SlowKey = AlwaysSlowKey | StockSlowKey;

function createEmptyMissCounts(): Record<SlowKey, number> {
  return {
    intakeTempF: 0,
    coolantF: 0,
    oilTempF: 0,
    batteryVolts: 0,
    transFluidF: 0,
    odometerMi: 0,
    odometerSource: 0,
    dpfSootPct: 0,
    dpfDiffPsi: 0,
    regenActive: 0,
  };
}

function getInitialLayoutMode(): CockpitLayoutMode {
  try {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
      if (saved === 'compact' || saved === 'dials') return saved;
      if (window.innerWidth < 768) return 'compact';
    }
  } catch {
    // Ignore storage failures
  }
  return 'dials';
}

function formatDurationMmSs(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface BatteryAssessment {
  tone: 'neutral' | 'ok' | 'warn' | 'danger';
  badge: string;
  detail: string;
}

function evaluateBatteryStatus(volts: number | null, rpm: number | null): BatteryAssessment {
  if (volts === null) {
    return { tone: 'neutral', badge: 'WAIT', detail: 'Awaiting voltage' };
  }
  const running = rpm !== null && rpm > 550;
  if (volts < VITAL_THRESHOLDS.battery.criticalLow) {
    return { tone: 'danger', badge: 'CRIT LOW', detail: 'Reduce aux/winch load' };
  }
  if (volts < VITAL_THRESHOLDS.battery.warnLow) {
    return { tone: 'warn', badge: 'LOW BATT', detail: 'Battery below 11.8V' };
  }
  if (volts > VITAL_THRESHOLDS.battery.high) {
    return { tone: 'warn', badge: 'HIGH VOLT', detail: 'Check voltage regulator' };
  }
  if (running && volts < VITAL_THRESHOLDS.battery.runningAltLow) {
    return { tone: 'warn', badge: 'ALT LOW', detail: 'Engine running · <13.0V' };
  }
  if (running) {
    return { tone: 'ok', badge: 'ALT OK', detail: 'Alternator charging' };
  }
  return { tone: 'ok', badge: 'KOEO OK', detail: 'Battery healthy' };
}

interface MiniSparklineProps {
  values: number[];
  color: string;
  minSpan?: number;
  warnLine?: number;
  label: string;
  unit?: string;
}

const MiniSparkline: React.FC<MiniSparklineProps> = ({
  values,
  color,
  minSpan = 1,
  warnLine,
  label,
  unit = '',
}) => {
  if (values.length < 2) return null;

  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  let lo = rawMin;
  let hi = rawMax;

  if (hi - lo < minSpan) {
    const mid = (lo + hi) / 2;
    lo = mid - minSpan / 2;
    hi = mid + minSpan / 2;
  }

  // Bring the warn reference line into view once readings climb close to it
  if (warnLine !== undefined && rawMax >= warnLine * 0.85 && hi < warnLine) {
    hi = warnLine + minSpan * 0.08;
  }

  const span = Math.max(1, hi - lo);
  const toY = (v: number) => 26 - ((v - lo) / span) * 22 - 2;

  const pts = values
    .map((v, idx) => {
      const x = (idx / (values.length - 1)) * 120;
      const y = toY(v);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const showWarnLine = warnLine !== undefined && warnLine >= lo && warnLine <= hi;
  const warnY = showWarnLine ? toY(warnLine) : null;
  const latest = values[values.length - 1];

  return (
    <svg
      role="img"
      aria-label={`${label} trend over last ${values.length} samples, latest ${latest.toLocaleString()}${unit}`}
      viewBox="0 0 120 28"
      className="mt-1.5 h-7 w-full overflow-visible"
    >
      {warnY !== null && (
        <line
          x1="0"
          y1={warnY.toFixed(1)}
          x2="120"
          y2={warnY.toFixed(1)}
          stroke="#f59e0b"
          strokeWidth="1"
          strokeDasharray="3 3"
          opacity="0.75"
        />
      )}
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={pts}
      />
    </svg>
  );
};

interface RadialDialProps {
  label: string;
  value: number | null;
  min: number;
  max: number;
  unit: string;
  decimals?: number;
  accent?: 'orange' | 'sky' | 'emerald';
  warnThreshold?: number;
  dangerThreshold?: number;
  subLabel?: string;
  onBadgeClick?: () => void;
  footer?: React.ReactNode;
}

const RadialDial: React.FC<RadialDialProps> = ({
  label,
  value,
  min,
  max,
  unit,
  decimals = 0,
  accent = 'orange',
  warnThreshold,
  dangerThreshold,
  subLabel,
  onBadgeClick,
  footer,
}) => {
  const radius = 58;
  const circumference = 2 * Math.PI * radius;
  // 240-degree sweep (2/3 of full circle)
  const arcLength = circumference * (240 / 360);
  const clamped = value === null ? min : Math.max(min, Math.min(max, value));
  const pct = value === null ? 0 : (clamped - min) / (max - min || 1);
  const filledLength = arcLength * pct;

  const isDanger = dangerThreshold !== undefined && value !== null && value >= dangerThreshold;
  const isWarn = !isDanger && warnThreshold !== undefined && value !== null && value >= warnThreshold;

  const strokeColor = isDanger
    ? '#ef4444'
    : isWarn
      ? '#facc15'
      : accent === 'sky'
        ? '#38bdf8'
        : accent === 'emerald'
          ? '#34d399'
          : '#f97316';

  return (
    <div
      className={`uconnect-card relative flex flex-col items-center justify-between rounded-2xl border p-5 transition-colors ${
        isDanger
          ? 'border-red-500/80 bg-red-950/20'
          : isWarn
            ? 'border-amber-400/65 bg-amber-950/15'
            : 'border-slate-800/90'
      }`}
    >
      <div className="flex w-full items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="truncate text-xs font-bold uppercase tracking-wider text-slate-300">
            {label}
          </span>
          {isDanger && (
            <span className="shrink-0 rounded border border-red-500/70 bg-red-500/20 px-1.5 py-0.5 font-mono text-[10px] font-extrabold text-red-200">
              LIMIT
            </span>
          )}
          {isWarn && (
            <span className="shrink-0 rounded border border-amber-400/70 bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-extrabold text-amber-200">
              WARN
            </span>
          )}
        </div>
        {subLabel &&
          (onBadgeClick ? (
            <button
              type="button"
              onClick={onBadgeClick}
              className="shrink-0 cursor-pointer rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-1 font-mono text-[10px] font-semibold text-slate-300 transition hover:border-orange-500/50 hover:text-orange-200"
            >
              {subLabel}
            </button>
          ) : (
            <span className="shrink-0 rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-300">
              {subLabel}
            </span>
          ))}
      </div>

      <div className="relative my-2 flex items-center justify-center">
        <svg
          width="156"
          height="136"
          viewBox="0 0 156 146"
          className="overflow-visible"
          aria-hidden="true"
        >
          {/* Background Track (rotated 150 deg so 240-deg arc sits symmetrically at top) */}
          <circle
            cx="78"
            cy="78"
            r={radius}
            fill="none"
            stroke="#1e2634"
            strokeWidth="11"
            strokeLinecap="round"
            strokeDasharray={`${arcLength} ${circumference}`}
            transform="rotate(150 78 78)"
          />
          {/* Active Swept Arc */}
          {value !== null && (
            <circle
              cx="78"
              cy="78"
              r={radius}
              fill="none"
              stroke={strokeColor}
              strokeWidth="11"
              strokeLinecap="round"
              strokeDasharray={`${Math.max(0.5, filledLength)} ${circumference}`}
              transform="rotate(150 78 78)"
              style={{
                transition: 'stroke-dasharray 260ms ease-out, stroke 200ms ease',
                filter: `drop-shadow(0 0 8px ${strokeColor}55)`,
              }}
            />
          )}
        </svg>

        {/* Center Digital Readout */}
        <div className="absolute inset-0 flex flex-col items-center justify-center pt-2">
          <span
            className={`font-mono text-3xl font-extrabold tracking-tight ${
              isDanger ? 'text-red-300' : isWarn ? 'text-amber-200' : 'text-slate-100'
            }`}
          >
            {value !== null ? value.toFixed(decimals) : '—'}
          </span>
          <span className="font-mono text-[11px] font-bold uppercase tracking-widest text-slate-400">
            {unit}
          </span>
        </div>
      </div>

      {footer && <div className="mt-1 w-full">{footer}</div>}
    </div>
  );
};

interface ThermalBarProps {
  label: string;
  tempF: number | null;
  peakF: number | null;
  normalMin: number;
  warnTemp: number;
  dangerTemp: number;
  maxScale?: number;
}

const ThermalBar: React.FC<ThermalBarProps> = ({
  label,
  tempF,
  peakF,
  normalMin,
  warnTemp,
  dangerTemp,
  maxScale = 270,
}) => {
  const minScale = 100;
  const pct =
    tempF === null
      ? 0
      : Math.max(2, Math.min(100, ((tempF - minScale) / (maxScale - minScale)) * 100));

  const warnPct = Math.max(0, Math.min(100, ((warnTemp - minScale) / (maxScale - minScale)) * 100));
  const dangerPct = Math.max(
    0,
    Math.min(100, ((dangerTemp - minScale) / (maxScale - minScale)) * 100)
  );

  const isDanger = tempF !== null && tempF >= dangerTemp;
  const isWarn = tempF !== null && !isDanger && tempF >= warnTemp;

  const status =
    tempF === null
      ? { text: 'WAIT', color: 'text-slate-400', fill: 'bg-slate-600' }
      : isDanger
        ? { text: 'HOT', color: 'text-red-300', fill: 'bg-red-500' }
        : isWarn
          ? { text: 'WARM / TOW', color: 'text-amber-300', fill: 'bg-amber-400' }
          : tempF < normalMin
            ? { text: 'WARMING', color: 'text-sky-300', fill: 'bg-sky-400' }
            : { text: 'OPTIMAL', color: 'text-emerald-300', fill: 'bg-emerald-400' };

  return (
    <div
      className={`rounded-xl border p-3.5 space-y-2.5 transition-colors ${
        isDanger
          ? 'border-red-500/75 bg-red-950/30'
          : isWarn
            ? 'border-amber-400/65 bg-amber-950/20'
            : 'border-slate-800/90 bg-slate-950/65'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-bold text-slate-200">{label}</div>
          <div className="mt-0.5 font-mono text-[11px] text-slate-400">
            Peak {peakF !== null ? `${peakF}°F` : '—'}
          </div>
        </div>
        <div className="text-right">
          <div
            className={`font-mono text-2xl font-extrabold leading-none ${
              isDanger ? 'text-red-300' : isWarn ? 'text-amber-200' : 'text-slate-100'
            }`}
          >
            {tempF !== null ? `${tempF}°F` : '—'}
          </div>
          <span className={`mt-1 inline-block font-mono text-[10px] font-bold ${status.color}`}>
            {status.text}
          </span>
        </div>
      </div>

      <div
        role="meter"
        aria-label={label}
        aria-valuemin={minScale}
        aria-valuemax={maxScale}
        aria-valuenow={tempF ?? undefined}
        aria-valuetext={
          tempF !== null ? `${tempF} degrees Fahrenheit, ${status.text}` : 'Waiting for sensor'
        }
        className="relative h-3 w-full overflow-hidden rounded-full bg-slate-800"
      >
        {tempF !== null && (
          <div
            className={`h-full rounded-full transition-all duration-300 ${status.fill}`}
            style={{ width: `${pct}%` }}
          />
        )}
        {/* Proportional Warn & Danger Tick Markers */}
        <span
          aria-hidden="true"
          title={`Warning threshold ${warnTemp}°F`}
          className="pointer-events-none absolute inset-y-0 w-0.5 bg-amber-300/90"
          style={{ left: `${warnPct}%` }}
        />
        <span
          aria-hidden="true"
          title={`Critical threshold ${dangerTemp}°F`}
          className="pointer-events-none absolute inset-y-0 w-0.5 bg-red-400"
          style={{ left: `${dangerPct}%` }}
        />
      </div>

      <div className="flex items-center justify-between font-mono text-[10px] text-slate-400">
        <span>{minScale}°F</span>
        <span>Opt {normalMin}°+</span>
        <span className="text-amber-300">Warn {warnTemp}°</span>
        <span className="text-red-300">Limit {dangerTemp}°</span>
      </div>
    </div>
  );
};

interface BatteryVitalCardProps {
  volts: number | null;
  rpm: number | null;
}

const BatteryVitalCard: React.FC<BatteryVitalCardProps> = ({ volts, rpm }) => {
  const assessment = evaluateBatteryStatus(volts, rpm);
  const minV = 10.5;
  const maxV = 16.0;
  const pct =
    volts === null ? 0 : Math.max(2, Math.min(100, ((volts - minV) / (maxV - minV)) * 100));
  const lowPct = ((VITAL_THRESHOLDS.battery.warnLow - minV) / (maxV - minV)) * 100;
  const highPct = ((VITAL_THRESHOLDS.battery.high - minV) / (maxV - minV)) * 100;

  const fillCls =
    assessment.tone === 'danger'
      ? 'bg-red-500'
      : assessment.tone === 'warn'
        ? 'bg-amber-400'
        : assessment.tone === 'ok'
          ? 'bg-emerald-400'
          : 'bg-slate-600';

  const badgeCls =
    assessment.tone === 'danger'
      ? 'text-red-300'
      : assessment.tone === 'warn'
        ? 'text-amber-300'
        : assessment.tone === 'ok'
          ? 'text-emerald-300'
          : 'text-slate-400';

  return (
    <div
      className={`rounded-xl border p-3.5 space-y-2.5 transition-colors ${
        assessment.tone === 'danger'
          ? 'border-red-500/75 bg-red-950/30'
          : assessment.tone === 'warn'
            ? 'border-amber-400/65 bg-amber-950/20'
            : 'border-slate-800/90 bg-slate-950/65'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-200">
            <BatteryCharging className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            <span>Battery / Alt</span>
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-slate-400">{assessment.detail}</div>
        </div>
        <div className="text-right">
          <div
            className={`font-mono text-2xl font-extrabold leading-none ${
              assessment.tone === 'danger'
                ? 'text-red-300'
                : assessment.tone === 'warn'
                  ? 'text-amber-200'
                  : 'text-slate-100'
            }`}
          >
            {volts !== null ? `${volts.toFixed(1)}V` : '—'}
          </div>
          <span className={`mt-1 inline-block font-mono text-[10px] font-bold ${badgeCls}`}>
            {assessment.badge}
          </span>
        </div>
      </div>

      <div
        role="meter"
        aria-label="Battery and Alternator Voltage"
        aria-valuemin={minV}
        aria-valuemax={maxV}
        aria-valuenow={volts ?? undefined}
        aria-valuetext={
          volts !== null ? `${volts.toFixed(1)} volts, ${assessment.detail}` : 'Waiting for reading'
        }
        className="relative h-3 w-full overflow-hidden rounded-full bg-slate-800"
      >
        {volts !== null && (
          <div
            className={`h-full rounded-full transition-all duration-300 ${fillCls}`}
            style={{ width: `${pct}%` }}
          />
        )}
        <span
          aria-hidden="true"
          title={`Low battery warning ${VITAL_THRESHOLDS.battery.warnLow}V`}
          className="pointer-events-none absolute inset-y-0 w-0.5 bg-amber-300/90"
          style={{ left: `${lowPct}%` }}
        />
        <span
          aria-hidden="true"
          title={`Overcharge warning ${VITAL_THRESHOLDS.battery.high}V`}
          className="pointer-events-none absolute inset-y-0 w-0.5 bg-red-400"
          style={{ left: `${highPct}%` }}
        />
      </div>

      <div className="flex items-center justify-between font-mono text-[10px] text-slate-400">
        <span className="text-red-300">&lt;{VITAL_THRESHOLDS.battery.criticalLow}V</span>
        <span>Alt {VITAL_THRESHOLDS.battery.runningAltLow}V+</span>
        <span className="text-amber-300">Max {VITAL_THRESHOLDS.battery.high}V</span>
      </div>
    </div>
  );
};

interface CompactVitalTileProps {
  label: string;
  valueText: string;
  unit?: string;
  subText: string;
  tone: 'neutral' | 'ok' | 'warn' | 'danger';
  badge?: string;
}

const CompactVitalTile: React.FC<CompactVitalTileProps> = ({
  label,
  valueText,
  unit,
  subText,
  tone,
  badge,
}) => {
  const cardCls =
    tone === 'danger'
      ? 'border-red-500/80 bg-red-950/30'
      : tone === 'warn'
        ? 'border-amber-400/70 bg-amber-950/20'
        : 'border-slate-800/90 bg-slate-950/75';

  const valCls =
    tone === 'danger'
      ? 'text-red-300'
      : tone === 'warn'
        ? 'text-amber-200'
        : 'text-slate-100';

  const badgeCls =
    tone === 'danger'
      ? 'border-red-500/70 bg-red-500/20 text-red-200'
      : tone === 'warn'
        ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
        : tone === 'ok'
          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
          : 'border-slate-700 bg-slate-900 text-slate-400';

  return (
    <div className={`uconnect-card flex flex-col justify-between rounded-xl border p-3.5 ${cardCls}`}>
      <div className="flex items-center justify-between gap-1.5">
        <span className="truncate text-[11px] font-bold uppercase tracking-wider text-slate-300">
          {label}
        </span>
        {badge && (
          <span
            className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${badgeCls}`}
          >
            {badge}
          </span>
        )}
      </div>
      <div className="my-1.5 flex items-baseline gap-1">
        <span className={`font-mono text-2xl font-extrabold tracking-tight sm:text-3xl ${valCls}`}>
          {valueText}
        </span>
        {unit && <span className="font-mono text-xs font-bold text-slate-400">{unit}</span>}
      </div>
      <div className="truncate font-mono text-[11px] text-slate-400">{subText}</div>
    </div>
  );
};

export const CockpitView: React.FC = () => {
  const {
    session,
    snifferRunning,
    updateLiveVitals,
    stage2DeleteMode,
    setStage2DeleteMode,
    telemetryData,
    setTelemetryData,
    telemetryPolling,
    setTelemetryPolling,
    telemetryRecording,
    setTelemetryRecording,
    recordedRows,
    appendRecordedRow,
    clearRecordedRows,
    peaks,
    updatePeaks,
    resetPeaks,
    egtHistory,
    railHistory,
    iatHistory,
    pushSparklineSample,
    baroKpa,
    setBaroKpa,
    awakeLocked,
    wakeLockStatus,
    pushToast,
    setActiveTab,
    batteryVolts,
  } = useGladiator();

  const [layoutMode, setLayoutMode] = useState<CockpitLayoutMode>(() => getInitialLayoutMode());
  const [pollError, setPollError] = useState<string | null>(null);
  const [confirmClearLogOpen, setConfirmClearLogOpen] = useState(false);

  // Live Phone GPS Speedo Cross-Check
  const [gpsEnabled, setGpsEnabled] = useState(false);
  const [gpsMph, setGpsMph] = useState<number | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const gpsMphRef = useRef<number | null>(null);

  // Audible Chime State & 60s Silence Window
  const [audioAlertsOn, setAudioAlertsOn] = useState(true);
  const [chimeState, setChimeState] = useState<'ready' | 'suspended' | 'unsupported'>(() =>
    getAudioChimeState()
  );
  const [silencedUntil, setSilencedUntil] = useState<number>(0);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const recordingRef = useRef<boolean>(telemetryRecording);
  const recStartAtRef = useRef<number>(
    recordedRows.length > 0 ? recordedRows[0].updatedAt : Date.now()
  );
  const audioAlertsOnRef = useRef<boolean>(audioAlertsOn);
  const silencedUntilRef = useRef<number>(silencedUntil);
  const lastChimeAtRef = useRef<number>(0);
  const baroKpaRef = useRef<number | null>(baroKpa);
  const latestSnapRef = useRef<EcoDieselSnapshot | null>(telemetryData);
  const lastGoodSlowRef = useRef<Partial<Pick<EcoDieselSnapshot, SlowKey>>>({});
  const slowMissCountRef = useRef<Record<SlowKey, number>>(createEmptyMissCounts());

  const loopActiveRef = useRef(false);
  const cycleCountRef = useRef(0);

  useEffect(() => {
    recordingRef.current = telemetryRecording;
  }, [telemetryRecording]);

  useEffect(() => {
    audioAlertsOnRef.current = audioAlertsOn;
  }, [audioAlertsOn]);

  useEffect(() => {
    silencedUntilRef.current = silencedUntil;
  }, [silencedUntil]);

  useEffect(() => {
    baroKpaRef.current = baroKpa;
  }, [baroKpa]);

  useEffect(() => {
    latestSnapRef.current = telemetryData;
  }, [telemetryData]);

  // Reset slow-sensor miss counters whenever session or Stage 2 profile switches
  useEffect(() => {
    slowMissCountRef.current = createEmptyMissCounts();
    lastGoodSlowRef.current = {};
    cycleCountRef.current = 0;
  }, [session, stage2DeleteMode]);

  // 1-second UI clock for active flight recorder elapsed timer or 60s alert silence countdown
  const needsSecondClock = telemetryRecording || silencedUntil > nowMs;
  useEffect(() => {
    if (!needsSecondClock) return;
    const timer = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (silencedUntilRef.current > 0 && current >= silencedUntilRef.current) {
        setSilencedUntil(0);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [needsSecondClock]);

  const ensureChimeUnlocked = useCallback(() => {
    const immediate = unlockAudioChime();
    setChimeState(immediate);
    if (immediate === 'suspended') {
      setTimeout(() => {
        setChimeState(getAudioChimeState());
      }, 120);
    }
  }, []);

  const handleToggleLayout = () => {
    setLayoutMode((prev) => {
      const next: CockpitLayoutMode = prev === 'compact' ? 'dials' : 'compact';
      try {
        window.localStorage.setItem(LAYOUT_STORAGE_KEY, next);
      } catch {
        // Ignore storage failures
      }
      return next;
    });
  };

  // Phone GPS Speedo Cross-Check watcher with explicit error reporting
  useEffect(() => {
    if (!gpsEnabled) {
      setGpsMph(null);
      setGpsError(null);
      gpsMphRef.current = null;
      return;
    }
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setGpsMph(null);
      gpsMphRef.current = null;
      setGpsError('GPS unsupported in this browser');
      return;
    }

    setGpsError(null);
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        setGpsError(null);
        if (pos.coords.speed !== null && Number.isFinite(pos.coords.speed) && pos.coords.speed >= 0) {
          const mph = Math.round(pos.coords.speed * 2.23694 * 10) / 10;
          setGpsMph(mph);
          gpsMphRef.current = mph;
        }
      },
      (err) => {
        setGpsMph(null);
        gpsMphRef.current = null;
        if (err.code === err.PERMISSION_DENIED) {
          setGpsError('GPS permission denied — allow location access');
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setGpsError('GPS signal unavailable — move to open sky');
        } else if (err.code === err.TIMEOUT) {
          setGpsError('GPS fix timed out — retrying…');
        } else {
          setGpsError(err.message || 'GPS unavailable');
        }
      },
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 }
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, [gpsEnabled]);

  const sampleOnce = useCallback(
    async (withSlowDids = true) => {
      if (!session) return;
      const snap = await pollEcoDieselFastFrame(
        session,
        withSlowDids,
        stage2DeleteMode,
        baroKpaRef.current
      );

      if (snap.baroKpa !== undefined && snap.baroKpa !== null) {
        baroKpaRef.current = snap.baroKpa;
        setBaroKpa(snap.baroKpa);
      }

      const prev = latestSnapRef.current;

      const resolveSlowField = <K extends SlowKey>(
        key: K,
        polledThisCycle: boolean
      ): EcoDieselSnapshot[K] => {
        if (!polledThisCycle) {
          return (prev?.[key] ?? null) as EcoDieselSnapshot[K];
        }
        const incoming = snap[key];
        if (incoming !== null && incoming !== undefined) {
          slowMissCountRef.current[key] = 0;
          lastGoodSlowRef.current[key] = incoming;
          return incoming;
        }
        slowMissCountRef.current[key] = (slowMissCountRef.current[key] ?? 0) + 1;
        // After 2+ consecutive slow-cycle misses, surface null (stale) instead of masking forever
        if (slowMissCountRef.current[key] >= 2) {
          lastGoodSlowRef.current[key] = null as EcoDieselSnapshot[K];
          return null as EcoDieselSnapshot[K];
        }
        return (prev?.[key] ?? lastGoodSlowRef.current[key] ?? null) as EcoDieselSnapshot[K];
      };

      const mergedSlow: Pick<EcoDieselSnapshot, SlowKey> = {
        intakeTempF: resolveSlowField('intakeTempF', withSlowDids),
        coolantF: resolveSlowField('coolantF', withSlowDids),
        oilTempF: resolveSlowField('oilTempF', withSlowDids),
        batteryVolts: resolveSlowField('batteryVolts', withSlowDids),
        transFluidF: resolveSlowField('transFluidF', withSlowDids),
        odometerMi: resolveSlowField('odometerMi', withSlowDids),
        odometerSource: resolveSlowField('odometerSource', withSlowDids),
        dpfSootPct: stage2DeleteMode ? null : resolveSlowField('dpfSootPct', withSlowDids),
        dpfDiffPsi: stage2DeleteMode ? null : resolveSlowField('dpfDiffPsi', withSlowDids),
        regenActive: stage2DeleteMode ? null : resolveSlowField('regenActive', withSlowDids),
      };

      // Keep odometerSource tied cleanly to odometerMi staleness
      if (mergedSlow.odometerMi === null) {
        mergedSlow.odometerSource = null;
      }

      const mergedSnap: EcoDieselSnapshot = {
        ...snap,
        ...mergedSlow,
        baroKpa: snap.baroKpa ?? baroKpaRef.current ?? prev?.baroKpa ?? null,
      };

      latestSnapRef.current = mergedSnap;
      setTelemetryData(mergedSnap);
      updatePeaks(mergedSnap);
      pushSparklineSample(mergedSnap);

      if (recordingRef.current) {
        const row: LoggedTelemetryRow = { ...mergedSnap, gpsMph: gpsMphRef.current };
        appendRecordedRow(row);
      }

      const activeAlerts = evaluateStage2Alerts(mergedSnap);
      const now = Date.now();
      const silenced = now < silencedUntilRef.current;
      if (
        audioAlertsOnRef.current &&
        !silenced &&
        activeAlerts.length > 0 &&
        now - lastChimeAtRef.current > CHIME_COOLDOWN_MS
      ) {
        lastChimeAtRef.current = now;
        playAlertChime(activeAlerts.some((a) => a.severity === 'critical'));
        setChimeState(getAudioChimeState());
      }

      updateLiveVitals(mergedSnap.batteryVolts, mergedSnap.speedMph);
    },
    [
      appendRecordedRow,
      pushSparklineSample,
      session,
      setBaroKpa,
      setTelemetryData,
      stage2DeleteMode,
      updateLiveVitals,
      updatePeaks,
    ]
  );

  useEffect(() => {
    if (!telemetryPolling || !session || snifferRunning) {
      loopActiveRef.current = false;
      return;
    }

    loopActiveRef.current = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async () => {
      if (!loopActiveRef.current || !session) return;
      try {
        const includeSlow = cycleCountRef.current % 4 === 0;
        cycleCountRef.current++;
        await sampleOnce(includeSlow);
        setPollError(null);
      } catch (err) {
        setPollError((err as Error).message);
      }
      if (loopActiveRef.current) {
        timer = setTimeout(tick, 200);
      }
    };

    void tick();
    return () => {
      loopActiveRef.current = false;
      if (timer) clearTimeout(timer);
    };
  }, [sampleOnce, session, snifferRunning, telemetryPolling]);

  // Show Guided Garage Launchpad instead of a dead dash when disconnected!
  if (!session) {
    return <GarageLaunchpad />;
  }

  const data = telemetryData;
  const effectiveVolts = data?.batteryVolts ?? batteryVolts;
  const effectiveBaro = data?.baroKpa ?? baroKpa;
  const showAltitudeBaro = effectiveBaro !== null && effectiveBaro < 96;

  // Evaluate alerts with effective battery voltage so low-battery warnings stay live immediately
  const alertSnap: EcoDieselSnapshot | null = data
    ? { ...data, batteryVolts: effectiveVolts }
    : null;
  const activeAlerts = evaluateStage2Alerts(alertSnap);

  const isSilenced = silencedUntil > nowMs;
  const silenceRemainingSec = isSilenced ? Math.max(1, Math.ceil((silencedUntil - nowMs) / 1000)) : 0;

  const hasAnyPeak =
    peaks.boost !== null ||
    peaks.egt1 !== null ||
    peaks.coolant !== null ||
    peaks.oil !== null ||
    peaks.trans !== null;

  const boostThresholds = stage2DeleteMode
    ? VITAL_THRESHOLDS.boostStage2
    : VITAL_THRESHOLDS.boostStock;

  const recElapsedSec = telemetryRecording
    ? Math.max(
        0,
        Math.floor(
          (nowMs - (recordedRows.length > 0 ? recordedRows[0].updatedAt : recStartAtRef.current)) /
            1000
        )
      )
    : 0;

  const handleToggleRecording = () => {
    if (telemetryRecording) {
      setTelemetryRecording(false);
      return;
    }
    if (snifferRunning) {
      pushToast({
        tone: 'warn',
        title: 'CAN Sniffer Active',
        detail: 'Stop the passive sniffer in the Lab tab before recording telemetry.',
      });
      return;
    }
    if (!telemetryPolling) {
      setTelemetryPolling(true);
      pushToast({
        tone: 'info',
        title: 'Live polling resumed',
        detail: 'Telemetry polling auto-resumed for CSV flight recording.',
      });
    }
    recStartAtRef.current = recordedRows.length > 0 ? recordedRows[0].updatedAt : Date.now();
    setNowMs(Date.now());
    setTelemetryRecording(true);
  };

  const handleDownloadCsv = () => {
    if (recordedRows.length === 0) return;
    const csv = exportTelemetryCsv(recordedRows);
    const filename = `gladiator-3.0D-flightlog-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.csv`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    pushToast({
      tone: 'success',
      title: 'Flight log exported',
      detail: `${recordedRows.length.toLocaleString()} samples saved to ${filename}`,
    });
  };

  const handleConfirmClearLog = () => {
    const count = recordedRows.length;
    clearRecordedRows();
    recStartAtRef.current = Date.now();
    setConfirmClearLogOpen(false);
    pushToast({
      tone: 'info',
      title: 'Flight log cleared',
      detail: `Removed ${count.toLocaleString()} recorded sample${count === 1 ? '' : 's'}.`,
    });
  };

  const handleAudioToggle = () => {
    if (audioAlertsOn && chimeState === 'suspended') {
      ensureChimeUnlocked();
      return;
    }
    const next = !audioAlertsOn;
    setAudioAlertsOn(next);
    if (next) {
      ensureChimeUnlocked();
    }
  };

  const handleSilence60s = () => {
    if (isSilenced) {
      setSilencedUntil(0);
      silencedUntilRef.current = 0;
    } else {
      const until = Date.now() + SILENCE_DURATION_MS;
      setNowMs(Date.now());
      setSilencedUntil(until);
      silencedUntilRef.current = until;
    }
  };

  // Determine honest cluster status badge (zero animate-pulse on text)
  const clusterStatus = snifferRunning
    ? {
        label: 'PAUSED BY SNIFFER',
        dotCls: 'bg-sky-400',
        pillCls: 'border-sky-500/50 bg-sky-500/15 text-sky-200',
      }
    : pollError
      ? {
          label: 'POLL ERROR',
          dotCls: 'bg-red-500',
          pillCls: 'border-red-500/60 bg-red-500/20 text-red-200',
        }
      : telemetryPolling
        ? {
            label: 'LIVE',
            dotCls: 'bg-emerald-400 shadow-[0_0_8px_#34d399]',
            pillCls: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200',
          }
        : {
            label: 'PAUSED',
            dotCls: 'bg-amber-400',
            pillCls: 'border-amber-500/50 bg-amber-500/15 text-amber-200',
          };

  const isDimmedPaused = !telemetryPolling || snifferRunning;

  const gpsDelta =
    gpsMph !== null && data?.speedMph !== null && data?.speedMph !== undefined
      ? Math.round((gpsMph - data.speedMph) * 10) / 10
      : null;

  const gpsSummaryText = !gpsEnabled
    ? null
    : gpsError
      ? gpsError
      : gpsMph === null
        ? 'GPS Acquiring fix…'
        : gpsDelta === null
          ? `GPS ${gpsMph.toFixed(1)} MPH`
          : gpsDelta > 0.2
            ? `GPS ${gpsMph.toFixed(1)} MPH · Dash reads +${gpsDelta.toFixed(1)} low`
            : gpsDelta < -0.2
              ? `GPS ${gpsMph.toFixed(1)} MPH · Dash reads ${Math.abs(gpsDelta).toFixed(1)} high`
              : `GPS ${gpsMph.toFixed(1)} MPH · Exact match`;

  const odoIsCoarse = Boolean(data?.odometerSource?.includes('043B'));
  const odoText =
    data?.odometerMi !== null && data?.odometerMi !== undefined
      ? `${data.odometerMi.toLocaleString()} mi${odoIsCoarse ? ' (±8 mi)' : ''}`
      : null;

  // EGT 1 Pyrometer computed states (strictly from VITAL_THRESHOLDS.egt1)
  const egt1Val = data?.egt1PreTurboF ?? null;
  const egt1Crit = egt1Val !== null && egt1Val >= VITAL_THRESHOLDS.egt1.critical;
  const egt1Warn = egt1Val !== null && !egt1Crit && egt1Val >= VITAL_THRESHOLDS.egt1.warn;
  const egt1Pct =
    egt1Val === null ? 0 : Math.min(100, Math.max(2, ((egt1Val - 250) / (1550 - 250)) * 100));
  const egt1WarnTickPct = ((VITAL_THRESHOLDS.egt1.warn - 250) / (1550 - 250)) * 100;
  const egt1CritTickPct = ((VITAL_THRESHOLDS.egt1.critical - 250) / (1550 - 250)) * 100;

  // Stock DPF computed states (strictly from VITAL_THRESHOLDS.dpfSoot & dpfDiffPsi)
  const dpfSootVal = data?.dpfSootPct ?? null;
  const dpfSootCrit = dpfSootVal !== null && dpfSootVal >= VITAL_THRESHOLDS.dpfSoot.critical;
  const dpfSootWarn =
    dpfSootVal !== null && !dpfSootCrit && dpfSootVal >= VITAL_THRESHOLDS.dpfSoot.warn;
  const dpfDiffVal = data?.dpfDiffPsi ?? null;
  const dpfDiffCrit = dpfDiffVal !== null && dpfDiffVal >= VITAL_THRESHOLDS.dpfDiffPsi.critical;
  const dpfDiffWarn =
    dpfDiffVal !== null && !dpfDiffCrit && dpfDiffVal >= VITAL_THRESHOLDS.dpfDiffPsi.warn;

  const dpfGuidance =
    data?.regenActive === true
      ? {
          tone: 'warn' as const,
          text: 'Active DPF Regeneration in progress — keep driving steadily at 40+ mph for 10–15 minutes if possible, and avoid shutting off the engine until EGT drops and regen completes.',
        }
      : dpfSootCrit
        ? {
            tone: 'danger' as const,
            text: `DPF Soot Critical (${dpfSootVal}% >= ${VITAL_THRESHOLDS.dpfSoot.critical}%) — drive steadily at 40+ mph soon to complete an active regeneration and prevent derate / limp mode.`,
          }
        : dpfSootWarn
          ? {
              tone: 'warn' as const,
              text: `DPF Soot High (${dpfSootVal}% >= ${VITAL_THRESHOLDS.dpfSoot.warn}%) — plan a 20-minute highway drive so the 3.0D can run a clean active regen.`,
            }
          : null;

  // Compact tile helpers
  const boostVal = data?.boostPsi ?? null;
  const boostTone =
    boostVal === null
      ? 'neutral'
      : boostVal >= boostThresholds.critical
        ? 'danger'
        : boostVal >= boostThresholds.warn
          ? 'warn'
          : 'ok';

  const egtTone =
    egt1Val === null ? 'neutral' : egt1Crit ? 'danger' : egt1Warn ? 'warn' : 'ok';

  const coolantVal = data?.coolantF ?? null;
  const coolantTone =
    coolantVal === null
      ? 'neutral'
      : coolantVal >= VITAL_THRESHOLDS.coolant.critical
        ? 'danger'
        : coolantVal >= VITAL_THRESHOLDS.coolant.warn
          ? 'warn'
          : 'ok';

  const oilVal = data?.oilTempF ?? null;
  const oilTone =
    oilVal === null
      ? 'neutral'
      : oilVal >= VITAL_THRESHOLDS.oil.critical
        ? 'danger'
        : oilVal >= VITAL_THRESHOLDS.oil.warn
          ? 'warn'
          : 'ok';

  const transVal = data?.transFluidF ?? null;
  const transTone =
    transVal === null
      ? 'neutral'
      : transVal >= VITAL_THRESHOLDS.trans.critical
        ? 'danger'
        : transVal >= VITAL_THRESHOLDS.trans.warn
          ? 'warn'
          : 'ok';

  const batteryAssessment = evaluateBatteryStatus(effectiveVolts, data?.rpm ?? null);

  return (
    <div className="space-y-5">
      {/* Live Cluster Toolbar */}
      <div
        onClickCapture={ensureChimeUnlocked}
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-slate-900/60 px-4 py-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] font-extrabold tracking-wide ${clusterStatus.pillCls}`}
          >
            <span className={`h-2 w-2 rounded-full ${clusterStatus.dotCls}`} aria-hidden="true" />
            {clusterStatus.label}
          </span>

          {awakeLocked ? (
            <span
              title="Screen Wake Lock active — display will not dim while driving"
              className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-300"
            >
              <Eye className="h-3 w-3" aria-hidden="true" />
              WAKE
            </span>
          ) : wakeLockStatus === 'denied' || wakeLockStatus === 'unsupported' ? (
            <span
              title={
                wakeLockStatus === 'unsupported'
                  ? 'Browser does not support Screen Wake Lock — extend screen timeout in device settings'
                  : 'Screen Wake Lock unavailable — keep screen timeout extended while driving'
              }
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900/80 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-400"
            >
              <EyeOff className="h-3 w-3" aria-hidden="true" />
              WAKE OFF
            </span>
          ) : null}

          {showAltitudeBaro && (
            <span
              title="Live Mode 01 PID 33 barometric pressure used for altitude-compensated turbo boost"
              className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] font-bold text-sky-200"
            >
              <Mountain className="h-3 w-3" aria-hidden="true" />
              Baro {Math.round(effectiveBaro)} kPa
            </span>
          )}

          {odoText && (
            <span
              title={data?.odometerSource ?? 'Vehicle odometer'}
              className="hidden font-mono text-xs text-slate-300 sm:inline"
            >
              · {odoText}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Compact / Dials Layout Toggle */}
          <button
            type="button"
            onClick={handleToggleLayout}
            aria-pressed={layoutMode === 'compact'}
            title="Switch between Compact 2x3 Drive/Trail tiles and Full Uconnect Radial Dials"
            className={`flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-xs font-bold transition ${
              layoutMode === 'compact'
                ? 'border-orange-500/55 bg-orange-500/20 text-orange-200 hover:bg-orange-500/30'
                : 'border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-700'
            }`}
          >
            {layoutMode === 'compact' ? (
              <>
                <Gauge className="h-4 w-4" aria-hidden="true" />
                Dials
              </>
            ) : (
              <>
                <LayoutGrid className="h-4 w-4" aria-hidden="true" />
                Compact
              </>
            )}
          </button>

          {/* Stage 2 vs Stock Profile */}
          <button
            type="button"
            onClick={() => setStage2DeleteMode(!stage2DeleteMode)}
            title="Switch between Stage 2 Deleted ECM profile (high-range boost + EGT1 pyrometer, skips deleted DPF polls) and Stock DPF profile"
            className={`flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-[11px] font-bold transition ${
              stage2DeleteMode
                ? 'border-orange-500/50 bg-orange-500/15 text-orange-200 hover:bg-orange-500/25'
                : 'border-slate-700 bg-slate-800/80 text-slate-300 hover:bg-slate-700'
            }`}
          >
            <Lock className="h-3.5 w-3.5 text-orange-300" aria-hidden="true" />
            {stage2DeleteMode ? 'STAGE 2 DELETE' : 'STOCK DPF'}
          </button>

          {/* Dedicated GPS Speedo Cross-Check Toggle */}
          <button
            type="button"
            onClick={() => setGpsEnabled((g) => !g)}
            aria-pressed={gpsEnabled}
            title="Cross-check Gladiator OBD speedometer against live Phone GPS speed"
            className={`flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-xs font-bold transition ${
              gpsEnabled
                ? gpsError
                  ? 'border-red-500/60 bg-red-500/20 text-red-200'
                  : 'border-emerald-500/55 bg-emerald-500/20 text-emerald-200'
                : 'border-slate-700 bg-slate-800/80 text-slate-300 hover:bg-slate-700'
            }`}
          >
            <Navigation className="h-3.5 w-3.5" aria-hidden="true" />
            GPS
          </button>

          {/* Black-Box Flight Recorder (CSV) */}
          <button
            type="button"
            onClick={handleToggleRecording}
            aria-pressed={telemetryRecording}
            title="Record timestamped pull / tow telemetry log to CSV"
            className={`flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-xs font-bold transition ${
              telemetryRecording
                ? 'border-red-500 bg-red-500/25 text-red-100 hover:bg-red-500/35'
                : 'border-slate-700 bg-slate-800/80 text-slate-300 hover:bg-slate-700'
            }`}
          >
            <CircleDot
              className={`h-3.5 w-3.5 ${telemetryRecording ? 'text-red-400' : 'text-red-400/80'}`}
              aria-hidden="true"
            />
            {telemetryRecording
              ? `REC ${formatDurationMmSs(recElapsedSec)} (${recordedRows.length})`
              : 'REC'}
          </button>

          {recordedRows.length > 0 && (
            <>
              <button
                type="button"
                onClick={handleDownloadCsv}
                title="Download recorded CSV data log"
                className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-sky-500/50 bg-sky-500/15 px-3 py-1.5 font-mono text-xs font-bold text-sky-200 transition hover:bg-sky-500/25"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                CSV ({recordedRows.length})
              </button>
              <button
                type="button"
                onClick={() => setConfirmClearLogOpen(true)}
                title="Clear recorded telemetry rows"
                className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 font-mono text-xs font-semibold text-slate-300 transition hover:border-red-500/50 hover:text-red-200"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Clear Log
              </button>
            </>
          )}

          {/* Reset Peaks Toolbar Button */}
          {hasAnyPeak && (
            <button
              type="button"
              onClick={() => {
                resetPeaks();
                pushToast({ tone: 'info', title: 'Peak telemetry holds reset' });
              }}
              title="Reset recorded peak Boost, EGT 1, Coolant, Oil, and Trans values"
              className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-700"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reset Peaks
            </button>
          )}

          {/* Audible Thermal Chime Toggle with Explicit Arming Badge */}
          <button
            type="button"
            onClick={handleAudioToggle}
            aria-pressed={audioAlertsOn}
            aria-label={
              audioAlertsOn && chimeState === 'suspended'
                ? 'Tap to arm cabin audio alert chime'
                : audioAlertsOn
                  ? 'Cabin audio alert chimes enabled, tap to mute'
                  : 'Cabin audio alert chimes muted, tap to enable'
            }
            title="Toggle audible cabin alert chime for critical EGT / Coolant / Oil / Trans"
            className={`flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-xs font-bold transition ${
              audioAlertsOn && chimeState === 'suspended'
                ? 'border-amber-400/75 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30'
                : audioAlertsOn
                  ? 'border-slate-700 bg-slate-800/90 text-slate-200 hover:bg-slate-700'
                  : 'border-slate-700 bg-slate-900/80 text-slate-400 hover:bg-slate-800'
            }`}
          >
            {audioAlertsOn ? (
              <Volume2 className="h-4 w-4 text-orange-300" aria-hidden="true" />
            ) : (
              <VolumeX className="h-4 w-4 text-slate-400" aria-hidden="true" />
            )}
            <span>
              {audioAlertsOn && chimeState === 'suspended'
                ? 'Tap to Arm Chime'
                : audioAlertsOn
                  ? 'Chime On'
                  : 'Muted'}
            </span>
          </button>

          {/* Pause / Resume Polling */}
          <button
            type="button"
            onClick={() => setTelemetryPolling((p) => !p)}
            disabled={snifferRunning}
            className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/90 px-3 py-1.5 text-xs font-bold text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {telemetryPolling ? (
              <>
                <Pause className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                Pause
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 text-emerald-300" aria-hidden="true" />
                Resume
              </>
            )}
          </button>

          {!telemetryPolling && !snifferRunning && (
            <button
              type="button"
              onClick={() => void sampleOnce(true)}
              className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/90 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-700"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Sample
            </button>
          )}
        </div>
      </div>

      {/* Sticky High-Contrast Critical & Warning Alert Overlay */}
      {activeAlerts.length > 0 && (
        <div role="alert" aria-live="assertive" className="sticky top-[62px] md:top-[76px] z-20 space-y-2">
          {activeAlerts.map((al, index) => {
            const isCrit = al.severity === 'critical';
            const isCoolantAlert = al.id === 'ect_warn';
            return (
              <div
                key={al.id}
                className={`flex flex-wrap items-center justify-between gap-2.5 rounded-xl border-2 px-4 py-3 text-xs font-bold shadow-xl backdrop-blur-md ${
                  isCrit
                    ? 'border-red-500 bg-red-950/95 text-red-100'
                    : 'border-amber-400 bg-amber-950/95 text-amber-100'
                }`}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <AlertTriangle
                    className={`h-4 w-4 shrink-0 ${isCrit ? 'text-red-300' : 'text-amber-300'}`}
                    aria-hidden="true"
                  />
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-extrabold uppercase ${
                      isCrit
                        ? 'bg-red-500/30 text-red-100'
                        : 'bg-amber-500/30 text-amber-100'
                    }`}
                  >
                    {isCrit ? 'CRITICAL' : 'WARN'}
                  </span>
                  <span className="leading-snug">{al.message}</span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {isCoolantAlert && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('trailbox')}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-orange-400/70 bg-orange-500/25 px-3 py-1.5 font-mono text-xs font-extrabold text-orange-100 transition hover:bg-orange-500/35"
                    >
                      <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                      Open Trail Box
                    </button>
                  )}
                  {index === 0 && (
                    <button
                      type="button"
                      onClick={handleSilence60s}
                      className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border-2 px-3 py-1.5 font-mono text-xs font-extrabold transition ${
                        isSilenced
                          ? 'border-slate-500 bg-slate-900 text-slate-100 hover:bg-slate-800'
                          : isCrit
                            ? 'border-red-400 bg-slate-950/90 text-red-200 hover:bg-red-900/60'
                            : 'border-amber-400 bg-slate-950/90 text-amber-200 hover:bg-amber-900/60'
                      }`}
                    >
                      <BellOff className="h-3.5 w-3.5" aria-hidden="true" />
                      {isSilenced ? `Silenced ${silenceRemainingSec}s` : 'Silence 60s'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {pollError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-red-500/50 bg-red-950/40 px-4 py-2.5 text-xs font-semibold text-red-200"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
          <span>{pollError}</span>
        </div>
      )}

      {/* Main Vitals Region (subtle dimming when paused or sniffer holds bus) */}
      <div className={`space-y-5 transition-opacity ${isDimmedPaused ? 'opacity-70' : 'opacity-100'}`}>
        {layoutMode === 'compact' ? (
          <>
            {/* Compact Mobile 2x3 Drive / Trail Above-the-Fold Vital Grid */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <CompactVitalTile
                label={stage2DeleteMode ? 'Boost (Stg 2)' : 'Turbo Boost'}
                valueText={boostVal !== null ? boostVal.toFixed(1) : '—'}
                unit="PSI"
                tone={boostTone}
                badge={
                  boostTone === 'danger'
                    ? 'LIMIT'
                    : boostTone === 'warn'
                      ? 'WARN'
                      : showAltitudeBaro
                        ? `Baro ${Math.round(effectiveBaro)}`
                        : undefined
                }
                subText={`Peak ${peaks.boost !== null ? `+${peaks.boost.toFixed(1)} PSI` : '—'}`}
              />

              <CompactVitalTile
                label="Pre-Turbo EGT 1"
                valueText={egt1Val !== null ? `${egt1Val}` : '—'}
                unit="°F"
                tone={egtTone}
                badge={egt1Crit ? 'LIMIT' : egt1Warn ? 'WARN' : undefined}
                subText={`Peak ${peaks.egt1 !== null ? `${peaks.egt1}°F` : '—'}`}
              />

              <CompactVitalTile
                label="Engine Coolant"
                valueText={coolantVal !== null ? `${coolantVal}` : '—'}
                unit="°F"
                tone={coolantTone}
                badge={
                  coolantTone === 'danger'
                    ? 'HOT'
                    : coolantTone === 'warn'
                      ? 'WARM'
                      : undefined
                }
                subText={`Peak ${peaks.coolant !== null ? `${peaks.coolant}°F` : '—'}`}
              />

              <CompactVitalTile
                label="3.0D Engine Oil"
                valueText={oilVal !== null ? `${oilVal}` : '—'}
                unit="°F"
                tone={oilTone}
                badge={
                  oilTone === 'danger' ? 'HOT' : oilTone === 'warn' ? 'WARM' : undefined
                }
                subText={`Peak ${peaks.oil !== null ? `${peaks.oil}°F` : '—'}`}
              />

              <CompactVitalTile
                label="8HP75 Trans"
                valueText={transVal !== null ? `${transVal}` : '—'}
                unit="°F"
                tone={transTone}
                badge={
                  transTone === 'danger' ? 'HOT' : transTone === 'warn' ? 'WARM' : undefined
                }
                subText={`Peak ${peaks.trans !== null ? `${peaks.trans}°F` : '—'}`}
              />

              <CompactVitalTile
                label="Battery / Alt"
                valueText={effectiveVolts !== null ? effectiveVolts.toFixed(1) : '—'}
                unit="V"
                tone={batteryAssessment.tone}
                badge={batteryAssessment.badge}
                subText={batteryAssessment.detail}
              />
            </div>

            {/* Compact Secondary Telemetry Strip (RPM, Speed/GPS, Rail, IAT, Odo) */}
            <div className="uconnect-card flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 px-4 py-3 font-mono text-xs text-slate-300">
              <span>
                RPM:{' '}
                <strong
                  className={
                    (data?.rpm ?? 0) >= VITAL_THRESHOLDS.rpm.critical
                      ? 'text-red-300'
                      : (data?.rpm ?? 0) >= VITAL_THRESHOLDS.rpm.warn
                        ? 'text-amber-300'
                        : 'text-slate-100'
                  }
                >
                  {data?.rpm !== null && data?.rpm !== undefined ? data.rpm.toLocaleString() : '—'}
                </strong>
                {data?.engineLoadPct !== null && data?.engineLoadPct !== undefined && (
                  <span className="text-slate-400"> ({data.engineLoadPct}% load)</span>
                )}
              </span>

              <span>
                Speed:{' '}
                <strong className="text-emerald-300">
                  {data?.speedMph !== null && data?.speedMph !== undefined
                    ? `${data.speedMph} MPH`
                    : '—'}
                </strong>
              </span>

              <span>
                Rail:{' '}
                <strong className="text-sky-300">
                  {data?.railPressurePsi !== null && data?.railPressurePsi !== undefined
                    ? `${data.railPressurePsi.toLocaleString()} PSI`
                    : '—'}
                </strong>
              </span>

              <span>
                IAT:{' '}
                <strong className="text-emerald-300">
                  {data?.intakeTempF !== null && data?.intakeTempF !== undefined
                    ? `${data.intakeTempF}°F`
                    : '—'}
                </strong>
              </span>

              {odoText && (
                <span title={data?.odometerSource ?? 'Vehicle odometer'}>
                  Odo: <strong className="text-slate-200">{odoText}</strong>
                </span>
              )}

              {gpsSummaryText && (
                <span
                  className={`rounded border px-2 py-0.5 text-[11px] font-bold ${
                    gpsError
                      ? 'border-red-500/50 bg-red-950/40 text-red-200'
                      : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                  }`}
                >
                  {gpsSummaryText}
                </span>
              )}
            </div>
          </>
        ) : (
          <>
            {/* Row 1: 3 Hero Uconnect Radial Arc Dials */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <RadialDial
                label="Engine Speed"
                value={data?.rpm ?? null}
                min={0}
                max={4800}
                unit="RPM"
                accent="orange"
                warnThreshold={VITAL_THRESHOLDS.rpm.warn}
                dangerThreshold={VITAL_THRESHOLDS.rpm.critical}
                subLabel={`Load ${data?.engineLoadPct ?? '—'}%`}
              />

              <RadialDial
                label={stage2DeleteMode ? 'Stage 2 Turbo Boost' : 'Turbocharger Boost'}
                value={data?.boostPsi ?? null}
                min={-5}
                max={stage2DeleteMode ? 42 : 30}
                decimals={1}
                unit="PSI"
                accent="sky"
                warnThreshold={boostThresholds.warn}
                dangerThreshold={boostThresholds.critical}
                subLabel={`Peak ${peaks.boost !== null ? `+${peaks.boost.toFixed(1)}` : '—'}`}
                footer={
                  showAltitudeBaro ? (
                    <div className="flex items-center justify-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/10 px-2.5 py-1 font-mono text-[11px] font-semibold text-sky-200">
                      <Mountain className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>Altitude Comp · Baro {Math.round(effectiveBaro)} kPa</span>
                    </div>
                  ) : undefined
                }
              />

              <RadialDial
                label="Ground Speed"
                value={data?.speedMph ?? null}
                min={0}
                max={100}
                unit="MPH"
                accent="emerald"
                subLabel={odoText ?? undefined}
                footer={
                  <div className="flex items-center justify-center">
                    {gpsSummaryText ? (
                      <button
                        type="button"
                        onClick={() => setGpsEnabled(false)}
                        title="Tap to turn off Phone GPS cross-check"
                        className={`flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] font-bold transition ${
                          gpsError
                            ? 'border-red-500/60 bg-red-950/40 text-red-200 hover:bg-red-950/60'
                            : 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                        }`}
                      >
                        <Navigation className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">{gpsSummaryText}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setGpsEnabled(true)}
                        title="Enable Phone GPS speed cross-check"
                        className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2.5 py-1.5 font-mono text-[11px] font-semibold text-slate-300 transition hover:border-emerald-500/50 hover:text-emerald-200"
                      >
                        <Navigation className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>Verify with Phone GPS</span>
                      </button>
                    )}
                  </div>
                }
              />
            </div>

            {/* Row 2: Drivetrain Thermal & Electrical Management */}
            <div className="uconnect-card rounded-2xl border border-slate-800/90 p-5 space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Thermometer className="h-4 w-4 text-orange-400" aria-hidden="true" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                    Drivetrain Thermal &amp; Electrical Management (3.0D + ZF 8HP75)
                  </h3>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
                <ThermalBar
                  label="Engine Coolant"
                  tempF={data?.coolantF ?? null}
                  peakF={peaks.coolant}
                  normalMin={180}
                  warnTemp={VITAL_THRESHOLDS.coolant.warn}
                  dangerTemp={VITAL_THRESHOLDS.coolant.critical}
                />
                <ThermalBar
                  label="3.0D Engine Oil"
                  tempF={data?.oilTempF ?? null}
                  peakF={peaks.oil}
                  normalMin={185}
                  warnTemp={VITAL_THRESHOLDS.oil.warn}
                  dangerTemp={VITAL_THRESHOLDS.oil.critical}
                />
                <ThermalBar
                  label="ZF 8HP75 Transmission"
                  tempF={data?.transFluidF ?? null}
                  peakF={peaks.trans}
                  normalMin={155}
                  warnTemp={VITAL_THRESHOLDS.trans.warn}
                  dangerTemp={VITAL_THRESHOLDS.trans.critical}
                />
                <BatteryVitalCard volts={effectiveVolts} rpm={data?.rpm ?? null} />
              </div>
            </div>
          </>
        )}

        {/* Row 3: Stage 2 Pyrometer & Fueling Deck OR Stock DPF Flow Pipeline */}
        {stage2DeleteMode ? (
          <div className="uconnect-card rounded-2xl border border-slate-800/90 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Flame className="h-4 w-4 text-orange-400" aria-hidden="true" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                  Stage 2 3.0D Pyrometer, Charge-Air &amp; High-Pressure Fuel Deck
                </h3>
              </div>

              <span className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 py-1 font-mono text-[11px] font-bold text-emerald-300">
                PCM 7E0 WRITE-LOCKED (TUNE SAFE) · DPF/SCR/EGR OFF
              </span>
            </div>

            <div className="grid grid-cols-1 items-stretch gap-3 lg:grid-cols-12">
              {/* Hero Pre-Turbo EGT 1 Pyrometer */}
              <div
                className={`flex flex-col justify-between rounded-xl border p-4 lg:col-span-6 ${
                  egt1Crit
                    ? 'border-red-500/80 bg-red-950/35'
                    : egt1Warn
                      ? 'border-amber-400/70 bg-amber-950/25'
                      : 'border-orange-500/35 bg-gradient-to-r from-orange-950/25 via-slate-950/80 to-slate-950/80'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-orange-300">
                        Pre-Turbo Manifold Pyrometer (EGT 1)
                      </span>
                      {egt1Crit && (
                        <span className="rounded border border-red-500/70 bg-red-500/20 px-1.5 py-0.5 font-mono text-[10px] font-extrabold text-red-200">
                          LIMIT
                        </span>
                      )}
                      {egt1Warn && (
                        <span className="rounded border border-amber-400/70 bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-extrabold text-amber-200">
                          WARN
                        </span>
                      )}
                    </div>
                    <div
                      className={`mt-1 font-mono text-3xl font-extrabold ${
                        egt1Crit ? 'text-red-300' : egt1Warn ? 'text-amber-200' : 'text-slate-100'
                      }`}
                    >
                      {egt1Val !== null ? `${egt1Val}°F` : '—'}
                    </div>
                  </div>
                  <span className="rounded-md border border-slate-700/80 bg-slate-900/90 px-2.5 py-1 font-mono text-xs text-amber-200">
                    Peak {peaks.egt1 !== null ? `${peaks.egt1}°F` : '—'}
                  </span>
                </div>

                <div className="mt-3 space-y-1.5">
                  <div
                    role="meter"
                    aria-label="Pre-Turbo EGT 1 Pyrometer"
                    aria-valuemin={250}
                    aria-valuemax={1550}
                    aria-valuenow={egt1Val ?? undefined}
                    aria-valuetext={
                      egt1Val !== null ? `${egt1Val} degrees Fahrenheit` : 'Waiting for sensor'
                    }
                    className="relative h-3 w-full overflow-hidden rounded-full bg-slate-800"
                  >
                    {egt1Val !== null && (
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          egt1Crit ? 'bg-red-500' : egt1Warn ? 'bg-amber-400' : 'bg-emerald-400'
                        }`}
                        style={{ width: `${egt1Pct}%` }}
                      />
                    )}
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-0 w-0.5 bg-amber-300/90"
                      style={{ left: `${egt1WarnTickPct}%` }}
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-0 w-0.5 bg-red-400"
                      style={{ left: `${egt1CritTickPct}%` }}
                    />
                  </div>
                  <div className="flex justify-between font-mono text-[10px] text-slate-400">
                    <span>Cruise &lt;1,150°F</span>
                    <span className="text-amber-300">
                      Warn {VITAL_THRESHOLDS.egt1.warn.toLocaleString()}°F
                    </span>
                    <span className="text-red-300">
                      Limit {VITAL_THRESHOLDS.egt1.critical.toLocaleString()}°F+
                    </span>
                  </div>
                  <MiniSparkline
                    values={egtHistory}
                    color="#fb923c"
                    minSpan={200}
                    warnLine={VITAL_THRESHOLDS.egt1.warn}
                    label="Pre-Turbo EGT 1"
                    unit="°F"
                  />
                </div>
              </div>

              {/* Common Rail Pressure */}
              <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/70 p-4 lg:col-span-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                    Common Rail Pressure
                  </span>
                  <span className="rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                    0123
                  </span>
                </div>
                <div className="my-2 font-mono text-2xl font-extrabold text-sky-300">
                  {data?.railPressurePsi !== null && data?.railPressurePsi !== undefined
                    ? `${data.railPressurePsi.toLocaleString()} PSI`
                    : '—'}
                </div>
                <MiniSparkline
                  values={railHistory}
                  color="#38bdf8"
                  minSpan={5000}
                  label="Common Rail Fuel Pressure"
                  unit=" PSI"
                />
                <span className="mt-1 font-mono text-[10px] text-slate-400">
                  Bosch High-Pressure Fuel Rail
                </span>
              </div>

              {/* Charge-Air IAT */}
              <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/70 p-4 lg:col-span-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                    Charge-Air IAT
                  </span>
                  <span className="rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                    010F
                  </span>
                </div>
                <div className="my-2 font-mono text-2xl font-extrabold text-emerald-300">
                  {data?.intakeTempF !== null && data?.intakeTempF !== undefined
                    ? `${data.intakeTempF}°F`
                    : '—'}
                </div>
                <MiniSparkline
                  values={iatHistory}
                  color="#34d399"
                  minSpan={40}
                  label="Charge-Air Intake Temperature"
                  unit="°F"
                />
                <span className="mt-1 font-mono text-[10px] text-slate-400">
                  Intercooler Manifold Outlet
                </span>
              </div>
            </div>
          </div>
        ) : (
          <div className="uconnect-card rounded-2xl border border-slate-800/90 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Flame className="h-4 w-4 text-orange-400" aria-hidden="true" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                  EcoDiesel Aftertreatment &amp; DPF Flow Pipeline
                </h3>
              </div>

              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-xs font-bold ${
                  data?.regenActive
                    ? 'border-orange-400 bg-orange-500/25 text-orange-200'
                    : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                }`}
              >
                {data?.regenActive ? (
                  <>
                    <Flame className="h-3.5 w-3.5 text-orange-300" aria-hidden="true" />
                    ACTIVE DPF REGEN RUNNING
                  </>
                ) : (
                  'DPF REGEN: IDLE / NORMAL'
                )}
              </span>
            </div>

            {dpfGuidance && (
              <div
                className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
                  dpfGuidance.tone === 'danger'
                    ? 'border-red-500/60 bg-red-950/35 text-red-200'
                    : 'border-amber-400/55 bg-amber-950/25 text-amber-100'
                }`}
              >
                <AlertTriangle
                  className={`mt-0.5 h-4 w-4 shrink-0 ${
                    dpfGuidance.tone === 'danger' ? 'text-red-400' : 'text-amber-300'
                  }`}
                  aria-hidden="true"
                />
                <span>{dpfGuidance.text}</span>
              </div>
            )}

            <div className="grid grid-cols-1 items-stretch gap-3 lg:grid-cols-12">
              {/* Stage 1: Pre-Turbo EGT1 */}
              <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 lg:col-span-2">
                <span className="text-[11px] font-semibold uppercase text-slate-400">
                  1 · Turbo In
                </span>
                <div className="my-2 font-mono text-2xl font-extrabold text-orange-300">
                  {data?.egt1PreTurboF !== null && data?.egt1PreTurboF !== undefined
                    ? `${data.egt1PreTurboF}°F`
                    : '—'}
                </div>
                <span className="font-mono text-[10px] text-slate-400">EGT Sensor 1</span>
              </div>

              {/* Stage 2: DOC Catalyst Out EGT2 */}
              <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 lg:col-span-2">
                <span className="text-[11px] font-semibold uppercase text-slate-400">
                  2 · Catalyst
                </span>
                <div className="my-2 font-mono text-2xl font-extrabold text-amber-200">
                  {data?.egt2DocOutF !== null && data?.egt2DocOutF !== undefined
                    ? `${data.egt2DocOutF}°F`
                    : '—'}
                </div>
                <span className="font-mono text-[10px] text-slate-400">DOC Out (EGT 2)</span>
              </div>

              {/* Stage 3: Centerpiece DPF Soot % + Diff Pressure + EGT3 */}
              <div
                className={`flex flex-wrap items-center justify-between gap-4 rounded-xl border p-4 lg:col-span-6 ${
                  dpfSootCrit || dpfDiffCrit
                    ? 'border-red-500/75 bg-red-950/30'
                    : dpfSootWarn || dpfDiffWarn
                      ? 'border-amber-400/65 bg-amber-950/20'
                      : 'border-orange-500/35 bg-gradient-to-r from-orange-950/20 via-slate-950/80 to-slate-950/80'
                }`}
              >
                <div className="space-y-1">
                  <div className="text-xs font-bold uppercase tracking-wider text-orange-300">
                    3 · Diesel Particulate Filter (DPF)
                  </div>
                  <div
                    className={`font-mono text-3xl font-extrabold ${
                      dpfSootCrit
                        ? 'text-red-300'
                        : dpfSootWarn
                          ? 'text-amber-200'
                          : 'text-slate-100'
                    }`}
                  >
                    {dpfSootVal !== null ? `${dpfSootVal}%` : '—%'}{' '}
                    <span className="text-xs font-semibold text-slate-400">Soot Load</span>
                  </div>
                  <div className="flex flex-wrap gap-3 pt-1 font-mono text-xs text-slate-300">
                    <span>
                      Inlet (EGT 3):{' '}
                      <strong className="text-amber-200">
                        {data?.egt3DpfInF !== null && data?.egt3DpfInF !== undefined
                          ? `${data.egt3DpfInF}°F`
                          : '—'}
                      </strong>
                    </span>
                    <span>·</span>
                    <span>
                      Backpressure:{' '}
                      <strong
                        className={
                          dpfDiffCrit
                            ? 'text-red-300'
                            : dpfDiffWarn
                              ? 'text-amber-300'
                              : 'text-sky-300'
                        }
                      >
                        {dpfDiffVal !== null ? `${dpfDiffVal.toFixed(2)} PSI` : '—'}
                      </strong>
                    </span>
                  </div>
                </div>

                {/* Visual Soot Fill Bar (empty slate track when null!) */}
                <div className="w-full sm:w-40 space-y-1">
                  <div className="flex justify-between font-mono text-[10px] text-slate-400">
                    <span>0% Clean</span>
                    <span className="text-amber-300">{VITAL_THRESHOLDS.dpfSoot.warn}%</span>
                    <span className="text-red-300">{VITAL_THRESHOLDS.dpfSoot.critical}%</span>
                  </div>
                  <div
                    role="meter"
                    aria-label="DPF Soot Load"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={dpfSootVal ?? undefined}
                    aria-valuetext={
                      dpfSootVal !== null ? `${dpfSootVal} percent soot load` : 'Waiting for sensor'
                    }
                    className="relative h-3 w-full overflow-hidden rounded-full bg-slate-800"
                  >
                    {dpfSootVal !== null && (
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          dpfSootCrit
                            ? 'bg-red-500'
                            : dpfSootWarn
                              ? 'bg-amber-400'
                              : 'bg-emerald-400'
                        }`}
                        style={{ width: `${Math.min(100, Math.max(2, dpfSootVal))}%` }}
                      />
                    )}
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-0 w-0.5 bg-amber-300/90"
                      style={{ left: `${VITAL_THRESHOLDS.dpfSoot.warn}%` }}
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-0 w-0.5 bg-red-400"
                      style={{ left: `${VITAL_THRESHOLDS.dpfSoot.critical}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* Stage 4: Tailpipe Out EGT4 */}
              <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 lg:col-span-2">
                <span className="text-[11px] font-semibold uppercase text-slate-400">
                  4 · Tailpipe
                </span>
                <div className="my-2 font-mono text-2xl font-extrabold text-sky-200">
                  {data?.egt4DpfOutF !== null && data?.egt4DpfOutF !== undefined
                    ? `${data.egt4DpfOutF}°F`
                    : '—'}
                </div>
                <span className="font-mono text-[10px] text-slate-400">DPF Out (EGT 4)</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Row 4: Uconnect Pitch & Roll Off-Road Inclinometer */}
      <OffRoadClinometer
        speedMph={data?.speedMph ?? null}
        audioAlertsOn={audioAlertsOn && !isSilenced}
      />

      {/* Confirm Clear Recorded Flight Log Dialog */}
      <ConfirmDialog
        open={confirmClearLogOpen}
        tone="warning"
        title="Clear Recorded Telemetry Log?"
        description={`This will permanently discard ${recordedRows.length.toLocaleString()} recorded telemetry sample${recordedRows.length === 1 ? '' : 's'} from memory. Export CSV first if you want to keep this pull or tow log.`}
        confirmLabel="Clear Log"
        onConfirm={handleConfirmClearLog}
        onCancel={() => setConfirmClearLogOpen(false)}
      />
    </div>
  );
};
