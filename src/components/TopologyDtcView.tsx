import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Download,
  Filter,
  Info,
  Loader2,
  Radar,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { useGladiator } from '../context/GladiatorContext';
import { decodeFallbackDtc, describeJeepDtc } from '../lib/gladiator/dtcDescriptions';
import { clearAllGladiatorDtcs, DecodedDtc, ModuleScanResult } from '../lib/gladiator/dtcEngine';
import { formatModuleDisplayName, GLADIATOR_MODULES } from '../lib/gladiator/moduleCatalog';
import { canWriteThroughSgw } from '../lib/gladiator/sgwUnlock';
import { EcuEndpoint } from '../lib/transport/types';
import { ConfirmDialog, ConfirmPrecheck } from './ConfirmDialog';
import { OfflineLinkBanner } from './OfflineLinkBanner';
import { TpmsDiagnosticsCard } from './TpmsDiagnosticsCard';

const CATEGORY_LABELS: Record<EcuEndpoint['category'], string> = {
  powertrain: 'Powertrain (3.0L EcoDiesel & ZF 8HP75)',
  chassis: 'Chassis, Brakes, Steering & 4x4',
  body: 'Body, Cluster, Doors & Climate',
  infotainment: 'Uconnect Infotainment',
  gateway: 'Security Gateway',
};

interface ClearSummaryState {
  okCount: number;
  totalCount: number;
  scopeLabel: string;
  failures: Array<{ ecuName: string; detail: string }>;
}

interface PendingClearTarget {
  mode: 'all' | 'single';
  label: string;
  targets: EcuEndpoint[];
  faultCount: number;
}

const SEVERITY_BADGE: Record<'critical' | 'warning' | 'info', { label: string; className: string }> = {
  critical: {
    label: 'Critical',
    className: 'border-red-500/60 bg-red-500/20 text-red-200',
  },
  warning: {
    label: 'Warning',
    className: 'border-amber-500/55 bg-amber-500/15 text-amber-200',
  },
  info: {
    label: 'Info',
    className: 'border-sky-500/50 bg-sky-500/15 text-sky-200',
  },
};

const SAFE_TO_DRIVE_BADGE: Record<
  'stop_now' | 'caution' | 'safe',
  { label: string; className: string }
> = {
  stop_now: {
    label: 'STOP & INSPECT',
    className: 'border-red-500/70 bg-red-600/30 text-red-100',
  },
  caution: {
    label: 'CAUTION',
    className: 'border-amber-500/60 bg-amber-500/20 text-amber-100',
  },
  safe: {
    label: 'OK',
    className: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200',
  },
};

function getDtcStatusPills(d: DecodedDtc): Array<{ label: string; className: string }> {
  const pills: Array<{ label: string; className: string }> = [];
  if (d.milOn) {
    pills.push({
      label: 'DASH LIGHT ON',
      className: 'border-red-500/65 bg-red-500/25 text-red-100',
    });
  }
  if (d.active) {
    pills.push({
      label: 'ACTIVE',
      className: 'border-amber-500/60 bg-amber-500/20 text-amber-100',
    });
  }
  if (d.pending) {
    pills.push({
      label: 'PENDING',
      className: 'border-sky-500/50 bg-sky-500/15 text-sky-200',
    });
  }
  if (d.stored) {
    pills.push({
      label: 'STORED',
      className: 'border-slate-600 bg-slate-800/90 text-slate-300',
    });
  }
  if (pills.length === 0) {
    pills.push({
      label: `STATUS 0x${d.statusByte.toString(16).toUpperCase().padStart(2, '0')}`,
      className: 'border-slate-700 bg-slate-800/80 text-slate-300',
    });
  }
  return pills;
}

export const TopologyDtcView: React.FC = () => {
  const {
    session,
    capabilities,
    sgwState,
    snifferRunning,
    stage2DeleteMode,
    healthScanResults,
    healthScanning,
    healthScanProgress,
    runHealthScan,
    cancelHealthScan,
    bumpHealthScanRevision,
    pushToast,
  } = useGladiator();

  const [includeCanIhs, setIncludeCanIhs] = useState(true);
  const [showTechIds, setShowTechIds] = useState(false);
  const [faultsOnly, setFaultsOnly] = useState(false);
  const [showTpmsSection, setShowTpmsSection] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [clearingEcuId, setClearingEcuId] = useState<string | null>(null);
  const [clearSummary, setClearSummary] = useState<ClearSummaryState | null>(null);
  const [pendingClear, setPendingClear] = useState<PendingClearTarget | null>(null);

  const handleScanAll = async () => {
    if (!session) return;
    setClearSummary(null);
    await runHealthScan(includeCanIhs);
  };

  const requestClearAll = () => {
    const targetsWithFaults = healthScanResults.filter((r) => r.online && r.dtcs.length > 0);
    if (targetsWithFaults.length === 0) return;
    const onlineTargets = healthScanResults.filter((r) => r.online).map((r) => r.ecu);
    setPendingClear({
      mode: 'all',
      label: `all ${onlineTargets.length} online modules`,
      targets: onlineTargets,
      faultCount: targetsWithFaults.reduce((acc, r) => acc + r.dtcs.length, 0),
    });
  };

  const requestClearModule = (row: ModuleScanResult) => {
    if (!row.online || row.dtcs.length === 0) return;
    setPendingClear({
      mode: 'single',
      label: row.ecu.shortName,
      targets: [row.ecu],
      faultCount: row.dtcs.length,
    });
  };

  const handleConfirmClear = async () => {
    if (!session || !pendingClear) return;
    const { targets, label, mode } = pendingClear;
    setClearing(true);
    setClearingEcuId(mode === 'single' ? targets[0]?.id ?? null : null);
    try {
      const report = await clearAllGladiatorDtcs(session, targets);
      const okCount = report.filter((r) => r.cleared).length;
      const failures = report
        .filter((r) => !r.cleared)
        .map((r) => ({ ecuName: r.ecu.shortName, detail: r.detail }));

      setClearSummary({
        okCount,
        totalCount: report.length,
        scopeLabel: label,
        failures,
      });

      bumpHealthScanRevision();

      pushToast({
        tone: failures.length === 0 ? 'success' : 'warn',
        title:
          failures.length === 0
            ? `Cleared fault memory (${okCount}/${report.length})`
            : `Partial clear: ${okCount}/${report.length} cleared`,
        detail:
          failures.length === 0
            ? `Re-scanning ${mode === 'single' ? 'vehicle' : 'modules'} to confirm active vs historical faults.`
            : failures.map((f) => `${f.ecuName}: ${f.detail}`).join(' · '),
      });

      setPendingClear(null);
      // Preserve clearSummary across the post-clear verification re-scan!
      await runHealthScan(includeCanIhs);
    } catch (err) {
      const msg = (err as Error).message || 'Fault clear failed';
      setClearSummary({
        okCount: 0,
        totalCount: targets.length,
        scopeLabel: label,
        failures: [{ ecuName: label, detail: msg }],
      });
      pushToast({
        tone: 'error',
        title: 'Fault Clear Failed',
        detail: msg,
      });
      setPendingClear(null);
    } finally {
      setClearing(false);
      setClearingEcuId(null);
    }
  };

  const totalDtcs = useMemo(
    () => healthScanResults.reduce((acc, r) => acc + r.dtcs.length, 0),
    [healthScanResults]
  );
  const modulesWithFaults = useMemo(
    () => healthScanResults.filter((r) => r.online && r.dtcs.length > 0).length,
    [healthScanResults]
  );
  const failedDtcReadCount = useMemo(
    () => healthScanResults.filter((r) => r.online && r.dtcReadOk === false).length,
    [healthScanResults]
  );
  const hasCriticalDtc = useMemo(
    () =>
      healthScanResults.some((r) =>
        r.dtcs.some((d) => {
          const info = describeJeepDtc(d.code);
          return info?.severity === 'critical' || info?.safeToDrive === 'stop_now' || d.milOn;
        })
      ),
    [healthScanResults]
  );
  const onlineCount = useMemo(
    () => healthScanResults.filter((r) => r.online).length,
    [healthScanResults]
  );

  const progressPct = healthScanProgress
    ? Math.max(4, Math.min(100, Math.round((healthScanProgress.current / Math.max(1, healthScanProgress.total)) * 100)))
    : 0;

  const canWrite = canWriteThroughSgw(sgwState);
  const categories: Array<EcuEndpoint['category']> = [
    'powertrain',
    'chassis',
    'body',
    'infotainment',
    'gateway',
  ];

  const clearPrechecks: ConfirmPrecheck[] = [
    { label: 'Adapter Connected', passed: Boolean(session) },
    {
      label:
        sgwState === 'bypass_active'
          ? '12+8 SGW Bypass Active'
          : sgwState === 'sgw_software_unlocked'
            ? 'Software SGW Unlock Active (UDS 0x27)'
            : 'SGW Write Path Open (12+8 cable or Software Unlock required)',
      passed: canWrite,
    },
    { label: 'Passive CAN Sniffer Stopped', passed: !snifferRunning },
  ];

  // Connected-only adapter & network capability banner (never shown when disconnected)
  const adapterBusNotice = useMemo(() => {
    if (!session) return null;
    if (sgwState === 'bypass_active' && capabilities?.supportsMsCanPins3And11) {
      return {
        tone: 'emerald' as const,
        text: 'Dual-Bus 12+8 Bypass active: Powertrain/Chassis (CAN-C) and Interior/Cabin (CAN-IHS Pins 3 & 11) are both directly reachable for read & clear.',
      };
    }
    if (session.ihsViaGateway || sgwState === 'sgw_software_unlocked') {
      return {
        tone: 'sky' as const,
        text: 'Software SGW Relay active: CAN-C and Interior CAN-IHS modules are relayed over the stock OBD port without a physical 12+8 cable.',
      };
    }
    if (sgwState === 'bypass_active' && !capabilities?.supportsMsCanPins3And11) {
      return {
        tone: 'amber' as const,
        text: '12+8 Bypass active on CAN-C, but this adapter lacks MS-CAN Pins 3 & 11 hardware. Switch to vLinker FD+ to scan Interior CAN-IHS modules (Cluster, Radio, Climate, RF Hub, Doors).',
      };
    }
    return {
      tone: 'slate' as const,
      text: 'Stock OBD Read-Only mode: Powertrain/Chassis (CAN-C) fault reads work on any adapter. Clearing faults or scanning Interior CAN-IHS modules requires your 12+8 cable + vLinker FD+ or Software SGW Unlock.',
    };
  }, [capabilities?.supportsMsCanPins3And11, session, sgwState]);

  return (
    <div className="space-y-5">
      <OfflineLinkBanner />

      {/* Top Action & Summary Hero */}
      <div className="uconnect-card space-y-4 rounded-2xl border border-slate-800/90 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-slate-100">Full-Vehicle Health Scan</h2>
            <p className="text-xs text-slate-400">
              Scans powertrain, ABS/4x4, body, cluster, climate, and radio modules across both Jeep
              networks
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {healthScanning ? (
              <button
                type="button"
                onClick={cancelHealthScan}
                className="flex min-h-[46px] items-center gap-2 rounded-xl border border-amber-500/60 bg-amber-500/20 px-5 py-2.5 text-xs font-bold text-amber-100 transition hover:bg-amber-500/30"
              >
                <Square className="h-4 w-4" />
                Cancel Scan
              </button>
            ) : (
              <button
                type="button"
                onClick={handleScanAll}
                disabled={!session || clearing || snifferRunning}
                className="flex min-h-[46px] items-center gap-2 rounded-xl border border-orange-500/60 bg-orange-500/20 px-5 py-2.5 text-xs font-bold text-orange-100 shadow-[0_0_20px_rgba(249,115,22,0.15)] transition hover:bg-orange-500/30 disabled:opacity-40"
              >
                <Radar className="h-4 w-4" />
                {session ? 'Scan All Modules' : 'Connect to Scan'}
              </button>
            )}

            <button
              type="button"
              onClick={requestClearAll}
              disabled={
                healthScanning ||
                clearing ||
                onlineCount === 0 ||
                totalDtcs === 0 ||
                !canWrite ||
                snifferRunning
              }
              title={
                !canWrite
                  ? 'Plug in the 12+8 SGW bypass cable, or software-unlock the SGW, to clear codes'
                  : totalDtcs === 0
                    ? 'No faults detected to clear'
                    : 'Clear all stored & active fault codes'
              }
              className="flex min-h-[46px] items-center gap-2 rounded-xl border border-red-500/40 bg-red-500/15 px-4 py-2.5 text-xs font-bold text-red-200 transition hover:bg-red-500/25 disabled:opacity-40"
            >
              {clearing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="h-4 w-4" />
              )}
              {clearing
                ? 'Clearing...'
                : !canWrite
                  ? 'Clear Faults (Bypass/Unlock Needed)'
                  : totalDtcs === 0
                    ? 'No Faults to Clear'
                    : `Clear All Faults (${totalDtcs})`}
            </button>

            {healthScanResults.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const payload = JSON.stringify(
                    {
                      exportedAt: new Date().toISOString(),
                      onlineCount,
                      totalDtcs,
                      failedDtcReadCount,
                      modules: healthScanResults,
                    },
                    null,
                    2
                  );
                  const blob = new Blob([payload], { type: 'application/json' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `gladiator-health-report-${new Date().toISOString().slice(0, 10)}.json`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
                className="flex min-h-[46px] items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/90 px-3.5 py-2.5 text-xs font-bold text-slate-200 hover:bg-slate-800"
              >
                <Download className="h-4 w-4 text-sky-400" />
                Export Report
              </button>
            )}
          </div>
        </div>

        {/* Progress Bar */}
        {healthScanning && healthScanProgress && (
          <div className="space-y-1.5">
            <div className="flex justify-between font-mono text-xs text-orange-300">
              <span>
                Checking {healthScanProgress.label} ({healthScanProgress.current} of{' '}
                {healthScanProgress.total})...
              </span>
              <span>{progressPct}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-orange-500 transition-all duration-200"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        )}

        {/* Quick Options + KPI Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <label
              htmlFor="health-include-ihs"
              className="flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg px-2 text-slate-300 hover:bg-slate-900/60"
            >
              <input
                id="health-include-ihs"
                type="checkbox"
                checked={includeCanIhs}
                onChange={(e) => setIncludeCanIhs(e.target.checked)}
                className="h-4 w-4 accent-orange-500"
              />
              Include Interior Network (CAN-IHS via vLinker FD+ or SGW Relay)
            </label>

            <button
              type="button"
              onClick={() => setShowTechIds(!showTechIds)}
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition ${
                showTechIds
                  ? 'border-orange-500/50 bg-orange-500/15 text-orange-200'
                  : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700 hover:text-slate-100'
              }`}
            >
              <Code2 className="h-3.5 w-3.5" />
              {showTechIds ? 'Hide CAN Hex IDs' : 'Show CAN Hex IDs'}
            </button>
          </div>

          {healthScanResults.length > 0 && (
            <div className="flex flex-wrap items-center gap-4 font-mono">
              <span className="text-slate-400">
                Online: <strong className="text-emerald-400">{onlineCount}</strong>/
                {healthScanResults.length}
              </span>
              <span className="text-slate-400">
                Faults:{' '}
                <strong className={totalDtcs > 0 ? 'text-amber-300' : 'text-emerald-400'}>
                  {totalDtcs}
                </strong>
              </span>
              {failedDtcReadCount > 0 && (
                <span className="text-amber-300">
                  Read Errors: <strong>{failedDtcReadCount}</strong>
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Preserved Clear Summary Banner */}
      {clearSummary && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs space-y-2 ${
            clearSummary.failures.length === 0
              ? 'border-emerald-500/35 bg-emerald-950/25 text-emerald-200'
              : 'border-amber-500/45 bg-amber-950/25 text-amber-100'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2 font-semibold">
              {clearSummary.failures.length === 0 ? (
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
              ) : (
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              )}
              <span>
                Cleared fault memory across {clearSummary.okCount} of {clearSummary.totalCount}{' '}
                target{clearSummary.totalCount === 1 ? '' : 's'} ({clearSummary.scopeLabel}).
              </span>
            </div>
            <button
              type="button"
              onClick={() => setClearSummary(null)}
              aria-label="Dismiss clear summary"
              className="flex min-h-[36px] min-w-[36px] shrink-0 items-center justify-center rounded-lg border border-slate-700/70 bg-slate-900/60 text-slate-300 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {clearSummary.failures.length > 0 && (
            <ul className="space-y-1 pl-6 font-mono text-[11px] text-amber-200/90">
              {clearSummary.failures.map((f, idx) => (
                <li key={`${f.ecuName}-${idx}`}>
                  <strong>{f.ecuName}</strong>: {f.detail}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Connected-Only Adapter / Network Capability Banner */}
      {adapterBusNotice && (
        <div
          className={`flex items-start gap-2.5 rounded-xl border px-4 py-2.5 text-xs ${
            adapterBusNotice.tone === 'emerald'
              ? 'border-emerald-500/35 bg-emerald-950/20 text-emerald-200'
              : adapterBusNotice.tone === 'sky'
                ? 'border-sky-500/35 bg-sky-950/20 text-sky-200'
                : adapterBusNotice.tone === 'amber'
                  ? 'border-amber-500/40 bg-amber-950/20 text-amber-200'
                  : 'border-slate-800 bg-slate-900/70 text-slate-300'
          }`}
        >
          <Info className="mt-0.5 h-4 w-4 shrink-0 opacity-85" />
          <span>{adapterBusNotice.text}</span>
        </div>
      )}

      {/* Health Verdict Summary Banner + Faults Only Filter (above module list!) */}
      {healthScanResults.length > 0 && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-5 py-4 ${
            totalDtcs > 0
              ? hasCriticalDtc
                ? 'border-red-500/50 bg-red-950/25'
                : 'border-amber-500/45 bg-amber-950/20'
              : failedDtcReadCount > 0
                ? 'border-amber-500/45 bg-amber-950/20'
                : 'border-emerald-500/40 bg-emerald-950/20'
          }`}
        >
          <div className="flex items-center gap-3">
            {totalDtcs > 0 ? (
              hasCriticalDtc ? (
                <ShieldAlert className="h-6 w-6 shrink-0 text-red-400" />
              ) : (
                <AlertTriangle className="h-6 w-6 shrink-0 text-amber-400" />
              )
            ) : failedDtcReadCount > 0 ? (
              <AlertTriangle className="h-6 w-6 shrink-0 text-amber-400" />
            ) : (
              <CheckCircle2 className="h-6 w-6 shrink-0 text-emerald-400" />
            )}

            <div>
              <div className="text-sm font-extrabold text-slate-100">
                {totalDtcs > 0
                  ? `${totalDtcs} ${totalDtcs === 1 ? 'Fault' : 'Faults'} Across ${modulesWithFaults} ${modulesWithFaults === 1 ? 'Module' : 'Modules'}`
                  : failedDtcReadCount > 0
                    ? `${failedDtcReadCount} ${failedDtcReadCount === 1 ? 'Module' : 'Modules'} Failed DTC Read`
                    : healthScanning
                      ? 'Scanning Modules — No Faults Found So Far'
                      : 'All Reachable Modules Healthy'}
              </div>
              <div className="text-xs text-slate-300">
                {totalDtcs > 0
                  ? hasCriticalDtc
                    ? 'Critical or dash-light fault detected — inspect highlighted modules before driving.'
                    : 'Review fault details below. Use Clear Module or Clear All Faults after addressing hardware causes.'
                  : failedDtcReadCount > 0
                    ? 'One or more online modules did not answer 19 02 AF — re-scan to confirm fault memory.'
                    : `${onlineCount} reachable module${onlineCount === 1 ? '' : 's'} reported zero stored or active diagnostic trouble codes.`}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setFaultsOnly((v) => !v)}
            aria-pressed={faultsOnly}
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl border px-4 py-2 text-xs font-bold transition ${
              faultsOnly
                ? 'border-orange-500/70 bg-orange-500/20 text-orange-100'
                : 'border-slate-700 bg-slate-900/80 text-slate-200 hover:bg-slate-800'
            }`}
          >
            <Filter className="h-3.5 w-3.5" />
            {faultsOnly
              ? `Faults Only (${modulesWithFaults + failedDtcReadCount})`
              : 'Faults Only'}
          </button>
        </div>
      )}

      {/* Standby Architecture Map vs Live-Streaming Scanned System Cards */}
      {healthScanResults.length === 0 && !healthScanning ? (
        <div className="space-y-4">
          {categories.map((cat) => {
            const mods = GLADIATOR_MODULES.filter(
              (m) => m.category === cat && (includeCanIhs || m.bus === 'CAN_C')
            );
            if (mods.length === 0) return null;
            return (
              <div
                key={cat}
                className="uconnect-card space-y-3 rounded-2xl border border-slate-800/90 p-4"
              >
                <h3 className="text-xs font-bold uppercase tracking-wider text-orange-300">
                  {CATEGORY_LABELS[cat]}
                </h3>
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {mods.map((m) => (
                    <div
                      key={m.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-slate-950/60 p-3"
                    >
                      <div>
                        <div className="text-sm font-bold text-slate-200">{m.shortName}</div>
                        <div className="text-[11px] text-slate-400">
                          {formatModuleDisplayName(m, showTechIds)}
                        </div>
                        {showTechIds && (
                          <div className="mt-1 font-mono text-[10px] text-slate-400">
                            {m.bus} · {m.txId} → {m.rxId}
                          </div>
                        )}
                      </div>
                      <span className="shrink-0 rounded-full border border-slate-700/80 bg-slate-900 px-2.5 py-0.5 font-mono text-[10px] text-slate-300">
                        {session ? 'READY' : m.bus === 'CAN_C' ? 'CAN-C' : '12+8 IHS'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="space-y-4">
          {healthScanResults.length === 0 && healthScanning && (
            <div className="uconnect-card flex items-center justify-center gap-3 rounded-2xl border border-slate-800/90 p-8 text-xs text-slate-300">
              <Loader2 className="h-4 w-4 animate-spin text-orange-400" />
              <span>Probing first module — results will appear live below as each ECU responds...</span>
            </div>
          )}

          {faultsOnly && modulesWithFaults === 0 && failedDtcReadCount === 0 && !healthScanning && (
            <div className="uconnect-card rounded-2xl border border-emerald-500/35 p-6 text-center text-xs text-emerald-200">
              No faults or DTC read failures found across reachable modules. Turn off{' '}
              <strong>Faults Only</strong> to view all scanned modules.
            </div>
          )}

          {categories.map((cat) => {
            const catRows = healthScanResults.filter(
              (r) =>
                r.ecu.category === cat &&
                (!faultsOnly || r.dtcs.length > 0 || (r.online && r.dtcReadOk === false))
            );
            if (catRows.length === 0) return null;
            return (
              <div
                key={cat}
                className="uconnect-card space-y-3 rounded-2xl border border-slate-800/90 p-4"
              >
                <h3 className="text-xs font-bold uppercase tracking-wider text-orange-300">
                  {CATEGORY_LABELS[cat]}
                </h3>

                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {catRows.map((row) => {
                    const isSgwBypassed =
                      row.ecu.id === 'SGW' && !row.online && sgwState === 'bypass_active';
                    const dtcReadFailed = row.online && row.dtcReadOk === false;

                    return (
                      <div
                        key={row.ecu.id}
                        className={`rounded-xl border p-3.5 transition ${
                          row.dtcs.length > 0 || dtcReadFailed
                            ? 'border-amber-500/45 bg-amber-950/15'
                            : row.online
                              ? 'border-slate-800 bg-slate-950/65'
                              : isSgwBypassed
                                ? 'border-emerald-500/35 bg-emerald-950/15'
                                : 'border-dashed border-slate-700 bg-slate-950/45'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              {dtcReadFailed ? (
                                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                              ) : row.online ? (
                                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                              ) : isSgwBypassed ? (
                                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
                              ) : (
                                <XCircle className="h-4 w-4 shrink-0 text-slate-400" />
                              )}
                              <span
                                className={`text-sm font-bold ${
                                  row.online || isSgwBypassed ? 'text-slate-100' : 'text-slate-300'
                                }`}
                              >
                                {row.ecu.shortName}
                              </span>
                            </div>
                            <div className="mt-0.5 pl-6 text-[11px] text-slate-400">
                              {formatModuleDisplayName(row.ecu, showTechIds)}
                            </div>
                          </div>

                          <div className="flex shrink-0 flex-col items-end gap-1.5">
                            {row.online ? (
                              dtcReadFailed ? (
                                <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-500/20 px-2.5 py-0.5 font-mono text-[10px] font-bold text-amber-200">
                                  <AlertTriangle className="h-3 w-3" />
                                  DTC READ FAILED
                                </span>
                              ) : row.dtcs.length > 0 ? (
                                <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 font-mono text-[11px] font-bold text-amber-300">
                                  <AlertTriangle className="h-3 w-3" />
                                  {row.dtcs.length} {row.dtcs.length === 1 ? 'FAULT' : 'FAULTS'}
                                </span>
                              ) : (
                                <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                                  CLEAN
                                </span>
                              )
                            ) : isSgwBypassed ? (
                              <span className="rounded-full border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                                BYPASSED (12+8)
                              </span>
                            ) : (
                              <span className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-slate-400">
                                {row.skippedReason ? 'SKIPPED' : 'NOT PRESENT'}
                              </span>
                            )}
                          </div>
                        </div>

                        {isSgwBypassed && (
                          <div className="mt-2 pl-6 text-[11px] text-emerald-200/85">
                            Security Gateway unplugged — direct 12+8 bypass cable is active.
                          </div>
                        )}

                        {!row.online && row.skippedReason && (
                          <div className="mt-2 pl-6 text-[11px] text-slate-400">
                            {row.skippedReason}
                          </div>
                        )}

                        {dtcReadFailed && (
                          <div className="mt-2.5 ml-6 rounded-lg border border-amber-500/40 bg-amber-950/35 px-3 py-2 text-[11px] text-amber-200">
                            <strong>Could not read fault memory:</strong>{' '}
                            {row.dtcReadError || 'No response to UDS 19 02 AF'}. Do not assume this
                            module is fault-free.
                          </div>
                        )}

                        {row.dtcs.length > 0 && (
                          <div className="mt-2.5 space-y-2 pl-6">
                            {row.dtcs.map((d) => {
                              const info = describeJeepDtc(d.code);
                              const fallback = !info ? decodeFallbackDtc(d.code) : null;
                              const sevBadge = info?.severity ? SEVERITY_BADGE[info.severity] : null;
                              const driveBadge = info?.safeToDrive
                                ? SAFE_TO_DRIVE_BADGE[info.safeToDrive]
                                : null;
                              const statusPills = getDtcStatusPills(d);

                              return (
                                <div
                                  key={`${d.code}-${d.statusByte}`}
                                  className="space-y-1.5 rounded-lg border border-amber-500/40 bg-amber-950/35 p-2.5"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="font-mono text-xs font-extrabold text-amber-100">
                                        {d.code}
                                      </span>
                                      {sevBadge && (
                                        <span
                                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${sevBadge.className}`}
                                        >
                                          {sevBadge.label}
                                        </span>
                                      )}
                                      {driveBadge && (
                                        <span
                                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${driveBadge.className}`}
                                        >
                                          {driveBadge.label}
                                        </span>
                                      )}
                                    </div>

                                    <div className="flex flex-wrap items-center gap-1">
                                      {statusPills.map((pill) => (
                                        <span
                                          key={pill.label}
                                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${pill.className}`}
                                        >
                                          {pill.label}
                                        </span>
                                      ))}
                                    </div>
                                  </div>

                                  {info ? (
                                    <div className="text-xs font-semibold text-slate-100">
                                      {info.title}
                                    </div>
                                  ) : (
                                    <div className="text-xs font-semibold text-slate-200">
                                      {fallback?.system} — {fallback?.scope}
                                      {fallback?.ftbNote
                                        ? ` · ${fallback.ftbNote} (FTB 0x${d.ftbHex})`
                                        : ''}
                                    </div>
                                  )}

                                  {info?.action && (
                                    <div className="text-[11px] text-slate-300">
                                      <strong className="text-slate-200">Next step:</strong>{' '}
                                      {info.action}
                                    </div>
                                  )}

                                  {stage2DeleteMode && info?.stage2Note && (
                                    <div className="rounded border border-orange-500/35 bg-orange-950/35 px-2 py-1 text-[11px] text-orange-200">
                                      <strong>Stage 2 Note:</strong> {info.stage2Note}
                                    </div>
                                  )}
                                </div>
                              );
                            })}

                            {/* Per-module Clear button */}
                            <div className="flex justify-end pt-1">
                              <button
                                type="button"
                                onClick={() => requestClearModule(row)}
                                disabled={
                                  healthScanning || clearing || !canWrite || snifferRunning
                                }
                                title={
                                  !canWrite
                                    ? 'Requires 12+8 bypass cable or Software SGW Unlock'
                                    : `Clear faults in ${row.ecu.shortName}`
                                }
                                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-1.5 text-xs font-bold text-red-200 transition hover:bg-red-500/25 disabled:opacity-40"
                              >
                                {clearing && clearingEcuId === row.ecu.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Trash2 className="h-3.5 w-3.5" />
                                )}
                                {clearing && clearingEcuId === row.ecu.id
                                  ? 'Clearing...'
                                  : 'Clear Module'}
                              </button>
                            </div>
                          </div>
                        )}

                        {(row.partNumber || showTechIds) && (
                          <div className="mt-2 flex flex-wrap gap-3 pl-6 font-mono text-[10px] text-slate-400">
                            {row.partNumber && <span>Mopar P/N: {row.partNumber}</span>}
                            {showTechIds && (
                              <span>
                                {row.ecu.bus} · {row.ecu.txId}→{row.ecu.rxId}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Dedicated Toggleable TPMS Diagnostics Card cleanly below module list */}
      <div className="space-y-2">
        <button
          type="button"
          onClick={() => setShowTpmsSection((v) => !v)}
          aria-expanded={showTpmsSection}
          className="uconnect-card flex min-h-[44px] w-full items-center justify-between rounded-2xl border border-slate-800/90 px-5 py-3 text-left transition hover:border-slate-700"
        >
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-orange-300">
              TPMS &amp; 4-Corner Tire Diagnostics
            </div>
            <div className="text-[11px] text-slate-400">
              Live tire pressures, street vs trail air-down targets, hand-gauge cross-check &amp; RF
              Hub codes
            </div>
          </div>
          {showTpmsSection ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
          )}
        </button>

        {showTpmsSection && <TpmsDiagnosticsCard busBusy={healthScanning || clearing} />}
      </div>

      {/* Confirmation Dialog for Clear All / Clear Module */}
      <ConfirmDialog
        open={Boolean(pendingClear)}
        tone="warning"
        title={
          pendingClear?.mode === 'single'
            ? `Clear Faults in ${pendingClear.label}?`
            : 'Clear All Vehicle Fault Codes?'
        }
        description={`This sends UDS 0x14 FF FF FF to ${pendingClear?.label ?? 'selected modules'} (${pendingClear?.faultCount ?? 0} fault${pendingClear?.faultCount === 1 ? '' : 's'} detected).`}
        confirmLabel={
          pendingClear?.mode === 'single' ? 'Clear Module Faults' : 'Clear All Faults'
        }
        prechecks={clearPrechecks}
        checklist={[
          'Clears stored diagnostic history and freeze-frame snapshots from the selected module(s).',
          'Resets OBD-II emissions readiness monitors (a full drive cycle is required before emissions testing).',
          'Any active electrical or mechanical fault will return until the root cause is repaired.',
        ]}
        busy={clearing}
        onConfirm={handleConfirmClear}
        onCancel={() => {
          if (!clearing) setPendingClear(null);
        }}
      />
    </div>
  );
};
