import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, CircleGauge, RefreshCw, ScanSearch, XCircle } from 'lucide-react';
import { useGladiator } from '../context/GladiatorContext';
import { describeJeepDtc } from '../lib/gladiator/dtcDescriptions';
import {
  assessTpms,
  compareWithHandGauge,
  CornerKey,
  CornerStatus,
  FourCorner,
  loadTpmsPlacard,
  readLiveTpms,
  readTpmsRelatedDtcs,
  saveTpmsPlacard,
  TPMS_CORNERS,
  TpmsDtcSource,
  TpmsHistory,
  TpmsPlacard,
  TpmsReadOutcome,
  TpmsReading,
} from '../lib/gladiator/tpmsDiagnostics';

const STATUS_STYLE: Record<CornerStatus, { box: string; tag: string; label: string }> = {
  ok: { box: 'border-emerald-500/50 bg-emerald-950/25', tag: 'text-emerald-400', label: 'OK' },
  under: { box: 'border-amber-500/50 bg-amber-950/20', tag: 'text-amber-300', label: 'UNDER' },
  over: { box: 'border-amber-500/50 bg-amber-950/20', tag: 'text-amber-300', label: 'OVER' },
  low: { box: 'border-red-500/60 bg-red-950/30', tag: 'text-red-300', label: 'LOW' },
  no_signal: { box: 'border-red-500/60 bg-red-950/30', tag: 'text-red-300', label: 'NO SIGNAL' },
  maybe_stuck: { box: 'border-sky-500/50 bg-sky-950/20', tag: 'text-sky-300', label: 'NOT MOVING?' },
};

const SEVERITY_STYLE = {
  good: { box: 'border-emerald-500/40 bg-emerald-950/20 text-emerald-100', Icon: CheckCircle2 },
  attention: { box: 'border-amber-500/40 bg-amber-950/20 text-amber-100', Icon: AlertTriangle },
  fault: { box: 'border-red-500/45 bg-red-950/25 text-red-100', Icon: XCircle },
} as const;

/**
 * TPMS Diagnostics — four-corner live pressures against the door placard, a plain-language
 * verdict tied to what the dash light is doing, and read-only fault codes from the BCM / RF Hub.
 * Shows "—" until the truck actually answers; never a placeholder pressure.
 */
export const TpmsDiagnosticsCard: React.FC = () => {
  const { session, activeBcm, sgwState, speedMph, snifferRunning } = useGladiator();

  const [placard, setPlacard] = useState<TpmsPlacard>(() => loadTpmsPlacard());
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<TpmsReadOutcome | null>(null);
  const [reading, setReading] = useState<TpmsReading | null>(null);
  const [, setTick] = useState(0);

  const [gauge, setGauge] = useState<Partial<FourCorner<number>>>({});
  const [showGauge, setShowGauge] = useState(false);

  const [dtcBusy, setDtcBusy] = useState(false);
  const [dtcSources, setDtcSources] = useState<TpmsDtcSource[] | null>(null);

  const historyRef = useRef(new TpmsHistory());
  const speedRef = useRef<number | null>(speedMph);
  speedRef.current = speedMph;

  // A new link (or losing it) invalidates everything read so far.
  useEffect(() => {
    historyRef.current.reset();
    setReading(null);
    setOutcome(null);
    setDtcSources(null);
    setLive(false);
  }, [session]);

  const sampleOnce = async () => {
    if (!session || snifferRunning) return;
    const res = await readLiveTpms(session, activeBcm);
    setOutcome(res);
    if (res.kind === 'ok') {
      historyRef.current.add(res.reading, speedRef.current);
      setReading(res.reading);
      setTick((n) => n + 1);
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
    if (!live || !session || snifferRunning) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const loop = async () => {
      if (!active) return;
      await sampleOnce().catch(() => undefined);
      if (active) timer = setTimeout(loop, 2000);
    };
    loop();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, session, snifferRunning, activeBcm]);

  const handleReadCodes = async () => {
    if (!session || snifferRunning) return;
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

  const updatePlacard = (patch: Partial<TpmsPlacard>) => {
    const next = { ...placard, ...patch };
    setPlacard(next);
    saveTpmsPlacard(next);
  };

  const assessment = useMemo(
    () => (reading ? assessTpms(reading, placard, historyRef.current) : null),
    // history mutates in place; `reading` identity changes with every sample
    [reading, placard]
  );
  const gaugeCheck = useMemo(
    () => (reading ? compareWithHandGauge(reading, gauge) : null),
    [reading, gauge]
  );

  const disabled = !session || snifferRunning;
  const sev = assessment ? SEVERITY_STYLE[assessment.severity] : null;

  return (
    <div className="uconnect-card rounded-2xl border border-slate-800/90 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <CircleGauge className="h-5 w-5 text-orange-400" />
          <div>
            <h3 className="text-base font-bold text-slate-100">TPMS Diagnostics</h3>
            <p className="text-xs text-slate-400">
              Live pressure at each wheel against your door placard. Read-only — nothing is written to the truck.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleReadOnce}
            disabled={disabled || busy || live}
            className="flex min-h-[42px] items-center gap-1.5 rounded-xl border border-orange-500/50 bg-orange-500/15 px-4 py-2 text-xs font-bold text-orange-100 hover:bg-orange-500/25 disabled:opacity-40"
          >
            <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} />
            {session ? 'Read Tires' : 'Connect to Read'}
          </button>
          <button
            onClick={() => setLive((v) => !v)}
            disabled={disabled}
            className={`flex min-h-[42px] items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-bold transition disabled:opacity-40 ${
              live
                ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-200'
                : 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
            }`}
          >
            {live ? 'Live: ON' : 'Live: OFF'}
          </button>
        </div>
      </div>

      {/* Door placard */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3">
        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
          Door placard (cold PSI)
        </span>
        {(
          [
            { k: 'frontPsi', label: 'Front' },
            { k: 'rearPsi', label: 'Rear' },
          ] as const
        ).map(({ k, label }) => (
          <label key={k} className="flex items-center gap-2 text-xs text-slate-300">
            {label}
            <input
              type="number"
              inputMode="numeric"
              min={20}
              max={60}
              value={placard[k]}
              onChange={(e) => {
                const n = Math.round(Number(e.target.value));
                if (Number.isFinite(n) && n >= 20 && n <= 60) updatePlacard({ [k]: n });
              }}
              className="min-h-[38px] w-16 rounded-lg border border-slate-700 bg-slate-900 px-2 text-center font-mono text-sm font-bold text-slate-100"
            />
          </label>
        ))}
        <span className="text-[11px] text-slate-500">
          Set these from the sticker in the driver door jamb.
        </span>
      </div>

      {/* Four corners */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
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
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-400">
                <span>{label}</span>
                {style && (
                  <span className={`font-mono text-[10px] font-bold ${style.tag}`}>{style.label}</span>
                )}
              </div>
              <div className="my-1.5 font-mono text-2xl font-extrabold text-slate-100">
                {c && c.psi !== null ? c.psi : '—'}{' '}
                <span className="text-xs font-normal text-slate-400">PSI</span>
              </div>
              <div className="text-[11px] text-slate-400">
                {c ? c.note : session ? 'Not read yet' : 'Not connected'}
              </div>
              {c && (
                <div className="mt-1 font-mono text-[10px] text-slate-500">
                  placard {c.placardPsi} · light at ≤{c.warnAtPsi}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Truck did not give us pressures */}
      {outcome && outcome.kind !== 'ok' && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-950/20 px-4 py-3 text-xs text-amber-100 space-y-1">
          <div className="font-bold">
            {outcome.kind === 'no_answer'
              ? 'The body computer did not return live tire pressures.'
              : 'The body computer answered, but not in the layout this app expects.'}
          </div>
          <div className="text-amber-200/80">
            {outcome.detail}. This live read has not been confirmed on a real Gladiator yet, so no
            pressures are shown rather than guessed ones. Use a hand gauge, and the fault-code read below.
          </div>
          {outcome.kind === 'unexpected_format' && (
            <div className="font-mono text-[11px] text-amber-200/70">Raw reply: {outcome.rawHex}</div>
          )}
        </div>
      )}

      {/* Verdict */}
      {assessment && sev && (
        <div className={`rounded-xl border px-4 py-3 space-y-2 ${sev.box}`}>
          <div className="flex items-start gap-2 text-sm font-bold">
            <sev.Icon className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{assessment.headline}</span>
          </div>
          <ol className="list-decimal space-y-1 pl-9 text-xs opacity-90">
            {assessment.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </div>
      )}

      {/* Hand gauge cross-check */}
      {reading && (
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3 space-y-2.5">
          <button
            onClick={() => setShowGauge((v) => !v)}
            className="flex min-h-[36px] w-full items-center justify-between text-left text-xs font-bold text-slate-200"
          >
            <span>Check the sensors against a hand gauge</span>
            <span className="font-mono text-slate-500">{showGauge ? '−' : '+'}</span>
          </button>
          {showGauge && (
            <>
              <p className="text-[11px] text-slate-400">
                Type what your gauge reads at each tire. Worth doing once on this truck to confirm the live numbers.
              </p>
              <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                {TPMS_CORNERS.map(({ key, label }) => (
                  <label key={key} className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
                    {label}
                    <input
                      type="number"
                      inputMode="decimal"
                      placeholder="PSI"
                      value={gauge[key] ?? ''}
                      onChange={(e) => {
                        const v = e.target.value;
                        setGauge((g) => {
                          const next = { ...g };
                          if (v === '' || !Number.isFinite(Number(v))) delete next[key as CornerKey];
                          else next[key as CornerKey] = Number(v);
                          return next;
                        });
                      }}
                      className="min-h-[38px] w-20 rounded-lg border border-slate-700 bg-slate-900 px-2 text-center font-mono text-sm text-slate-100"
                    />
                  </label>
                ))}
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
            </>
          )}
          <div className="font-mono text-[10px] text-slate-600">Raw reply: {reading.rawHex}</div>
        </div>
      )}

      {/* Fault codes */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-slate-300">
            <span className="font-bold text-slate-100">Fault codes from the TPMS modules</span> — every
            code they hold is listed, not only tire ones. Body computer works on any adapter; the RF Hub
            receiver needs the 12+8 cable and vLinker FD+.
          </div>
          <button
            onClick={handleReadCodes}
            disabled={disabled || dtcBusy}
            className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-sky-500/45 bg-sky-500/15 px-3.5 py-2 text-xs font-bold text-sky-100 hover:bg-sky-500/25 disabled:opacity-40"
          >
            <ScanSearch className={`h-4 w-4 ${dtcBusy ? 'animate-pulse' : ''}`} />
            {dtcBusy ? 'Reading...' : 'Read Codes'}
          </button>
        </div>

        {dtcSources?.map((src) => (
          <div key={src.ecu.id} className="rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-200">{src.ecu.shortName}</span>
              <span
                className={`font-mono text-[10px] font-bold ${
                  !src.reached
                    ? 'text-slate-500'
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
            {!src.reached && <div className="mt-1 text-[11px] text-slate-400">{src.skippedReason}</div>}
            {src.dtcs.map((d) => {
              const info = describeJeepDtc(d.code);
              return (
                <div key={d.code} className="mt-1.5 flex flex-wrap items-baseline gap-x-2 text-[11px]">
                  <span className="font-mono font-bold text-amber-200">{d.code}</span>
                  <span className={d.active ? 'text-red-300' : 'text-slate-400'}>
                    {d.active ? 'active now' : 'stored'}
                  </span>
                  <span className="text-slate-300">
                    {info ? info.title : 'No description in this app — look the code up before acting on it'}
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
