import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CircleGauge,
  Clock,
  Eraser,
  Minus,
  Plus,
  RefreshCw,
  ScanSearch,
  XCircle,
} from 'lucide-react';
import { useGladiator } from '../context/GladiatorContext';
import { decodeFallbackDtc, describeJeepDtc } from '../lib/gladiator/dtcDescriptions';
import { decodeMode01SpeedMph } from '../lib/gladiator/ecodieselPids';
import { findModuleById } from '../lib/gladiator/moduleCatalog';
import {
  assessTpms,
  clearTpmsRelatedDtcs,
  compareWithHandGauge,
  CornerKey,
  CornerStatus,
  FourCorner,
  loadTpmsPlacard,
  readLiveTpms,
  readTpmsRelatedDtcs,
  saveTpmsPlacard,
  TPMS_CORNERS,
  TpmsDtcClearResult,
  TpmsDtcSource,
  TpmsHistory,
  TpmsPlacard,
} from '../lib/gladiator/tpmsDiagnostics';

const STATUS_STYLE: Record<CornerStatus, { box: string; tag: string; label: string }> = {
  ok: { box: 'border-emerald-500/50 bg-emerald-950/25', tag: 'text-emerald-400', label: 'OK' },
  under: { box: 'border-amber-500/50 bg-amber-950/20', tag: 'text-amber-300', label: 'UNDER' },
  over: { box: 'border-amber-500/50 bg-amber-950/20', tag: 'text-amber-300', label: 'OVER' },
  low: { box: 'border-red-500/60 bg-red-950/30', tag: 'text-red-300', label: 'LOW' },
  no_signal: { box: 'border-red-500/60 bg-red-950/30', tag: 'text-red-300', label: 'NO SIGNAL' },
  maybe_stuck: {
    box: 'border-sky-500/50 bg-sky-950/20',
    tag: 'text-sky-300',
    label: 'NOT MOVING?',
  },
};

const SEVERITY_STYLE = {
  good: { box: 'border-emerald-500/40 bg-emerald-950/20 text-emerald-100', Icon: CheckCircle2 },
  attention: { box: 'border-amber-500/40 bg-amber-950/20 text-amber-100', Icon: AlertTriangle },
  fault: { box: 'border-red-500/45 bg-red-950/25 text-red-100', Icon: XCircle },
} as const;

type PressureMode = 'street' | 'trail';

const TRAIL_TARGET_STORAGE_KEY = 'gladiator_tpms_trail_target_v1';
const DEFAULT_TRAIL_TARGET: TpmsPlacard = { frontPsi: 18, rearPsi: 18 };
const STALE_THRESHOLD_MS = 60_000;

function loadTrailTarget(): TpmsPlacard {
  try {
    const raw = localStorage.getItem(TRAIL_TARGET_STORAGE_KEY);
    if (!raw) return DEFAULT_TRAIL_TARGET;
    const parsed = JSON.parse(raw) as Partial<TpmsPlacard>;
    const ok = (n: unknown): n is number => typeof n === 'number' && n >= 12 && n <= 35;
    return ok(parsed.frontPsi) && ok(parsed.rearPsi)
      ? { frontPsi: parsed.frontPsi, rearPsi: parsed.rearPsi }
      : DEFAULT_TRAIL_TARGET;
  } catch {
    return DEFAULT_TRAIL_TARGET;
  }
}

function saveTrailTarget(target: TpmsPlacard): void {
  try {
    localStorage.setItem(TRAIL_TARGET_STORAGE_KEY, JSON.stringify(target));
  } catch {
    // Ignore storage errors in private browsing
  }
}

function formatAgeText(updatedAt: number | null, nowMs: number): string | null {
  if (updatedAt === null) return null;
  const sec = Math.max(0, Math.floor((nowMs - updatedAt) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  return `${min}m ${remSec}s ago`;
}

/**
 * TPMS Diagnostics — four-corner live pressures against the door placard (or Trail Air-Down target),
 * a plain-language verdict tied to what the dash light is doing, and read-only fault codes from
 * the BCM / RF Hub. Shows "—" until the truck actually answers; never a placeholder pressure.
 */
export interface TpmsDiagnosticsCardProps {
  /** True while parent view is running a full-vehicle scan or clearing DTCs, so TPMS polling pauses cleanly. */
  busBusy?: boolean;
}

export const TpmsDiagnosticsCard: React.FC<TpmsDiagnosticsCardProps> = ({ busBusy = false }) => {
  const {
    session,
    activeBcm,
    sgwState,
    updateLiveVitals,
    snifferRunning,
    healthScanning,
    healthScanRevision,
    tpmsReading,
    tpmsOutcome,
    tpmsUpdatedAt,
    setTpmsState,
  } = useGladiator();

  const scanOrClearActive = busBusy || healthScanning;

  const [pressureMode, setPressureMode] = useState<PressureMode>('street');
  const [streetPlacard, setStreetPlacard] = useState<TpmsPlacard>(() => loadTpmsPlacard());
  const [trailTarget, setTrailTarget] = useState<TpmsPlacard>(() => loadTrailTarget());

  const activeTarget = pressureMode === 'trail' ? trailTarget : streetPlacard;
  const minPsi = pressureMode === 'trail' ? 12 : 20;
  const maxPsi = pressureMode === 'trail' ? 35 : 60;

  const [placardDraft, setPlacardDraft] = useState<{ frontPsi: string; rearPsi: string }>({
    frontPsi: String(activeTarget.frontPsi),
    rearPsi: String(activeTarget.rearPsi),
  });

  // Keep string drafts synced when switching Street vs Trail mode
  useEffect(() => {
    setPlacardDraft({
      frontPsi: String(activeTarget.frontPsi),
      rearPsi: String(activeTarget.rearPsi),
    });
  }, [pressureMode, activeTarget.frontPsi, activeTarget.rearPsi]);

  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [, setHistoryTick] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [gauge, setGauge] = useState<Partial<FourCorner<number>>>({});
  const [showGauge, setShowGauge] = useState(false);

  const [dtcBusy, setDtcBusy] = useState(false);
  const [dtcSources, setDtcSources] = useState<TpmsDtcSource[] | null>(null);
  const [clearBusy, setClearBusy] = useState(false);
  const [clearResults, setClearResults] = useState<TpmsDtcClearResult[] | null>(null);

  const historyRef = useRef(new TpmsHistory());

  // Reset per-link history & live loop when session object changes
  useEffect(() => {
    historyRef.current.reset();
    setDtcSources(null);
    setClearResults(null);
    setLive(false);
  }, [session]);

  // Clear stale BCM/RFH codes on this card whenever Clear All Faults bumps healthScanRevision
  useEffect(() => {
    setDtcSources(null);
    setClearResults(null);
  }, [healthScanRevision]);

  // Keep "Last updated Xs ago" fresh when a reading exists
  useEffect(() => {
    if (tpmsUpdatedAt === null) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 5000);
    return () => clearInterval(id);
  }, [tpmsUpdatedAt]);

  const sampleOnce = async () => {
    if (!session || snifferRunning || scanOrClearActive) return;

    // Always query live PCM speed (010D) rather than relying on a stale cross-tab speed value.
    let freshSpeedMph: number | null = null;
    try {
      const pcm = findModuleById('PCM');
      const spdResp = await session.requestUds(pcm, '010D', 900, 1).catch(() => null);
      if (spdResp?.ok) {
        const decoded = decodeMode01SpeedMph(spdResp.bytes);
        if (decoded !== null) {
          freshSpeedMph = decoded;
          updateLiveVitals(null, decoded);
        }
      }

      const res = await readLiveTpms(session, activeBcm);
      if (res.kind === 'ok') {
        historyRef.current.add(res.reading, freshSpeedMph);
        setTpmsState(res.reading, res);
        setHistoryTick((n) => n + 1);
        setNowMs(Date.now());
      } else {
        // Invalidate previous reading/verdict whenever a read fails so stale pressures never look current
        setTpmsState(null, res);
      }
    } catch (err) {
      setTpmsState(null, {
        kind: 'no_answer',
        detail: (err as Error).message || 'Transport error while reading TPMS',
      });
    }
  };

  const handleReadOnce = async () => {
    setBusy(true);
    try {
      await sampleOnce();
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!live || !session || snifferRunning || scanOrClearActive) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const loop = async () => {
      if (!active) return;
      await sampleOnce();
      if (active) timer = setTimeout(loop, 2000);
    };
    loop();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, session, snifferRunning, scanOrClearActive, activeBcm]);

  const handleReadCodes = async () => {
    if (!session || snifferRunning || scanOrClearActive) return;
    setDtcBusy(true);
    const wasLive = live;
    setLive(false); // keep the bus quiet while we hop networks
    try {
      setDtcSources(await readTpmsRelatedDtcs(session, activeBcm, sgwState));
    } finally {
      setDtcBusy(false);
      if (wasLive) setLive(true);
    }
  };

  const commitTargetValue = (key: keyof TpmsPlacard, raw: string) => {
    const parsed = Math.round(Number(raw));
    const fallback = activeTarget[key];
    const clamped = Number.isFinite(parsed)
      ? Math.max(minPsi, Math.min(maxPsi, parsed))
      : fallback;

    if (pressureMode === 'trail') {
      const next = { ...trailTarget, [key]: clamped };
      setTrailTarget(next);
      saveTrailTarget(next);
    } else {
      const next = { ...streetPlacard, [key]: clamped };
      setStreetPlacard(next);
      saveTpmsPlacard(next);
    }
    setPlacardDraft((prev) => ({ ...prev, [key]: String(clamped) }));
  };

  const stepTarget = (key: keyof TpmsPlacard, delta: number) => {
    const nextVal = Math.max(minPsi, Math.min(maxPsi, activeTarget[key] + delta));
    commitTargetValue(key, String(nextVal));
  };

  const setBothTargets = (psi: number) => {
    const clamped = Math.max(minPsi, Math.min(maxPsi, psi));
    if (pressureMode === 'trail') {
      const next = { frontPsi: clamped, rearPsi: clamped };
      setTrailTarget(next);
      saveTrailTarget(next);
    } else {
      const next = { frontPsi: clamped, rearPsi: clamped };
      setStreetPlacard(next);
      saveTpmsPlacard(next);
    }
    setPlacardDraft({ frontPsi: String(clamped), rearPsi: String(clamped) });
  };

  const handleClearCodes = async () => {
    if (!session || snifferRunning || scanOrClearActive) return;
    setClearBusy(true);
    const wasLive = live;
    setLive(false); // keep the bus quiet while we hop networks and clear
    try {
      const results = await clearTpmsRelatedDtcs(session, activeBcm, sgwState);
      setClearResults(results);
      // Re-read so the list below shows what is actually still stored.
      setDtcSources(await readTpmsRelatedDtcs(session, activeBcm, sgwState));
    } finally {
      setClearBusy(false);
      if (wasLive) setLive(true);
    }
  };

  const assessment = useMemo(
    () => (tpmsReading ? assessTpms(tpmsReading, activeTarget, historyRef.current) : null),
    [tpmsReading, activeTarget]
  );
  const gaugeCheck = useMemo(
    () => (tpmsReading ? compareWithHandGauge(tpmsReading, gauge) : null),
    [tpmsReading, gauge]
  );

  const disabled = !session || snifferRunning || scanOrClearActive;
  const sev = assessment ? SEVERITY_STYLE[assessment.severity] : null;
  const lastPollFailed = Boolean(tpmsOutcome && tpmsOutcome.kind !== 'ok');
  const isOlderThan60s = tpmsUpdatedAt !== null && nowMs - tpmsUpdatedAt > STALE_THRESHOLD_MS;
  const isStale = Boolean(tpmsReading) && (lastPollFailed || isOlderThan60s);
  const ageText = formatAgeText(tpmsUpdatedAt, nowMs);

  const rfHubAccessCopy =
    session?.ihsViaGateway || sgwState === 'sgw_software_unlocked'
      ? 'Body computer and RF Hub receiver are both reachable via Software SGW Unlock relay over the stock OBD port.'
      : sgwState === 'bypass_active'
        ? 'Body computer works on any adapter; RF Hub receiver is reachable via your 12+8 bypass cable (with vLinker FD+ Pins 3 & 11).'
        : 'Body computer works on any adapter; the RF Hub receiver needs either the 12+8 cable + vLinker FD+ or Software SGW Unlock.';

  return (
    <div className="uconnect-card space-y-4 rounded-2xl border border-slate-800/90 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <CircleGauge className="h-5 w-5 shrink-0 text-orange-400" />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-bold text-slate-100">TPMS Diagnostics</h3>
              {ageText && (
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                    isStale
                      ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                      : 'border-slate-700 bg-slate-900 text-slate-300'
                  }`}
                >
                  <Clock className="h-3 w-3" />
                  {isStale ? `Stale · ${ageText}` : `Updated ${ageText}`}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              Live pressure at each wheel against your street placard or trail air-down target.
              Read-only — nothing is written to the truck.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleReadOnce}
            disabled={disabled || busy || live}
            className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-orange-500/50 bg-orange-500/15 px-4 py-2 text-xs font-bold text-orange-100 hover:bg-orange-500/25 disabled:opacity-40"
          >
            <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} />
            {session ? 'Read Tires' : 'Connect to Read'}
          </button>
          <button
            type="button"
            onClick={() => setLive((v) => !v)}
            disabled={disabled}
            className={`flex min-h-[44px] items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-bold transition disabled:opacity-40 ${
              live
                ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-200'
                : 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
            }`}
          >
            {live ? 'Live: ON' : 'Live: OFF'}
          </button>
        </div>
      </div>

      {/* Street vs Trail Air-Down Target & Placard Controls */}
      <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5" role="group" aria-label="Pressure target mode">
            <button
              type="button"
              onClick={() => setPressureMode('street')}
              aria-pressed={pressureMode === 'street'}
              className={`min-h-[44px] rounded-xl border px-3.5 py-2 text-xs font-bold transition ${
                pressureMode === 'street'
                  ? 'border-orange-500/60 bg-orange-500/20 text-orange-100'
                  : 'border-slate-800 bg-slate-900 text-slate-300 hover:text-slate-100'
              }`}
            >
              Street (37 PSI)
            </button>
            <button
              type="button"
              onClick={() => setPressureMode('trail')}
              aria-pressed={pressureMode === 'trail'}
              className={`min-h-[44px] rounded-xl border px-3.5 py-2 text-xs font-bold transition ${
                pressureMode === 'trail'
                  ? 'border-sky-500/60 bg-sky-500/20 text-sky-100'
                  : 'border-slate-800 bg-slate-900 text-slate-300 hover:text-slate-100'
              }`}
            >
              Trail Air-Down (15–22 PSI)
            </button>
          </div>

          {/* Quick presets */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(pressureMode === 'trail'
              ? [
                  { label: '15 PSI', psi: 15 },
                  { label: '18 PSI', psi: 18 },
                  { label: '20 PSI', psi: 20 },
                  { label: '22 PSI', psi: 22 },
                ]
              : [
                  { label: '36 PSI', psi: 36 },
                  { label: '37 PSI', psi: 37 },
                  { label: '40 PSI', psi: 40 },
                ]
            ).map((preset) => (
              <button
                key={preset.psi}
                type="button"
                onClick={() => setBothTargets(preset.psi)}
                className={`min-h-[44px] rounded-lg border px-2.5 font-mono text-[11px] font-bold transition ${
                  activeTarget.frontPsi === preset.psi && activeTarget.rearPsi === preset.psi
                    ? 'border-orange-500/60 bg-orange-500/20 text-orange-100'
                    : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-slate-800/80 pt-3">
          {(
            [
              { k: 'frontPsi', label: 'Front Target' },
              { k: 'rearPsi', label: 'Rear Target' },
            ] as const
          ).map(({ k, label }) => {
            const inputId = `tpms-target-${k}`;
            return (
              <div key={k} className="flex items-center gap-2">
                <label htmlFor={inputId} className="text-xs font-semibold text-slate-300">
                  {label}
                </label>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => stepTarget(k, -1)}
                    aria-label={`Decrease ${label} PSI`}
                    className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <input
                    id={inputId}
                    type="text"
                    inputMode="numeric"
                    value={placardDraft[k]}
                    onChange={(e) => {
                      const clean = e.target.value.replace(/[^0-9]/g, '').slice(0, 2);
                      setPlacardDraft((prev) => ({ ...prev, [k]: clean }));
                    }}
                    onBlur={() => commitTargetValue(k, placardDraft[k])}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        commitTargetValue(k, placardDraft[k]);
                        (e.target as HTMLInputElement).blur();
                      }
                    }}
                    className="min-h-[44px] w-16 rounded-lg border border-slate-700 bg-slate-900 px-2 text-center font-mono text-sm font-bold text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() => stepTarget(k, 1)}
                    aria-label={`Increase ${label} PSI`}
                    className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
              </div>
            );
          })}
          <span className="text-[11px] text-slate-400">
            {pressureMode === 'trail'
              ? `Trail Air-Down mode (${minPsi}–${maxPsi} PSI). Factory dash TPMS light is expected below street placard.`
              : `Door-jamb cold PSI (${minPsi}–${maxPsi} PSI). Press Enter or tap outside after typing.`}
          </span>
        </div>
      </div>

      {/* Four Corners — ALWAYS 2x2 Top-Down Truck Grid (FL/FR above RL/RR) */}
      <div className="space-y-2">
        <div
          className={`grid grid-cols-2 gap-3 transition-opacity ${isStale ? 'opacity-75' : ''}`}
        >
          {TPMS_CORNERS.map(({ key, label }) => {
            const c = assessment?.corners.find((x) => x.key === key);
            const style = c ? STATUS_STYLE[c.status] : null;
            return (
              <div
                key={key}
                className={`rounded-xl border p-3.5 transition ${
                  style ? style.box : 'border-slate-800 bg-slate-950/70'
                }`}
              >
                <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
                  <span>{label}</span>
                  {style && (
                    <span className={`font-mono text-[10px] font-bold ${style.tag}`}>
                      {style.label}
                    </span>
                  )}
                </div>
                <div className="my-1.5 font-mono text-2xl font-extrabold text-slate-100">
                  {c && c.psi !== null ? c.psi : '—'}{' '}
                  <span className="text-xs font-normal text-slate-400">PSI</span>
                </div>
                <div className="text-[11px] text-slate-300">
                  {c ? c.note : session ? 'Not read yet' : 'Not connected'}
                </div>
                {c && (
                  <div className="mt-1 font-mono text-[10px] text-slate-400">
                    {pressureMode === 'trail' ? 'trail target' : 'placard'} {c.placardPsi} · warn
                    ≤{c.warnAtPsi}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <p className="text-[11px] text-slate-400">
          Note: Factory Jeep Gladiator (JT) TPMS monitors the 4 road wheels only — the under-bed
          spare tire has no factory TPMS sensor.
        </p>
      </div>

      {/* Truck did not give us pressures */}
      {tpmsOutcome && tpmsOutcome.kind !== 'ok' && (
        <div className="space-y-1 rounded-xl border border-amber-500/40 bg-amber-950/20 px-4 py-3 text-xs text-amber-100">
          <div className="font-bold">
            {tpmsOutcome.kind === 'no_answer'
              ? 'The body computer did not return live tire pressures.'
              : 'The body computer answered, but not in the layout this app expects.'}
          </div>
          <div className="text-amber-200/90">
            {tpmsOutcome.detail}. This live read has not been confirmed on a real Gladiator yet, so
            no pressures are guessed. Use a hand gauge and the fault-code read below.
          </div>
          {tpmsOutcome.kind === 'unexpected_format' && (
            <div className="break-all font-mono text-[11px] text-amber-200/85">
              Raw reply: {tpmsOutcome.rawHex}
            </div>
          )}
        </div>
      )}

      {/* Verdict */}
      {assessment && sev && (
        <div className={`space-y-2 rounded-xl border px-4 py-3 ${sev.box}`}>
          <div className="flex items-start gap-2 text-sm font-bold">
            <sev.Icon className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{assessment.headline}</span>
          </div>
          <ol className="list-decimal space-y-1 pl-9 text-xs opacity-95">
            {assessment.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </div>
      )}

      {/* Hand Gauge Cross-Check & Verification Drawer */}
      {tpmsReading && (
        <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3">
          <button
            type="button"
            onClick={() => setShowGauge((v) => !v)}
            aria-expanded={showGauge}
            className="flex min-h-[44px] w-full items-center justify-between text-left text-xs font-bold text-slate-200"
          >
            <span>Verify Sensors Against a Hand Gauge &amp; Raw Reply</span>
            <span className="font-mono text-slate-400">{showGauge ? '−' : '+'}</span>
          </button>
          {showGauge && (
            <div className="space-y-3 border-t border-slate-800/80 pt-3">
              <p className="text-[11px] text-slate-400">
                Type what your mechanical gauge reads at each tire. Worth doing once on this truck
                to confirm the live BCM decode.
              </p>
              <div className="grid grid-cols-2 gap-3">
                {TPMS_CORNERS.map(({ key, label }) => {
                  const id = `tpms-gauge-${key}`;
                  return (
                    <div key={key} className="flex flex-col gap-1">
                      <label htmlFor={id} className="text-[11px] font-semibold text-slate-300">
                        {label}
                      </label>
                      <input
                        id={id}
                        type="number"
                        inputMode="decimal"
                        placeholder="Hand gauge PSI"
                        value={gauge[key] ?? ''}
                        onChange={(e) => {
                          const v = e.target.value;
                          setGauge((g) => {
                            const next = { ...g };
                            if (v === '' || !Number.isFinite(Number(v))) {
                              delete next[key as CornerKey];
                            } else {
                              next[key as CornerKey] = Number(v);
                            }
                            return next;
                          });
                        }}
                        className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 font-mono text-sm text-slate-100"
                      />
                    </div>
                  );
                })}
              </div>
              {gaugeCheck && (
                <div
                  className={`text-xs font-semibold ${
                    gaugeCheck.agrees ? 'text-emerald-300' : 'text-amber-300'
                  }`}
                >
                  {gaugeCheck.summary}
                </div>
              )}
              <div className="break-all rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-2 font-mono text-[11px] text-slate-400">
                Raw reply: {tpmsReading.rawHex}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Fault Codes */}
      <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-slate-300">
            <span className="font-bold text-slate-100">Fault codes from the TPMS modules</span> —
            every code they hold is listed, not only tire ones. {rfHubAccessCopy}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleReadCodes}
              disabled={disabled || dtcBusy}
              className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-sky-500/45 bg-sky-500/15 px-4 py-2 text-xs font-bold text-sky-100 hover:bg-sky-500/25 disabled:opacity-40"
            >
              <ScanSearch className={`h-4 w-4 ${dtcBusy ? 'animate-pulse' : ''}`} />
              {dtcBusy ? 'Reading...' : 'Read Codes'}
            </button>
            <button
              type="button"
              onClick={handleClearCodes}
              disabled={disabled || clearBusy || dtcBusy}
              className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-red-500/45 bg-red-500/10 px-4 py-2 text-xs font-bold text-red-100 hover:bg-red-500/20 disabled:opacity-40"
            >
              <Eraser className={`h-4 w-4 ${clearBusy ? 'animate-pulse' : ''}`} />
              {clearBusy ? 'Clearing...' : 'Clear Stored DTCs'}
            </button>
          </div>
        </div>

        {clearResults && (
          <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2.5 space-y-1">
            {clearResults.map((r) => (
              <div key={r.ecu.id} className="flex flex-wrap items-baseline gap-x-2 text-[11px]">
                <span
                  className={`font-mono font-bold ${r.cleared ? 'text-emerald-400' : 'text-slate-500'}`}
                >
                  {r.cleared ? 'CLEARED' : 'NOT CLEARED'}
                </span>
                <span className="font-bold text-slate-200">{r.ecu.shortName}</span>
                <span className="text-slate-400">{r.detail}</span>
              </div>
            ))}
            <div className="pt-1 text-[10px] leading-relaxed text-slate-500">
              UDS 14 FFFFFF wipes every stored code in each module — not just tire ones. An active fault
              (low pressure, dead sensor) sets the light again on the next drive cycle; clearing memory
              repairs nothing by itself.
            </div>
          </div>
        )}

        {dtcSources?.map((src) => (
          <div
            key={src.ecu.id}
            className="rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2.5"
          >
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-200">{src.ecu.shortName}</span>
              <span
                className={`font-mono text-[10px] font-bold ${
                  !src.reached
                    ? 'text-slate-400'
                    : src.dtcs.length
                      ? 'text-amber-300'
                      : 'text-emerald-400'
                }`}
              >
                {!src.reached
                  ? 'NOT READ'
                  : src.dtcs.length
                    ? `${src.dtcs.length} CODE${src.dtcs.length > 1 ? 'S' : ''}`
                    : 'NO CODES'}
              </span>
            </div>
            {!src.reached && (
              <div className="mt-1 text-[11px] text-slate-400">{src.skippedReason}</div>
            )}
            {src.dtcs.map((d) => {
              const info = describeJeepDtc(d.code);
              const fallback = !info ? decodeFallbackDtc(d.code) : null;
              return (
                <div
                  key={`${d.code}-${d.statusByte}`}
                  className="mt-1.5 flex flex-wrap items-baseline gap-x-2 text-[11px]"
                >
                  <span className="font-mono font-bold text-amber-200">{d.code}</span>
                  <span className={d.active ? 'text-red-300' : 'text-slate-400'}>
                    {d.active ? 'active now' : d.pending ? 'pending' : 'stored'}
                  </span>
                  <span className="text-slate-300">
                    {info
                      ? info.title
                      : `${fallback?.system} — ${fallback?.scope}${fallback?.ftbNote ? ` (${fallback.ftbNote})` : ''}`}
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
};
