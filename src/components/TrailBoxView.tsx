import React, { useEffect, useState } from 'react';
import { Gauge, Plus, Power, RefreshCw, Trash2, Zap } from 'lucide-react';
import { useGladiator } from '../context/GladiatorContext';
import { findModuleById, GLADIATOR_MODULES } from '../lib/gladiator/moduleCatalog';
import { canWriteThroughSgw } from '../lib/gladiator/sgwUnlock';
import { playAlertChime } from '../lib/gladiator/telemetryLogger';
import { readLiveTpms } from '../lib/gladiator/tpmsDiagnostics';
import { SavedUdsMacro, vaultDb } from '../lib/storage/vaultDb';
import { EcuEndpoint } from '../lib/transport/types';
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

interface FourCornerPsi {
  fl: number | null;
  fr: number | null;
  rl: number | null;
  rr: number | null;
}

export const TrailBoxView: React.FC = () => {
  const { session, simTransport, activeBcm, sgwState, macros, refreshVault, snifferRunning } =
    useGladiator();

  const [latchedIds, setLatchedIds] = useState<Set<number>>(new Set());
  const [busySwitchId, setBusySwitchId] = useState<number | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [showBuilder, setShowBuilder] = useState(false);

  // Trailhead 4-Corner Air-Down / Air-Up Live Assistant
  const [targetPsi, setTargetPsi] = useState<number>(18);
  const [liveTires, setLiveTires] = useState<FourCornerPsi>({ fl: null, fr: null, rl: null, rr: null });
  const [pollingTires, setPollingTires] = useState<boolean>(false);

  const [newName, setNewName] = useState('');
  const [newEcuId, setNewEcuId] = useState('BCM_C');
  const [newSteps, setNewSteps] = useState('10 03\n2F D1 20 03 01');
  const [newRelease, setNewRelease] = useState('2F D1 20 00');

  const sampleTirePressures = async () => {
    if (!session || snifferRunning) return;
    // Shared decoder: a sensor the truck has no value for comes back null, never a placeholder.
    const res = await readLiveTpms(session, activeBcm);
    if (res.kind === 'ok') {
      const next: FourCornerPsi = res.reading.psi;
      setLiveTires((prev) => {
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
        return next;
      });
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
  }, [pollingTires, session, snifferRunning, targetPsi]);

  // Show built-in overland switches when offline or running Simulator (plus any user macros)
  const allSwitches: SavedUdsMacro[] = !session || simTransport
    ? [...DEMO_SWITCHES, ...macros]
    : macros.length > 0
      ? macros
      : DEMO_SWITCHES;

  const canTransmit = Boolean(session) && canWriteThroughSgw(sgwState) && !snifferRunning;

  const handleToggleSwitch = async (sw: SavedUdsMacro) => {
    if (!session) return;
    const id = sw.id ?? 0;
    const isCurrentlyLatched = latchedIds.has(id);
    const useRelease = isCurrentlyLatched && Boolean(sw.releaseStepsHex?.length);
    const steps = useRelease ? sw.releaseStepsHex! : sw.stepsHex;

    const useResolvedBcm = (sw.id ?? 0) < 0 && sw.txId === '620';
    const endpoint: EcuEndpoint = {
      id: `SW_${id}`,
      shortName: sw.name,
      fullName: sw.name,
      bus: useResolvedBcm ? activeBcm.bus : sw.bus,
      bits: useResolvedBcm ? activeBcm.bits : sw.bits,
      txId: useResolvedBcm ? activeBcm.txId : sw.txId,
      rxId: useResolvedBcm ? activeBcm.rxId : sw.rxId,
      scheme: useResolvedBcm ? activeBcm.scheme : sw.scheme,
      category: 'body',
      provenance: 'jl_jt_architecture',
    };

    setBusySwitchId(id);
    setStatusBanner(null);
    try {
      const exec = async () => {
        let allOk = true;
        const replies: string[] = [];
        for (const step of steps) {
          const resp = await session.requestUds(endpoint, step, 2500);
          replies.push(resp.ok ? resp.hex : resp.errorReason || 'NO DATA');
          if (!resp.ok) {
            allOk = false;
            break;
          }
        }
        return { allOk, text: replies.join(' → ') };
      };

      const outcome =
        endpoint.bus === 'CAN_IHS' || endpoint.bits === 29
          ? await session.withBusSafetyRestore(endpoint.bus, endpoint.bits, exec)
          : await exec();

      if (outcome.allOk) {
        setLatchedIds((prev) => {
          const next = new Set(prev);
          if (useRelease) {
            next.delete(id);
          } else if (sw.releaseStepsHex?.length) {
            next.add(id);
          }
          return next;
        });
      }
      setStatusBanner(`${sw.name}: ${outcome.text}`);
    } finally {
      setBusySwitchId(null);
    }
  };

  const handleSaveSwitch = async () => {
    if (!newName.trim()) return;
    const ecu = findModuleById(newEcuId);
    const stepsHex = newSteps
      .split(/[\r\n,;]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (!stepsHex.length) return;

    const releaseStepsHex = newRelease
      .split(/[\r\n,;]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

    await vaultDb.macros.add({
      createdAt: Date.now(),
      name: newName.trim(),
      category: releaseStepsHex.length ? 'live_2f' : 'routine_31',
      bus: ecu.bus,
      bits: ecu.bits,
      txId: ecu.txId,
      rxId: ecu.rxId,
      scheme: ecu.scheme,
      stepsHex,
      releaseStepsHex: releaseStepsHex.length ? releaseStepsHex : undefined,
      provenance: 'user_defined',
    });

    setNewName('');
    setShowBuilder(false);
    await refreshVault();
  };

  const corners: Array<{ key: keyof FourCornerPsi; label: string }> = [
    { key: 'fl', label: 'Front Left' },
    { key: 'fr', label: 'Front Right' },
    { key: 'rl', label: 'Rear Left' },
    { key: 'rr', label: 'Rear Right' },
  ];

  return (
    <div className="space-y-5">
      <OfflineLinkBanner />

      {/* Header Bar */}
      <div className="uconnect-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800/90 px-5 py-4">
        <div className="flex items-center gap-3">
          <Zap className="h-5 w-5 text-orange-400" />
          <div>
            <h2 className="text-base font-bold text-slate-100">
              Trail Box — Overland Switch Pod &amp; Air-Down Assistant
            </h2>
            <p className="text-xs text-slate-400">
              {canTransmit
                ? 'Tap any backlit rocker switch to trigger live UDS actuations or service routines'
                : 'Plug in 12+8 SGW Bypass Cable (or switch Sim to 12+8) to arm live switches'}
            </p>
          </div>
        </div>

        <button
          onClick={() => setShowBuilder(!showBuilder)}
          className="flex min-h-[42px] items-center gap-1.5 rounded-xl border border-orange-500/50 bg-orange-500/15 px-4 py-2 text-xs font-bold text-orange-200 hover:bg-orange-500/25"
        >
          <Plus className="h-4 w-4" />
          Add Custom Switch
        </button>
      </div>

      {/* Trailhead 4-Corner Tire Fill / Air-Down Assistant */}
      <div className="uconnect-card rounded-2xl border border-slate-800/90 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Gauge className="h-4 w-4 text-orange-400" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
              Trailhead 4-Corner Air-Down / Air-Up Assistant
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { label: 'Crawl 15', psi: 15 },
              { label: 'Trail 18', psi: 18 },
              { label: 'Sand 22', psi: 22 },
              { label: 'Street 37', psi: 37 },
            ].map((p) => (
              <button
                key={p.psi}
                onClick={() => setTargetPsi(p.psi)}
                className={`min-h-[34px] rounded-lg border px-2.5 py-1 font-mono text-[11px] font-bold transition ${
                  targetPsi === p.psi
                    ? 'border-orange-500 bg-orange-500/20 text-orange-200'
                    : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                }`}
              >
                {p.label}
              </button>
            ))}

            <button
              onClick={() => setPollingTires((p) => !p)}
              disabled={!session || snifferRunning}
              className={`ml-1 inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-3 py-1 font-mono text-[11px] font-bold transition disabled:opacity-40 ${
                pollingTires
                  ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-200'
                  : 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
              }`}
            >
              <RefreshCw className={`h-3 w-3 ${pollingTires ? 'animate-spin' : ''}`} />
              {pollingTires ? 'Live TPMS ON' : 'Poll Live TPMS'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {corners.map(({ key, label }) => {
            const val = liveTires[key];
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
                <div className="flex items-center justify-between text-[11px] font-semibold text-slate-400">
                  <span>{label}</span>
                  <span
                    className={`font-mono text-[10px] font-bold ${
                      onTarget
                        ? 'text-emerald-400'
                        : diff > 1
                          ? 'text-amber-300'
                          : 'text-sky-300'
                    }`}
                  >
                    {!hasVal
                      ? 'NO READING'
                      : onTarget
                        ? '✓ AT TARGET'
                        : diff > 0
                          ? `BLEED -${diff}`
                          : `AIR +${Math.abs(diff)}`}
                  </span>
                </div>
                <div className="my-1.5 font-mono text-2xl font-extrabold text-slate-100">
                  {hasVal ? val : '—'} <span className="text-xs font-normal text-slate-400">PSI</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      onTarget ? 'bg-emerald-400' : diff > 1 ? 'bg-amber-400' : 'bg-sky-400'
                    }`}
                    style={{ width: `${hasVal ? Math.min(100, Math.round((val / 45) * 100)) : 0}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {statusBanner && (
        <div className="rounded-xl border border-sky-500/35 bg-sky-950/25 px-4 py-2.5 font-mono text-xs text-sky-200">
          {statusBanner}
        </div>
      )}

      {/* Optional Add Custom Switch Drawer */}
      {showBuilder && (
        <div className="uconnect-card rounded-2xl border border-orange-500/35 p-5 space-y-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-orange-300">
            Create New Trail Box Rocker Switch
          </h3>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Switch Label (e.g. Winch High-Idle / Rock Light Test)"
              className="min-h-[44px] rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
            />
            <select
              value={newEcuId}
              onChange={(e) => setNewEcuId(e.target.value)}
              className="min-h-[44px] rounded-lg border border-slate-700 bg-slate-900 px-3 font-mono text-xs text-slate-100"
            >
              {GLADIATOR_MODULES.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.shortName} ({m.txId}→{m.rxId})
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <label className="mb-1 block font-mono text-[11px] text-slate-400">
                ON / Trigger Hex Steps (one per line)
              </label>
              <textarea
                rows={2}
                value={newSteps}
                onChange={(e) => setNewSteps(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 font-mono text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block font-mono text-[11px] text-slate-400">
                OFF / Release Hex (optional)
              </label>
              <textarea
                rows={2}
                value={newRelease}
                onChange={(e) => setNewRelease(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 font-mono text-xs text-slate-100"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setShowBuilder(false)}
              className="min-h-[40px] rounded-lg border border-slate-700 px-4 text-xs text-slate-400"
            >
              Cancel
            </button>
            <button
              onClick={handleSaveSwitch}
              disabled={!newName.trim()}
              className="min-h-[40px] rounded-lg border border-orange-500/60 bg-orange-500/25 px-4 text-xs font-bold text-orange-100 disabled:opacity-40"
            >
              Save Switch to Pod
            </button>
          </div>
        </div>
      )}

      {/* Backlit Overland 6-Switch Pod Grid */}
      {allSwitches.length === 0 ? (
        <div className="uconnect-card rounded-2xl border border-slate-800 py-14 text-center space-y-2">
          <Power className="mx-auto h-8 w-8 text-slate-600" />
          <div className="text-sm font-bold text-slate-200">No Switches Programmed Yet</div>
          <p className="mx-auto max-w-md text-xs text-slate-400">
            Capture any actuation or service routine from your Autel in the <strong>R&amp;D Lab</strong>{' '}
            tab and tap &ldquo;Save Macro&rdquo;, or click &ldquo;Add Custom Switch&rdquo; above.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {allSwitches.map((sw) => {
            const id = sw.id ?? 0;
            const isLatched = latchedIds.has(id);
            const isBusy = busySwitchId === id;
            return (
              <div
                key={id}
                className={`uconnect-card relative flex flex-col justify-between rounded-2xl border p-5 transition ${
                  isLatched
                    ? 'border-orange-500 bg-gradient-to-b from-orange-500/20 to-slate-950 shadow-[0_0_24px_rgba(249,115,22,0.22)]'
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
                    <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-400">
                      {sw.provenance === 'sim_demo'
                        ? 'PRESET'
                        : sw.provenance === 'sniffer_captured'
                          ? 'CAPTURED'
                          : 'CUSTOM'}
                    </span>
                    {id > 0 && (
                      <button
                        onClick={async () => {
                          await vaultDb.macros.delete(id);
                          await refreshVault();
                        }}
                        className="rounded p-1 text-slate-500 hover:text-red-300"
                        title="Remove switch"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="my-4">
                  <div className="text-base font-extrabold text-slate-100">{sw.name}</div>
                  <div className="mt-1 text-xs text-slate-400">
                    {sw.notes || `${sw.bus} (${sw.txId}→${sw.rxId})`}
                  </div>
                </div>

                <button
                  onClick={() => handleToggleSwitch(sw)}
                  disabled={!canTransmit || isBusy}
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
                      : sw.releaseStepsHex?.length
                        ? 'ENGAGE SWITCH'
                        : 'RUN ROUTINE'}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
