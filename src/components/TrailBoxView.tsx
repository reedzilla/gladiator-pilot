import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BatteryWarning,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Gauge,
  Loader2,
  Minus,
  Plus,
  Power,
  Radio,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { macroOverrideKey, useGladiator } from '../context/GladiatorContext';
import { findModuleById, GLADIATOR_MODULES } from '../lib/gladiator/moduleCatalog';
import { canWriteThroughSgw } from '../lib/gladiator/sgwUnlock';
import { playAlertChime } from '../lib/gladiator/telemetryLogger';
import { readLiveTpms, TPMS_CORNERS } from '../lib/gladiator/tpmsDiagnostics';
import { SavedUdsMacro, vaultDb } from '../lib/storage/vaultDb';
import { EcuEndpoint } from '../lib/transport/types';
import { ConfirmDialog, ConfirmPrecheck } from './ConfirmDialog';
import { OfflineLinkBanner } from './OfflineLinkBanner';

const DEMO_SWITCHES: SavedUdsMacro[] = [
  {
    id: -1,
    createdAt: 0,
    name: 'ABS Tire Size Re-Learn',
    category: 'routine_31',
    bus: 'CAN_C',
    bits: 11,
    txId: '747',
    rxId: '4C7',
    scheme: 'fca_minus280',
    stepsHex: ['10 03', '31 01 F0 01'],
    provenance: 'sim_demo',
    notes: 'Initializes ABS/ESC wheel-speed reference after BCM tire change',
  },
  {
    id: -2,
    createdAt: 0,
    name: 'Camp / Trail Light Sweep',
    category: 'live_2f',
    bus: 'CAN_C',
    bits: 11,
    txId: '620',
    rxId: '504',
    scheme: 'fca_asymmetric',
    stepsHex: ['10 03', '2F D1 20 03 01'],
    releaseStepsHex: ['2F D1 20 00'],
    provenance: 'sim_demo',
    notes: 'Actuates exterior lamps via UDS 0x2F IOControl (tap again to release)',
  },
  {
    id: -3,
    createdAt: 0,
    name: '4-Low Cooling Fan 100% Override',
    category: 'live_2f',
    bus: 'CAN_C',
    bits: 11,
    txId: '620',
    rxId: '504',
    scheme: 'fca_asymmetric',
    stepsHex: ['10 03', '2F D1 28 03 FF'],
    releaseStepsHex: ['2F D1 28 00'],
    provenance: 'sim_demo',
    notes: 'Pre-cools radiator & intercooler during slow summer rock crawls',
  },
  {
    id: -4,
    createdAt: 0,
    name: 'Winch / Alternator Field Boost',
    category: 'live_2f',
    bus: 'CAN_C',
    bits: 11,
    txId: '620',
    rxId: '504',
    scheme: 'fca_asymmetric',
    stepsHex: ['10 03', '2F D1 32 03 01'],
    releaseStepsHex: ['2F D1 32 00'],
    provenance: 'sim_demo',
    notes: 'Commands smart-charging voltage target up to 14.4V before heavy winch pulls',
  },
  {
    id: -5,
    createdAt: 0,
    name: 'Stealth Dark-Camp Blackout',
    category: 'live_2f',
    bus: 'CAN_C',
    bits: 11,
    txId: '620',
    rxId: '504',
    scheme: 'fca_asymmetric',
    stepsHex: ['10 03', '2F D1 22 03 00'],
    releaseStepsHex: ['2F D1 22 00'],
    provenance: 'sim_demo',
    notes: 'Suppresses exterior courtesy/halo flash at dark overland campsites',
  },
  {
    id: -6,
    createdAt: 0,
    name: 'ABS Brake Hold / Bleed Prep',
    category: 'routine_31',
    bus: 'CAN_C',
    bits: 11,
    txId: '747',
    rxId: '4C7',
    scheme: 'fca_minus280',
    stepsHex: ['10 03', '31 01 02 05'],
    provenance: 'sim_demo',
    notes: 'Runs hydraulic valve routine on ABS 747 → 4C7',
  },
];

interface SwitchFeedback {
  ok: boolean;
  title: string;
  detail: string;
  rawHex?: string;
}

function isHighRiskSwitch(sw: SavedUdsMacro): boolean {
  if (sw.category === 'routine_31' || sw.category === 'coding_2e') return true;
  if (sw.txId.toUpperCase() === '747') return true;
  if (/(abs|bleed|blackout|brake|re-learn|relearn|airbag|orc|steering)/i.test(`${sw.name} ${sw.notes ?? ''}`)) {
    return true;
  }
  return sw.stepsHex.some((step) => {
    const clean = step.replace(/\s+/g, '').toUpperCase();
    return clean.startsWith('31') || clean.startsWith('2E');
  });
}

function validateHexSteps(rawText: string, required: boolean): { steps: string[]; error: string | null } {
  const lines = rawText
    .split(/[\r\n,;]+/)
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

  if (lines.length === 0) {
    return {
      steps: [],
      error: required ? 'Enter at least one UDS hex command (e.g. 10 03).' : null,
    };
  }

  for (let i = 0; i < lines.length; i++) {
    const compact = lines[i].replace(/\s+/g, '');
    if (!/^[0-9A-F]+$/.test(compact)) {
      return {
        steps: [],
        error: `Line ${i + 1} ("${lines[i]}") contains non-hex characters. Use 0-9 and A-F only.`,
      };
    }
    if (compact.length < 2 || compact.length % 2 !== 0) {
      return {
        steps: [],
        error: `Line ${i + 1} ("${lines[i]}") has odd length (${compact.length} hex chars). Every byte must be 2 hex digits.`,
      };
    }
  }

  const normalized = lines.map((line) => {
    const compact = line.replace(/\s+/g, '');
    return compact.match(/.{1,2}/g)?.join(' ') ?? compact;
  });
  return { steps: normalized, error: null };
}

export const TrailBoxView: React.FC = () => {
  const {
    session,
    simTransport,
    activeBcm,
    sgwState,
    speedMph,
    batteryVolts,
    macros,
    refreshVault,
    snifferRunning,
    activeOverrides,
    registerActiveOverride,
    releaseOverride,
    releaseAllOverrides,
    tpmsReading,
    tpmsOutcome,
    setTpmsState,
    pushToast,
    setActiveTab,
  } = useGladiator();

  const [busySwitchKey, setBusySwitchKey] = useState<string | null>(null);
  const [releasingAll, setReleasingAll] = useState(false);
  const [feedback, setFeedback] = useState<SwitchFeedback | null>(null);
  const [showRawFeedback, setShowRawFeedback] = useState(false);
  const [showBuilder, setShowBuilder] = useState(false);
  const [pendingEngageSwitch, setPendingEngageSwitch] = useState<SavedUdsMacro | null>(null);
  const [pendingDeleteSwitch, setPendingDeleteSwitch] = useState<SavedUdsMacro | null>(null);

  // Trailhead 4-Corner Air-Down / Air-Up Live Assistant (shared TPMS state via context)
  const [targetPsi, setTargetPsi] = useState<number>(18);
  const [targetDraft, setTargetDraft] = useState<string>('18');
  const [pollingTires, setPollingTires] = useState<boolean>(false);
  const prevTiresRef = useRef<{ fl: number | null; fr: number | null; rl: number | null; rr: number | null }>({
    fl: tpmsReading?.psi.fl ?? null,
    fr: tpmsReading?.psi.fr ?? null,
    rl: tpmsReading?.psi.rl ?? null,
    rr: tpmsReading?.psi.rr ?? null,
  });

  // Custom switch builder state (defaults to activeBcm.id)
  const [newName, setNewName] = useState('');
  const [newEcuId, setNewEcuId] = useState(activeBcm.id);
  const [ecuTouched, setEcuTouched] = useState(false);
  const [newSteps, setNewSteps] = useState('10 03\n2F D1 20 03 01');
  const [newRelease, setNewRelease] = useState('2F D1 20 00');

  useEffect(() => {
    if (!ecuTouched) {
      setNewEcuId(activeBcm.id);
    }
  }, [activeBcm.id, ecuTouched]);

  useEffect(() => {
    if (tpmsReading) {
      prevTiresRef.current = tpmsReading.psi;
    }
  }, [tpmsReading]);

  const commitTargetPsi = (raw: string) => {
    const parsed = Math.round(Number(raw));
    const clamped = Number.isFinite(parsed) ? Math.max(10, Math.min(60, parsed)) : targetPsi;
    setTargetPsi(clamped);
    setTargetDraft(String(clamped));
  };

  const applyPresetTargetPsi = (psi: number) => {
    const clamped = Math.max(10, Math.min(60, psi));
    setTargetPsi(clamped);
    setTargetDraft(String(clamped));
  };

  const sampleTirePressures = async () => {
    if (!session || snifferRunning) return;
    const res = await readLiveTpms(session, activeBcm);
    if (res.kind === 'ok') {
      const prev = prevTiresRef.current;
      const next = res.reading.psi;
      const hitTarget = (oldV: number | null, newV: number | null) =>
        oldV !== null &&
        newV !== null &&
        Math.abs(oldV - targetPsi) > 1 &&
        Math.abs(newV - targetPsi) <= 1;
      if (
        hitTarget(prev.fl, next.fl) ||
        hitTarget(prev.fr, next.fr) ||
        hitTarget(prev.rl, next.rl) ||
        hitTarget(prev.rr, next.rr)
      ) {
        playAlertChime(false);
      }
      prevTiresRef.current = next;
      setTpmsState(res.reading, res);
    } else {
      setTpmsState(null, res);
    }
  };

  useEffect(() => {
    if (!pollingTires || !session || snifferRunning) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const loop = async () => {
      if (!active) return;
      await sampleTirePressures().catch(() => undefined);
      if (active) timer = setTimeout(loop, 1200);
    };
    loop();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pollingTires, session, snifferRunning, targetPsi, activeBcm]);

  const isRealTruck = Boolean(session && !simTransport);
  const canWrite = canWriteThroughSgw(sgwState);
  const canTransmit = Boolean(session) && canWrite && !snifferRunning;
  const speedStationary = speedMph === null || speedMph <= 0.5;
  const lowVoltage = batteryVolts !== null && batteryVolts < 12.0;

  // Show user macros + demo switches (on real trucks, sim_demo switches are shown strictly disabled/blocked!)
  const allSwitches: SavedUdsMacro[] = useMemo(() => {
    if (!session || simTransport) {
      return [...macros, ...DEMO_SWITCHES];
    }
    return macros.length > 0 ? macros : DEMO_SWITCHES;
  }, [macros, session, simTransport]);

  const activeOverrideKeys = useMemo(
    () => new Set(activeOverrides.map((m) => macroOverrideKey(m))),
    [activeOverrides]
  );

  const resolveSwitchForSession = (sw: SavedUdsMacro): { resolvedMacro: SavedUdsMacro; endpoint: EcuEndpoint } => {
    const useResolvedBcm = (sw.id ?? 0) < 0 && sw.txId === '620';
    const bus = useResolvedBcm ? activeBcm.bus : sw.bus;
    const bits = useResolvedBcm ? activeBcm.bits : sw.bits;
    const txId = useResolvedBcm ? activeBcm.txId : sw.txId;
    const rxId = useResolvedBcm ? activeBcm.rxId : sw.rxId;
    const scheme = useResolvedBcm ? activeBcm.scheme : sw.scheme;

    const resolvedMacro: SavedUdsMacro = {
      ...sw,
      bus,
      bits,
      txId,
      rxId,
      scheme,
    };

    const endpoint: EcuEndpoint = {
      id: `SW_${sw.id ?? sw.name}`,
      shortName: sw.name,
      fullName: sw.name,
      bus,
      bits,
      txId,
      rxId,
      scheme,
      category: 'body',
      provenance: 'jl_jt_architecture',
    };

    return { resolvedMacro, endpoint };
  };

  const executeSwitch = async (sw: SavedUdsMacro, isRelease: boolean) => {
    if (!session) return;

    // Hard safety guard: NEVER transmit sim_demo switches on a real truck
    if (!isRelease && isRealTruck && sw.provenance === 'sim_demo') {
      const msg = 'Unverified demo switches are disabled on real vehicles. Capture a real command in Backups & Lab -> Sniffer.';
      setFeedback({ ok: false, title: `${sw.name} Blocked`, detail: msg });
      pushToast({ tone: 'warn', title: 'Demo Switch Blocked', detail: msg });
      return;
    }

    const key = macroOverrideKey(sw);
    const { resolvedMacro, endpoint } = resolveSwitchForSession(sw);

    setBusySwitchKey(key);
    setShowRawFeedback(false);

    try {
      if (isRelease) {
        const ok = await releaseOverride(resolvedMacro);
        setFeedback({
          ok,
          title: ok ? `Released: ${sw.name}` : `Release Warning: ${sw.name}`,
          detail: ok
            ? 'ECU control returned to stock (UDS 0x2F ReturnControlToECU).'
            : 'Release command sent, but ECU did not confirm positive response. Verify module status.',
          rawHex: resolvedMacro.releaseStepsHex?.join(' → '),
        });
        return;
      }

      const steps = resolvedMacro.stepsHex;
      const exec = async () => {
        let allOk = true;
        const replies: string[] = [];
        for (const step of steps) {
          const resp = await session.requestUds(endpoint, step, 2500);
          replies.push(`${step} => ${resp.ok ? resp.hex : resp.errorReason || 'NO DATA'}`);
          if (!resp.ok) {
            allOk = false;
            break;
          }
        }
        return { allOk, rawText: replies.join(' | ') };
      };

      const outcome =
        endpoint.bus === 'CAN_IHS' || endpoint.bits === 29
          ? await session.withBusSafetyRestore(endpoint.bus, endpoint.bits, exec)
          : await exec();

      if (outcome.allOk) {
        if (resolvedMacro.releaseStepsHex?.length) {
          registerActiveOverride(resolvedMacro);
        }
        const detail = resolvedMacro.releaseStepsHex?.length
          ? 'Override engaged and keep-alive active across tabs. Tap again (or Release All) to return to stock.'
          : 'Routine completed with positive ECU response.';
        setFeedback({
          ok: true,
          title: `${sw.name} — Success`,
          detail,
          rawHex: outcome.rawText,
        });
        pushToast({
          tone: 'success',
          title: resolvedMacro.releaseStepsHex?.length ? `Engaged: ${sw.name}` : `Completed: ${sw.name}`,
          detail,
        });
      } else {
        setFeedback({
          ok: false,
          title: `${sw.name} — Rejected`,
          detail: 'The module did not accept all UDS steps. Expand raw hex below to inspect NRC/response.',
          rawHex: outcome.rawText,
        });
        pushToast({
          tone: 'error',
          title: `${sw.name} Failed`,
          detail: outcome.rawText,
        });
      }
    } catch (err) {
      const msg = (err as Error).message || 'Unexpected UDS transport error';
      setFeedback({
        ok: false,
        title: `${sw.name} — Error`,
        detail: msg,
      });
      pushToast({
        tone: 'error',
        title: `${sw.name} Error`,
        detail: msg,
      });
    } finally {
      setBusySwitchKey(null);
    }
  };

  const handleSwitchClick = (sw: SavedUdsMacro) => {
    const key = macroOverrideKey(sw);
    const isLatched = activeOverrideKeys.has(key);

    // Instant 1-tap release (never gated by confirm dialog or speed!)
    if (isLatched && sw.releaseStepsHex?.length) {
      executeSwitch(sw, true).catch(() => undefined);
      return;
    }

    // Hard block sim_demo on real vehicles
    if (isRealTruck && sw.provenance === 'sim_demo') return;

    // Require ConfirmDialog before engaging high-risk / stationary switches
    if (isHighRiskSwitch(sw)) {
      setPendingEngageSwitch(sw);
      return;
    }

    executeSwitch(sw, false).catch(() => undefined);
  };

  const handleReleaseAll = async () => {
    setReleasingAll(true);
    try {
      await releaseAllOverrides();
      setFeedback({
        ok: true,
        title: 'All Active Overrides Released',
        detail: 'Sent 0x2F ReturnControlToECU to every active Trail Box switch.',
      });
    } finally {
      setReleasingAll(false);
    }
  };

  const stepsValidation = useMemo(() => validateHexSteps(newSteps, true), [newSteps]);
  const releaseValidation = useMemo(() => validateHexSteps(newRelease, false), [newRelease]);
  const canSaveSwitch =
    Boolean(newName.trim()) && !stepsValidation.error && !releaseValidation.error;

  const handleSaveSwitch = async () => {
    if (!canSaveSwitch) return;
    const ecu = findModuleById(newEcuId);
    await vaultDb.macros.add({
      createdAt: Date.now(),
      name: newName.trim(),
      category: releaseValidation.steps.length ? 'live_2f' : 'routine_31',
      bus: ecu.bus,
      bits: ecu.bits,
      txId: ecu.txId,
      rxId: ecu.rxId,
      scheme: ecu.scheme,
      stepsHex: stepsValidation.steps,
      releaseStepsHex: releaseValidation.steps.length ? releaseValidation.steps : undefined,
      provenance: 'user_defined',
    });

    const savedName = newName.trim();
    setNewName('');
    setShowBuilder(false);
    await refreshVault();
    pushToast({
      tone: 'success',
      title: `Saved "${savedName}"`,
      detail: `Added to Trail Box targeting ${ecu.shortName} (${ecu.txId}→${ecu.rxId}).`,
    });
  };

  const handleConfirmDeleteSwitch = async () => {
    if (!pendingDeleteSwitch?.id || pendingDeleteSwitch.id <= 0) {
      setPendingDeleteSwitch(null);
      return;
    }
    const sw = pendingDeleteSwitch;
    await vaultDb.macros.delete(sw.id!);
    await refreshVault();
    setPendingDeleteSwitch(null);
    pushToast({
      tone: 'info',
      title: `Removed "${sw.name}"`,
      detail: 'Custom switch removed from Trail Box.',
    });
  };

  // Distinct, accurate status copy (never blame missing 12+8 cable when Sniffer is running!)
  const headerSubtitle = !session
    ? 'Connect your OBD adapter (or Demo Truck) to arm live switches and air-down tire monitoring.'
    : snifferRunning
      ? 'Live switches paused while the Autel Y-Splitter Sniffer is capturing CAN frames. Stop the sniffer in Backups & Lab to transmit.'
      : !canWrite
        ? 'Plug in your 12+8 SGW Bypass Cable or try Software SGW Unlock to arm live switches.'
        : isRealTruck
          ? 'Connected to real vehicle — only wire-captured or custom verified switches can transmit.'
          : 'Demo Truck unlocked — tap any backlit rocker switch to test live UDS actuations or service routines.';

  const engagePrechecks: ConfirmPrecheck[] = pendingEngageSwitch
    ? [
        { label: 'Adapter Connected', passed: Boolean(session) },
        {
          label:
            sgwState === 'bypass_active'
              ? '12+8 SGW Bypass Active'
              : sgwState === 'sgw_software_unlocked'
                ? 'Software SGW Unlock Active (UDS 0x27)'
                : 'SGW Write Path Closed (12+8 or Software Unlock required)',
          passed: canWrite,
        },
        {
          label: `Vehicle Stationary / 0 MPH (${speedMph !== null ? `${speedMph} mph` : '0 mph'})`,
          passed: speedStationary,
        },
        {
          label: `Battery Voltage >= 12.0V (${batteryVolts !== null ? `${batteryVolts.toFixed(1)}V` : 'Unknown'})`,
          passed: !lowVoltage,
        },
        { label: 'Passive CAN Sniffer Stopped', passed: !snifferRunning },
      ]
    : [];

  return (
    <div className="space-y-5">
      <OfflineLinkBanner />

      {/* Header Bar */}
      <div className="uconnect-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800/90 px-5 py-4">
        <div className="flex items-start gap-3">
          <Zap className="mt-0.5 h-5 w-5 shrink-0 text-orange-400" />
          <div>
            <h2 className="text-base font-bold text-slate-100">
              Trail Box — Overland Switch Pod &amp; Air-Down Assistant
            </h2>
            <p className="text-xs text-slate-400">{headerSubtitle}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeOverrides.length > 0 && (
            <button
              type="button"
              onClick={handleReleaseAll}
              disabled={releasingAll || snifferRunning}
              className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-amber-500/60 bg-amber-500/20 px-4 py-2 text-xs font-extrabold text-amber-100 hover:bg-amber-500/30 disabled:opacity-40"
            >
              {releasingAll ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Power className="h-4 w-4" />
              )}
              Release All ({activeOverrides.length})
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowBuilder(!showBuilder)}
            className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-orange-500/50 bg-orange-500/15 px-4 py-2 text-xs font-bold text-orange-200 hover:bg-orange-500/25"
          >
            <Plus className="h-4 w-4" />
            Add Custom Switch
          </button>
        </div>
      </div>

      {/* Sniffer-Paused Dedicated Banner */}
      {session && snifferRunning && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/45 bg-amber-950/25 px-4 py-3 text-xs text-amber-100">
          <div className="flex items-center gap-2">
            <Radio className="h-4 w-4 shrink-0 animate-pulse text-amber-400" />
            <span>
              <strong>Passive CAN Sniffer is running:</strong> Trail Box switches and live TPMS
              polling are paused to avoid colliding with STMA/ATMA capture.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('lab')}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-amber-500/50 bg-amber-500/15 px-3 py-1.5 font-bold text-amber-100 hover:bg-amber-500/25"
          >
            Backups &amp; Lab
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Low Voltage Warning Banner */}
      {session && lowVoltage && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-500/50 bg-amber-950/25 px-4 py-2.5 text-xs text-amber-200">
          <BatteryWarning className="h-4 w-4 shrink-0 text-amber-400" />
          <span>
            <strong>Low Battery Warning ({batteryVolts?.toFixed(1)}V):</strong> Keep battery above
            12.0V (or engine idling) before running high-draw actuators or ABS service routines.
          </span>
        </div>
      )}

      {/* Trailhead 4-Corner Tire Fill / Air-Down Assistant (shared TPMS context) */}
      <div className="uconnect-card space-y-4 rounded-2xl border border-slate-800/90 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Gauge className="h-4 w-4 text-orange-400" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
              Trailhead 4-Corner Air-Down / Air-Up Assistant
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {[
              { label: 'Crawl 15', psi: 15 },
              { label: 'Trail 18', psi: 18 },
              { label: 'Sand 22', psi: 22 },
              { label: 'Street 37', psi: 37 },
            ].map((p) => (
              <button
                key={p.psi}
                type="button"
                onClick={() => applyPresetTargetPsi(p.psi)}
                className={`min-h-[44px] rounded-lg border px-3 py-1.5 font-mono text-[11px] font-bold transition ${
                  targetPsi === p.psi
                    ? 'border-orange-500 bg-orange-500/20 text-orange-100'
                    : 'border-slate-800 bg-slate-900 text-slate-300 hover:text-slate-100'
                }`}
              >
                {p.label}
              </button>
            ))}

            {/* Custom Target PSI Stepper */}
            <div className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950/70 p-1">
              <label htmlFor="trailbox-target-psi" className="sr-only">
                Custom target PSI
              </label>
              <button
                type="button"
                onClick={() => applyPresetTargetPsi(targetPsi - 1)}
                aria-label="Decrease target PSI"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"
              >
                <Minus className="h-4 w-4" />
              </button>
              <input
                id="trailbox-target-psi"
                type="text"
                inputMode="numeric"
                value={targetDraft}
                onChange={(e) => setTargetDraft(e.target.value.replace(/[^0-9]/g, '').slice(0, 2))}
                onBlur={() => commitTargetPsi(targetDraft)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    commitTargetPsi(targetDraft);
                    (e.target as HTMLInputElement).blur();
                  }
                }}
                aria-label="Custom target PSI value"
                className="min-h-[44px] w-14 rounded-lg border border-slate-700 bg-slate-900 px-1.5 text-center font-mono text-xs font-bold text-slate-100"
              />
              <button
                type="button"
                onClick={() => applyPresetTargetPsi(targetPsi + 1)}
                aria-label="Increase target PSI"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setPollingTires((p) => !p)}
              disabled={!session || snifferRunning}
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3.5 py-2 font-mono text-[11px] font-bold transition disabled:opacity-40 ${
                pollingTires
                  ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-200'
                  : 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
              }`}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${pollingTires ? 'animate-spin' : ''}`} />
              {pollingTires ? 'Live TPMS ON' : 'Poll Live TPMS'}
            </button>
          </div>
        </div>

        {/* Honest TPMS Error Feedback (never spin silently!) */}
        {tpmsOutcome && tpmsOutcome.kind !== 'ok' && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-500/45 bg-amber-950/25 px-3.5 py-2.5 text-xs text-amber-100">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <div>
              <div className="font-bold">
                {tpmsOutcome.kind === 'no_answer'
                  ? 'Live TPMS did not respond from BCM'
                  : 'Unexpected TPMS payload format from BCM'}
              </div>
              <div className="text-amber-200/85">
                {tpmsOutcome.detail}. Use a mechanical deflator/gauge until the live BCM TPMS DID is
                verified on your truck.
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          {TPMS_CORNERS.map(({ key, label }) => {
            const val = tpmsReading?.psi[key] ?? null;
            const hasVal = val !== null;
            const diff = hasVal ? val - targetPsi : 0;
            const onTarget = hasVal && Math.abs(diff) <= 1;
            return (
              <div
                key={key}
                className={`rounded-xl border p-3.5 transition ${
                  onTarget
                    ? 'border-emerald-500/50 bg-emerald-950/25'
                    : 'border-slate-800 bg-slate-950/70'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-300">
                  <span>{label}</span>
                  <span
                    className={`inline-flex items-center gap-1 font-mono text-[10px] font-bold ${
                      !hasVal
                        ? 'text-slate-400'
                        : onTarget
                          ? 'text-emerald-400'
                          : diff > 1
                            ? 'text-amber-300'
                            : 'text-sky-300'
                    }`}
                  >
                    {!hasVal ? (
                      'NO READING'
                    ) : onTarget ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        AT TARGET
                      </>
                    ) : diff > 0 ? (
                      `BLEED -${diff}`
                    ) : (
                      `AIR +${Math.abs(diff)}`
                    )}
                  </span>
                </div>
                <div className="my-1.5 font-mono text-2xl font-extrabold text-slate-100">
                  {hasVal ? val : '—'}{' '}
                  <span className="text-xs font-normal text-slate-400">PSI</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      onTarget ? 'bg-emerald-400' : diff > 1 ? 'bg-amber-400' : 'bg-sky-400'
                    }`}
                    style={{
                      width: `${hasVal ? Math.min(100, Math.round((val / 45) * 100)) : 0}%`,
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Structured Feedback Banner (emerald for success, red for error, collapsible raw hex) */}
      {feedback && (
        <div
          className={`space-y-2 rounded-xl border px-4 py-3 text-xs ${
            feedback.ok
              ? 'border-emerald-500/45 bg-emerald-950/25 text-emerald-100'
              : 'border-red-500/50 bg-red-950/30 text-red-100'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              {feedback.ok ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              ) : (
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              )}
              <div>
                <div className="font-bold">{feedback.title}</div>
                <div className="mt-0.5 opacity-90">{feedback.detail}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label="Dismiss status message"
              className="flex min-h-[36px] min-w-[36px] shrink-0 items-center justify-center rounded-lg border border-slate-700/70 bg-slate-900/60 text-slate-300 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {feedback.rawHex && (
            <div className="pl-6">
              <button
                type="button"
                onClick={() => setShowRawFeedback((v) => !v)}
                className="inline-flex min-h-[36px] items-center gap-1 font-mono text-[11px] text-slate-300 underline-offset-2 hover:underline"
              >
                {showRawFeedback ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
                {showRawFeedback ? 'Hide Raw Hex' : 'Show Raw Hex'}
              </button>
              {showRawFeedback && (
                <div className="mt-1.5 break-all rounded-lg border border-slate-800 bg-slate-950/80 px-3 py-2 font-mono text-[11px] text-slate-300">
                  {feedback.rawHex}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Real-Truck Safety CTA when no user switches exist yet */}
      {isRealTruck && macros.length === 0 && (
        <div className="uconnect-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/45 bg-amber-950/15 p-4 text-xs text-amber-100">
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-bold text-amber-200">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              Real Vehicle Connected — Demo Presets Are Locked for Safety
            </div>
            <p className="text-amber-200/85">
              Built-in demo presets use unverified simulator DIDs and will never transmit on a real
              Gladiator. Capture verified commands from your Autel in{' '}
              <strong>Backups &amp; Lab → Autel Y-Splitter Sniffer</strong>, or create a verified
              custom switch above.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('lab')}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-orange-500/60 bg-orange-500/20 px-4 py-2 text-xs font-bold text-orange-100 hover:bg-orange-500/30"
          >
            Open Backups &amp; Lab
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Add Custom Switch Drawer */}
      {showBuilder && (
        <div className="uconnect-card space-y-3 rounded-2xl border border-orange-500/35 p-5">
          <h3 className="text-xs font-bold uppercase tracking-wider text-orange-300">
            Create New Trail Box Rocker Switch
          </h3>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <label
                htmlFor="trailbox-new-name"
                className="mb-1 block font-mono text-[11px] text-slate-300"
              >
                Switch Label
              </label>
              <input
                id="trailbox-new-name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Winch High-Idle / Rock Light Test"
                className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
              />
            </div>
            <div>
              <label
                htmlFor="trailbox-new-ecu"
                className="mb-1 block font-mono text-[11px] text-slate-300"
              >
                Target Module
              </label>
              <select
                id="trailbox-new-ecu"
                value={newEcuId}
                onChange={(e) => {
                  setEcuTouched(true);
                  setNewEcuId(e.target.value);
                }}
                className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 font-mono text-xs text-slate-100"
              >
                {GLADIATOR_MODULES.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.shortName} ({m.txId}→{m.rxId})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <label
                htmlFor="trailbox-new-steps"
                className="mb-1 block font-mono text-[11px] text-slate-300"
              >
                ON / Trigger Hex Steps (one per line, even-length hex bytes)
              </label>
              <textarea
                id="trailbox-new-steps"
                rows={2}
                value={newSteps}
                onChange={(e) => setNewSteps(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 font-mono text-xs text-slate-100"
              />
              {stepsValidation.error && (
                <p className="mt-1 text-[11px] font-semibold text-red-300">
                  {stepsValidation.error}
                </p>
              )}
            </div>
            <div>
              <label
                htmlFor="trailbox-new-release"
                className="mb-1 block font-mono text-[11px] text-slate-300"
              >
                OFF / Release Hex (optional, e.g. 2F .. 00)
              </label>
              <textarea
                id="trailbox-new-release"
                rows={2}
                value={newRelease}
                onChange={(e) => setNewRelease(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 font-mono text-xs text-slate-100"
              />
              {releaseValidation.error && (
                <p className="mt-1 text-[11px] font-semibold text-red-300">
                  {releaseValidation.error}
                </p>
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowBuilder(false)}
              className="min-h-[44px] rounded-lg border border-slate-700 px-4 text-xs font-semibold text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSaveSwitch}
              disabled={!canSaveSwitch}
              className="min-h-[44px] rounded-lg border border-orange-500/60 bg-orange-500/25 px-4 text-xs font-bold text-orange-100 disabled:opacity-40"
            >
              Save Switch to Pod
            </button>
          </div>
        </div>
      )}

      {/* Backlit Overland Switch Pod Grid */}
      {allSwitches.length === 0 ? (
        <div className="uconnect-card space-y-2 rounded-2xl border border-slate-800 py-14 text-center">
          <Power className="mx-auto h-8 w-8 text-slate-400" />
          <div className="text-sm font-bold text-slate-200">No Switches Programmed Yet</div>
          <p className="mx-auto max-w-md text-xs text-slate-400">
            Capture any actuation or service routine from your Autel in the{' '}
            <strong>Backups &amp; Lab</strong> tab and promote it to Trail Box, or click &ldquo;Add
            Custom Switch&rdquo; above.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {allSwitches.map((sw) => {
            const key = macroOverrideKey(sw);
            const id = sw.id ?? 0;
            const isLatched = activeOverrideKeys.has(key);
            const isBusy = busySwitchKey === key;
            const highRisk = isHighRiskSwitch(sw);
            const demoBlockedOnRealTruck = isRealTruck && sw.provenance === 'sim_demo';
            const speedBlocked = !isLatched && highRisk && !speedStationary;
            const actionDisabled = isLatched
              ? !session || snifferRunning || isBusy
              : !canTransmit || isBusy || demoBlockedOnRealTruck || speedBlocked;

            return (
              <div
                key={key}
                className={`uconnect-card relative flex flex-col justify-between rounded-2xl border p-5 transition ${
                  isLatched
                    ? 'border-orange-500 bg-gradient-to-b from-orange-500/20 to-slate-950 shadow-[0_0_24px_rgba(249,115,22,0.22)]'
                    : demoBlockedOnRealTruck
                      ? 'border-dashed border-slate-700 bg-slate-950/60'
                      : 'border-slate-800/90 hover:border-slate-700'
                }`}
              >
                {/* Top Backlit Rocker Indicator Bar */}
                <div className="flex items-center justify-between gap-2">
                  <div
                    className={`h-2 w-16 rounded-full transition ${
                      isLatched
                        ? 'bg-orange-400 shadow-[0_0_12px_#fb923c]'
                        : 'bg-slate-800'
                    }`}
                  />
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold ${
                        demoBlockedOnRealTruck
                          ? 'border border-amber-500/50 bg-amber-500/15 text-amber-200'
                          : 'bg-slate-900 text-slate-300'
                      }`}
                    >
                      {sw.provenance === 'sim_demo'
                        ? demoBlockedOnRealTruck
                          ? 'DEMO ONLY'
                          : 'SIM PRESET'
                        : sw.provenance === 'sniffer_captured'
                          ? 'CAPTURED'
                          : 'CUSTOM'}
                    </span>
                    {id > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          if (isLatched) {
                            pushToast({
                              tone: 'warn',
                              title: 'Release Switch First',
                              detail: `Tap "${sw.name}" to release its active 0x2F override before deleting it.`,
                            });
                            return;
                          }
                          setPendingDeleteSwitch(sw);
                        }}
                        disabled={isLatched}
                        aria-label={`Remove ${sw.name}`}
                        title={
                          isLatched
                            ? 'Release active override before deleting'
                            : `Remove ${sw.name}`
                        }
                        className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-slate-400 hover:bg-red-500/15 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="my-4 space-y-2.5">
                  <div>
                    <div className="text-base font-extrabold text-slate-100">{sw.name}</div>
                    <div className="mt-1 text-xs text-slate-400">
                      {sw.notes || `${sw.bus} (${sw.txId}→${sw.rxId})`}
                    </div>
                  </div>

                  {/* Explicit Precondition & Provenance Badges */}
                  <div className="flex flex-wrap gap-1.5 font-mono text-[10px] font-bold">
                    {demoBlockedOnRealTruck && (
                      <span className="rounded border border-red-500/50 bg-red-500/15 px-2 py-0.5 text-red-200">
                        DEMO ONLY — UNVERIFIED ON REAL TRUCK
                      </span>
                    )}
                    {highRisk ? (
                      <span
                        className={`rounded border px-2 py-0.5 ${
                          speedBlocked
                            ? 'border-red-500/60 bg-red-500/20 text-red-200'
                            : 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                        }`}
                      >
                        0 MPH PARK REQUIRED · CONFIRM
                      </span>
                    ) : (
                      <span className="rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-sky-200">
                        LIVE 0x2F OVERRIDE · 1-TAP RELEASE
                      </span>
                    )}
                    {lowVoltage && !demoBlockedOnRealTruck && (
                      <span className="rounded border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-amber-200">
                        BATTERY &lt; 12.0V
                      </span>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => handleSwitchClick(sw)}
                  disabled={actionDisabled}
                  className={`min-h-[48px] w-full rounded-xl border font-mono text-xs font-extrabold uppercase tracking-wider transition disabled:opacity-40 ${
                    isLatched
                      ? 'border-orange-400 bg-orange-500 text-slate-950 hover:bg-orange-400'
                      : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-orange-500/50 hover:text-orange-200'
                  }`}
                >
                  {isBusy
                    ? 'Transmitting...'
                    : isLatched
                      ? 'ACTIVE — TAP TO RELEASE'
                      : demoBlockedOnRealTruck
                        ? 'BLOCKED ON REAL TRUCK'
                        : speedBlocked
                          ? 'STOP VEHICLE (0 MPH) TO RUN'
                          : sw.releaseStepsHex?.length
                            ? 'ENGAGE SWITCH'
                            : 'RUN ROUTINE'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* High-Risk Engage Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(pendingEngageSwitch)}
        tone="warning"
        title={`Confirm ${pendingEngageSwitch?.name ?? 'Switch'}?`}
        description="This sends active UDS control/routine commands to your vehicle. Verify vehicle conditions before proceeding."
        confirmLabel={
          pendingEngageSwitch?.releaseStepsHex?.length ? 'Engage Switch' : 'Run Routine'
        }
        prechecks={engagePrechecks}
        diffs={
          pendingEngageSwitch
            ? [
                {
                  label: 'Target Bus / CAN IDs',
                  before: pendingEngageSwitch.bus,
                  after: `${pendingEngageSwitch.txId} → ${pendingEngageSwitch.rxId}`,
                },
                {
                  label: 'UDS Hex Sequence',
                  before: 'Idle',
                  after: pendingEngageSwitch.stepsHex.join(' → '),
                },
              ]
            : undefined
        }
        checklist={[
          'Vehicle is safely parked in P (Park) with parking brake engaged.',
          'Area around vehicle is clear before actuating exterior lamps, fans, or ABS valves.',
          ...(pendingEngageSwitch?.releaseStepsHex?.length
            ? ['Once engaged, tap the glowing rocker switch once to instantly release back to stock (0x2F .. 00).']
            : []),
        ]}
        onConfirm={() => {
          const target = pendingEngageSwitch;
          setPendingEngageSwitch(null);
          if (target) {
            executeSwitch(target, false).catch(() => undefined);
          }
        }}
        onCancel={() => setPendingEngageSwitch(null)}
      />

      {/* Delete Custom Switch Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(pendingDeleteSwitch)}
        tone="danger"
        title={`Remove "${pendingDeleteSwitch?.name ?? 'Switch'}"?`}
        description="This permanently removes this custom or captured switch from your local Trail Box vault."
        confirmLabel="Remove Switch"
        onConfirm={handleConfirmDeleteSwitch}
        onCancel={() => setPendingDeleteSwitch(null)}
      />
    </div>
  );
};
