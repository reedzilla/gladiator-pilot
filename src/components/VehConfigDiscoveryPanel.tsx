import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Download,
  GitCompare,
  Radio,
  RefreshCw,
  Search,
  ShieldAlert,
  Square,
  Trash2,
  Upload,
  UploadCloud,
  Zap,
} from 'lucide-react';
import { useGladiator } from '../context/GladiatorContext';
import { evaluateWritePreflight } from '../lib/gladiator/codingCalibrators';
import {
  applyVehConfigFeatureChanges,
  autoLocateVehConfigBlocks,
  BitCoordinate,
  createEmptyVehConfigStore,
  exportVehConfigStoreJson,
  extractBitCandidatesFromHexPair,
  extractBitCandidatesFromSnapshots,
  getBlockSpec,
  loadVehConfigStore,
  LocatedVehConfigBlock,
  parseVehConfigStoreJson,
  PlannedBitEdit,
  planVehConfigBitChanges,
  readFeatureStateFromDid,
  saveDiscoverySnapshotToVault,
  saveVehConfigStore,
  VEH_CONFIG_BLOCKS,
  VehConfigBlockKey,
  VehConfigFeatureKey,
  VehConfigLocateProgress,
  VehConfigStoreState,
} from '../lib/gladiator/vehConfigLocator';
import { isSimulatedSnapshot, SIMULATOR_VIN } from '../lib/storage/vaultDb';
import { bytesToHex, hexToBytes } from '../lib/transport/isotp';
import { ConfirmDialog, ConfirmDiffRow, ConfirmPrecheck } from './ConfirmDialog';

interface VehConfigDiscoveryPanelProps {
  writeUnlocked: boolean;
  onFeedback: (feedback: { ok: boolean; text: string }) => void;
  onStartSleepTimer?: () => void;
  onMappedCountChange?: (mappedCount: number) => void;
}

const BYTE_OPTIONS = [0, 1, 2, 3, 4, 5, 6, 7] as const;
const BIT_OPTIONS = [7, 6, 5, 4, 3, 2, 1, 0] as const;

const VEHCONFIG_BY_VIN_STORAGE_KEY = 'gladiator_pilot_vehconfig_by_vin_v1';
const VEHCONFIG_LAST_REAL_VIN_KEY = 'gladiator_pilot_vehconfig_last_vin_v1';

const WRITE_CHECKLIST = [
  'Ignition RUN (not ACC) · Engine OFF · Transmission in Park',
  'Keep OBD dongle & 12+8 cable plugged in until 0x22 read-back finishes',
  'Allow full BCM bus sleep after writing so cluster & Uconnect latch changes',
];

function readByVinMap(): Record<string, VehConfigStoreState> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(VEHCONFIG_BY_VIN_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, VehConfigStoreState>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeByVinMap(map: Record<string, VehConfigStoreState>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(VEHCONFIG_BY_VIN_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function readLastRealVin(): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const saved = localStorage.getItem(VEHCONFIG_LAST_REAL_VIN_KEY);
    return saved && saved !== SIMULATOR_VIN ? saved : null;
  } catch {
    return null;
  }
}

function resolveVehConfigStorageKey(
  connected: boolean,
  vin: string | null,
  isSimulated: boolean
): string {
  if (isSimulated) return SIMULATOR_VIN;
  if (vin && vin !== SIMULATOR_VIN) return vin;
  if (connected) return 'UNKNOWN_VIN';
  return readLastRealVin() ?? '__OFFLINE__';
}

/**
 * Load the VIN-scoped VehConfig store without ever contaminating a real vehicle
 * with Demo Truck data or carrying another VIN's blocks across vehicles.
 */
export function loadVinScopedVehConfigStore(
  vin: string | null,
  isSimulated: boolean,
  connected = Boolean(vin || isSimulated)
): { storageKey: string; data: VehConfigStoreState } {
  const storageKey = resolveVehConfigStorageKey(connected, vin, isSimulated);
  const byVin = readByVinMap();

  if (byVin[storageKey]) {
    return { storageKey, data: byVin[storageKey] };
  }

  // Safely migrate legacy single-key store ONLY if its VIN/simulator provenance matches
  const legacy = loadVehConfigStore();
  const hasLegacyData =
    Object.keys(legacy.locatedBlocks).length > 0 || Object.keys(legacy.bitMappings).length > 0;

  if (hasLegacyData) {
    if (isSimulated && legacy.vin === SIMULATOR_VIN) {
      return { storageKey, data: legacy };
    }
    if (!isSimulated && vin && legacy.vin === vin) {
      return { storageKey, data: legacy };
    }
    if (!connected && !isSimulated && legacy.vin !== SIMULATOR_VIN) {
      return { storageKey, data: legacy };
    }
  }

  const initialVin =
    storageKey === '__OFFLINE__' ? null : storageKey === 'UNKNOWN_VIN' ? 'UNKNOWN_VIN' : storageKey;
  return { storageKey, data: createEmptyVehConfigStore(initialVin) };
}

function persistVinScopedVehConfigStore(
  storageKey: string,
  data: VehConfigStoreState,
  isSimulated: boolean
): void {
  const byVin = readByVinMap();
  byVin[storageKey] = data;
  writeByVinMap(byVin);

  // Never overwrite the legacy real-truck store with simulated Demo Truck data
  if (!isSimulated && storageKey !== SIMULATOR_VIN) {
    saveVehConfigStore(data);
    if (
      storageKey !== '__OFFLINE__' &&
      storageKey !== 'UNKNOWN_VIN' &&
      storageKey !== SIMULATOR_VIN
    ) {
      try {
        localStorage.setItem(VEHCONFIG_LAST_REAL_VIN_KEY, storageKey);
      } catch {
        // Ignore storage errors
      }
    }
  }
}

export function countMappedVehConfigBlocks(store: VehConfigStoreState): number {
  return VEH_CONFIG_BLOCKS.filter((spec) => Boolean(store.locatedBlocks[spec.key]?.didHex)).length;
}

function isDiffVerifiedCoord(coord: BitCoordinate | undefined): boolean {
  if (!coord?.sourceNote) return false;
  return /diff/i.test(coord.sourceNote);
}

interface BitSlotRowProps {
  label: string;
  hint: string;
  coord: BitCoordinate | undefined;
  liveState: boolean | null;
  onChange: (next: BitCoordinate | undefined) => void;
}

const BitSlotRow: React.FC<BitSlotRowProps> = ({ label, hint, coord, liveState, onChange }) => {
  const byteSelectId = useId();
  const bitSelectId = useId();

  // Keep draft Byte/Bit selections separate so picking a Byte NEVER silently auto-defaults Bit to 0.
  const [draftByte, setDraftByte] = useState<number | null>(coord?.byteIndex ?? null);
  const [draftBit, setDraftBit] = useState<number | null>(coord?.bitIndex ?? null);

  useEffect(() => {
    setDraftByte(coord?.byteIndex ?? null);
    setDraftBit(coord?.bitIndex ?? null);
  }, [coord?.byteIndex, coord?.bitIndex]);

  const handleByteChange = (raw: string) => {
    if (raw === '') {
      setDraftByte(null);
      setDraftBit(null);
      onChange(undefined);
      return;
    }
    const nextByte = Number(raw);
    setDraftByte(nextByte);
    if (draftBit !== null) {
      onChange({
        byteIndex: nextByte,
        bitIndex: draftBit,
        enabledValue: coord?.enabledValue ?? 1,
        sourceNote: 'Manual entry',
        updatedAt: Date.now(),
      });
    } else if (coord) {
      // Incomplete selection until user explicitly picks a Bit
      onChange(undefined);
    }
  };

  const handleBitChange = (raw: string) => {
    if (raw === '') {
      setDraftBit(null);
      onChange(undefined);
      return;
    }
    const nextBit = Number(raw);
    setDraftBit(nextBit);
    if (draftByte !== null) {
      onChange({
        byteIndex: draftByte,
        bitIndex: nextBit,
        enabledValue: coord?.enabledValue ?? 1,
        sourceNote: 'Manual entry',
        updatedAt: Date.now(),
      });
    }
  };

  const handleClear = () => {
    setDraftByte(null);
    setDraftBit(null);
    onChange(undefined);
  };

  const diffVerified = isDiffVerifiedCoord(coord);
  const needsBitSelection = draftByte !== null && draftBit === null;

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/65 p-3 space-y-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-xs font-bold text-slate-100">{label}</div>
          <div className="text-xs text-slate-400">{hint}</div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {coord && (
            <span
              title={coord.sourceNote || 'Manual entry'}
              className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${
                diffVerified
                  ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                  : 'border-amber-500/45 bg-amber-500/15 text-amber-200'
              }`}
            >
              {diffVerified ? 'Diff-Verified' : 'Manual Entry — Double-check byte/bit'}
            </span>
          )}
          <span
            className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-bold uppercase ${
              !coord
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                : liveState === true
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : liveState === false
                    ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                    : 'border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            {!coord
              ? 'Bit Unmapped'
              : liveState === true
                ? 'Live: YES (1)'
                : liveState === false
                  ? 'Live: NO (0)'
                  : `B${coord.byteIndex}·b${coord.bitIndex}`}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={byteSelectId} className="text-xs font-semibold text-slate-300">
            Byte
          </label>
          <select
            id={byteSelectId}
            value={draftByte !== null ? String(draftByte) : ''}
            onChange={(e) => handleByteChange(e.target.value)}
            className="min-h-[44px] rounded-lg border border-slate-700 bg-slate-900 px-2.5 font-mono text-xs text-slate-100"
          >
            <option value="">Unmapped</option>
            {BYTE_OPTIONS.map((b) => (
              <option key={b} value={String(b)}>
                Byte[{b}]
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={bitSelectId} className="text-xs font-semibold text-slate-300">
            Bit
          </label>
          <select
            id={bitSelectId}
            value={draftBit !== null ? String(draftBit) : ''}
            disabled={draftByte === null}
            onChange={(e) => handleBitChange(e.target.value)}
            className={`min-h-[44px] rounded-lg border bg-slate-900 px-2.5 font-mono text-xs text-slate-100 disabled:opacity-40 ${
              needsBitSelection ? 'border-amber-500/70' : 'border-slate-700'
            }`}
          >
            <option value="">Select Bit...</option>
            {BIT_OPTIONS.map((bit) => (
              <option key={bit} value={String(bit)}>
                Bit {bit} {bit === 7 ? '(MSB)' : bit === 0 ? '(LSB)' : ''}
              </option>
            ))}
          </select>
        </div>

        {(coord || draftByte !== null) && (
          <button
            type="button"
            onClick={handleClear}
            className="ml-auto min-h-[44px] rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs font-semibold text-slate-300 hover:border-slate-500 hover:text-slate-100"
          >
            Clear
          </button>
        )}
      </div>

      {needsBitSelection && (
        <div className="text-xs font-semibold text-amber-300">
          Byte[{draftByte}] selected — pick a Bit (7..0) explicitly to complete mapping.
        </div>
      )}
    </div>
  );
};

const BlockBytesRibbon: React.FC<{
  block: LocatedVehConfigBlock | undefined;
  highlightBytes?: number[];
}> = ({ block, highlightBytes = [] }) => {
  const hexSource = block?.didValueHex || block?.broadcastHex || '';
  const allBytes = hexToBytes(hexSource);
  const start = block?.didValueHex ? block.offsetInDid : 0;
  const slice = allBytes.slice(start, start + 8);

  if (slice.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-slate-700 bg-slate-950/40 px-3 py-2.5 text-xs text-slate-400">
        Block not located yet — run <strong className="text-slate-200">Auto-Locate</strong> above
        with the 12+8 cable connected.
      </div>
    );
  }

  return (
    <div className="grid grid-cols-4 gap-1.5 rounded-xl border border-slate-800 bg-slate-950/75 p-2 font-mono sm:grid-cols-8">
      {slice.map((byteVal, idx) => {
        const highlighted = highlightBytes.includes(idx);
        return (
          <div
            key={idx}
            className={`flex flex-col items-center rounded-md border px-1 py-1.5 ${
              highlighted
                ? 'border-orange-500/60 bg-orange-500/20 text-orange-100'
                : 'border-slate-800/90 bg-slate-900/70 text-slate-200'
            }`}
          >
            <span className="text-xs text-slate-300">B{idx}</span>
            <span className="text-xs font-bold">
              {byteVal.toString(16).toUpperCase().padStart(2, '0')}
            </span>
          </div>
        );
      })}
    </div>
  );
};

interface PendingConfirmAction {
  kind: 'reset' | 'tpms' | 'orp';
  title: string;
  description: string;
  tone: 'warning' | 'danger' | 'info';
  confirmLabel: string;
  diffs?: ConfirmDiffRow[];
  requirePreflight: boolean;
  extraPrechecks?: ConfirmPrecheck[];
  onConfirm: () => Promise<void>;
}

export const VehConfigDiscoveryPanel: React.FC<VehConfigDiscoveryPanelProps> = ({
  writeUnlocked,
  onFeedback,
  onStartSleepTimer,
  onMappedCountChange,
}) => {
  const {
    session,
    simTransport,
    activeBcm,
    sgwState,
    vin,
    batteryVolts,
    speedMph,
    snapshots,
    refreshVault,
    snifferRunning,
  } = useGladiator();

  const isSim = Boolean(simTransport);
  const effectiveVin = vin || (isSim ? SIMULATOR_VIN : 'UNKNOWN_VIN');
  const activeStorageKey = resolveVehConfigStorageKey(Boolean(session), vin, isSim);

  const [storeEntry, setStoreEntry] = useState<{
    storageKey: string;
    data: VehConfigStoreState;
  }>(() => loadVinScopedVehConfigStore(vin, isSim, Boolean(session)));

  const store = storeEntry.data;

  // Switch cleanly between per-VIN stores whenever the active vehicle changes (never copying stale/Demo blocks)
  useEffect(() => {
    if (storeEntry.storageKey !== activeStorageKey) {
      setStoreEntry(loadVinScopedVehConfigStore(vin, isSim, Boolean(session)));
    }
  }, [activeStorageKey, isSim, session, storeEntry.storageKey, vin]);

  // Persist strictly under the store's own storageKey (never cross-contaminating VINs)
  useEffect(() => {
    if (storeEntry.storageKey === activeStorageKey) {
      persistVinScopedVehConfigStore(
        storeEntry.storageKey,
        storeEntry.data,
        storeEntry.storageKey === SIMULATOR_VIN || isSim
      );
    }
  }, [activeStorageKey, isSim, storeEntry]);

  const setStore = (updater: (prev: VehConfigStoreState) => VehConfigStoreState) => {
    setStoreEntry((prev) => ({
      storageKey: prev.storageKey,
      data: updater(prev.data),
    }));
  };

  // Keep parent sub-tab badge in sync with mapped VehConfig 1–8 count
  const mappedBlockCount = useMemo(() => countMappedVehConfigBlocks(store), [store]);
  useEffect(() => {
    onMappedCountChange?.(mappedBlockCount);
  }, [mappedBlockCount, onMappedCountChange]);

  const [scope, setScope] = useState<'primary' | 'all'>('primary');
  const [locating, setLocating] = useState(false);
  const [progress, setProgress] = useState<VehConfigLocateProgress | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [includeVehConfig2, setIncludeVehConfig2] = useState(false);

  // Manual DID bind accordion inside locator
  const [showManualBind, setShowManualBind] = useState(false);
  const [manualBlockKey, setManualBlockKey] = useState<VehConfigBlockKey>('vehConfig3');
  const [manualDidInput, setManualDidInput] = useState('');

  // Bit Finder Helper accordion (Paste Before/After Hex or Diff Vault Snapshots)
  const [showBitFinder, setShowBitFinder] = useState(false);
  const [finderMode, setFinderMode] = useState<'hex' | 'snapshot'>('hex');
  const [beforeHexInput, setBeforeHexInput] = useState('');
  const [afterHexInput, setAfterHexInput] = useState('');
  const [snapBeforeId, setSnapBeforeId] = useState<string>('');
  const [snapAfterId, setSnapAfterId] = useState<string>('');

  // Unified confirmation modal for Reset and all 0x2E writes
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmAction | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const manualBlockSelectId = useId();
  const manualDidInputId = useId();
  const beforeHexInputId = useId();
  const afterHexInputId = useId();
  const snapBeforeSelectId = useId();
  const snapAfterSelectId = useId();
  const includeVc2CheckboxId = useId();

  const abortRef = useRef<AbortController | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  // Isolate Quick Match Vault snapshots by simulator vs real hardware (and VIN when connected)
  const bcmSnapshots = useMemo(
    () =>
      snapshots.filter(
        (s) =>
          isSimulatedSnapshot(s) === isSim &&
          (!session || !vin || s.vin === effectiveVin) &&
          (s.ecuId === activeBcm.id ||
            s.txId === activeBcm.txId ||
            s.ecuId === 'BCM_C' ||
            s.ecuId === 'BCM_29')
      ),
    [snapshots, isSim, session, vin, effectiveVin, activeBcm]
  );

  // Also isolate Vault Diff dropdown to matching simulator vs real snapshots when connected
  const diffEligibleSnapshots = useMemo(
    () => (session ? snapshots.filter((s) => isSimulatedSnapshot(s) === isSim) : snapshots),
    [snapshots, session, isSim]
  );

  const vc3 = store.locatedBlocks.vehConfig3;
  const vc5 = store.locatedBlocks.vehConfig5;
  const vc2 = store.locatedBlocks.vehConfig2;

  const baseTpmCoord = store.bitMappings.baseTpmPresent;
  const premTpmCoord = store.bitMappings.premiumTpmPresent;
  const orpCoord = store.bitMappings.offRoadPagesPresent;
  const orCapCoord = store.bitMappings.offRoadCapable;

  const baseTpmLive = readFeatureStateFromDid(
    vc3?.didValueHex || vc3?.broadcastHex,
    vc3?.didValueHex ? vc3.offsetInDid : 0,
    baseTpmCoord
  );
  const premTpmLive = readFeatureStateFromDid(
    vc3?.didValueHex || vc3?.broadcastHex,
    vc3?.didValueHex ? vc3.offsetInDid : 0,
    premTpmCoord
  );
  const orpLive = readFeatureStateFromDid(
    vc5?.didValueHex || vc5?.broadcastHex,
    vc5?.didValueHex ? vc5.offsetInDid : 0,
    orpCoord
  );
  const orCapLive = readFeatureStateFromDid(
    vc2?.didValueHex || vc2?.broadcastHex,
    vc2?.didValueHex ? vc2.offsetInDid : 0,
    orCapCoord
  );

  // Live dry-run write previews for BOTH Enable and Disable directions (plus VehConfig 2 when checked)
  const tpmsDisablePlan = useMemo(() => {
    if (!vc3?.didHex || !vc3.didValueHex || !baseTpmCoord || !premTpmCoord) return null;
    const edits: PlannedBitEdit[] = [
      { featureKey: 'baseTpmPresent', coord: baseTpmCoord, desiredPresent: false },
      { featureKey: 'premiumTpmPresent', coord: premTpmCoord, desiredPresent: false },
    ];
    return planVehConfigBitChanges(vc3.didHex, vc3.didValueHex, vc3.offsetInDid, edits);
  }, [vc3, baseTpmCoord, premTpmCoord]);

  const tpmsEnablePlan = useMemo(() => {
    if (!vc3?.didHex || !vc3.didValueHex || !baseTpmCoord || !premTpmCoord) return null;
    const edits: PlannedBitEdit[] = [
      { featureKey: 'baseTpmPresent', coord: baseTpmCoord, desiredPresent: true },
      { featureKey: 'premiumTpmPresent', coord: premTpmCoord, desiredPresent: true },
    ];
    return planVehConfigBitChanges(vc3.didHex, vc3.didValueHex, vc3.offsetInDid, edits);
  }, [vc3, baseTpmCoord, premTpmCoord]);

  const orpEnablePlan = useMemo(() => {
    if (!vc5?.didHex || !vc5.didValueHex || !orpCoord) return null;
    return planVehConfigBitChanges(vc5.didHex, vc5.didValueHex, vc5.offsetInDid, [
      { featureKey: 'offRoadPagesPresent', coord: orpCoord, desiredPresent: true },
    ]);
  }, [vc5, orpCoord]);

  const orpDisablePlan = useMemo(() => {
    if (!vc5?.didHex || !vc5.didValueHex || !orpCoord) return null;
    return planVehConfigBitChanges(vc5.didHex, vc5.didValueHex, vc5.offsetInDid, [
      { featureKey: 'offRoadPagesPresent', coord: orpCoord, desiredPresent: false },
    ]);
  }, [vc5, orpCoord]);

  const vc2EnablePlan = useMemo(() => {
    if (!includeVehConfig2 || !vc2?.didHex || !vc2.didValueHex || !orCapCoord) return null;
    return planVehConfigBitChanges(vc2.didHex, vc2.didValueHex, vc2.offsetInDid, [
      { featureKey: 'offRoadCapable', coord: orCapCoord, desiredPresent: true },
    ]);
  }, [includeVehConfig2, vc2, orCapCoord]);

  const vc2DisablePlan = useMemo(() => {
    if (!includeVehConfig2 || !vc2?.didHex || !vc2.didValueHex || !orCapCoord) return null;
    return planVehConfigBitChanges(vc2.didHex, vc2.didValueHex, vc2.offsetInDid, [
      { featureKey: 'offRoadCapable', coord: orCapCoord, desiredPresent: false },
    ]);
  }, [includeVehConfig2, vc2, orCapCoord]);

  const hexPairDiff = useMemo(() => {
    if (!beforeHexInput.trim() || !afterHexInput.trim()) return null;
    return extractBitCandidatesFromHexPair(beforeHexInput, afterHexInput);
  }, [beforeHexInput, afterHexInput]);

  const snapshotDiffCandidates = useMemo(() => {
    const b = snapshots.find((s) => String(s.id) === snapBeforeId);
    const a = snapshots.find((s) => String(s.id) === snapAfterId);
    if (!b || !a || b.id === a.id) return [];
    return extractBitCandidatesFromSnapshots(b, a);
  }, [snapshots, snapBeforeId, snapAfterId]);

  const liveWritePrechecks = useMemo((): ConfirmPrecheck[] | undefined => {
    if (!pendingConfirm?.requirePreflight) return undefined;
    const preflight = evaluateWritePreflight({
      connected: Boolean(session),
      sgwState,
      batteryVolts,
      speedMph,
      hasAsBuiltBackupForDid: true,
    });
    const list: ConfirmPrecheck[] = preflight.checks
      .filter((c) => c.id !== 'backup')
      .map((c) => ({ label: c.label, passed: c.passed }));
    if (snifferRunning) {
      list.push({ label: 'Passive CAN Sniffer Stopped', passed: false });
    }
    list.push({
      label: 'Auto-Backup Armed (Saves Stock Bytes Before Write)',
      passed: true,
    });
    if (pendingConfirm.extraPrechecks) {
      list.push(...pendingConfirm.extraPrechecks);
    }
    return list;
  }, [pendingConfirm, session, sgwState, batteryVolts, speedMph, snifferRunning]);

  const setBitMapping = (key: VehConfigFeatureKey, next: BitCoordinate | undefined) => {
    setStore((prev) => {
      const updated = { ...prev.bitMappings };
      if (!next) {
        delete updated[key];
      } else {
        updated[key] = next;
      }
      return { ...prev, bitMappings: updated };
    });
  };

  const assignBitFromFinder = (
    featureKey: VehConfigFeatureKey,
    byteIndex: number,
    bitIndex: number,
    sourceNote: string,
    optionalDidHex?: string,
    optionalDidValueHex?: string
  ) => {
    const targetBlockKey: VehConfigBlockKey =
      featureKey === 'offRoadPagesPresent'
        ? 'vehConfig5'
        : featureKey === 'offRoadCapable'
          ? 'vehConfig2'
          : 'vehConfig3';

    setStore((prev) => {
      const nextBlocks = { ...prev.locatedBlocks };
      if (optionalDidHex && !nextBlocks[targetBlockKey]?.didHex) {
        const spec = getBlockSpec(targetBlockKey);
        nextBlocks[targetBlockKey] = {
          blockKey: targetBlockKey,
          canId: spec.canId,
          bus: 'CAN_C',
          broadcastHex: optionalDidValueHex || '',
          didHex: optionalDidHex.toUpperCase(),
          offsetInDid: 0,
          matchType: 'manual',
          didValueHex: optionalDidValueHex || null,
          discoveredAt: Date.now(),
        };
      }
      return {
        ...prev,
        locatedBlocks: nextBlocks,
        bitMappings: {
          ...prev.bitMappings,
          [featureKey]: {
            byteIndex,
            bitIndex,
            enabledValue: 1,
            sourceNote,
            updatedAt: Date.now(),
          },
        },
      };
    });

    onFeedback({
      ok: true,
      text: `Assigned Byte[${byteIndex}] · Bit ${bitIndex} to ${featureKey} (${sourceNote}).`,
    });
  };

  const runAutoLocate = async (reuseSnap: boolean) => {
    if (!session || snifferRunning) return;
    setLocating(true);
    setWarnings([]);
    const ac = new AbortController();
    abortRef.current = ac;

    try {
      const snapToUse = reuseSnap ? bcmSnapshots[0] ?? null : null;
      const report = await autoLocateVehConfigBlocks(session, activeBcm, {
        scope,
        reuseSnapshot: snapToUse,
        signal: ac.signal,
        onProgress: setProgress,
      });

      setWarnings(report.warnings);

      if (Object.keys(report.locatedBlocks).length > 0) {
        setStore((prev) => ({
          ...prev,
          vin: effectiveVin,
          locatedBlocks: {
            ...prev.locatedBlocks,
            ...report.locatedBlocks,
          },
        }));
      }

      if (!reuseSnap && Object.keys(report.discoveredDids).length > 0) {
        await saveDiscoverySnapshotToVault({
          ecu: activeBcm,
          vin: effectiveVin,
          dids: report.discoveredDids,
          isSimulated: isSim,
        });
        await refreshVault();
      }

      onFeedback({
        ok: report.matchedCount > 0,
        text:
          report.matchedCount > 0
            ? `Located ${report.matchedCount}/${report.broadcastsHeard} VehConfig block(s) across ${report.scannedDidCount} BCM DIDs! Ready to configure bit slots.`
            : report.warnings[0] ||
              `Heard ${report.broadcastsHeard} broadcast(s) but matched 0 DIDs.`,
      });
    } catch (err) {
      onFeedback({ ok: false, text: `Auto-locate error: ${(err as Error).message}` });
    } finally {
      abortRef.current = null;
      setLocating(false);
      setProgress(null);
    }
  };

  const handleRefreshBlock = async (blockKey: VehConfigBlockKey) => {
    if (!session) return;
    const block = store.locatedBlocks[blockKey];
    if (!block?.didHex) return;
    setBusyAction(`refresh-${blockKey}`);
    try {
      const readFn = () => session.requestUds(activeBcm, `22${block.didHex}`, 1600);
      const r =
        activeBcm.bits === 29 || activeBcm.bus === 'CAN_IHS'
          ? await session.withBusSafetyRestore(activeBcm.bus, activeBcm.bits, readFn)
          : await readFn();
      if (r.ok && r.bytes.length >= 4 && r.bytes[0] === 0x62) {
        const liveHex = bytesToHex(r.bytes.slice(3));
        setStore((prev) => ({
          ...prev,
          locatedBlocks: {
            ...prev.locatedBlocks,
            [blockKey]: { ...block, didValueHex: liveHex },
          },
        }));
        onFeedback({
          ok: true,
          text: `Refreshed ${getBlockSpec(blockKey).label} (DID 0x${block.didHex}): ${liveHex}`,
        });
      } else {
        onFeedback({
          ok: false,
          text: `Could not read DID 0x${block.didHex}: ${r.errorReason || 'No response'}`,
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleManualBindDid = async () => {
    const cleanDid = manualDidInput.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
    if (cleanDid.length !== 4) {
      onFeedback({ ok: false, text: 'Enter a 4-character hex DID (e.g. 013C).' });
      return;
    }
    const spec = getBlockSpec(manualBlockKey);
    let liveHex: string | null = store.locatedBlocks[manualBlockKey]?.didValueHex ?? null;

    if (session) {
      setBusyAction('manual-bind');
      try {
        const readFn = () => session.requestUds(activeBcm, `22${cleanDid}`, 1600);
        const r =
          activeBcm.bits === 29 || activeBcm.bus === 'CAN_IHS'
            ? await session.withBusSafetyRestore(activeBcm.bus, activeBcm.bits, readFn)
            : await readFn();
        if (r.ok && r.bytes.length >= 4 && r.bytes[0] === 0x62) {
          liveHex = bytesToHex(r.bytes.slice(3));
        }
      } finally {
        setBusyAction(null);
      }
    }

    setStore((prev) => ({
      ...prev,
      locatedBlocks: {
        ...prev.locatedBlocks,
        [manualBlockKey]: {
          blockKey: manualBlockKey,
          canId: spec.canId,
          bus: prev.locatedBlocks[manualBlockKey]?.bus ?? 'CAN_C',
          broadcastHex: prev.locatedBlocks[manualBlockKey]?.broadcastHex || liveHex || '',
          didHex: cleanDid,
          offsetInDid: 0,
          matchType: 'manual',
          didValueHex: liveHex,
          discoveredAt: Date.now(),
        },
      },
    }));
    setManualDidInput('');
    onFeedback({
      ok: true,
      text: `Bound ${spec.label} (0x${spec.canId}) to BCM DID 0x${cleanDid}${liveHex ? ` · Live: ${liveHex}` : ''}.`,
    });
  };

  const executeTpmsPresenceWrite = async (enableTpms: boolean) => {
    if (!session || !vc3?.didHex || !baseTpmCoord || !premTpmCoord) return;
    setBusyAction(enableTpms ? 'tpms-on' : 'tpms-off');
    try {
      const res = await applyVehConfigFeatureChanges({
        session,
        ecu: activeBcm,
        block: vc3,
        edits: [
          { featureKey: 'baseTpmPresent', coord: baseTpmCoord, desiredPresent: enableTpms },
          { featureKey: 'premiumTpmPresent', coord: premTpmCoord, desiredPresent: enableTpms },
        ],
        vin: effectiveVin,
        existingSnapshots: snapshots,
      });

      if (res.ok && res.newHex) {
        setStore((prev) => ({
          ...prev,
          locatedBlocks: {
            ...prev.locatedBlocks,
            vehConfig3: { ...vc3, didValueHex: res.newHex },
          },
        }));
        await refreshVault();
        onStartSleepTimer?.();
      }

      onFeedback({
        ok: res.ok,
        text: res.ok
          ? `${enableTpms ? 'TPMS re-enabled' : 'TPMS disabled (Base & Premium TPM → No)'} on DID 0x${vc3.didHex}. ${res.detail} Let the truck enter full bus sleep (may take a few hours) so the cluster light & startup popup clear.`
          : res.detail,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const requestTpmsPresenceWrite = (enableTpms: boolean) => {
    if (!vc3?.didHex || !baseTpmCoord || !premTpmCoord) return;
    const plan = enableTpms ? tpmsEnablePlan : tpmsDisablePlan;
    const targetWord = enableTpms ? 'Yes (1)' : 'No (0)';
    const diffs: ConfirmDiffRow[] = [
      {
        label: `Base TPM Present (B${baseTpmCoord.byteIndex}·b${baseTpmCoord.bitIndex})`,
        before: baseTpmLive === null ? 'Current ECU bit' : baseTpmLive ? 'Yes (1)' : 'No (0)',
        after: targetWord,
      },
      {
        label: `Premium TPM Present (B${premTpmCoord.byteIndex}·b${premTpmCoord.bitIndex})`,
        before: premTpmLive === null ? 'Current ECU bit' : premTpmLive ? 'Yes (1)' : 'No (0)',
        after: targetWord,
      },
    ];
    if (plan?.ok) {
      diffs.push({
        label: `VehConfig 3 (DID 0x${vc3.didHex})`,
        before: plan.currentDidHex,
        after: `${plan.nextDidHex}${!plan.changed ? ' (no change)' : ''}`,
      });
    }

    const extraPrechecks: ConfirmPrecheck[] = [];
    if (plan && !plan.ok) {
      extraPrechecks.push({ label: plan.error || 'Bit plan valid', passed: false });
    }

    setPendingConfirm({
      kind: 'tpms',
      title: enableTpms
        ? `Re-Enable TPMS System (DID 0x${vc3.didHex})`
        : `Disable TPMS System (DID 0x${vc3.didHex})`,
      description: enableTpms
        ? 'Writes Base TPM and Premium TPM System Present bits to Yes (1) on the BCM via UDS 0x2E with automatic stock backup and 0x22 read-back.'
        : 'Writes Base TPM and Premium TPM System Present bits to No (0) on the BCM via UDS 0x2E. Original stock bytes are backed up automatically first.',
      tone: 'warning',
      confirmLabel: enableTpms ? 'Write: Re-Enable TPMS' : 'Write: Disable TPMS',
      diffs,
      requirePreflight: true,
      extraPrechecks,
      onConfirm: () => executeTpmsPresenceWrite(enableTpms),
    });
  };

  const executeOffRoadPagesWrite = async (enableOrp: boolean) => {
    if (!session || !vc5?.didHex || !orpCoord) return;
    setBusyAction(enableOrp ? 'orp-on' : 'orp-off');
    try {
      const res5 = await applyVehConfigFeatureChanges({
        session,
        ecu: activeBcm,
        block: vc5,
        edits: [{ featureKey: 'offRoadPagesPresent', coord: orpCoord, desiredPresent: enableOrp }],
        vin: effectiveVin,
        existingSnapshots: snapshots,
      });

      if (res5.ok && res5.newHex) {
        setStore((prev) => ({
          ...prev,
          locatedBlocks: {
            ...prev.locatedBlocks,
            vehConfig5: { ...vc5, didValueHex: res5.newHex },
          },
        }));
      }

      let vc2Note = '';
      if (res5.ok && includeVehConfig2 && vc2?.didHex && orCapCoord) {
        const res2 = await applyVehConfigFeatureChanges({
          session,
          ecu: activeBcm,
          block: vc2,
          edits: [{ featureKey: 'offRoadCapable', coord: orCapCoord, desiredPresent: enableOrp }],
          vin: effectiveVin,
          existingSnapshots: snapshots,
        });
        if (res2.ok && res2.newHex) {
          setStore((prev) => ({
            ...prev,
            locatedBlocks: {
              ...prev.locatedBlocks,
              vehConfig2: { ...vc2, didValueHex: res2.newHex },
            },
          }));
          vc2Note = ` + VehConfig 2 (0x${vc2.didHex}) updated`;
        } else {
          vc2Note = ` · Note: VehConfig 2 write failed (${res2.detail})`;
        }
      }

      await refreshVault();
      if (res5.ok) onStartSleepTimer?.();

      onFeedback({
        ok: res5.ok,
        text: res5.ok
          ? `${enableOrp ? 'Off-Road Pages enabled' : 'Off-Road Pages disabled'} on DID 0x${vc5.didHex}${vc2Note}. ${res5.detail} Allow 2 full Uconnect 8.4" sleep/reboot cycles for the app icon to appear.`
          : res5.detail,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const requestOffRoadPagesWrite = (enableOrp: boolean) => {
    if (!vc5?.didHex || !orpCoord) return;
    const plan5 = enableOrp ? orpEnablePlan : orpDisablePlan;
    const plan2 = enableOrp ? vc2EnablePlan : vc2DisablePlan;
    const targetWord = enableOrp ? 'Yes (1)' : 'No (0)';

    const diffs: ConfirmDiffRow[] = [
      {
        label: `Off-Road Pages Present (B${orpCoord.byteIndex}·b${orpCoord.bitIndex})`,
        before: orpLive === null ? 'Current ECU bit' : orpLive ? 'Yes (1)' : 'No (0)',
        after: targetWord,
      },
    ];
    if (plan5?.ok) {
      diffs.push({
        label: `VehConfig 5 (DID 0x${vc5.didHex})`,
        before: plan5.currentDidHex,
        after: `${plan5.nextDidHex}${!plan5.changed ? ' (no change)' : ''}`,
      });
    }

    const extraPrechecks: ConfirmPrecheck[] = [];
    if (plan5 && !plan5.ok) {
      extraPrechecks.push({ label: plan5.error || 'VehConfig 5 bit plan valid', passed: false });
    }

    if (includeVehConfig2) {
      if (vc2?.didHex && orCapCoord) {
        diffs.push({
          label: `Off-Road Capable (VC2 B${orCapCoord.byteIndex}·b${orCapCoord.bitIndex})`,
          before: orCapLive === null ? 'Current ECU bit' : orCapLive ? 'Yes (1)' : 'No (0)',
          after: targetWord,
        });
        if (plan2?.ok) {
          diffs.push({
            label: `VehConfig 2 (DID 0x${vc2.didHex})`,
            before: plan2.currentDidHex,
            after: `${plan2.nextDidHex}${!plan2.changed ? ' (no change)' : ''}`,
          });
        } else if (plan2 && !plan2.ok) {
          extraPrechecks.push({ label: plan2.error || 'VehConfig 2 bit plan valid', passed: false });
        }
      } else {
        diffs.push({
          label: 'VehConfig 2 (Off-Road Capable)',
          before: 'Unmapped / not located',
          after: 'Skipped (locate 0x3E9 & map bit to include)',
        });
      }
    }

    setPendingConfirm({
      kind: 'orp',
      title: enableOrp
        ? `Enable Uconnect Off-Road Pages (DID 0x${vc5.didHex})`
        : `Disable Uconnect Off-Road Pages (DID 0x${vc5.didHex})`,
      description: enableOrp
        ? 'Writes Off-Road Pages Present to Yes (1) on the BCM via UDS 0x2E (plus VehConfig 2 if mapped & checked). Original bytes are backed up automatically.'
        : 'Writes Off-Road Pages Present to No (0) on the BCM via UDS 0x2E (plus VehConfig 2 if mapped & checked).',
      tone: 'warning',
      confirmLabel: enableOrp ? 'Write: Enable Off-Road Pages' : 'Write: Disable Off-Road Pages',
      diffs,
      requirePreflight: true,
      extraPrechecks,
      onConfirm: () => executeOffRoadPagesWrite(enableOrp),
    });
  };

  const requestResetMap = () => {
    const blockCount = Object.keys(store.locatedBlocks).length;
    const bitCount = Object.keys(store.bitMappings).length;
    setPendingConfirm({
      kind: 'reset',
      title: 'Reset Saved VehConfig Map?',
      description:
        'Clears all located VehConfig DID bindings and bit coordinates for this vehicle from browser storage. Your truck ECU and Vault backup snapshots are NOT modified.',
      tone: 'danger',
      confirmLabel: 'Reset Map',
      diffs: [
        {
          label: 'Located VehConfig Blocks',
          before: `${blockCount} block(s)`,
          after: '0 (cleared)',
        },
        {
          label: 'Mapped Feature Bits',
          before: `${bitCount} bit(s)`,
          after: '0 (cleared)',
        },
      ],
      requirePreflight: false,
      onConfirm: async () => {
        const nextVin =
          activeStorageKey === '__OFFLINE__' ? null : activeStorageKey;
        setStore(() => createEmptyVehConfigStore(nextVin));
        onFeedback({ ok: true, text: 'Cleared saved VehConfig DID & bit mappings for this vehicle.' });
      },
    });
  };

  const handleConfirmExecute = async () => {
    if (!pendingConfirm) return;
    setConfirmBusy(true);
    try {
      await pendingConfirm.onConfirm();
      setPendingConfirm(null);
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleExportJson = () => {
    const json = exportVehConfigStoreJson(store);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gladiator-vehconfig-map-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseVehConfigStoreJson(text);
      const targetVin = activeStorageKey === '__OFFLINE__' ? parsed.vin : activeStorageKey;
      const fromOtherVin = parsed.vin && targetVin && parsed.vin !== targetVin;
      setStore(() => ({ ...parsed, vin: targetVin }));
      onFeedback({
        ok: true,
        text: fromOtherVin
          ? `Imported VehConfig map into current vehicle (file originally exported from VIN ${parsed.vin}). Verify live bytes before writing.`
          : 'Imported VehConfig DID & bit mapping JSON.',
      });
    } catch (err) {
      onFeedback({ ok: false, text: (err as Error).message });
    } finally {
      e.target.value = '';
    }
  };

  const locatedEntries = VEH_CONFIG_BLOCKS.map((spec) => ({
    spec,
    located: store.locatedBlocks[spec.key],
  })).filter((item) => item.spec.priority === 'primary' || Boolean(item.located));

  const tpmsDisableReady =
    writeUnlocked &&
    !locating &&
    busyAction === null &&
    Boolean(vc3?.didHex) &&
    Boolean(baseTpmCoord) &&
    Boolean(premTpmCoord) &&
    (tpmsDisablePlan ? tpmsDisablePlan.ok : true);

  const tpmsEnableReady =
    writeUnlocked &&
    !locating &&
    busyAction === null &&
    Boolean(vc3?.didHex) &&
    Boolean(baseTpmCoord) &&
    Boolean(premTpmCoord) &&
    (tpmsEnablePlan ? tpmsEnablePlan.ok : true);

  const orpEnableReady =
    writeUnlocked &&
    !locating &&
    busyAction === null &&
    Boolean(vc5?.didHex) &&
    Boolean(orpCoord) &&
    (orpEnablePlan ? orpEnablePlan.ok : true) &&
    (vc2EnablePlan ? vc2EnablePlan.ok : true);

  const orpDisableReady =
    writeUnlocked &&
    !locating &&
    busyAction === null &&
    Boolean(vc5?.didHex) &&
    Boolean(orpCoord) &&
    (orpDisablePlan ? orpDisablePlan.ok : true) &&
    (vc2DisablePlan ? vc2DisablePlan.ok : true);

  const vinScopeLabel =
    activeStorageKey === SIMULATOR_VIN
      ? 'Demo Truck (Isolated)'
      : activeStorageKey === '__OFFLINE__'
        ? 'Offline Preview'
        : activeStorageKey === 'UNKNOWN_VIN'
          ? 'VIN Unread'
          : `VIN …${activeStorageKey.slice(-6)}`;

  return (
    <div className="space-y-4">
      {/* HERO: VehConfig Broadcast-to-DID Auto-Locator */}
      <div className="uconnect-card rounded-2xl border border-orange-500/35 bg-gradient-to-br from-slate-900/95 via-slate-900/90 to-orange-950/20 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Radio className="h-4 w-4 text-orange-400" />
              <h3 className="text-sm font-extrabold text-slate-100">
                VehConfig Auto-Locator — TPMS Off &amp; Uconnect Off-Road Pages
              </h3>
              <span className="rounded-md border border-orange-500/40 bg-orange-500/15 px-2 py-0.5 font-mono text-[11px] font-bold text-orange-200">
                3EA · 44A · 3E9
              </span>
              <span className="rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-300">
                {vinScopeLabel} · {mappedBlockCount}/8 Mapped
              </span>
            </div>
            <p className="text-xs text-slate-300">
              Listens for your truck&apos;s own periodic CAN broadcasts (
              <span className="font-mono text-slate-100">0x3EA</span> VehConfig 3,{' '}
              <span className="font-mono text-slate-100">0x44A</span> VehConfig 5) and matches them
              against <span className="font-mono text-slate-100">{activeBcm.shortName}</span>{' '}
              <span className="font-mono text-slate-100">0x22</span> DIDs automatically — scoped per
              VIN so Demo Truck &amp; customer vehicles stay strictly isolated.
            </p>
          </div>

          {/* Scope Selector & Locator Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="VehConfig scan scope"
              className="flex rounded-xl border border-slate-800 bg-slate-950 p-0.5 text-xs font-bold"
            >
              <button
                type="button"
                onClick={() => setScope('primary')}
                className={`min-h-[44px] rounded-lg px-3 transition ${
                  scope === 'primary'
                    ? 'bg-orange-500/25 text-orange-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                TPMS + ORP (3)
              </button>
              <button
                type="button"
                onClick={() => setScope('all')}
                className={`min-h-[44px] rounded-lg px-3 transition ${
                  scope === 'all'
                    ? 'bg-orange-500/25 text-orange-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                All VC 1–8
              </button>
            </div>

            {!locating ? (
              <>
                <button
                  type="button"
                  onClick={() => runAutoLocate(false)}
                  disabled={!session || snifferRunning || busyAction !== null}
                  className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-orange-500/60 bg-orange-500/25 px-3.5 text-xs font-bold text-orange-100 transition hover:bg-orange-500/35 disabled:opacity-40"
                >
                  <Search className="h-4 w-4" />
                  Auto-Locate on Truck
                </button>
                {bcmSnapshots.length > 0 && (
                  <button
                    type="button"
                    onClick={() => runAutoLocate(true)}
                    disabled={!session || snifferRunning || busyAction !== null}
                    title="Capture live broadcasts and match immediately against your latest saved BCM Vault snapshot"
                    className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-sky-500/45 bg-sky-500/15 px-3.5 text-xs font-bold text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-40"
                  >
                    <Zap className="h-4 w-4" />
                    Quick Match Vault
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-red-500/50 bg-red-500/20 px-3.5 text-xs font-bold text-red-200"
              >
                <Square className="h-4 w-4" />
                Cancel Scan
              </button>
            )}
          </div>
        </div>

        {/* Live Progress Bar */}
        {locating && progress && (
          <div className="rounded-xl border border-orange-500/35 bg-slate-950/80 p-3 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-orange-200">{progress.detail}</span>
              <span className="font-mono text-xs text-slate-300">
                {progress.completed}/{progress.total}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-orange-500 transition-all duration-200"
                style={{
                  width: `${
                    progress.total > 0
                      ? Math.min(100, Math.round((progress.completed / progress.total) * 100))
                      : 100
                  }%`,
                }}
              />
            </div>
          </div>
        )}

        {/* Warnings */}
        {warnings.length > 0 && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-200 space-y-1">
            {warnings.map((w, i) => (
              <div key={i} className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}

        {/* Compact Discovered Blocks Matrix */}
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
          {locatedEntries.map(({ spec, located }) => (
            <div
              key={spec.key}
              className={`rounded-xl border p-3 space-y-1.5 ${
                located?.didHex
                  ? 'border-emerald-500/35 bg-emerald-950/15'
                  : located
                    ? 'border-amber-500/35 bg-amber-950/15'
                    : 'border-slate-800 bg-slate-950/55'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-bold text-slate-100">{spec.label}</span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
                    0x{spec.canId}
                  </span>
                </div>
                {located?.didHex ? (
                  <div className="flex items-center gap-1.5">
                    <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[11px] font-bold text-emerald-300">
                      DID 0x{located.didHex}
                      {located.offsetInDid > 0 ? ` +${located.offsetInDid}` : ''}
                    </span>
                    {session && (
                      <button
                        type="button"
                        onClick={() => handleRefreshBlock(spec.key)}
                        disabled={busyAction !== null}
                        aria-label={`Refresh ${spec.label} live bytes from BCM`}
                        title="Re-read live bytes from BCM (0x22)"
                        className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500 hover:text-slate-100 disabled:opacity-40"
                      >
                        <RefreshCw
                          className={`h-4 w-4 ${
                            busyAction === `refresh-${spec.key}` ? 'animate-spin' : ''
                          }`}
                        />
                      </button>
                    )}
                  </div>
                ) : located ? (
                  <span className="rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[11px] font-bold text-amber-300">
                    Broadcast Only
                  </span>
                ) : (
                  <span className="font-mono text-xs text-slate-400">Not located</span>
                )}
              </div>

              <div className="text-xs text-slate-400">{spec.purpose}</div>

              {located && (
                <div className="flex items-center justify-between gap-2 pt-0.5 font-mono text-xs text-slate-300">
                  <span className="break-all">{located.didValueHex || located.broadcastHex}</span>
                  <span className="shrink-0 text-slate-400">
                    {located.bus === 'CAN_IHS' ? 'IHS' : 'CAN-C'}
                  </span>
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Utility row: Manual DID bind + Export/Import/Reset Bit Map */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
          <button
            type="button"
            aria-expanded={showManualBind}
            onClick={() => setShowManualBind(!showManualBind)}
            className="flex min-h-[44px] items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-slate-300 hover:text-slate-100"
          >
            {showManualBind ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
            Manual DID Override
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportJson}
              className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3 text-xs font-semibold text-slate-200 hover:border-slate-500"
            >
              <Download className="h-3.5 w-3.5" />
              Export Map
            </button>
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3 text-xs font-semibold text-slate-200 hover:border-slate-500"
            >
              <Upload className="h-3.5 w-3.5" />
              Import Map
            </button>
            <input
              ref={importInputRef}
              type="file"
              accept="application/json"
              onChange={handleImportJson}
              className="hidden"
              aria-label="Import VehConfig JSON file"
            />
            {(Object.keys(store.locatedBlocks).length > 0 ||
              Object.keys(store.bitMappings).length > 0) && (
              <button
                type="button"
                onClick={requestResetMap}
                className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-950/30 px-3 text-xs font-semibold text-red-200 hover:border-red-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Reset
              </button>
            )}
          </div>
        </div>

        {showManualBind && (
          <div className="flex flex-wrap items-end gap-2.5 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div className="flex flex-col gap-1">
              <label htmlFor={manualBlockSelectId} className="text-xs font-semibold text-slate-300">
                VehConfig Block
              </label>
              <select
                id={manualBlockSelectId}
                value={manualBlockKey}
                onChange={(e) => setManualBlockKey(e.target.value as VehConfigBlockKey)}
                className="min-h-[44px] rounded-lg border border-slate-700 bg-slate-900 px-3 font-mono text-xs text-slate-100"
              >
                {VEH_CONFIG_BLOCKS.map((b) => (
                  <option key={b.key} value={b.key}>
                    {b.label} (0x{b.canId})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={manualDidInputId} className="text-xs font-semibold text-slate-300">
                BCM DID (4 hex)
              </label>
              <input
                id={manualDidInputId}
                value={manualDidInput}
                onChange={(e) => setManualDidInput(e.target.value.toUpperCase().slice(0, 4))}
                placeholder="e.g. 013C"
                className="min-h-[44px] w-36 rounded-lg border border-slate-700 bg-slate-900 px-3 font-mono text-xs font-bold text-orange-300"
              />
            </div>
            <button
              type="button"
              onClick={handleManualBindDid}
              disabled={busyAction !== null}
              className="min-h-[44px] rounded-lg border border-sky-500/45 bg-sky-500/15 px-3.5 text-xs font-bold text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
            >
              Bind &amp; Read 0x22
            </button>
          </div>
        )}
      </div>

      {/* TWO READY-TO-FLIP FEATURE CARDS: TPMS OFF (VehConfig 3) & OFF-ROAD PAGES (VehConfig 5) */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* CARD A: TPMS System Off (VehConfig 3 / 0x3EA) */}
        <div className="uconnect-card flex flex-col justify-between rounded-2xl border border-slate-800/90 p-5 space-y-4">
          <div className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-orange-400" />
                <h3 className="text-sm font-bold text-slate-100">
                  TPMS System Off (VehConfig 3)
                </h3>
              </div>
              <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] font-bold text-orange-300">
                {vc3?.didHex ? `DID 0x${vc3.didHex}` : '0x3EA Pending'}
              </span>
            </div>

            <p className="text-xs text-slate-300">
              Sets <strong className="text-slate-100">Base TPM System Present</strong> and{' '}
              <strong className="text-slate-100">Premium TPM System Present</strong> to{' '}
              <strong className="text-slate-100">No</strong> inside VehConfig 3. Stops the dash
              TPMS warning light &amp; startup popup once the truck completes a full sleep cycle.
            </p>

            <BlockBytesRibbon
              block={vc3}
              highlightBytes={[baseTpmCoord?.byteIndex, premTpmCoord?.byteIndex].filter(
                (v): v is number => typeof v === 'number'
              )}
            />

            <div className="space-y-2">
              <BitSlotRow
                label="Base TPM System Present"
                hint="VehConfig 3 · Set to 0 (No) to suppress base TPMS alerts"
                coord={baseTpmCoord}
                liveState={baseTpmLive}
                onChange={(next) => setBitMapping('baseTpmPresent', next)}
              />
              <BitSlotRow
                label="Premium TPM System Present"
                hint="VehConfig 3 · Set to 0 (No) to suppress 4-corner TPMS popup"
                coord={premTpmCoord}
                liveState={premTpmLive}
                onChange={(next) => setBitMapping('premiumTpmPresent', next)}
              />
            </div>

            {/* Live Patch Previews (Both Disable & Re-Enable Directions) or Conflict Warning */}
            {tpmsDisablePlan && !tpmsDisablePlan.ok && (
              <div className="rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs font-semibold text-red-200">
                {tpmsDisablePlan.error}
              </div>
            )}
            {tpmsDisablePlan?.ok && tpmsEnablePlan?.ok && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-3 font-mono text-xs space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                  Surgical Previews (DID 0x{tpmsDisablePlan.didHex})
                </div>
                <div className="text-slate-400 break-all">
                  Current:{' '}
                  <span className="text-slate-100">{tpmsDisablePlan.currentDidHex}</span>
                </div>
                <div className="text-orange-300 break-all">
                  Disable (No):{' '}
                  <span className="font-bold text-orange-200">{tpmsDisablePlan.nextDidHex}</span>
                  {!tpmsDisablePlan.changed && (
                    <span className="ml-2 text-emerald-400">(already OFF)</span>
                  )}
                </div>
                <div className="text-sky-300 break-all">
                  Re-Enable (Yes):{' '}
                  <span className="font-bold text-sky-200">{tpmsEnablePlan.nextDidHex}</span>
                  {!tpmsEnablePlan.changed && (
                    <span className="ml-2 text-emerald-400">(already ON)</span>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => requestTpmsPresenceWrite(false)}
              disabled={!tpmsDisableReady}
              className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-orange-500/60 bg-orange-500/25 px-3 text-xs font-bold text-orange-100 transition hover:bg-orange-500/35 disabled:opacity-40"
            >
              <UploadCloud className="h-4 w-4 shrink-0" />
              {busyAction === 'tpms-off' ? 'Writing VehConfig 3...' : 'Disable TPMS (Both → No)'}
            </button>
            <button
              type="button"
              onClick={() => requestTpmsPresenceWrite(true)}
              disabled={!tpmsEnableReady}
              className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-3 text-xs font-bold text-slate-200 transition hover:border-slate-500 disabled:opacity-40"
            >
              <Check className="h-4 w-4 shrink-0 text-emerald-400" />
              {busyAction === 'tpms-on' ? 'Restoring TPMS...' : 'Re-Enable TPMS (Yes)'}
            </button>
          </div>
        </div>

        {/* CARD B: Uconnect Off-Road Pages (VehConfig 5 / 0x44A) */}
        <div className="uconnect-card flex flex-col justify-between rounded-2xl border border-slate-800/90 p-5 space-y-4">
          <div className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Compass className="h-4 w-4 text-orange-400" />
                <h3 className="text-sm font-bold text-slate-100">
                  Uconnect Off-Road Pages (VehConfig 5)
                </h3>
              </div>
              <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] font-bold text-orange-300">
                {vc5?.didHex ? `DID 0x${vc5.didHex}` : '0x44A Pending'}
              </span>
            </div>

            <p className="text-xs text-slate-300">
              Enables <strong className="text-slate-100">Off-Road Pages Present</strong> in
              VehConfig 5 for 8.4&quot; Uconnect 4C head units. Radio usually requires 2 full
              sleep/reboot cycles before the Off-Road Pages icon appears.
            </p>

            <BlockBytesRibbon
              block={vc5}
              highlightBytes={orpCoord ? [orpCoord.byteIndex] : []}
            />

            <div className="space-y-2">
              <BitSlotRow
                label="Off-Road Pages Present"
                hint="VehConfig 5 · Set to 1 (Yes) to activate native Uconnect Off-Road Pages"
                coord={orpCoord}
                liveState={orpLive}
                onChange={(next) => setBitMapping('offRoadPagesPresent', next)}
              />

              <div className="rounded-xl border border-slate-800/80 bg-slate-950/40 p-3 space-y-2">
                <label
                  htmlFor={includeVc2CheckboxId}
                  className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-xs font-semibold text-slate-200"
                >
                  <input
                    id={includeVc2CheckboxId}
                    type="checkbox"
                    checked={includeVehConfig2}
                    onChange={(e) => setIncludeVehConfig2(e.target.checked)}
                    className="h-4 w-4 accent-orange-500"
                  />
                  Also toggle VehConfig 2: Off-Road Capable (
                  {vc2?.didHex ? `DID 0x${vc2.didHex}` : '0x3E9'})
                </label>
                {includeVehConfig2 && (
                  <BitSlotRow
                    label="Off-Road Capable (VehConfig 2)"
                    hint="Optional companion bit required on some trims alongside VehConfig 5"
                    coord={orCapCoord}
                    liveState={orCapLive}
                    onChange={(next) => setBitMapping('offRoadCapable', next)}
                  />
                )}
              </div>
            </div>

            {orpEnablePlan && !orpEnablePlan.ok && (
              <div className="rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs font-semibold text-red-200">
                {orpEnablePlan.error}
              </div>
            )}
            {vc2EnablePlan && !vc2EnablePlan.ok && (
              <div className="rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs font-semibold text-red-200">
                {vc2EnablePlan.error}
              </div>
            )}

            {orpEnablePlan?.ok && orpDisablePlan?.ok && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-3 font-mono text-xs space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                  Surgical Previews — VehConfig 5 (DID 0x{orpEnablePlan.didHex})
                </div>
                <div className="text-slate-400 break-all">
                  Current: <span className="text-slate-100">{orpEnablePlan.currentDidHex}</span>
                </div>
                <div className="text-orange-300 break-all">
                  Enable (Yes):{' '}
                  <span className="font-bold text-orange-200">{orpEnablePlan.nextDidHex}</span>
                  {!orpEnablePlan.changed && (
                    <span className="ml-2 text-emerald-400">(already ON)</span>
                  )}
                </div>
                <div className="text-sky-300 break-all">
                  Disable (No):{' '}
                  <span className="font-bold text-sky-200">{orpDisablePlan.nextDidHex}</span>
                  {!orpDisablePlan.changed && (
                    <span className="ml-2 text-emerald-400">(already OFF)</span>
                  )}
                </div>

                {includeVehConfig2 && vc2EnablePlan?.ok && vc2DisablePlan?.ok && (
                  <div className="border-t border-slate-800 pt-2 space-y-1">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                      + Companion VehConfig 2 (DID 0x{vc2EnablePlan.didHex})
                    </div>
                    <div className="text-slate-400 break-all">
                      Current:{' '}
                      <span className="text-slate-100">{vc2EnablePlan.currentDidHex}</span>
                    </div>
                    <div className="text-orange-300 break-all">
                      Enable (Yes):{' '}
                      <span className="font-bold text-orange-200">{vc2EnablePlan.nextDidHex}</span>
                    </div>
                    <div className="text-sky-300 break-all">
                      Disable (No):{' '}
                      <span className="font-bold text-sky-200">{vc2DisablePlan.nextDidHex}</span>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => requestOffRoadPagesWrite(true)}
              disabled={!orpEnableReady}
              className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-orange-500/60 bg-orange-500/25 px-3 text-xs font-bold text-orange-100 transition hover:bg-orange-500/35 disabled:opacity-40"
            >
              <UploadCloud className="h-4 w-4 shrink-0" />
              {busyAction === 'orp-on' ? 'Writing VehConfig 5...' : 'Enable Off-Road Pages'}
            </button>
            <button
              type="button"
              onClick={() => requestOffRoadPagesWrite(false)}
              disabled={!orpDisableReady}
              className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-3 text-xs font-bold text-slate-200 transition hover:border-slate-500 disabled:opacity-40"
            >
              {busyAction === 'orp-off' ? 'Disabling...' : 'Disable Off-Road Pages'}
            </button>
          </div>
        </div>
      </div>

      {/* BIT FINDER HELPER: Derive exact Byte/Bit from Before vs After Hex or Vault Snapshot Diff */}
      <div className="uconnect-card rounded-2xl border border-slate-800/90">
        <button
          type="button"
          aria-expanded={showBitFinder}
          onClick={() => setShowBitFinder(!showBitFinder)}
          className="flex min-h-[52px] w-full items-center justify-between px-5 py-3.5 text-left"
        >
          <div className="flex items-center gap-2.5">
            <GitCompare className="h-4 w-4 text-sky-400" />
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-slate-200">
                Bit Finder Helper — Extract Exact Byte/Bit from Before vs. After Hex or Vault Diff
              </div>
              <div className="text-xs text-slate-400">
                The moment you have a before/after dump of VehConfig 3 or 5, diff it here and assign
                the flipped bit in 1 click.
              </div>
            </div>
          </div>
          {showBitFinder ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-slate-300" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-300" />
          )}
        </button>

        {showBitFinder && (
          <div className="border-t border-slate-800 p-5 space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setFinderMode('hex')}
                className={`min-h-[44px] rounded-lg border px-3.5 text-xs font-bold ${
                  finderMode === 'hex'
                    ? 'border-sky-500/50 bg-sky-500/20 text-sky-100'
                    : 'border-slate-800 bg-slate-950 text-slate-300'
                }`}
              >
                Compare Two 8-Byte Hex Strings
              </button>
              <button
                type="button"
                onClick={() => setFinderMode('snapshot')}
                className={`min-h-[44px] rounded-lg border px-3.5 text-xs font-bold ${
                  finderMode === 'snapshot'
                    ? 'border-sky-500/50 bg-sky-500/20 text-sky-100'
                    : 'border-slate-800 bg-slate-950 text-slate-300'
                }`}
              >
                Diff Two Saved Vault Snapshots ({diffEligibleSnapshots.length})
              </button>
            </div>

            {finderMode === 'hex' ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-slate-300">Pre-fill Before with live block:</span>
                  {vc3 && (
                    <button
                      type="button"
                      onClick={() => setBeforeHexInput(vc3.didValueHex || vc3.broadcastHex)}
                      className="min-h-[38px] rounded-lg border border-slate-700 bg-slate-900 px-2.5 font-mono text-xs text-orange-300 hover:border-orange-500/50"
                    >
                      Load VehConfig 3
                    </button>
                  )}
                  {vc5 && (
                    <button
                      type="button"
                      onClick={() => setBeforeHexInput(vc5.didValueHex || vc5.broadcastHex)}
                      className="min-h-[38px] rounded-lg border border-slate-700 bg-slate-900 px-2.5 font-mono text-xs text-orange-300 hover:border-orange-500/50"
                    >
                      Load VehConfig 5
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor={beforeHexInputId}
                      className="mb-1 block text-xs font-semibold text-slate-300"
                    >
                      Before Hex (Stock)
                    </label>
                    <input
                      id={beforeHexInputId}
                      value={beforeHexInput}
                      onChange={(e) => setBeforeHexInput(e.target.value.toUpperCase())}
                      placeholder="e.g. C1 24 0A 60 18 03 40 00"
                      className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-950 px-3 font-mono text-xs text-slate-100"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={afterHexInputId}
                      className="mb-1 block text-xs font-semibold text-slate-300"
                    >
                      After Hex (Setting Flipped)
                    </label>
                    <input
                      id={afterHexInputId}
                      value={afterHexInput}
                      onChange={(e) => setAfterHexInput(e.target.value.toUpperCase())}
                      placeholder="e.g. C1 24 0A 60 10 03 40 00"
                      className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-950 px-3 font-mono text-xs text-slate-100"
                    />
                  </div>
                </div>

                {hexPairDiff && !hexPairDiff.ok && (
                  <div className="text-xs text-amber-300">{hexPairDiff.error}</div>
                )}

                {hexPairDiff && hexPairDiff.ok && hexPairDiff.changes.length === 0 && (
                  <div className="text-xs text-slate-300">
                    Both hex strings are identical — no bit differences found.
                  </div>
                )}

                {hexPairDiff && hexPairDiff.ok && hexPairDiff.changes.length > 0 && (
                  <div className="space-y-2">
                    {hexPairDiff.changes.map((c) => (
                      <div
                        key={`${c.byteIndex}-${c.bitIndex}`}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/35 bg-sky-950/20 px-3.5 py-2.5"
                      >
                        <div className="font-mono text-xs text-slate-100">
                          <strong className="text-orange-300">
                            Byte[{c.byteIndex}] · Bit {c.bitIndex}
                          </strong>{' '}
                          flipped{' '}
                          <span className="text-sky-300">
                            {c.before} → {c.after}
                          </span>{' '}
                          <span className="text-xs text-slate-400">
                            (0x{c.beforeByte.toString(16).toUpperCase().padStart(2, '0')} → 0x
                            {c.afterByte.toString(16).toUpperCase().padStart(2, '0')})
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              assignBitFromFinder(
                                'baseTpmPresent',
                                c.byteIndex,
                                c.bitIndex,
                                `Hex diff (${c.before}→${c.after})`
                              )
                            }
                            className="min-h-[38px] rounded-md border border-orange-500/45 bg-orange-500/20 px-2.5 text-xs font-bold text-orange-100 hover:bg-orange-500/35"
                          >
                            Assign → Base TPM
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              assignBitFromFinder(
                                'premiumTpmPresent',
                                c.byteIndex,
                                c.bitIndex,
                                `Hex diff (${c.before}→${c.after})`
                              )
                            }
                            className="min-h-[38px] rounded-md border border-orange-500/45 bg-orange-500/20 px-2.5 text-xs font-bold text-orange-100 hover:bg-orange-500/35"
                          >
                            Assign → Premium TPM
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              assignBitFromFinder(
                                'offRoadPagesPresent',
                                c.byteIndex,
                                c.bitIndex,
                                `Hex diff (${c.before}→${c.after})`
                              )
                            }
                            className="min-h-[38px] rounded-md border border-sky-500/45 bg-sky-500/20 px-2.5 text-xs font-bold text-sky-100 hover:bg-sky-500/35"
                          >
                            Assign → Off-Road Pages
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              assignBitFromFinder(
                                'offRoadCapable',
                                c.byteIndex,
                                c.bitIndex,
                                `Hex diff (${c.before}→${c.after})`
                              )
                            }
                            className="min-h-[38px] rounded-md border border-slate-700 bg-slate-900 px-2.5 text-xs font-bold text-slate-200 hover:border-slate-500"
                          >
                            Assign → Off-Road Capable
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor={snapBeforeSelectId}
                      className="mb-1 block text-xs font-semibold text-slate-300"
                    >
                      Baseline (Before) Snapshot
                    </label>
                    <select
                      id={snapBeforeSelectId}
                      value={snapBeforeId}
                      onChange={(e) => setSnapBeforeId(e.target.value)}
                      className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
                    >
                      <option value="">Select Baseline (Before) Snapshot...</option>
                      {diffEligibleSnapshots.map((s) => (
                        <option key={s.id} value={String(s.id)}>
                          {isSimulatedSnapshot(s) ? '[Demo] ' : ''}
                          {s.label} ({Object.keys(s.dids).length} DIDs)
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor={snapAfterSelectId}
                      className="mb-1 block text-xs font-semibold text-slate-300"
                    >
                      Modified (After) Snapshot
                    </label>
                    <select
                      id={snapAfterSelectId}
                      value={snapAfterId}
                      onChange={(e) => setSnapAfterId(e.target.value)}
                      className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
                    >
                      <option value="">Select Modified (After) Snapshot...</option>
                      {diffEligibleSnapshots.map((s) => (
                        <option key={s.id} value={String(s.id)}>
                          {isSimulatedSnapshot(s) ? '[Demo] ' : ''}
                          {s.label} ({Object.keys(s.dids).length} DIDs)
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {snapBeforeId && snapAfterId && snapshotDiffCandidates.length === 0 && (
                  <div className="text-xs text-slate-300">
                    No modified bit differences between those two snapshots.
                  </div>
                )}

                {snapshotDiffCandidates.length > 0 && (
                  <div className="space-y-2">
                    {snapshotDiffCandidates.map((c) => {
                      const beforeSnap = snapshots.find((s) => String(s.id) === snapBeforeId);
                      const didVal = beforeSnap?.dids[c.didHex];
                      return (
                        <div
                          key={`${c.didHex}-${c.byteIndex}-${c.bitIndex}`}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/35 bg-sky-950/20 px-3.5 py-2.5"
                        >
                          <div className="font-mono text-xs text-slate-100">
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-emerald-300">
                              DID 0x{c.didHex}
                            </span>{' '}
                            <strong className="text-orange-300">
                              Byte[{c.byteIndex}] · Bit {c.bitIndex}
                            </strong>{' '}
                            <span className="text-sky-300">
                              {c.before} → {c.after}
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                assignBitFromFinder(
                                  'baseTpmPresent',
                                  c.byteIndex,
                                  c.bitIndex,
                                  `Vault diff DID 0x${c.didHex}`,
                                  c.didHex,
                                  didVal
                                )
                              }
                              className="min-h-[38px] rounded-md border border-orange-500/45 bg-orange-500/20 px-2.5 text-xs font-bold text-orange-100 hover:bg-orange-500/35"
                            >
                              → Base TPM
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                assignBitFromFinder(
                                  'premiumTpmPresent',
                                  c.byteIndex,
                                  c.bitIndex,
                                  `Vault diff DID 0x${c.didHex}`,
                                  c.didHex,
                                  didVal
                                )
                              }
                              className="min-h-[38px] rounded-md border border-orange-500/45 bg-orange-500/20 px-2.5 text-xs font-bold text-orange-100 hover:bg-orange-500/35"
                            >
                              → Premium TPM
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                assignBitFromFinder(
                                  'offRoadPagesPresent',
                                  c.byteIndex,
                                  c.bitIndex,
                                  `Vault diff DID 0x${c.didHex}`,
                                  c.didHex,
                                  didVal
                                )
                              }
                              className="min-h-[38px] rounded-md border border-sky-500/45 bg-sky-500/20 px-2.5 text-xs font-bold text-sky-100 hover:bg-sky-500/35"
                            >
                              → Off-Road Pages
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                assignBitFromFinder(
                                  'offRoadCapable',
                                  c.byteIndex,
                                  c.bitIndex,
                                  `Vault diff DID 0x${c.didHex}`,
                                  c.didHex,
                                  didVal
                                )
                              }
                              className="min-h-[38px] rounded-md border border-slate-700 bg-slate-900 px-2.5 text-xs font-bold text-slate-200 hover:border-slate-500"
                            >
                              → Off-Road Capable
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Confirmation Dialog for Reset & All 0x2E VehConfig Writes */}
      <ConfirmDialog
        open={pendingConfirm !== null}
        title={pendingConfirm?.title ?? ''}
        description={pendingConfirm?.description ?? ''}
        tone={pendingConfirm?.tone ?? 'warning'}
        confirmLabel={pendingConfirm?.confirmLabel ?? 'Confirm'}
        diffs={pendingConfirm?.diffs}
        prechecks={liveWritePrechecks}
        checklist={pendingConfirm?.requirePreflight ? WRITE_CHECKLIST : undefined}
        busy={confirmBusy}
        onConfirm={handleConfirmExecute}
        onCancel={() => {
          if (!confirmBusy) setPendingConfirm(null);
        }}
      />
    </div>
  );
};
