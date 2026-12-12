import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  Sparkles,
  Square,
  Trash2,
  Upload,
  UploadCloud,
} from 'lucide-react';
import { useGladiator } from '../context/GladiatorContext';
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
import { bytesToHex, hexToBytes } from '../lib/transport/isotp';

interface VehConfigDiscoveryPanelProps {
  writeUnlocked: boolean;
  onFeedback: (feedback: { ok: boolean; text: string }) => void;
  onStartSleepTimer?: () => void;
}

const BYTE_OPTIONS = [0, 1, 2, 3, 4, 5, 6, 7] as const;
const BIT_OPTIONS = [7, 6, 5, 4, 3, 2, 1, 0] as const;

interface BitSlotRowProps {
  label: string;
  hint: string;
  coord: BitCoordinate | undefined;
  liveState: boolean | null;
  onChange: (next: BitCoordinate | undefined) => void;
}

const BitSlotRow: React.FC<BitSlotRowProps> = ({ label, hint, coord, liveState, onChange }) => {
  const handleByteChange = (raw: string) => {
    if (raw === '') {
      onChange(undefined);
      return;
    }
    const byteIndex = Number(raw);
    onChange({
      byteIndex,
      bitIndex: coord?.bitIndex ?? 0,
      enabledValue: coord?.enabledValue ?? 1,
      sourceNote: 'Manual entry',
      updatedAt: Date.now(),
    });
  };

  const handleBitChange = (raw: string) => {
    const bitIndex = Number(raw);
    onChange({
      byteIndex: coord?.byteIndex ?? 0,
      bitIndex,
      enabledValue: coord?.enabledValue ?? 1,
      sourceNote: 'Manual entry',
      updatedAt: Date.now(),
    });
  };

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/65 p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-bold text-slate-100">{label}</div>
          <div className="text-[11px] text-slate-400">{hint}</div>
        </div>
        <span
          className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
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

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
          Byte
          <select
            aria-label={`${label} byte`}
            value={coord ? String(coord.byteIndex) : ''}
            onChange={(e) => handleByteChange(e.target.value)}
            className="min-h-[34px] rounded-lg border border-slate-700 bg-slate-900 px-2 font-mono text-xs text-slate-100"
          >
            <option value="">Unmapped</option>
            {BYTE_OPTIONS.map((b) => (
              <option key={b} value={String(b)}>
                Byte[{b}]
              </option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
          Bit
          <select
            aria-label={`${label} bit`}
            value={coord ? String(coord.bitIndex) : '0'}
            disabled={!coord}
            onChange={(e) => handleBitChange(e.target.value)}
            className="min-h-[34px] rounded-lg border border-slate-700 bg-slate-900 px-2 font-mono text-xs text-slate-100 disabled:opacity-40"
          >
            {BIT_OPTIONS.map((bit) => (
              <option key={bit} value={String(bit)}>
                Bit {bit} {bit === 7 ? '(MSB)' : bit === 0 ? '(LSB)' : ''}
              </option>
            ))}
          </select>
        </label>

        {coord && (
          <button
            type="button"
            onClick={() => onChange(undefined)}
            className="ml-auto rounded-md border border-slate-800 bg-slate-900 px-2 py-1 text-[10px] font-semibold text-slate-400 hover:border-slate-600 hover:text-slate-200"
          >
            Clear
          </button>
        )}
      </div>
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
      <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/40 px-3 py-2 text-[11px] text-slate-500">
        Block not located yet — run <strong className="text-slate-300">Auto-Locate</strong> above with the 12+8 cable connected.
      </div>
    );
  }

  return (
    <div className="grid grid-cols-8 gap-1 rounded-xl border border-slate-800 bg-slate-950/75 p-2 font-mono">
      {slice.map((byteVal, idx) => {
        const highlighted = highlightBytes.includes(idx);
        return (
          <div
            key={idx}
            className={`flex flex-col items-center rounded-md border px-1 py-1 ${
              highlighted
                ? 'border-orange-500/60 bg-orange-500/20 text-orange-100'
                : 'border-slate-800/90 bg-slate-900/70 text-slate-200'
            }`}
          >
            <span className="text-[9px] text-slate-500">B{idx}</span>
            <span className="text-xs font-bold">
              {byteVal.toString(16).toUpperCase().padStart(2, '0')}
            </span>
          </div>
        );
      })}
    </div>
  );
};

export const VehConfigDiscoveryPanel: React.FC<VehConfigDiscoveryPanelProps> = ({
  writeUnlocked,
  onFeedback,
  onStartSleepTimer,
}) => {
  const { session, activeBcm, vin, snapshots, refreshVault, snifferRunning } = useGladiator();

  const [store, setStore] = useState<VehConfigStoreState>(() => loadVehConfigStore());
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

  const abortRef = useRef<AbortController | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    saveVehConfigStore(store);
  }, [store]);

  useEffect(() => {
    if (vin && store.vin !== vin) {
      setStore((prev) => ({ ...prev, vin }));
    }
  }, [vin, store.vin]);

  const bcmSnapshots = useMemo(
    () =>
      snapshots.filter(
        (s) =>
          s.ecuId === activeBcm.id ||
          s.txId === activeBcm.txId ||
          s.ecuId === 'BCM_C' ||
          s.ecuId === 'BCM_29'
      ),
    [snapshots, activeBcm]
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

  // Live dry-run write previews
  const tpmsDisablePlan = useMemo(() => {
    if (!vc3?.didHex || !vc3.didValueHex || !baseTpmCoord || !premTpmCoord) return null;
    const edits: PlannedBitEdit[] = [
      { featureKey: 'baseTpmPresent', coord: baseTpmCoord, desiredPresent: false },
      { featureKey: 'premiumTpmPresent', coord: premTpmCoord, desiredPresent: false },
    ];
    return planVehConfigBitChanges(vc3.didHex, vc3.didValueHex, vc3.offsetInDid, edits);
  }, [vc3, baseTpmCoord, premTpmCoord]);

  const orpEnablePlan = useMemo(() => {
    if (!vc5?.didHex || !vc5.didValueHex || !orpCoord) return null;
    return planVehConfigBitChanges(vc5.didHex, vc5.didValueHex, vc5.offsetInDid, [
      { featureKey: 'offRoadPagesPresent', coord: orpCoord, desiredPresent: true },
    ]);
  }, [vc5, orpCoord]);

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
          vin: vin || prev.vin,
          locatedBlocks: {
            ...prev.locatedBlocks,
            ...report.locatedBlocks,
          },
        }));
      }

      if (!reuseSnap && Object.keys(report.discoveredDids).length > 0) {
        await saveDiscoverySnapshotToVault({
          ecu: activeBcm,
          vin: vin || '1C6JJTAM0ML000000',
          dids: report.discoveredDids,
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

  const handleApplyTpmsPresence = async (enableTpms: boolean) => {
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
        vin: vin || '1C6JJTAM0ML000000',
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

  const handleApplyOffRoadPages = async (enableOrp: boolean) => {
    if (!session || !vc5?.didHex || !orpCoord) return;
    setBusyAction(enableOrp ? 'orp-on' : 'orp-off');
    try {
      const res5 = await applyVehConfigFeatureChanges({
        session,
        ecu: activeBcm,
        block: vc5,
        edits: [{ featureKey: 'offRoadPagesPresent', coord: orpCoord, desiredPresent: enableOrp }],
        vin: vin || '1C6JJTAM0ML000000',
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
          vin: vin || '1C6JJTAM0ML000000',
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
      setStore(parsed);
      onFeedback({ ok: true, text: 'Imported VehConfig DID & bit mapping JSON.' });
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

  const tpmsReadyToWrite =
    writeUnlocked &&
    !locating &&
    busyAction === null &&
    Boolean(vc3?.didHex) &&
    Boolean(baseTpmCoord) &&
    Boolean(premTpmCoord) &&
    (tpmsDisablePlan ? tpmsDisablePlan.ok : true);

  const orpReadyToWrite =
    writeUnlocked &&
    !locating &&
    busyAction === null &&
    Boolean(vc5?.didHex) &&
    Boolean(orpCoord) &&
    (orpEnablePlan ? orpEnablePlan.ok : true);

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
              <span className="rounded-md border border-orange-500/40 bg-orange-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-orange-200">
                3EA · 44A · 3E9
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Listens for your truck&apos;s own periodic CAN broadcasts (
              <span className="font-mono text-slate-200">0x3EA</span> VehConfig 3,{' '}
              <span className="font-mono text-slate-200">0x44A</span> VehConfig 5) and matches them
              against <span className="font-mono text-slate-200">{activeBcm.shortName}</span>{' '}
              <span className="font-mono text-slate-200">0x22</span> DIDs automatically — no second
              app needed.
            </p>
          </div>

          {/* Scope Selector & Locator Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-[11px] font-bold">
              <button
                type="button"
                onClick={() => setScope('primary')}
                className={`rounded-md px-2.5 py-1.5 transition ${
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
                className={`rounded-md px-2.5 py-1.5 transition ${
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
                  className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-orange-500/60 bg-orange-500/25 px-3.5 text-xs font-bold text-orange-100 transition hover:bg-orange-500/35 disabled:opacity-40"
                >
                  <Search className="h-3.5 w-3.5" />
                  Auto-Locate on Truck
                </button>
                {bcmSnapshots.length > 0 && (
                  <button
                    type="button"
                    onClick={() => runAutoLocate(true)}
                    disabled={!session || snifferRunning || busyAction !== null}
                    title="Capture live broadcasts and match immediately against your latest saved BCM Vault snapshot"
                    className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-sky-500/45 bg-sky-500/15 px-3 text-xs font-bold text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-40"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Quick Match Vault
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-rose-500/50 bg-rose-500/20 px-3.5 text-xs font-bold text-rose-200"
              >
                <Square className="h-3.5 w-3.5" />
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
              <span className="font-mono text-[11px] text-slate-400">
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
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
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
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                    0x{spec.canId}
                  </span>
                </div>
                {located?.didHex ? (
                  <div className="flex items-center gap-1">
                    <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                      DID 0x{located.didHex}
                      {located.offsetInDid > 0 ? ` +${located.offsetInDid}` : ''}
                    </span>
                    {session && (
                      <button
                        type="button"
                        onClick={() => handleRefreshBlock(spec.key)}
                        disabled={busyAction !== null}
                        title="Re-read live bytes from BCM (0x22)"
                        className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-400 hover:text-slate-100 disabled:opacity-40"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${
                            busyAction === `refresh-${spec.key}` ? 'animate-spin' : ''
                          }`}
                        />
                      </button>
                    )}
                  </div>
                ) : located ? (
                  <span className="rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                    Broadcast Only
                  </span>
                ) : (
                  <span className="font-mono text-[10px] text-slate-500">Not located</span>
                )}
              </div>

              <div className="text-[11px] text-slate-400">{spec.purpose}</div>

              {located && (
                <div className="flex items-center justify-between gap-2 pt-0.5 font-mono text-[10px] text-slate-300">
                  <span className="truncate">{located.didValueHex || located.broadcastHex}</span>
                  <span className="shrink-0 text-slate-500">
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
            onClick={() => setShowManualBind(!showManualBind)}
            className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-400 hover:text-slate-200"
          >
            {showManualBind ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
            Manual DID Override
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportJson}
              className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1 text-[11px] font-semibold text-slate-300 hover:border-slate-600"
            >
              <Download className="h-3 w-3" />
              Export Map
            </button>
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1 text-[11px] font-semibold text-slate-300 hover:border-slate-600"
            >
              <Upload className="h-3 w-3" />
              Import Map
            </button>
            <input
              ref={importInputRef}
              type="file"
              accept="application/json"
              onChange={handleImportJson}
              className="hidden"
            />
            {(Object.keys(store.locatedBlocks).length > 0 ||
              Object.keys(store.bitMappings).length > 0) && (
              <button
                type="button"
                onClick={() => {
                  setStore(createEmptyVehConfigStore(vin));
                  onFeedback({ ok: true, text: 'Cleared saved VehConfig DID & bit mappings.' });
                }}
                className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1 text-[11px] font-semibold text-rose-300 hover:border-rose-500/40"
              >
                <Trash2 className="h-3 w-3" />
                Reset
              </button>
            )}
          </div>
        </div>

        {showManualBind && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <select
              value={manualBlockKey}
              onChange={(e) => setManualBlockKey(e.target.value as VehConfigBlockKey)}
              className="min-h-[36px] rounded-lg border border-slate-700 bg-slate-900 px-2.5 font-mono text-xs text-slate-100"
            >
              {VEH_CONFIG_BLOCKS.map((b) => (
                <option key={b.key} value={b.key}>
                  {b.label} (0x{b.canId})
                </option>
              ))}
            </select>
            <input
              value={manualDidInput}
              onChange={(e) => setManualDidInput(e.target.value.toUpperCase().slice(0, 4))}
              placeholder="DID (e.g. 013C)"
              className="min-h-[36px] w-36 rounded-lg border border-slate-700 bg-slate-900 px-2.5 font-mono text-xs font-bold text-orange-300"
            />
            <button
              type="button"
              onClick={handleManualBindDid}
              disabled={busyAction !== null}
              className="min-h-[36px] rounded-lg border border-sky-500/45 bg-sky-500/15 px-3 text-xs font-bold text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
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
              <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] font-bold text-orange-300">
                {vc3?.didHex ? `DID 0x${vc3.didHex}` : '0x3EA Pending'}
              </span>
            </div>

            <p className="text-xs text-slate-400">
              Sets <strong className="text-slate-200">Base TPM System Present</strong> and{' '}
              <strong className="text-slate-200">Premium TPM System Present</strong> to{' '}
              <strong className="text-slate-200">No</strong> inside VehConfig 3. Stops the dash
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

            {/* Live Patch Preview or Conflict Warning */}
            {tpmsDisablePlan && !tpmsDisablePlan.ok && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-[11px] font-semibold text-rose-200">
                {tpmsDisablePlan.error}
              </div>
            )}
            {tpmsDisablePlan && tpmsDisablePlan.ok && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-3 font-mono text-[11px] space-y-1">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Surgical Preview — Disable TPMS (Both → No)
                </div>
                <div className="text-slate-400">
                  Before: <span className="text-slate-200">{tpmsDisablePlan.currentDidHex}</span>
                </div>
                <div className="text-orange-300">
                  After:{' '}
                  <span className="font-bold text-orange-200">{tpmsDisablePlan.nextDidHex}</span>
                  {!tpmsDisablePlan.changed && (
                    <span className="ml-2 text-emerald-400">(already OFF)</span>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => handleApplyTpmsPresence(false)}
              disabled={!tpmsReadyToWrite}
              className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-orange-500/60 bg-orange-500/25 px-3 text-xs font-bold text-orange-100 transition hover:bg-orange-500/35 disabled:opacity-40"
            >
              <UploadCloud className="h-4 w-4 shrink-0" />
              {busyAction === 'tpms-off' ? 'Writing VehConfig 3...' : 'Disable TPMS (Both → No)'}
            </button>
            <button
              type="button"
              onClick={() => handleApplyTpmsPresence(true)}
              disabled={!tpmsReadyToWrite}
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
              <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] font-bold text-orange-300">
                {vc5?.didHex ? `DID 0x${vc5.didHex}` : '0x44A Pending'}
              </span>
            </div>

            <p className="text-xs text-slate-400">
              Enables <strong className="text-slate-200">Off-Road Pages Present</strong> in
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
                <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-300">
                  <input
                    type="checkbox"
                    checked={includeVehConfig2}
                    onChange={(e) => setIncludeVehConfig2(e.target.checked)}
                    className="h-4 w-4 accent-orange-500"
                  />
                  Also toggle VehConfig 2: Off-Road Capable ({vc2?.didHex ? `DID 0x${vc2.didHex}` : '0x3E9'})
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

            {orpEnablePlan && orpEnablePlan.ok && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-3 font-mono text-[11px] space-y-1">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Surgical Preview — Enable Off-Road Pages (Set → Yes)
                </div>
                <div className="text-slate-400">
                  Before: <span className="text-slate-200">{orpEnablePlan.currentDidHex}</span>
                </div>
                <div className="text-orange-300">
                  After:{' '}
                  <span className="font-bold text-orange-200">{orpEnablePlan.nextDidHex}</span>
                  {!orpEnablePlan.changed && (
                    <span className="ml-2 text-emerald-400">(already ON)</span>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => handleApplyOffRoadPages(true)}
              disabled={!orpReadyToWrite}
              className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-orange-500/60 bg-orange-500/25 px-3 text-xs font-bold text-orange-100 transition hover:bg-orange-500/35 disabled:opacity-40"
            >
              <UploadCloud className="h-4 w-4 shrink-0" />
              {busyAction === 'orp-on' ? 'Writing VehConfig 5...' : 'Enable Off-Road Pages'}
            </button>
            <button
              type="button"
              onClick={() => handleApplyOffRoadPages(false)}
              disabled={!orpReadyToWrite}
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
          onClick={() => setShowBitFinder(!showBitFinder)}
          className="flex w-full items-center justify-between px-5 py-3.5 text-left"
        >
          <div className="flex items-center gap-2.5">
            <GitCompare className="h-4 w-4 text-sky-400" />
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-slate-200">
                Bit Finder Helper — Extract Exact Byte/Bit from Before vs. After Hex or Vault Diff
              </div>
              <div className="text-[11px] text-slate-400">
                The moment you have a before/after dump of VehConfig 3 or 5, diff it here and assign
                the flipped bit in 1 click.
              </div>
            </div>
          </div>
          {showBitFinder ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
          )}
        </button>

        {showBitFinder && (
          <div className="border-t border-slate-800 p-5 space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setFinderMode('hex')}
                className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${
                  finderMode === 'hex'
                    ? 'border-sky-500/50 bg-sky-500/20 text-sky-100'
                    : 'border-slate-800 bg-slate-950 text-slate-400'
                }`}
              >
                Compare Two 8-Byte Hex Strings
              </button>
              <button
                type="button"
                onClick={() => setFinderMode('snapshot')}
                className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${
                  finderMode === 'snapshot'
                    ? 'border-sky-500/50 bg-sky-500/20 text-sky-100'
                    : 'border-slate-800 bg-slate-950 text-slate-400'
                }`}
              >
                Diff Two Saved Vault Snapshots ({snapshots.length})
              </button>
            </div>

            {finderMode === 'hex' ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <span className="text-slate-400">Pre-fill Before with live block:</span>
                  {vc3 && (
                    <button
                      type="button"
                      onClick={() => setBeforeHexInput(vc3.didValueHex || vc3.broadcastHex)}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-orange-300 hover:border-orange-500/50"
                    >
                      Load VehConfig 3
                    </button>
                  )}
                  {vc5 && (
                    <button
                      type="button"
                      onClick={() => setBeforeHexInput(vc5.didValueHex || vc5.broadcastHex)}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-orange-300 hover:border-orange-500/50"
                    >
                      Load VehConfig 5
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-slate-400">
                      Before Hex (Stock)
                    </label>
                    <input
                      value={beforeHexInput}
                      onChange={(e) => setBeforeHexInput(e.target.value.toUpperCase())}
                      placeholder="e.g. C1 24 0A 60 18 03 40 00"
                      className="min-h-[40px] w-full rounded-lg border border-slate-700 bg-slate-950 px-3 font-mono text-xs text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-slate-400">
                      After Hex (Setting Flipped)
                    </label>
                    <input
                      value={afterHexInput}
                      onChange={(e) => setAfterHexInput(e.target.value.toUpperCase())}
                      placeholder="e.g. C1 24 0A 60 10 03 40 00"
                      className="min-h-[40px] w-full rounded-lg border border-slate-700 bg-slate-950 px-3 font-mono text-xs text-slate-100"
                    />
                  </div>
                </div>

                {hexPairDiff && !hexPairDiff.ok && (
                  <div className="text-xs text-amber-300">{hexPairDiff.error}</div>
                )}

                {hexPairDiff && hexPairDiff.ok && hexPairDiff.changes.length === 0 && (
                  <div className="text-xs text-slate-400">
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
                          <span className="text-[11px] text-slate-400">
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
                            className="rounded-md border border-orange-500/45 bg-orange-500/20 px-2 py-1 text-[10px] font-bold text-orange-100 hover:bg-orange-500/35"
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
                            className="rounded-md border border-orange-500/45 bg-orange-500/20 px-2 py-1 text-[10px] font-bold text-orange-100 hover:bg-orange-500/35"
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
                            className="rounded-md border border-sky-500/45 bg-sky-500/20 px-2 py-1 text-[10px] font-bold text-sky-100 hover:bg-sky-500/35"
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
                            className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] font-bold text-slate-200 hover:border-slate-500"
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
                  <select
                    value={snapBeforeId}
                    onChange={(e) => setSnapBeforeId(e.target.value)}
                    className="min-h-[40px] rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
                  >
                    <option value="">Select Baseline (Before) Snapshot...</option>
                    {snapshots.map((s) => (
                      <option key={s.id} value={String(s.id)}>
                        {s.label} ({Object.keys(s.dids).length} DIDs)
                      </option>
                    ))}
                  </select>
                  <select
                    value={snapAfterId}
                    onChange={(e) => setSnapAfterId(e.target.value)}
                    className="min-h-[40px] rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
                  >
                    <option value="">Select Modified (After) Snapshot...</option>
                    {snapshots.map((s) => (
                      <option key={s.id} value={String(s.id)}>
                        {s.label} ({Object.keys(s.dids).length} DIDs)
                      </option>
                    ))}
                  </select>
                </div>

                {snapBeforeId && snapAfterId && snapshotDiffCandidates.length === 0 && (
                  <div className="text-xs text-slate-400">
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
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-emerald-300">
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
                              className="rounded-md border border-orange-500/45 bg-orange-500/20 px-2 py-1 text-[10px] font-bold text-orange-100"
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
                              className="rounded-md border border-orange-500/45 bg-orange-500/20 px-2 py-1 text-[10px] font-bold text-orange-100"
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
                              className="rounded-md border border-sky-500/45 bg-sky-500/20 px-2 py-1 text-[10px] font-bold text-sky-100"
                            >
                              → Off-Road Pages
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
    </div>
  );
};
