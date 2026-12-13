import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  GitCompare,
  Loader2,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useGladiator } from '../context/GladiatorContext';
import { restoreSnapshotToEcu, WriteDidOutcome } from '../lib/gladiator/codingCalibrators';
import {
  DID_SCAN_PRESETS,
  DidReadEntry,
  diffSnapshots,
  formatAsciiPreview,
} from '../lib/gladiator/didScanner';
import { findModuleById, GLADIATOR_MODULES } from '../lib/gladiator/moduleCatalog';
import { canWriteThroughSgw } from '../lib/gladiator/sgwUnlock';
import {
  AsBuiltSnapshot,
  exportVaultJson,
  importVaultJson,
  isSimulatedSnapshot,
  vaultDb,
} from '../lib/storage/vaultDb';
import { bytesToHex } from '../lib/transport/isotp';
import { EcuEndpoint } from '../lib/transport/types';
import { ConfirmDialog, ConfirmDiffRow, ConfirmPrecheck } from './ConfirmDialog';

const DEFAULT_PRESET_ID = 'bcm_vehconfig_low';
const LARGE_SCAN_THRESHOLD = 256;

interface RestorePreviewState {
  snapshot: AsBuiltSnapshot;
  ecu: EcuEndpoint;
  diffs: ConfirmDiffRow[];
  totalWritableDids: number;
  alreadyMatches: boolean;
}

interface RestoreBannerState {
  ok: boolean;
  title: string;
  detail: string;
  outcomes?: WriteDidOutcome[];
}

function resolveSnapshotEcu(snap: AsBuiltSnapshot): EcuEndpoint {
  const known = GLADIATOR_MODULES.find((m) => m.id === snap.ecuId);
  return {
    id: snap.ecuId,
    shortName: snap.ecuName,
    fullName: known?.fullName ?? snap.ecuName,
    bus: snap.bus,
    bits: snap.bits,
    txId: snap.txId,
    rxId: snap.rxId,
    scheme: snap.scheme,
    category: known?.category ?? 'body',
    provenance: known?.provenance ?? 'jl_jt_architecture',
  };
}

function findMatchingPresetId(startHex: string, endHex: string): string {
  const s = parseInt(startHex, 16);
  const e = parseInt(endHex, 16);
  if (Number.isNaN(s) || Number.isNaN(e)) return 'custom';
  const match = DID_SCAN_PRESETS.find((p) => p.startDid === s && p.endDid === e);
  return match ? match.id : 'custom';
}

export const VaultDidExplorerView: React.FC = () => {
  const {
    session,
    simTransport,
    activeBcm,
    sgwState,
    speedMph,
    batteryVolts,
    vin,
    snapshots,
    refreshVault,
    snifferRunning,
    pushToast,
  } = useGladiator();

  const defaultPreset =
    DID_SCAN_PRESETS.find((p) => p.id === DEFAULT_PRESET_ID) ?? DID_SCAN_PRESETS[0];

  const [selectedEcuId, setSelectedEcuId] = useState(activeBcm.id);
  const [ecuTouched, setEcuTouched] = useState(false);
  const [selectedPresetId, setSelectedPresetId] = useState<string>(defaultPreset.id);
  const [startHex, setStartHex] = useState(
    defaultPreset.startDid.toString(16).toUpperCase().padStart(4, '0')
  );
  const [endHex, setEndHex] = useState(
    defaultPreset.endDid.toString(16).toUpperCase().padStart(4, '0')
  );

  const [showHarvester, setShowHarvester] = useState<boolean>(false);
  const [harvesterTouched, setHarvesterTouched] = useState<boolean>(false);
  const [showDiffer, setShowDiffer] = useState<boolean>(false);
  const harvesterOpen = harvesterTouched ? showHarvester : snapshots.length === 0;

  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<{
    didHex: string;
    index: number;
    total: number;
    hits: number;
  } | null>(null);
  const [scanStatus, setScanStatus] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [entries, setEntries] = useState<DidReadEntry[]>([]);
  const [snapshotLabel, setSnapshotLabel] = useState('Stock Factory Baseline');
  const [markFactory, setMarkFactory] = useState(true);
  const [confirmLargeScanOpen, setConfirmLargeScanOpen] = useState(false);

  // Restore & Delete confirmation states
  const [preparingRestoreId, setPreparingRestoreId] = useState<number | null>(null);
  const [restorePreview, setRestorePreview] = useState<RestorePreviewState | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreBanner, setRestoreBanner] = useState<RestoreBannerState | null>(null);
  const [pendingDeleteSnap, setPendingDeleteSnap] = useState<AsBuiltSnapshot | null>(null);

  const [diffBeforeId, setDiffBeforeId] = useState<number | ''>('');
  const [diffAfterId, setDiffAfterId] = useState<number | ''>('');
  const [importNotice, setImportNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Default target ECU to activeBcm.id until user picks another ECU manually
  useEffect(() => {
    if (!ecuTouched) {
      setSelectedEcuId(activeBcm.id);
    }
  }, [activeBcm.id, ecuTouched]);

  // Abort any in-flight 0x22 DID sweep on unmount so switching tabs never orphans bus traffic!
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const rangeValidation = useMemo(() => {
    const cleanStart = startHex.trim().toUpperCase();
    const cleanEnd = endHex.trim().toUpperCase();
    if (!/^[0-9A-F]{4}$/.test(cleanStart)) {
      return { valid: false, start: 0, end: 0, count: 0, error: 'Start DID must be 4 hex chars (0000–FFFF).' };
    }
    if (!/^[0-9A-F]{4}$/.test(cleanEnd)) {
      return { valid: false, start: 0, end: 0, count: 0, error: 'End DID must be 4 hex chars (0000–FFFF).' };
    }
    const s = parseInt(cleanStart, 16);
    const e = parseInt(cleanEnd, 16);
    if (s > e) {
      return {
        valid: false,
        start: s,
        end: e,
        count: 0,
        error: `Start DID (0x${cleanStart}) must be less than or equal to End DID (0x${cleanEnd}).`,
      };
    }
    return { valid: true, start: s, end: e, count: e - s + 1, error: null };
  }, [startHex, endHex]);

  const estimatedSeconds = Math.max(1, Math.round(rangeValidation.count * 0.13));
  const selectedPreset = DID_SCAN_PRESETS.find((p) => p.id === selectedPresetId) ?? null;

  const applyPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    const p = DID_SCAN_PRESETS.find((x) => x.id === presetId);
    if (!p) return;
    setStartHex(p.startDid.toString(16).toUpperCase().padStart(4, '0'));
    setEndHex(p.endDid.toString(16).toUpperCase().padStart(4, '0'));
  };

  const handleStartHexChange = (raw: string) => {
    const clean = raw.replace(/[^0-9A-Fa-f]/g, '').toUpperCase().slice(0, 4);
    setStartHex(clean);
    setSelectedPresetId(findMatchingPresetId(clean, endHex));
  };

  const handleEndHexChange = (raw: string) => {
    const clean = raw.replace(/[^0-9A-Fa-f]/g, '').toUpperCase().slice(0, 4);
    setEndHex(clean);
    setSelectedPresetId(findMatchingPresetId(startHex, clean));
  };

  const executeDidScan = async () => {
    if (!session || !rangeValidation.valid) return;
    const ecu = findModuleById(selectedEcuId);
    const lo = rangeValidation.start;
    const hi = rangeValidation.end;
    const total = hi - lo + 1;

    const ac = new AbortController();
    abortRef.current = ac;
    setScanning(true);
    setScanError(null);
    setScanStatus(null);
    setEntries([]);
    setScanProgress({ didHex: startHex, index: 0, total, hits: 0 });

    let hits = 0;

    try {
      const sweep = async () => {
        for (let did = lo; did <= hi; did++) {
          if (ac.signal.aborted) break;
          const didHex = did.toString(16).toUpperCase().padStart(4, '0');
          setScanProgress({ didHex, index: did - lo + 1, total, hits });

          const resp = await session.requestUds(ecu, `22${didHex}`, 1100);
          if (
            resp.ok &&
            resp.bytes.length >= 4 &&
            resp.bytes[0] === 0x62 &&
            ((resp.bytes[1] << 8) | resp.bytes[2]) === did
          ) {
            const valueBytes = resp.bytes.slice(3);
            const entry: DidReadEntry = {
              didHex,
              valueHex: bytesToHex(valueBytes),
              byteLength: valueBytes.length,
              asciiPreview: formatAsciiPreview(valueBytes),
            };
            hits++;
            setEntries((prev) => [...prev, entry]);
            setScanProgress({ didHex, index: did - lo + 1, total, hits });
          }
        }
      };

      if (ecu.bus === 'CAN_IHS' || ecu.bits === 29) {
        await session.withBusSafetyRestore(ecu.bus, ecu.bits, sweep);
      } else {
        await sweep();
      }

      if (ac.signal.aborted) {
        setScanStatus(`Scan stopped early: ${hits} readable DIDs captured on ${ecu.shortName}.`);
      } else {
        setScanStatus(`Scan finished: ${hits} readable DIDs found on ${ecu.shortName}.`);
        pushToast({
          tone: 'success',
          title: `DID Scan Complete (${ecu.shortName})`,
          detail: `Captured ${hits} readable DID${hits === 1 ? '' : 's'} in range 0x${startHex}–0x${endHex}.`,
        });
      }
    } catch (err) {
      const msg = (err as Error).message || 'Bus switch or DID scan failed';
      setScanError(msg);
      pushToast({ tone: 'error', title: 'DID Scan Error', detail: msg });
    } finally {
      setScanning(false);
      setScanProgress(null);
      abortRef.current = null;
    }
  };

  const handleRunScanClick = () => {
    if (!session || !rangeValidation.valid || snifferRunning) return;
    if (rangeValidation.count > LARGE_SCAN_THRESHOLD) {
      setConfirmLargeScanOpen(true);
      return;
    }
    executeDidScan().catch(() => undefined);
  };

  const handleSaveSnapshot = async () => {
    if (entries.length === 0) return;
    const ecu = findModuleById(selectedEcuId);
    const didMap: Record<string, string> = {};
    for (const item of entries) {
      didMap[item.didHex] = item.valueHex;
    }

    const label = snapshotLabel.trim() || `${ecu.shortName} Snapshot`;
    await vaultDb.snapshots.add({
      createdAt: Date.now(),
      label,
      vin: vin || 'UNKNOWN_VIN',
      ecuId: ecu.id,
      ecuName: ecu.shortName,
      bus: ecu.bus,
      bits: ecu.bits,
      txId: ecu.txId,
      rxId: ecu.rxId,
      scheme: ecu.scheme,
      isFactoryBaseline: markFactory,
      isSimulated: Boolean(simTransport),
      dids: didMap,
    });

    await refreshVault();
    setScanStatus(`Saved "${label}" (${entries.length} DIDs) to your As-Built Vault.`);
    pushToast({
      tone: 'success',
      title: `Saved "${label}"`,
      detail: `${entries.length} DIDs stored${markFactory ? ' (Factory Baseline protected)' : ''}.`,
    });
  };

  const handleExportVault = async () => {
    const json = await exportVaultJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gladiator-asbuilt-vault-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast({
      tone: 'success',
      title: 'Vault Backup Exported',
      detail: 'Keep this JSON file in cloud storage or email as an off-device factory copy.',
    });
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const res = await importVaultJson(text);
      await refreshVault();
      const msg = `Imported ${res.snapshotsAdded} snapshot${res.snapshotsAdded === 1 ? '' : 's'} (${res.snapshotsSkipped} skipped/duplicate) & ${res.macrosAdded} switch macro${res.macrosAdded === 1 ? '' : 's'} (${res.macrosSkipped} skipped/duplicate).`;
      setImportNotice({ ok: true, text: msg });
      pushToast({ tone: 'success', title: 'Vault Import Complete', detail: msg });
    } catch (err) {
      const msg = `Import failed: ${(err as Error).message}`;
      setImportNotice({ ok: false, text: msg });
      pushToast({ tone: 'error', title: 'Vault Import Failed', detail: (err as Error).message });
    } finally {
      e.target.value = '';
    }
  };

  const handleOpenRestore = async (snap: AsBuiltSnapshot) => {
    if (!session || !canWriteThroughSgw(sgwState) || snifferRunning || scanning) return;
    const ecu = resolveSnapshotEcu(snap);
    const writableEntries = Object.entries(snap.dids).filter(([didHex]) => {
      const n = parseInt(didHex, 16);
      return !(n >= 0xf180 && n <= 0xf19f);
    });

    setPreparingRestoreId(snap.id ?? -1);
    setRestoreBanner(null);

    try {
      const diffs: ConfirmDiffRow[] = [];
      let alreadyMatches = false;

      if (writableEntries.length === 0) {
        alreadyMatches = true;
      } else if (writableEntries.length <= 32) {
        const probeCurrent = async () => {
          for (const [didHex, targetHex] of writableEntries) {
            const cur = await session.requestUds(ecu, `22${didHex}`, 1200).catch(() => null);
            const liveHex =
              cur && cur.ok && cur.bytes.length >= 4
                ? bytesToHex(cur.bytes.slice(3))
                : '(unreadable / will verify)';
            if (liveHex !== targetHex) {
              diffs.push({
                label: `DID 0x${didHex}`,
                before: liveHex,
                after: targetHex,
              });
            }
          }
        };

        if (ecu.bus === 'CAN_IHS' || ecu.bits === 29) {
          await session.withBusSafetyRestore(ecu.bus, ecu.bits, probeCurrent);
        } else {
          await probeCurrent();
        }
        alreadyMatches = diffs.length === 0;
      } else {
        // Large snapshot: preview first 12 DIDs immediately so the dialog opens smoothly
        for (const [didHex, targetHex] of writableEntries.slice(0, 12)) {
          diffs.push({
            label: `DID 0x${didHex}`,
            before: 'Current ECU value (only changed DIDs written)',
            after: targetHex,
          });
        }
        diffs.push({
          label: `+ ${writableEntries.length - 12} more DIDs`,
          before: 'Read & compared before each write',
          after: 'Skipped automatically if already equal',
        });
      }

      setRestorePreview({
        snapshot: snap,
        ecu,
        diffs,
        totalWritableDids: writableEntries.length,
        alreadyMatches,
      });
    } catch (err) {
      const msg = (err as Error).message || 'Could not read current ECU values before restore';
      setRestoreBanner({ ok: false, title: 'Restore Pre-Read Failed', detail: msg });
      pushToast({ tone: 'error', title: 'Restore Pre-Read Failed', detail: msg });
    } finally {
      setPreparingRestoreId(null);
    }
  };

  const handleConfirmRestore = async () => {
    if (!session || !restorePreview) return;
    const { snapshot, ecu } = restorePreview;
    const cleanConnectedVin = vin?.trim().toUpperCase() || '';
    const cleanSnapVin = snapshot.vin?.trim().toUpperCase() || '';

    if (
      cleanConnectedVin.length !== 17 ||
      cleanConnectedVin === 'UNKNOWN_VIN' ||
      cleanSnapVin !== cleanConnectedVin ||
      isSimulatedSnapshot(snapshot) !== Boolean(simTransport)
    ) {
      const msg =
        cleanConnectedVin.length !== 17 || cleanConnectedVin === 'UNKNOWN_VIN'
          ? 'Cannot restore: connected vehicle VIN could not be read/verified.'
          : `Cannot restore: backup VIN (${cleanSnapVin || 'UNKNOWN'}) does not match connected truck (${cleanConnectedVin}).`;
      setRestoreBanner({ ok: false, title: 'VIN Safety Gate Blocked Restore', detail: msg });
      pushToast({ tone: 'error', title: 'VIN Mismatch Blocked', detail: msg });
      return;
    }

    setRestoring(true);
    try {
      const outcomes = await restoreSnapshotToEcu(session, ecu, snapshot, true, cleanConnectedVin);
      const okCount = outcomes.filter((o) => o.ok).length;
      const failCount = outcomes.length - okCount;

      if (outcomes.length === 0) {
        const detail = `${ecu.shortName} already matched "${snapshot.label}" — 0 DIDs needed writing.`;
        setRestoreBanner({ ok: true, title: 'Already At Snapshot State', detail });
        pushToast({ tone: 'success', title: 'No Writes Needed', detail });
      } else if (failCount === 0) {
        const detail = `Restored and read-back verified ${okCount} DID${okCount === 1 ? '' : 's'} on ${ecu.shortName} from "${snapshot.label}".`;
        setRestoreBanner({ ok: true, title: 'Restore Complete & Verified', detail, outcomes });
        pushToast({ tone: 'success', title: 'As-Built Restore Verified', detail });
      } else {
        const detail = `Restored ${okCount} DIDs, but ${failCount} failed on ${ecu.shortName}. Review details below.`;
        setRestoreBanner({ ok: false, title: 'Partial Restore', detail, outcomes });
        pushToast({ tone: 'warn', title: 'Partial Restore', detail });
      }
      setRestorePreview(null);
    } catch (err) {
      const msg = (err as Error).message || 'Snapshot restore failed';
      setRestoreBanner({ ok: false, title: 'Restore Error', detail: msg });
      pushToast({ tone: 'error', title: 'Restore Failed', detail: msg });
      setRestorePreview(null);
    } finally {
      setRestoring(false);
    }
  };

  const handleConfirmDeleteSnapshot = async () => {
    if (!pendingDeleteSnap?.id) {
      setPendingDeleteSnap(null);
      return;
    }
    const deletedLabel = pendingDeleteSnap.label;
    await vaultDb.snapshots.delete(pendingDeleteSnap.id);
    if (diffBeforeId === pendingDeleteSnap.id) setDiffBeforeId('');
    if (diffAfterId === pendingDeleteSnap.id) setDiffAfterId('');
    await refreshVault();
    setPendingDeleteSnap(null);
    pushToast({ tone: 'info', title: 'Snapshot Deleted', detail: `Removed "${deletedLabel}".` });
  };

  const snapBefore = snapshots.find((s) => s.id === diffBeforeId);
  const snapAfter = snapshots.find((s) => s.id === diffAfterId);
  const sameSnapshotSelected = Boolean(snapBefore && snapAfter && snapBefore.id === snapAfter.id);
  const differentEcuSelected = Boolean(
    snapBefore && snapAfter && snapBefore.id !== snapAfter.id && snapBefore.ecuId !== snapAfter.ecuId
  );
  const diffs = snapBefore && snapAfter && !sameSnapshotSelected ? diffSnapshots(snapBefore, snapAfter) : [];

  const canWrite = canWriteThroughSgw(sgwState);
  const scanPct = scanProgress
    ? Math.max(2, Math.min(100, Math.round((scanProgress.index / Math.max(1, scanProgress.total)) * 100)))
    : 0;

  const connectedVinClean = vin?.trim().toUpperCase() || '';
  const hasVerifiedConnectedVin = connectedVinClean.length === 17 && connectedVinClean !== 'UNKNOWN_VIN';

  const restorePrechecks: ConfirmPrecheck[] = restorePreview
    ? [
        { label: 'Adapter Connected', passed: Boolean(session) },
        {
          label:
            sgwState === 'bypass_active'
              ? '12+8 SGW Bypass Active'
              : sgwState === 'sgw_software_unlocked'
                ? 'Software SGW Unlock Active (UDS 0x27)'
                : 'SGW Write Path Open (12+8 or Software Unlock required)',
          passed: canWrite,
        },
        {
          label: hasVerifiedConnectedVin
            ? restorePreview.snapshot.vin.trim().toUpperCase() === connectedVinClean
              ? `VIN Matches Connected Vehicle (${connectedVinClean})`
              : `VIN Mismatch — Backup: ${restorePreview.snapshot.vin || 'UNKNOWN'} · Truck: ${connectedVinClean}`
            : 'Connected Vehicle VIN Not Verified (17-char VIN required)',
          passed:
            hasVerifiedConnectedVin &&
            restorePreview.snapshot.vin.trim().toUpperCase() === connectedVinClean &&
            isSimulatedSnapshot(restorePreview.snapshot) === Boolean(simTransport),
        },
        {
          label: `0 MPH Stationary (${speedMph !== null ? `${speedMph} mph` : '0 mph'})`,
          passed: speedMph === null || speedMph <= 0.5,
        },
        {
          label: `Battery >= 12.0V (${batteryVolts !== null ? `${batteryVolts.toFixed(1)}V` : 'Unknown'})`,
          passed: Boolean(simTransport)
            ? batteryVolts === null || batteryVolts >= 12.0
            : batteryVolts !== null && batteryVolts >= 12.0,
        },
        {
          label: 'Target is not Stage 2 Tuned PCM (PCM is write-locked)',
          passed: restorePreview.ecu.id !== 'PCM',
        },
        ...(!simTransport && isSimulatedSnapshot(restorePreview.snapshot)
          ? [
              {
                label: 'Real-Vehicle Snapshot Required (Demo Truck backup cannot flash real truck)',
                passed: false,
              },
            ]
          : []),
      ]
    : [];

  return (
    <div className="space-y-5">
      {/* SECTION 1 (TOP): Owner-First Saved As-Built Vault Snapshots */}
      <div className="uconnect-card space-y-4 rounded-2xl border border-slate-800/90 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Archive className="h-5 w-5 shrink-0 text-orange-400" />
            <div>
              <h2 className="text-base font-bold text-slate-100">
                Saved As-Built Vault Snapshots ({snapshots.length})
              </h2>
              <p className="text-xs text-slate-400">
                Your local factory backups &amp; restore points. Export JSON periodically to keep an
                off-device copy.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportVault}
              className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700"
            >
              <Download className="h-4 w-4 text-sky-400" />
              Export Vault JSON
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700"
            >
              <Upload className="h-4 w-4 text-emerald-400" />
              Import JSON
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json"
              onChange={handleImportFile}
              aria-label="Import As-Built Vault JSON file"
              className="hidden"
            />
          </div>
        </div>

        {importNotice && (
          <div
            className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
              importNotice.ok
                ? 'border-sky-500/35 bg-sky-950/25 text-sky-200'
                : 'border-red-500/45 bg-red-950/25 text-red-200'
            }`}
          >
            <span className="font-mono">{importNotice.text}</span>
            <button
              type="button"
              onClick={() => setImportNotice(null)}
              aria-label="Dismiss import message"
              className="flex min-h-[36px] min-w-[36px] shrink-0 items-center justify-center rounded-lg text-slate-300 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {restoreBanner && (
          <div
            className={`space-y-2 rounded-xl border px-4 py-3 text-xs ${
              restoreBanner.ok
                ? 'border-emerald-500/40 bg-emerald-950/25 text-emerald-100'
                : 'border-amber-500/45 bg-amber-950/25 text-amber-100'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                {restoreBanner.ok ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                )}
                <div>
                  <div className="font-bold">{restoreBanner.title}</div>
                  <div className="mt-0.5 opacity-90">{restoreBanner.detail}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRestoreBanner(null)}
                aria-label="Dismiss restore message"
                className="flex min-h-[36px] min-w-[36px] shrink-0 items-center justify-center rounded-lg text-slate-300 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {restoreBanner.outcomes && restoreBanner.outcomes.length > 0 && (
              <ul className="space-y-1 pl-6 font-mono text-[11px]">
                {restoreBanner.outcomes.map((o) => (
                  <li key={o.didHex} className={o.ok ? 'text-emerald-200' : 'text-red-200'}>
                    0x{o.didHex}: {o.detail}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {snapshots.length === 0 ? (
          <div className="space-y-3 rounded-xl border border-dashed border-slate-700 bg-slate-950/50 p-6 text-center">
            <div className="text-sm font-bold text-slate-200">No As-Built Backups Stored Yet</div>
            <p className="mx-auto max-w-md text-xs text-slate-400">
              Back up your Gladiator&apos;s stock BCM configuration using the read-only UDS 0x22 DID
              Harvester below (safe on the stock OBD-II port), or import an existing Vault JSON
              backup.
            </p>
            {!harvesterOpen && (
              <button
                type="button"
                onClick={() => {
                  setHarvesterTouched(true);
                  setShowHarvester(true);
                }}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-orange-500/60 bg-orange-500/20 px-4 py-2 text-xs font-bold text-orange-100 hover:bg-orange-500/30"
              >
                <Search className="h-4 w-4" />
                Open UDS 0x22 DID Harvester
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            {snapshots.map((snap) => {
              const isSim = isSimulatedSnapshot(snap);
              const isPreparing = preparingRestoreId === snap.id;
              const didCount = Object.keys(snap.dids).length;
              const restoreDisabled =
                !session || !canWrite || snifferRunning || scanning || restoring || preparingRestoreId !== null;

              return (
                <div
                  key={snap.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/65 p-3.5"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-slate-100">{snap.label}</span>
                      {snap.isFactoryBaseline && (
                        <span className="rounded border border-emerald-500/45 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                          FACTORY
                        </span>
                      )}
                      {isSim && (
                        <span className="rounded border border-sky-500/45 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-sky-300">
                          DEMO SIM
                        </span>
                      )}
                    </div>
                    <div className="font-mono text-[11px] text-slate-400">
                      {snap.ecuName} ({snap.txId}→{snap.rxId} · {snap.bus}) · {didCount} DID
                      {didCount === 1 ? '' : 's'} · VIN {snap.vin} ·{' '}
                      {new Date(snap.createdAt).toLocaleString()}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleOpenRestore(snap)}
                      disabled={restoreDisabled}
                      title={
                        !session
                          ? 'Connect to vehicle to restore snapshot'
                          : !canWrite
                            ? 'Requires 12+8 SGW bypass cable or Software SGW Unlock to write'
                            : snifferRunning
                              ? 'Stop Passive CAN Sniffer before restoring'
                              : `Restore ${snap.ecuName} DIDs from "${snap.label}"`
                      }
                      aria-label={`Restore snapshot ${snap.label}`}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-orange-500/50 bg-orange-500/15 px-3.5 py-2 text-xs font-bold text-orange-100 hover:bg-orange-500/25 disabled:opacity-40"
                    >
                      {isPreparing ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <RotateCcw className="h-4 w-4" />
                      )}
                      {isPreparing ? 'Reading ECU...' : 'Restore'}
                    </button>

                    <button
                      type="button"
                      onClick={() => setPendingDeleteSnap(snap)}
                      aria-label={`Delete snapshot ${snap.label}`}
                      title={
                        snap.isFactoryBaseline
                          ? 'Protected Factory Baseline — requires typed confirmation to delete'
                          : 'Delete snapshot'
                      }
                      className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-800 bg-slate-900/70 text-slate-400 hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-300"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* SECTION 2 (Collapsible Expert R&D): UDS 0x22 DID Range Harvester */}
      <div className="uconnect-card rounded-2xl border border-slate-800/90 p-5">
        <button
          type="button"
          onClick={() => {
            setHarvesterTouched(true);
            setShowHarvester(!harvesterOpen);
          }}
          aria-expanded={harvesterOpen}
          className="flex min-h-[44px] w-full items-center justify-between gap-3 text-left"
        >
          <div className="flex items-center gap-3">
            <Search className="h-5 w-5 shrink-0 text-orange-400" />
            <div>
              <h3 className="text-sm font-bold text-slate-100">
                Expert R&amp;D: UDS 0x22 DID Harvester (Read-Only Backup Capture)
              </h3>
              <p className="text-xs text-slate-400">
                100% read-only sweep — back up BCM, PCM, ABS &amp; cluster DIDs on the stock OBD
                port
              </p>
            </div>
          </div>
          {harvesterOpen ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
          )}
        </button>

        {harvesterOpen && (
          <div className="mt-4 space-y-4 border-t border-slate-800/80 pt-4">
            {/* Controls Row */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
              <div className="md:col-span-4">
                <label
                  htmlFor="vault-ecu-select"
                  className="mb-1 block font-mono text-[11px] uppercase text-slate-400"
                >
                  Target Module
                </label>
                <select
                  id="vault-ecu-select"
                  value={selectedEcuId}
                  disabled={scanning}
                  onChange={(e) => {
                    setEcuTouched(true);
                    setSelectedEcuId(e.target.value);
                  }}
                  className="min-h-[46px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 font-mono text-xs text-slate-100"
                >
                  {GLADIATOR_MODULES.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.shortName} ({m.txId}→{m.rxId} · {m.bus})
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-4">
                <label
                  htmlFor="vault-preset-select"
                  className="mb-1 block font-mono text-[11px] uppercase text-slate-400"
                >
                  Quick Range Preset
                </label>
                <select
                  id="vault-preset-select"
                  value={selectedPresetId}
                  disabled={scanning}
                  onChange={(e) => applyPreset(e.target.value)}
                  className="min-h-[46px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 font-mono text-xs text-slate-100"
                >
                  {DID_SCAN_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                  {selectedPresetId === 'custom' && (
                    <option value="custom">Custom Hex Range</option>
                  )}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2 md:col-span-2">
                <div>
                  <label
                    htmlFor="vault-start-did"
                    className="mb-1 block font-mono text-[11px] uppercase text-slate-400"
                  >
                    Start DID
                  </label>
                  <input
                    id="vault-start-did"
                    value={startHex}
                    disabled={scanning}
                    onChange={(e) => handleStartHexChange(e.target.value)}
                    placeholder="0100"
                    className="min-h-[46px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 font-mono text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label
                    htmlFor="vault-end-did"
                    className="mb-1 block font-mono text-[11px] uppercase text-slate-400"
                  >
                    End DID
                  </label>
                  <input
                    id="vault-end-did"
                    value={endHex}
                    disabled={scanning}
                    onChange={(e) => handleEndHexChange(e.target.value)}
                    placeholder="0160"
                    className="min-h-[46px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 font-mono text-xs text-slate-100"
                  />
                </div>
              </div>

              <div className="flex items-end md:col-span-2">
                {scanning ? (
                  <button
                    type="button"
                    onClick={() => abortRef.current?.abort()}
                    className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-lg border border-red-500/50 bg-red-500/20 px-3 text-xs font-bold text-red-200 hover:bg-red-500/30"
                  >
                    <Square className="h-4 w-4" />
                    Stop
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleRunScanClick}
                    disabled={!session || snifferRunning || !rangeValidation.valid}
                    className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-lg border border-orange-500/60 bg-orange-500/20 px-3 text-xs font-bold text-orange-100 hover:bg-orange-500/30 disabled:opacity-40"
                  >
                    <Search className="h-4 w-4" />
                    Scan 0x22
                  </button>
                )}
              </div>
            </div>

            {/* Preset Description + Range Count & Estimate */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
              <span>
                {selectedPreset
                  ? selectedPreset.description
                  : 'Custom 16-bit DID range sweep over UDS 0x22 ReadDataByIdentifier.'}
              </span>
              {rangeValidation.valid && (
                <span className="shrink-0 rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 font-mono text-[11px] text-slate-300">
                  {rangeValidation.count} DID{rangeValidation.count === 1 ? '' : 's'} · est. ~
                  {estimatedSeconds}s
                </span>
              )}
            </div>

            {rangeValidation.error && (
              <div className="rounded-lg border border-red-500/45 bg-red-950/25 px-3 py-2 text-xs font-semibold text-red-200">
                {rangeValidation.error}
              </div>
            )}

            {scanError && (
              <div className="flex items-start gap-2 rounded-xl border border-red-500/45 bg-red-950/25 px-3.5 py-2.5 text-xs text-red-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <span>{scanError}</span>
              </div>
            )}

            {/* Visual Progress Bar */}
            {scanning && scanProgress && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap justify-between gap-2 font-mono text-xs text-orange-300">
                  <span>
                    Reading 0x22 {scanProgress.didHex} ({scanProgress.index}/{scanProgress.total}) ·{' '}
                    {scanProgress.hits} readable hit{scanProgress.hits === 1 ? '' : 's'}
                  </span>
                  <span>{scanPct}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full rounded-full bg-orange-500 transition-all duration-150"
                    style={{ width: `${scanPct}%` }}
                  />
                </div>
              </div>
            )}

            {scanStatus && !scanning && (
              <div className="font-mono text-xs text-orange-300">{scanStatus}</div>
            )}

            {/* Live-Streaming DID Results + Save to Vault Bar */}
            {entries.length > 0 && (
              <div className="space-y-3 border-t border-slate-800 pt-4">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div className="flex w-full flex-wrap items-end gap-3 sm:w-auto">
                    <div className="w-full sm:w-64">
                      <label
                        htmlFor="vault-snapshot-label"
                        className="mb-1 block font-mono text-[11px] text-slate-400"
                      >
                        Snapshot Label
                      </label>
                      <input
                        id="vault-snapshot-label"
                        value={snapshotLabel}
                        onChange={(e) => setSnapshotLabel(e.target.value)}
                        placeholder="e.g. Stock Factory Baseline"
                        className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
                      />
                    </div>
                    <label
                      htmlFor="vault-mark-factory"
                      className="flex min-h-[44px] cursor-pointer items-center gap-2 font-mono text-xs text-slate-300"
                    >
                      <input
                        id="vault-mark-factory"
                        type="checkbox"
                        checked={markFactory}
                        onChange={(e) => setMarkFactory(e.target.checked)}
                        className="h-4 w-4 accent-emerald-500"
                      />
                      Pin as Factory Baseline
                    </label>
                  </div>
                  <button
                    type="button"
                    onClick={handleSaveSnapshot}
                    disabled={scanning}
                    className="flex min-h-[44px] items-center gap-2 rounded-xl border border-emerald-500/50 bg-emerald-500/20 px-4 py-2 text-xs font-bold text-emerald-100 hover:bg-emerald-500/30 disabled:opacity-40"
                  >
                    <Save className="h-4 w-4" />
                    Save {entries.length} DIDs to Vault
                  </button>
                </div>

                <div className="max-h-72 overflow-x-auto overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/70">
                  <table className="w-full border-collapse text-left font-mono text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 bg-slate-900 text-[11px] text-slate-400">
                        <th scope="col" className="px-3 py-2">
                          DID
                        </th>
                        <th scope="col" className="px-3 py-2">
                          Len
                        </th>
                        <th scope="col" className="px-3 py-2">
                          Hex Bytes
                        </th>
                        <th scope="col" className="px-3 py-2">
                          ASCII
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {entries.map((item) => (
                        <tr key={item.didHex} className="hover:bg-slate-900/50">
                          <td className="whitespace-nowrap px-3 py-2 font-bold text-orange-300">
                            0x{item.didHex}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-slate-400">
                            {item.byteLength}B
                          </td>
                          <td className="break-all px-3 py-2 text-slate-100">{item.valueHex}</td>
                          <td className="break-all px-3 py-2 text-emerald-300/90">
                            {item.asciiPreview}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* SECTION 3 (Collapsible Expert R&D): Before / After Snapshot Byte & Bit Differ */}
      <div className="uconnect-card rounded-2xl border border-slate-800/90 p-5">
        <button
          type="button"
          onClick={() => setShowDiffer((v) => !v)}
          aria-expanded={showDiffer}
          className="flex min-h-[44px] w-full items-center justify-between gap-3 text-left"
        >
          <div className="flex items-center gap-3">
            <GitCompare className="h-5 w-5 shrink-0 text-orange-400" />
            <div>
              <h3 className="text-sm font-bold text-slate-100">
                Expert R&amp;D: Before / After Snapshot Byte &amp; Bit Differ
              </h3>
              <p className="text-xs text-slate-400">
                Compare two snapshots (e.g. before &amp; after an Autel change) to isolate exact DID
                byte &amp; bit flips
              </p>
            </div>
          </div>
          {showDiffer ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
          )}
        </button>

        {showDiffer && (
          <div className="mt-4 space-y-3 border-t border-slate-800/80 pt-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="vault-diff-before"
                  className="mb-1 block font-mono text-[11px] uppercase text-slate-400"
                >
                  Before Snapshot
                </label>
                <select
                  id="vault-diff-before"
                  value={diffBeforeId}
                  onChange={(e) => setDiffBeforeId(e.target.value ? Number(e.target.value) : '')}
                  className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 font-mono text-xs text-slate-100"
                >
                  <option value="">Select BEFORE Snapshot...</option>
                  {snapshots.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label} ({s.ecuName})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="vault-diff-after"
                  className="mb-1 block font-mono text-[11px] uppercase text-slate-400"
                >
                  After Snapshot
                </label>
                <select
                  id="vault-diff-after"
                  value={diffAfterId}
                  onChange={(e) => setDiffAfterId(e.target.value ? Number(e.target.value) : '')}
                  className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 font-mono text-xs text-slate-100"
                >
                  <option value="">Select AFTER Snapshot...</option>
                  {snapshots.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label} ({s.ecuName})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {sameSnapshotSelected && (
              <div className="flex items-center gap-2 rounded-xl border border-amber-500/45 bg-amber-950/25 px-3.5 py-2.5 text-xs text-amber-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                <span>
                  Both selectors point to the same snapshot — choose two different captures to see
                  changes.
                </span>
              </div>
            )}

            {differentEcuSelected && snapBefore && snapAfter && (
              <div className="flex items-center gap-2 rounded-xl border border-amber-500/45 bg-amber-950/25 px-3.5 py-2.5 text-xs text-amber-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                <span>
                  Comparing different modules (<strong>{snapBefore.ecuName}</strong> vs{' '}
                  <strong>{snapAfter.ecuName}</strong>) — byte differences may reflect different ECU
                  layouts rather than coding changes.
                </span>
              </div>
            )}

            {snapBefore && snapAfter && !sameSnapshotSelected && (
              <div className="space-y-2 pt-1">
                {diffs.length === 0 ? (
                  <div className="rounded-lg border border-emerald-500/35 bg-emerald-950/20 p-3 font-mono text-xs text-emerald-300">
                    Identical — 0 byte differences across all DIDs.
                  </div>
                ) : (
                  diffs.map((d) => (
                    <div
                      key={d.didHex}
                      className="space-y-1.5 rounded-lg border border-orange-500/30 bg-slate-950/80 p-3 font-mono text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-orange-300">DID 0x{d.didHex}</span>
                        <span className="text-[10px] uppercase text-slate-400">{d.status}</span>
                      </div>
                      <div className="break-all text-slate-400">
                        Before: {d.beforeHex || '(absent)'}
                      </div>
                      <div className="break-all text-emerald-300">
                        After : {d.afterHex || '(absent)'}
                      </div>
                      {d.byteDiffs.length > 0 && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {d.byteDiffs.map((bd) => (
                            <span
                              key={bd.byteIndex}
                              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-amber-200"
                            >
                              Byte[{bd.byteIndex}]: 0x
                              {bd.beforeByte?.toString(16).toUpperCase().padStart(2, '0') ?? '--'} →
                              0x
                              {bd.afterByte?.toString(16).toUpperCase().padStart(2, '0') ?? '--'}{' '}
                              {bd.changedBits.length > 0 &&
                                `(${bd.changedBits.map((b) => `b${b.bit}:${b.before}→${b.after}`).join(', ')})`}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Confirm Large DID Range (> 256 DIDs) */}
      <ConfirmDialog
        open={confirmLargeScanOpen}
        tone="info"
        title={`Scan ${rangeValidation.count} DIDs?`}
        description={`You selected 0x${startHex}–0x${endHex} (${rangeValidation.count} DIDs). Sweeping this many DIDs over OBD/Bluetooth will take roughly ${estimatedSeconds} seconds. You can stop the scan at any time.`}
        confirmLabel="Start Large Scan"
        onConfirm={() => {
          setConfirmLargeScanOpen(false);
          executeDidScan().catch(() => undefined);
        }}
        onCancel={() => setConfirmLargeScanOpen(false)}
      />

      {/* Confirm Restore Snapshot to ECU */}
      <ConfirmDialog
        open={Boolean(restorePreview)}
        tone="warning"
        title={`Restore ${restorePreview?.ecu.shortName ?? 'ECU'} from "${restorePreview?.snapshot.label ?? ''}"?`}
        description={
          restorePreview?.alreadyMatches
            ? `${restorePreview.ecu.shortName} already matches every writable DID in this snapshot — 0 writes are required.`
            : `Writes changed DIDs back to ${restorePreview?.ecu.shortName ?? 'ECU'} (${restorePreview?.ecu.txId ?? ''}→${restorePreview?.ecu.rxId ?? ''}) using UDS 0x2E with mandatory 0x22 read-back verification. Identity DIDs (F180–F19F) are automatically skipped.`
        }
        confirmLabel={
          restorePreview?.alreadyMatches ? 'Verify & Close' : 'Restore Changed DIDs'
        }
        prechecks={restorePrechecks}
        diffs={restorePreview?.diffs}
        checklist={[
          'Vehicle is parked in P (Park) with ignition in RUN (engine off or steady idle) and battery >= 12.0V.',
          'Do not unplug the OBD adapter or switch ignition OFF while UDS 0x2E writes are running.',
        ]}
        busy={restoring}
        onConfirm={handleConfirmRestore}
        onCancel={() => {
          if (!restoring) setRestorePreview(null);
        }}
      />

      {/* Confirm Delete Snapshot (Factory Baselines require typing DELETE!) */}
      <ConfirmDialog
        open={Boolean(pendingDeleteSnap)}
        tone={pendingDeleteSnap?.isFactoryBaseline ? 'danger' : 'warning'}
        title={
          pendingDeleteSnap?.isFactoryBaseline
            ? `Delete Protected Factory Baseline "${pendingDeleteSnap.label}"?`
            : `Delete Snapshot "${pendingDeleteSnap?.label ?? ''}"?`
        }
        description={
          pendingDeleteSnap?.isFactoryBaseline
            ? 'This snapshot is pinned as a FACTORY baseline used to return your Gladiator to stock. Export a Vault JSON copy first before permanently deleting it.'
            : 'This permanently removes this snapshot from your local browser vault.'
        }
        confirmLabel="Delete Snapshot"
        requireTypedPhrase={pendingDeleteSnap?.isFactoryBaseline ? 'DELETE' : undefined}
        onConfirm={handleConfirmDeleteSnapshot}
        onCancel={() => setPendingDeleteSnap(null)}
      />
    </div>
  );
};
