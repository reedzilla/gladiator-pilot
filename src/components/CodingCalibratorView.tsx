import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BatteryWarning,
  Calculator,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Download,
  Gauge,
  KeyRound,
  Lightbulb,
  Minus,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Timer,
  UploadCloud,
  Wrench,
} from 'lucide-react';
import { useGladiator } from '../context/GladiatorContext';
import { playAlertChime } from '../lib/gladiator/telemetryLogger';
import {
  applySurgicalBitFlip,
  applySurgicalBytePatch,
  calculateTireCircumferenceFromDiameter,
  encodeAxleRatioHex16,
  evaluateWritePreflight,
  GLADIATOR_AXLE_RATIOS,
  GLADIATOR_TIRE_PRESETS,
  metricTireToDiameterIn,
  restoreSnapshotToEcu,
  SAFETY_CRITICAL_ECU_IDS,
} from '../lib/gladiator/codingCalibrators';
import { findModuleById, GLADIATOR_MODULES } from '../lib/gladiator/moduleCatalog';
import { canWriteThroughSgw } from '../lib/gladiator/sgwUnlock';
import {
  autoBackupAndApplyDid,
  AuxComfortState,
  computeDrivetrainImpact,
  decodeComfortDid0132,
  decodeLightingDid0131,
  decodeTireCircumferenceFromDid0130,
  encodeComfortDid0132,
  encodeLightingDid0131,
  LightingConfigState,
  QUICK_MOD_PROFILES,
  QuickModProfile,
  SPLASH_THEME_OPTIONS,
} from '../lib/gladiator/modProfiles';
import {
  decodeLiveFeatureConfig,
  encodeLiveFeatureConfig,
  LiveFeatureConfig,
} from '../lib/gladiator/liveFeatures';
import {
  exportVaultJson,
  isSimulatedSnapshot,
  SIMULATOR_VIN,
} from '../lib/storage/vaultDb';
import { bytesToHex, hexToBytes } from '../lib/transport/isotp';
import { ConfirmDialog, ConfirmDiffRow, ConfirmPrecheck } from './ConfirmDialog';
import { OfflineLinkBanner } from './OfflineLinkBanner';
import {
  countMappedVehConfigBlocks,
  loadVinScopedVehConfigStore,
  VehConfigDiscoveryPanel,
} from './VehConfigDiscoveryPanel';

interface RockerToggleProps {
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}

const RockerToggle: React.FC<RockerToggleProps> = ({
  label,
  hint,
  checked,
  disabled = false,
  onChange,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={`flex min-h-[56px] w-full items-center justify-between gap-3 rounded-xl border p-3.5 text-left transition disabled:cursor-not-allowed disabled:opacity-45 ${
      checked
        ? 'border-orange-500/55 bg-orange-500/12 shadow-[inset_0_1px_0_rgba(249,115,22,0.2)]'
        : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
    }`}
  >
    <div>
      <div className="text-xs font-bold text-slate-100">{label}</div>
      <div className="mt-0.5 text-xs text-slate-400">{hint}</div>
    </div>
    <div
      className={`flex h-7 w-12 shrink-0 items-center rounded-full p-1 transition ${
        checked ? 'justify-end bg-orange-500' : 'justify-start bg-slate-800'
      }`}
    >
      <span className="h-5 w-5 rounded-full bg-white shadow" />
    </div>
  </button>
);

interface PendingWriteConfirm {
  key: string;
  title: string;
  description: string;
  tone: 'warning' | 'danger' | 'info';
  confirmLabel: string;
  diffs: ConfirmDiffRow[];
  requireTypedPhrase?: string;
  hasExistingBackup: boolean;
  onExecute: () => Promise<void>;
}

const STANDARD_WRITE_CHECKLIST = [
  'Ignition RUN (not ACC) · Engine OFF · Transmission in Park',
  'Keep OBD dongle & 12+8 cable plugged in until 0x22 read-back finishes',
  'Allow a 60s BCM bus sleep after writing so ABS, TCM & Uconnect latch changes',
];

function getSplashThemeLabel(id: number): string {
  const found = SPLASH_THEME_OPTIONS.find((t) => t.id === id);
  return found ? found.label : `ECU ID 0x0${id}`;
}

function isValidEvenHex(raw: string): boolean {
  const clean = raw.replace(/\s+/g, '');
  return clean.length >= 2 && clean.length % 2 === 0 && /^[0-9A-Fa-f]+$/.test(clean);
}

export const CodingCalibratorView: React.FC = () => {
  const {
    session,
    simTransport,
    activeBcm,
    sgwState,
    probingSgw,
    reprobeSgw,
    attemptSoftwareSgwUnlock,
    setSimulatorBypass,
    vin,
    batteryVolts,
    speedMph,
    snapshots,
    refreshVault,
    snifferRunning,
    liveSenderOn,
    setLiveSenderOn,
    liveSenderStatus,
    awakeLocked,
    pushToast,
    setActiveTab,
  } = useGladiator();

  // Top sub-tabs: Quick Truck Mods FIRST, VehConfig Auto-Locator 1 tap away
  const [modsSubTab, setModsSubTab] = useState<'quick' | 'vehconfig'>('quick');

  const isSim = Boolean(simTransport);
  const currentVin = vin || (isSim ? SIMULATOR_VIN : 'UNKNOWN_VIN');
  const bcmEcu = activeBcm;

  // Live VC 1–8 mapped count badge for the VehConfig sub-tab
  const [vehConfigMappedCount, setVehConfigMappedCount] = useState<number>(() =>
    countMappedVehConfigBlocks(loadVinScopedVehConfigStore(vin, isSim, Boolean(session)).data)
  );

  useEffect(() => {
    setVehConfigMappedCount(
      countMappedVehConfigBlocks(loadVinScopedVehConfigStore(vin, isSim, Boolean(session)).data)
    );
  }, [vin, isSim, session]);

  // Tire, Axle & TPMS controls (string input strictly validated 26.0" – 44.0")
  const [diameterInput, setDiameterInput] = useState<string>('31.5');
  const [squatFactor, setSquatFactor] = useState<number>(0.97);
  const [axleRatio, setAxleRatio] = useState<number>(3.73);
  const [tireApplyScope, setTireApplyScope] = useState<'both' | 'tire' | 'gear'>('both');
  const [frontPsi, setFrontPsi] = useState<number>(37);
  const [rearPsi, setRearPsi] = useState<number>(37);

  // Compact optional Metric Tire Size Calculator
  const [showMetricCalc, setShowMetricCalc] = useState(false);
  const [metricWidth, setMetricWidth] = useState<string>('285');
  const [metricAspect, setMetricAspect] = useState<string>('70');
  const [metricRim, setMetricRim] = useState<string>('17');

  // Lighting, Aux/Comfort & Live Features state
  const [lighting, setLighting] = useState<LightingConfigState>({
    ledHeadlamps: false,
    ledFogLamps: true,
    fogDropOutDisable: false,
    ledFrontTurns: false,
    ledTailLamps: false,
    dedicatedDrl: true,
  });
  const [comfort, setComfort] = useState<AuxComfortState>({
    auxSwitchBankEnabled: false,
    seatbeltChimeDisabled: false,
    cargoCamEnabled: false,
    splashThemeId: 0,
    auxMomentary: [false, false, false, false],
    auxBatteryPowered: [false, false, false, false],
  });
  const [liveFeatures, setLiveFeatures] = useState<LiveFeatureConfig>({
    turnCamEnabled: false,
    navInMotionEnabled: false,
  });

  // Separately tracked live-synced ECU values (for Current-in-Truck display, baseline calc & diffs)
  const [syncedTruckDiameterIn, setSyncedTruckDiameterIn] = useState<number | null>(null);
  const [syncedTruckCircMm, setSyncedTruckCircMm] = useState<number | null>(null);
  const [syncedAxleRatio, setSyncedAxleRatio] = useState<number | null>(null);
  const [syncedTpms, setSyncedTpms] = useState<{ front: number; rear: number } | null>(null);
  const [syncedLighting, setSyncedLighting] = useState<LightingConfigState | null>(null);
  const [syncedComfort, setSyncedComfort] = useState<AuxComfortState | null>(null);
  const [syncedLiveFeatures, setSyncedLiveFeatures] = useState<LiveFeatureConfig | null>(null);

  // Feedback banner, busy state, sleep countdown & post-tire ABS relearn prompt
  const [busyCard, setBusyCard] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [sleepCountdownSec, setSleepCountdownSec] = useState<number | null>(null);
  const [showAbsRelearnPrompt, setShowAbsRelearnPrompt] = useState<boolean>(false);

  // Confirmation modal state
  const [pendingConfirm, setPendingConfirm] = useState<PendingWriteConfirm | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Advanced Expert Hex Accordion state
  const [showExpertHex, setShowExpertHex] = useState(false);
  const [expertEcuId, setExpertEcuId] = useState('BCM_C');
  const [expertDid, setExpertDid] = useState('0130');
  const [expertHex, setExpertHex] = useState('');
  const [expertLastReadHex, setExpertLastReadHex] = useState<string | null>(null);
  const [expertLastReadKey, setExpertLastReadKey] = useState<string | null>(null);

  // Accessible form element IDs
  const exactDiaId = useId();
  const axleSelectId = useId();
  const metricPresetId = useId();
  const metricWidthId = useId();
  const metricAspectId = useId();
  const metricRimId = useId();
  const frontPsiSliderId = useId();
  const rearPsiSliderId = useId();
  const expertEcuSelectId = useId();
  const expertDidInputId = useId();
  const expertHexInputId = useId();

  const reportFeedback = useCallback(
    (next: { ok: boolean; text: string }, toastTitle?: string) => {
      setFeedback(next);
      pushToast({
        tone: next.ok ? 'success' : 'warn',
        title: toastTitle || (next.ok ? 'Truck Mod Applied' : 'Mod Action Warning'),
        detail: next.text,
      });
    },
    [pushToast]
  );

  useEffect(() => {
    if (sleepCountdownSec === null || sleepCountdownSec <= 0) return;
    const t = setTimeout(() => {
      const next = sleepCountdownSec - 1;
      setSleepCountdownSec(next);
      if (next === 0) playAlertChime(false);
    }, 1000);
    return () => clearTimeout(t);
  }, [sleepCountdownSec]);

  // Strict diameter validation (26.0" – 44.0", finite)
  const parsedDiameterIn = useMemo(() => {
    const trimmed = diameterInput.trim();
    if (!trimmed) return null;
    const val = Number(trimmed);
    if (!Number.isFinite(val) || val < 26.0 || val > 44.0) return null;
    return val;
  }, [diameterInput]);

  const isDiameterValid = parsedDiameterIn !== null;
  const previewDiameterIn = parsedDiameterIn ?? syncedTruckDiameterIn ?? 31.46;

  const metricCalcDiameterIn = useMemo(() => {
    const w = Number(metricWidth);
    const a = Number(metricAspect);
    const r = Number(metricRim);
    if (
      !Number.isFinite(w) ||
      !Number.isFinite(a) ||
      !Number.isFinite(r) ||
      w < 155 ||
      w > 450 ||
      a < 30 ||
      a > 95 ||
      r < 15 ||
      r > 24
    ) {
      return null;
    }
    return Math.round(metricTireToDiameterIn(w, a, r) * 100) / 100;
  }, [metricWidth, metricAspect, metricRim]);

  const tireCalc = useMemo(
    () => calculateTireCircumferenceFromDiameter(previewDiameterIn, squatFactor),
    [previewDiameterIn, squatFactor]
  );

  // Use the truck's synced effective diameter as baseline when connected.
  // computeDrivetrainImpact multiplies stockDiameterIn by 0.97 internally, so divide by 0.97 to pass exact effective diameter.
  const drivetrainImpact = useMemo(
    () =>
      computeDrivetrainImpact({
        stockDiameterIn:
          syncedTruckDiameterIn !== null ? syncedTruckDiameterIn / 0.97 : undefined,
        newEffectiveDiameterIn: tireCalc.effectiveDiameterIn,
        axleRatio,
      }),
    [axleRatio, syncedTruckDiameterIn, tireCalc.effectiveDiameterIn]
  );

  // Sync current values from active BCM (`620->504` or `18DA40F1->18DAF140`) when connected
  const syncLiveBcmConfig = useCallback(async () => {
    if (!session) {
      setSyncedTruckDiameterIn(null);
      setSyncedTruckCircMm(null);
      setSyncedAxleRatio(null);
      setSyncedTpms(null);
      setSyncedLighting(null);
      setSyncedComfort(null);
      setSyncedLiveFeatures(null);
      return;
    }
    try {
      const readAll = async () => {
        const r0130 = await session.requestUds(bcmEcu, '220130', 1400);
        if (r0130.ok && r0130.bytes.length >= 9) {
          const payloadBytes = r0130.bytes.slice(3);
          const hex0130 = bytesToHex(payloadBytes);

          const decodedTire = decodeTireCircumferenceFromDid0130(hex0130);
          if (decodedTire) {
            setSyncedTruckCircMm(decodedTire.circumferenceMm);
            setSyncedTruckDiameterIn(decodedTire.effectiveDiameterIn);
            // Initialize input to the truck's actual programmed size (Exact loaded height) so we never overwrite stock tires with a hardcoded default
            const formattedDia = Number.isInteger(Math.round(decodedTire.effectiveDiameterIn * 100) / 10)
              ? decodedTire.effectiveDiameterIn.toFixed(1)
              : decodedTire.effectiveDiameterIn.toFixed(2);
            setDiameterInput(formattedDia);
            setSquatFactor(1.0);
          }

          const rawRatio = ((payloadBytes[2] << 8) | payloadBytes[3]) / 100;
          if (rawRatio >= 3.0 && rawRatio <= 5.5) {
            setAxleRatio(rawRatio);
            setSyncedAxleRatio(rawRatio);
          }

          let nextFront: number | null = null;
          let nextRear: number | null = null;
          if (payloadBytes[4] >= 12 && payloadBytes[4] <= 70) {
            nextFront = payloadBytes[4];
            setFrontPsi(payloadBytes[4]);
          }
          if (payloadBytes[5] >= 12 && payloadBytes[5] <= 70) {
            nextRear = payloadBytes[5];
            setRearPsi(payloadBytes[5]);
          }
          if (nextFront !== null && nextRear !== null) {
            setSyncedTpms({ front: nextFront, rear: nextRear });
          }
        }

        const r0131 = await session.requestUds(bcmEcu, '220131', 1400);
        if (r0131.ok && r0131.bytes.length >= 5) {
          const decodedLight = decodeLightingDid0131(bytesToHex(r0131.bytes.slice(3)));
          setLighting(decodedLight);
          setSyncedLighting(decodedLight);
        }

        const r0132 = await session.requestUds(bcmEcu, '220132', 1400);
        if (r0132.ok && r0132.bytes[0] === 0x62 && r0132.bytes.length >= 4) {
          const hex0132 = bytesToHex(r0132.bytes.slice(3));
          const decodedComfort = decodeComfortDid0132(hex0132);
          const decodedLive = decodeLiveFeatureConfig(hex0132);
          setComfort(decodedComfort);
          setSyncedComfort(decodedComfort);
          setLiveFeatures(decodedLive);
          setSyncedLiveFeatures(decodedLive);
        }
      };

      if (bcmEcu.bus === 'CAN_IHS' || bcmEcu.bits === 29) {
        await session.withBusSafetyRestore(bcmEcu.bus, bcmEcu.bits, readAll);
      } else {
        await readAll();
      }
    } catch {
      /* non-fatal on initial sync */
    }
  }, [bcmEcu, session]);

  useEffect(() => {
    syncLiveBcmConfig();
  }, [syncLiveBcmConfig]);

  // Strict VIN-scoped, simulator-isolated Factory Baseline filtering
  const matchingBcmBaselines = useMemo(
    () =>
      snapshots.filter(
        (s) =>
          s.isFactoryBaseline === true &&
          isSimulatedSnapshot(s) === isSim &&
          s.vin === currentVin &&
          s.txId === bcmEcu.txId
      ),
    [snapshots, isSim, currentVin, bcmEcu.txId]
  );

  const bcmBaselineSnapshot = matchingBcmBaselines[0] ?? null;

  const mergedFactoryBaselineDids = useMemo(() => {
    const merged: Record<string, string> = {};
    // Oldest factory baseline wins per DID (snapshots are ordered newest-first)
    for (const s of [...matchingBcmBaselines].reverse()) {
      Object.assign(merged, s.dids);
    }
    return merged;
  }, [matchingBcmBaselines]);

  const savedFactoryBlockCount = Object.keys(mergedFactoryBaselineDids).length;

  const hasBaselineForDid = useCallback(
    (didHex: string, txId = bcmEcu.txId): boolean => {
      const clean = didHex.toUpperCase();
      return snapshots.some(
        (s) =>
          s.isFactoryBaseline === true &&
          isSimulatedSnapshot(s) === isSim &&
          s.vin === currentVin &&
          s.txId === txId &&
          Boolean(s.dids[clean])
      );
    },
    [snapshots, isSim, currentVin, bcmEcu.txId]
  );

  // Fail closed when batteryVolts === null on real hardware
  const batteryOkForWrite = batteryVolts !== null ? batteryVolts >= 12.0 : isSim;

  const writeUnlocked =
    Boolean(session) &&
    canWriteThroughSgw(sgwState) &&
    batteryOkForWrite &&
    (speedMph === null || speedMph <= 0.5) &&
    !snifferRunning;

  const lockReason = !session
    ? 'Connect dongle + 12+8 cable (or tap "Launch 12+8 Demo" above) to write mods'
    : !canWriteThroughSgw(sgwState)
      ? simTransport
        ? 'Stock OBD (SGW In-Line) — switch Demo to 12+8 Cable or try experimental Software Unlock (0x27) below.'
        : 'SGW is blocking writes — plug in your 12+8 Bypass Cable and tap Re-Check Access, or try experimental Software Unlock (0x27).'
      : batteryVolts === null && !isSim
        ? 'Battery voltage unread — tap Re-Check Access below to verify >= 12.0V KOEO before writing.'
        : batteryVolts !== null && batteryVolts < 12.0
          ? `Battery low (${batteryVolts.toFixed(1)}V < 12.0V KOEO) — put on a charger before writing.`
          : speedMph !== null && speedMph > 0.5
            ? 'Vehicle must be stationary (0 MPH)'
            : snifferRunning
              ? 'Stop the passive CAN sniffer on Backups & Lab before writing mods'
              : null;

  // Live preflight evaluation inside ConfirmDialog (always fails closed if batteryVolts === null on real hardware!)
  const liveWritePrechecks = useMemo((): ConfirmPrecheck[] => {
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
    if (pendingConfirm) {
      list.push({
        label: pendingConfirm.hasExistingBackup
          ? 'Factory Stock Baseline Saved in Vault (1-Tap Restore Ready)'
          : 'Auto-Backup Armed (Saves Stock Bytes Before Writing)',
        passed: true,
      });
    }
    return list;
  }, [session, sgwState, batteryVolts, speedMph, snifferRunning, pendingConfirm]);

  const handleConfirmExecute = async () => {
    if (!pendingConfirm) return;
    setConfirmBusy(true);
    try {
      await pendingConfirm.onExecute();
      setPendingConfirm(null);
    } finally {
      setConfirmBusy(false);
    }
  };

  // Download full Vault JSON backup right from Truck Mods
  const handleDownloadBackupJson = async () => {
    try {
      const json = await exportVaultJson();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `gladiator-pilot-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      pushToast({
        tone: 'success',
        title: 'Backup JSON Downloaded',
        detail: `Saved ${snapshots.length} Vault snapshot(s) + macros to disk.`,
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Backup Export Failed',
        detail: (err as Error).message,
      });
    }
  };

  // --- WRITE HANDLERS (ALL ROUTED THROUGH <ConfirmDialog>) ---

  const requestApplyTireAndAxle = () => {
    if (!session) return;
    if (tireApplyScope !== 'gear' && !isDiameterValid) return;

    const diffs: ConfirmDiffRow[] = [];
    if (tireApplyScope === 'both' || tireApplyScope === 'tire') {
      const unchanged = syncedTruckCircMm !== null && syncedTruckCircMm === tireCalc.circumferenceMm;
      diffs.push({
        label: 'Tire Size (DID 0x0130 B0–B1)',
        before:
          syncedTruckDiameterIn !== null && syncedTruckCircMm !== null
            ? `${syncedTruckDiameterIn.toFixed(1)}" (${syncedTruckCircMm} mm)`
            : 'Current ECU value',
        after: `${tireCalc.effectiveDiameterIn.toFixed(1)}" eff. (${tireCalc.circumferenceMm} mm · ${tireCalc.hex16BigEndian})${unchanged ? ' (unchanged)' : ''}`,
      });
    }
    if (tireApplyScope === 'both' || tireApplyScope === 'gear') {
      const unchanged = syncedAxleRatio !== null && Math.abs(syncedAxleRatio - axleRatio) < 0.005;
      diffs.push({
        label: 'Axle Gear Ratio (DID 0x0130 B2–B3)',
        before: syncedAxleRatio !== null ? syncedAxleRatio.toFixed(2) : 'Current ECU value',
        after: `${axleRatio.toFixed(2)} (${encodeAxleRatioHex16(axleRatio).hex16BigEndian})${unchanged ? ' (unchanged)' : ''}`,
      });
    }

    const scopeLabel =
      tireApplyScope === 'tire'
        ? `Tire Size (${previewDiameterIn.toFixed(1)}")`
        : tireApplyScope === 'gear'
          ? `Axle Ratio (${axleRatio.toFixed(2)})`
          : `Tire Size (${previewDiameterIn.toFixed(1)}") & Axle Ratio (${axleRatio.toFixed(2)})`;

    setPendingConfirm({
      key: 'tire',
      title: `Write ${scopeLabel} to ${bcmEcu.shortName}?`,
      description:
        'Surgically patches selected bytes of BCM DID 0x0130 via UDS 0x2E with automatic stock backup and 0x22 read-back verification.',
      tone: 'warning',
      confirmLabel:
        tireApplyScope === 'tire'
          ? 'Write Tire Size'
          : tireApplyScope === 'gear'
            ? 'Write Axle Ratio'
            : 'Write Tire & Axle',
      diffs,
      hasExistingBackup: hasBaselineForDid('0130'),
      onExecute: async () => {
        setBusyCard('tire');
        setFeedback(null);
        try {
          const tireBytes = hexToBytes(tireCalc.hex16BigEndian);
          const axleBytes = hexToBytes(encodeAxleRatioHex16(axleRatio).hex16BigEndian);
          const res = await autoBackupAndApplyDid({
            session,
            ecu: bcmEcu,
            didHex: '0130',
            vin: currentVin,
            isSimulated: isSim,
            existingSnapshots: snapshots,
            transform: (cur) => {
              let next = cur;
              if (tireApplyScope === 'both' || tireApplyScope === 'tire') {
                next = applySurgicalBytePatch(next, 0, tireBytes);
              }
              if (tireApplyScope === 'both' || tireApplyScope === 'gear') {
                next = applySurgicalBytePatch(next, 2, axleBytes);
              }
              return next;
            },
          });
          await refreshVault();
          if (res.ok) {
            if (tireApplyScope === 'both' || tireApplyScope === 'tire') {
              setSyncedTruckCircMm(tireCalc.circumferenceMm);
              setSyncedTruckDiameterIn(tireCalc.effectiveDiameterIn);
              setShowAbsRelearnPrompt(true);
            }
            if (tireApplyScope === 'both' || tireApplyScope === 'gear') {
              setSyncedAxleRatio(axleRatio);
            }
            setSleepCountdownSec(60);
          }
          reportFeedback(
            { ok: res.ok, text: res.detail },
            res.ok ? `${scopeLabel} Saved` : 'Tire/Axle Write Failed'
          );
        } finally {
          setBusyCard(null);
        }
      },
    });
  };

  const requestApplyQuickProfile = (profile: QuickModProfile) => {
    if (!session) return;
    const diffs: ConfirmDiffRow[] = [
      {
        label: 'TPMS Thresholds (DID 0x0130)',
        before: syncedTpms ? `F ${syncedTpms.front} / R ${syncedTpms.rear} PSI` : `F ${frontPsi} / R ${rearPsi} PSI`,
        after: `F ${profile.tpmsFrontPsi} / R ${profile.tpmsRearPsi} PSI`,
      },
      {
        label: 'Fogs ON w/ High Beams (DID 0x0131)',
        before: (syncedLighting?.fogDropOutDisable ?? lighting.fogDropOutDisable) ? 'ON (No Drop-Out)' : 'Stock (Drop-Out)',
        after: profile.fogDropOutDisable ? 'ON (No Drop-Out)' : 'Stock (Drop-Out)',
      },
      {
        label: 'Seatbelt Chime (DID 0x0132)',
        before: (syncedComfort?.seatbeltChimeDisabled ?? comfort.seatbeltChimeDisabled) ? 'Silenced' : 'Stock Chime ON',
        after: profile.seatbeltChimeDisabled ? 'Silenced' : 'Stock Chime ON',
      },
    ];

    setPendingConfirm({
      key: `profile-${profile.id}`,
      title: `Apply "${profile.label}" Profile?`,
      description:
        'Writes TPMS thresholds (0x0130), Fog High-Beam Drop-Out (0x0131), and Seatbelt Chime (0x0132) sequentially while preserving all other LED, Aux, and tire settings.',
      tone: 'warning',
      confirmLabel: `Apply ${profile.label}`,
      diffs,
      hasExistingBackup:
        hasBaselineForDid('0130') && hasBaselineForDid('0131') && hasBaselineForDid('0132'),
      onExecute: async () => {
        setBusyCard(`profile-${profile.id}`);
        setFeedback(null);
        try {
          const results: Array<{ did: string; ok: boolean; detail: string }> = [];

          // 1. TPMS (0x0130 bytes 4-5)
          const rTpms = await autoBackupAndApplyDid({
            session,
            ecu: bcmEcu,
            didHex: '0130',
            vin: currentVin,
            isSimulated: isSim,
            existingSnapshots: snapshots,
            transform: (cur) =>
              applySurgicalBytePatch(cur, 4, [
                profile.tpmsFrontPsi & 0xff,
                profile.tpmsRearPsi & 0xff,
              ]),
          });
          results.push({ did: '0x0130 (TPMS)', ok: rTpms.ok, detail: rTpms.detail });

          // 2. Fog Drop-Out (0x0131 — preserve all other LED flags!)
          const rFog = await autoBackupAndApplyDid({
            session,
            ecu: bcmEcu,
            didHex: '0131',
            vin: currentVin,
            isSimulated: isSim,
            existingSnapshots: snapshots,
            transform: (cur) => {
              const liveLight = decodeLightingDid0131(cur);
              return encodeLightingDid0131(cur, {
                ...liveLight,
                fogDropOutDisable: profile.fogDropOutDisable,
              });
            },
          });
          results.push({ did: '0x0131 (Fogs)', ok: rFog.ok, detail: rFog.detail });

          // 3. Seatbelt Chime (0x0132 — preserve all other Aux/Splash/Cam/Live flags!)
          const rChime = await autoBackupAndApplyDid({
            session,
            ecu: bcmEcu,
            didHex: '0132',
            vin: currentVin,
            isSimulated: isSim,
            existingSnapshots: snapshots,
            transform: (cur) => {
              const liveComfort = decodeComfortDid0132(cur);
              return encodeComfortDid0132(cur, {
                ...liveComfort,
                seatbeltChimeDisabled: profile.seatbeltChimeDisabled,
              });
            },
          });
          results.push({ did: '0x0132 (Chime)', ok: rChime.ok, detail: rChime.detail });

          await refreshVault();
          await syncLiveBcmConfig();

          const succeeded = results.filter((r) => r.ok).map((r) => r.did);
          const failed = results.filter((r) => !r.ok);

          if (failed.length === 0) {
            setSleepCountdownSec(60);
            reportFeedback(
              {
                ok: true,
                text: `Applied "${profile.label}" profile across ${succeeded.join(', ')}.`,
              },
              `${profile.label} Profile Active`
            );
          } else {
            reportFeedback(
              {
                ok: false,
                text: `Partial "${profile.label}" apply — Succeeded: ${succeeded.length ? succeeded.join(', ') : 'none'} · Failed: ${failed.map((f) => `${f.did} (${f.detail})`).join('; ')}`,
              },
              `${profile.label} Partially Applied`
            );
          }
        } finally {
          setBusyCard(null);
        }
      },
    });
  };

  const requestApplyTpms = () => {
    if (!session) return;
    const diffs: ConfirmDiffRow[] = [
      {
        label: 'Front Axle Alert (DID 0x0130 B4)',
        before: syncedTpms ? `${syncedTpms.front} PSI` : 'Current ECU value',
        after: `${frontPsi} PSI`,
      },
      {
        label: 'Rear Axle Alert (DID 0x0130 B5)',
        before: syncedTpms ? `${syncedTpms.rear} PSI` : 'Current ECU value',
        after: `${rearPsi} PSI`,
      },
    ];
    if (frontPsi < 25 || rearPsi < 25) {
      diffs.push({
        label: 'Trail Air-Down Note',
        before: 'Low threshold (< 25 PSI)',
        after: 'Re-inflate before highway driving',
      });
    }

    setPendingConfirm({
      key: 'tpms',
      title: `Write TPMS Thresholds (${frontPsi}/${rearPsi} PSI)?`,
      description:
        'Surgically updates Front & Rear TPMS alert thresholds in BCM DID 0x0130 bytes 4–5 via UDS 0x2E without altering tire size or axle ratio.',
      tone: 'warning',
      confirmLabel: `Write ${frontPsi}/${rearPsi} PSI`,
      diffs,
      hasExistingBackup: hasBaselineForDid('0130'),
      onExecute: async () => {
        setBusyCard('tpms');
        setFeedback(null);
        try {
          const res = await autoBackupAndApplyDid({
            session,
            ecu: bcmEcu,
            didHex: '0130',
            vin: currentVin,
            isSimulated: isSim,
            existingSnapshots: snapshots,
            transform: (cur) => applySurgicalBytePatch(cur, 4, [frontPsi & 0xff, rearPsi & 0xff]),
          });
          await refreshVault();
          if (res.ok) {
            setSyncedTpms({ front: frontPsi, rear: rearPsi });
            setSleepCountdownSec(60);
          }
          reportFeedback(
            { ok: res.ok, text: res.detail },
            res.ok ? `TPMS ${frontPsi}/${rearPsi} PSI Saved` : 'TPMS Write Failed'
          );
        } finally {
          setBusyCard(null);
        }
      },
    });
  };

  const requestApplyLighting = () => {
    if (!session) return;
    const prev = syncedLighting;
    const flagRows: Array<{ label: string; before: boolean | null; after: boolean }> = [
      { label: 'LED Headlights', before: prev?.ledHeadlamps ?? null, after: lighting.ledHeadlamps },
      { label: 'LED Fog Lights', before: prev?.ledFogLamps ?? null, after: lighting.ledFogLamps },
      {
        label: 'Fogs ON w/ High Beams',
        before: prev?.fogDropOutDisable ?? null,
        after: lighting.fogDropOutDisable,
      },
      {
        label: 'LED Turn Signals',
        before: prev?.ledFrontTurns ?? null,
        after: lighting.ledFrontTurns,
      },
      { label: 'LED Tail Lights', before: prev?.ledTailLamps ?? null, after: lighting.ledTailLamps },
      {
        label: 'Halo / Dedicated DRL',
        before: prev?.dedicatedDrl ?? null,
        after: lighting.dedicatedDrl,
      },
    ];
    const changed = flagRows.filter((r) => r.before === null || r.before !== r.after);
    const diffs: ConfirmDiffRow[] = (changed.length > 0 ? changed : flagRows).map((r) => ({
      label: r.label,
      before: r.before === null ? 'Current ECU' : r.before ? 'ON' : 'OFF',
      after: `${r.after ? 'ON' : 'OFF'}${r.before === r.after ? ' (unchanged)' : ''}`,
    }));

    setPendingConfirm({
      key: 'lighting',
      title: `Write LED & Trail Lighting to ${bcmEcu.shortName}?`,
      description:
        'Patches lighting bitflags in BCM DID 0x0131 via UDS 0x2E with automatic stock backup and 0x22 read-back verification.',
      tone: 'warning',
      confirmLabel: 'Write Lighting Setup',
      diffs,
      hasExistingBackup: hasBaselineForDid('0131'),
      onExecute: async () => {
        setBusyCard('lighting');
        setFeedback(null);
        try {
          const res = await autoBackupAndApplyDid({
            session,
            ecu: bcmEcu,
            didHex: '0131',
            vin: currentVin,
            isSimulated: isSim,
            existingSnapshots: snapshots,
            transform: (cur) => encodeLightingDid0131(cur, lighting),
          });
          await refreshVault();
          if (res.ok) {
            if (res.newHex) {
              const decoded = decodeLightingDid0131(res.newHex);
              setLighting(decoded);
              setSyncedLighting(decoded);
            } else {
              setSyncedLighting(lighting);
            }
            setSleepCountdownSec(60);
          }
          reportFeedback(
            { ok: res.ok, text: res.detail },
            res.ok ? 'Lighting Setup Saved' : 'Lighting Write Failed'
          );
        } finally {
          setBusyCard(null);
        }
      },
    });
  };

  const requestApplyComfort = () => {
    if (!session) return;
    const prev = syncedComfort;
    const diffs: ConfirmDiffRow[] = [
      {
        label: 'OEM 4-Switch Aux Bank',
        before: prev ? (prev.auxSwitchBankEnabled ? 'ON' : 'OFF') : 'Current ECU',
        after: comfort.auxSwitchBankEnabled ? 'ON' : 'OFF',
      },
      {
        label: 'Aux 1–4 Mode / Power',
        before: prev
          ? [0, 1, 2, 3]
              .map(
                (i) =>
                  `A${i + 1}:${prev.auxMomentary[i] ? 'Mom' : 'Lat'}/${prev.auxBatteryPowered[i] ? 'Bat' : 'Ign'}`
              )
              .join(' ')
          : 'Current ECU',
        after: [0, 1, 2, 3]
          .map(
            (i) =>
              `A${i + 1}:${comfort.auxMomentary[i] ? 'Mom' : 'Lat'}/${comfort.auxBatteryPowered[i] ? 'Bat' : 'Ign'}`
          )
          .join(' '),
      },
      {
        label: 'Trail Seatbelt Chime',
        before: prev ? (prev.seatbeltChimeDisabled ? 'Silenced' : 'Stock ON') : 'Current ECU',
        after: comfort.seatbeltChimeDisabled ? 'Silenced' : 'Stock ON',
      },
      {
        label: 'Front / Cargo Camera Input',
        before: prev ? (prev.cargoCamEnabled ? 'Unlocked' : 'Stock') : 'Current ECU',
        after: comfort.cargoCamEnabled ? 'Unlocked' : 'Stock',
      },
      {
        label: 'Boot Splash Theme',
        before: prev ? getSplashThemeLabel(prev.splashThemeId) : 'Current ECU',
        after: getSplashThemeLabel(comfort.splashThemeId),
      },
    ];

    setPendingConfirm({
      key: 'comfort',
      title: `Write Aux & Convenience Setup (DID 0x0132)?`,
      description:
        'Writes community-inferred BCM DID 0x0132 comfort, Aux 1–4, camera input, and splash theme bits via UDS 0x2E with automatic stock backup.',
      tone: 'warning',
      confirmLabel: 'Write Aux & Convenience',
      diffs,
      hasExistingBackup: hasBaselineForDid('0132'),
      onExecute: async () => {
        setBusyCard('comfort');
        setFeedback(null);
        try {
          const res = await autoBackupAndApplyDid({
            session,
            ecu: bcmEcu,
            didHex: '0132',
            vin: currentVin,
            isSimulated: isSim,
            existingSnapshots: snapshots,
            transform: (cur) => encodeComfortDid0132(cur, comfort),
          });
          if (res.ok && res.newHex) {
            const decoded = decodeComfortDid0132(res.newHex);
            setComfort(decoded);
            setSyncedComfort(decoded);
          }
          await refreshVault();
          if (res.ok) setSleepCountdownSec(60);
          reportFeedback(
            { ok: res.ok, text: res.detail },
            res.ok ? 'Aux & Convenience Saved' : 'Convenience Write Failed'
          );
        } finally {
          setBusyCard(null);
        }
      },
    });
  };

  const requestApplyLiveFeatures = () => {
    if (!session) return;
    const prev = syncedLiveFeatures;
    const diffs: ConfirmDiffRow[] = [
      {
        label: 'TurnCam Config (0x0132 B6.0)',
        before: prev ? (prev.turnCamEnabled ? 'Enabled' : 'Disabled') : 'Current ECU',
        after: liveFeatures.turnCamEnabled ? 'Enabled' : 'Disabled',
      },
      {
        label: 'Nav-in-Motion Config (0x0132 B6.1)',
        before: prev ? (prev.navInMotionEnabled ? 'Enabled' : 'Disabled') : 'Current ECU',
        after: liveFeatures.navInMotionEnabled ? 'Enabled' : 'Disabled',
      },
    ];

    setPendingConfirm({
      key: 'live',
      title: 'Save TurnCam / Nav-in-Motion Config (DID 0x0132)?',
      description:
        'Writes persistent config bits in BCM DID 0x0132 byte 6 (and clears byte 7 status bits for any disabled feature). Live re-assertion while driving still requires Step 2 Live Sender.',
      tone: 'warning',
      confirmLabel: 'Save Live Feature Config',
      diffs,
      hasExistingBackup: hasBaselineForDid('0132'),
      onExecute: async () => {
        setBusyCard('live');
        setFeedback(null);
        try {
          const res = await autoBackupAndApplyDid({
            session,
            ecu: bcmEcu,
            didHex: '0132',
            vin: currentVin,
            isSimulated: isSim,
            existingSnapshots: snapshots,
            transform: (cur) =>
              encodeLiveFeatureConfig(cur, liveFeatures, { allowPad: Boolean(simTransport) }),
          });
          if (res.ok && res.newHex) {
            const decoded = decodeLiveFeatureConfig(res.newHex);
            setLiveFeatures(decoded);
            setSyncedLiveFeatures(decoded);
          }
          await refreshVault();
          if (res.ok) setSleepCountdownSec(60);
          reportFeedback(
            { ok: res.ok, text: res.detail },
            res.ok ? 'Live Feature Config Saved' : 'Live Feature Write Failed'
          );
        } finally {
          setBusyCard(null);
        }
      },
    });
  };

  const requestRestoreAllStock = () => {
    if (!session) return;
    const didEntries = Object.entries(mergedFactoryBaselineDids);
    if (!bcmBaselineSnapshot || didEntries.length === 0) {
      reportFeedback(
        {
          ok: false,
          text: `No Factory Baseline found for VIN ${currentVin} on ${bcmEcu.shortName}. Apply a mod (auto-backup runs first) or capture an As-Built snapshot on Backups & Lab.`,
        },
        'No Factory Baseline Found'
      );
      return;
    }

    const diffs: ConfirmDiffRow[] = didEntries.map(([did, stockHex]) => ({
      label: `BCM DID 0x${did}`,
      before: 'Current modified bytes',
      after: `Stock: ${stockHex}`,
    }));

    setPendingConfirm({
      key: 'restore',
      title: `Restore ${didEntries.length} Factory Stock Block(s)?`,
      description: `Compares live ${bcmEcu.shortName} bytes against your VIN-scoped Factory Baseline (${isSim ? 'Demo Truck' : `VIN ${currentVin}`}) and writes back ONLY blocks that differ.`,
      tone: 'warning',
      confirmLabel: 'Restore All to Stock',
      diffs,
      hasExistingBackup: true,
      onExecute: async () => {
        setBusyCard('restore');
        setFeedback(null);
        try {
          // Re-verify strict VIN + simulator + baseline isolation right at execution time
          const freshSnaps = snapshots.filter(
            (s) =>
              s.isFactoryBaseline === true &&
              isSimulatedSnapshot(s) === isSim &&
              s.vin === currentVin &&
              s.txId === bcmEcu.txId
          );
          const mergedDids: Record<string, string> = {};
          for (const s of [...freshSnaps].reverse()) {
            Object.assign(mergedDids, s.dids);
          }

          if (Object.keys(mergedDids).length === 0) {
            reportFeedback(
              {
                ok: false,
                text: `No Factory Baseline found for this VIN (${currentVin}). Restore aborted.`,
              },
              'No Factory Baseline Found'
            );
            return;
          }

          const outcomes = await restoreSnapshotToEcu(session, bcmEcu, {
            ...bcmBaselineSnapshot,
            dids: mergedDids,
          });

          await syncLiveBcmConfig();

          if (outcomes.length === 0) {
            reportFeedback(
              {
                ok: true,
                text: `Truck already matches all ${Object.keys(mergedDids).length} saved Factory Stock block(s) for VIN ${currentVin}.`,
              },
              'Already Matches Factory Stock'
            );
          } else {
            const succeeded = outcomes.filter((o) => o.ok);
            const failed = outcomes.filter((o) => !o.ok);
            if (failed.length === 0) {
              setSleepCountdownSec(60);
              setShowAbsRelearnPrompt(succeeded.some((o) => o.didHex.toUpperCase() === '0130'));
              reportFeedback(
                {
                  ok: true,
                  text: `Restored ${succeeded.length} configuration block(s) (${succeeded.map((o) => `0x${o.didHex}`).join(', ')}) back to Factory Stock!`,
                },
                'Restored to Factory Stock'
              );
            } else {
              reportFeedback(
                {
                  ok: false,
                  text: `Partial Factory Restore — Succeeded: ${
                    succeeded.length > 0 ? succeeded.map((o) => `0x${o.didHex}`).join(', ') : 'none'
                  } · Failed: ${failed.map((f) => `0x${f.didHex} (${f.detail})`).join('; ')}`,
                },
                'Partial Restore — Check Failures'
              );
            }
          }
        } finally {
          setBusyCard(null);
        }
      },
    });
  };

  // Expert Hex read/write helpers & strict validation
  const cleanExpertDid = expertDid.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  const expertDidValid = cleanExpertDid.length === 4;
  const expertHexValid = isValidEvenHex(expertHex);
  const expertEcu = useMemo(() => findModuleById(expertEcuId), [expertEcuId]);
  const isSafetyCriticalExpertEcu = SAFETY_CRITICAL_ECU_IDS.has(expertEcuId);
  const isExpertPcmLocked = expertEcuId === 'PCM';
  const expertKey = `${expertEcuId}:${cleanExpertDid}`;
  const expertMatchesLastRead = expertLastReadKey === expertKey && expertLastReadHex !== null;
  const expertPrevByteLen = expertMatchesLastRead ? hexToBytes(expertLastReadHex!).length : null;
  const expertCurrByteLen = expertHexValid ? hexToBytes(expertHex).length : 0;
  const expertByteLenChanged =
    expertPrevByteLen !== null && expertHexValid && expertCurrByteLen !== expertPrevByteLen;

  const handleExpertRead = async () => {
    if (!session || !expertDidValid || snifferRunning || busyCard !== null) return;
    setBusyCard('expert-read');
    try {
      const readFn = () => session.requestUds(expertEcu, `22${cleanExpertDid}`, 1600);
      const r =
        expertEcu.bus === 'CAN_IHS' || expertEcu.bits === 29
          ? await session.withBusSafetyRestore(expertEcu.bus, expertEcu.bits, readFn)
          : await readFn();
      if (r.ok && r.bytes.length >= 4 && r.bytes[0] === 0x62) {
        const hex = bytesToHex(r.bytes.slice(3));
        setExpertHex(hex);
        setExpertLastReadHex(hex);
        setExpertLastReadKey(`${expertEcuId}:${cleanExpertDid}`);
        reportFeedback(
          { ok: true, text: `Read ${expertEcu.shortName} DID 0x${cleanExpertDid}: ${hex}` },
          `Read 0x${cleanExpertDid} OK`
        );
      } else {
        reportFeedback(
          { ok: false, text: `Read 0x22 ${cleanExpertDid}: ${r.errorReason || 'No data'}` },
          `Read 0x${cleanExpertDid} Failed`
        );
      }
    } finally {
      setBusyCard(null);
    }
  };

  const requestExpertWrite = () => {
    if (!session || !expertDidValid || !expertHexValid || isExpertPcmLocked) return;
    const normalizedPayload = bytesToHex(hexToBytes(expertHex));
    const diffs: ConfirmDiffRow[] = [
      {
        label: `Target ECU & DID`,
        before: `${expertEcu.shortName} (${expertEcu.txId}→${expertEcu.rxId})`,
        after: `DID 0x${cleanExpertDid} (${expertCurrByteLen} bytes)`,
      },
      {
        label: 'Raw DID Bytes',
        before: expertMatchesLastRead ? expertLastReadHex! : 'Not read via 0x22 first',
        after: normalizedPayload,
      },
    ];
    if (expertByteLenChanged) {
      diffs.push({
        label: 'Byte Length Warning',
        before: `${expertPrevByteLen} bytes (last 0x22 read)`,
        after: `${expertCurrByteLen} bytes (MISMATCH — risky!)`,
      });
    }

    setPendingConfirm({
      key: 'expert',
      title: isSafetyCriticalExpertEcu
        ? `SAFETY-CRITICAL WRITE: ${expertEcu.shortName} DID 0x${cleanExpertDid}`
        : `Raw UDS 0x2E Write: ${expertEcu.shortName} DID 0x${cleanExpertDid}`,
      description: isSafetyCriticalExpertEcu
        ? `${expertEcu.fullName} is a safety-critical module (${expertEcu.id}). Incorrect raw hex can trigger permanent faults or disable airbags/brakes/steering. Type the phrase below to confirm.`
        : 'Writes raw hex payload directly via UDS 0x2E with automatic pre-write stock backup and 0x22 read-back verification.',
      tone: isSafetyCriticalExpertEcu || expertByteLenChanged ? 'danger' : 'warning',
      confirmLabel: `Write 0x${cleanExpertDid} to ${expertEcu.shortName}`,
      diffs,
      requireTypedPhrase: isSafetyCriticalExpertEcu ? `WRITE ${expertEcu.id}` : undefined,
      hasExistingBackup: hasBaselineForDid(cleanExpertDid, expertEcu.txId),
      onExecute: async () => {
        setBusyCard('expert');
        setFeedback(null);
        try {
          const res = await autoBackupAndApplyDid({
            session,
            ecu: expertEcu,
            didHex: cleanExpertDid,
            vin: currentVin,
            isSimulated: isSim,
            existingSnapshots: snapshots,
            transform: () => normalizedPayload,
          });
          await refreshVault();
          if (res.ok && res.newHex) {
            setExpertHex(res.newHex);
            setExpertLastReadHex(res.newHex);
            setExpertLastReadKey(`${expertEcuId}:${cleanExpertDid}`);
            if (expertEcu.txId === bcmEcu.txId) {
              setSleepCountdownSec(60);
              await syncLiveBcmConfig();
            }
          }
          reportFeedback(
            { ok: res.ok, text: res.detail },
            res.ok ? `DID 0x${cleanExpertDid} Written` : `DID 0x${cleanExpertDid} Write Failed`
          );
        } finally {
          setBusyCard(null);
        }
      },
    });
  };

  // Helper checks for Aux drain warning, TPMS highway warning, and Live Sender readiness
  const alwaysHotAuxNumbers = [0, 1, 2, 3]
    .filter((i) => comfort.auxBatteryPowered?.[i])
    .map((i) => `Aux ${i + 1}`);

  const hasAnyLiveFeatureSelected =
    liveFeatures.turnCamEnabled || liveFeatures.navInMotionEnabled;
  const hasAnyLiveFeatureOnTruck = syncedLiveFeatures
    ? syncedLiveFeatures.turnCamEnabled || syncedLiveFeatures.navInMotionEnabled
    : hasAnyLiveFeatureSelected;
  const liveFeaturesUnsaved =
    syncedLiveFeatures !== null &&
    (syncedLiveFeatures.turnCamEnabled !== liveFeatures.turnCamEnabled ||
      syncedLiveFeatures.navInMotionEnabled !== liveFeatures.navInMotionEnabled);

  const canEnableLiveSender =
    Boolean(session) &&
    canWriteThroughSgw(sgwState) &&
    !snifferRunning &&
    (hasAnyLiveFeatureOnTruck || hasAnyLiveFeatureSelected);

  const liveSenderBadge = useMemo(() => {
    if (!liveSenderOn) {
      return { label: 'IDLE', cls: 'border-slate-700 bg-slate-900 text-slate-300' };
    }
    const st = liveSenderStatus?.state;
    if (st === 'synced') {
      return { label: 'ACTIVE', cls: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200' };
    }
    if (st === 'paused_sniffer' || st === 'waiting_prereq') {
      return { label: 'PAUSED', cls: 'border-amber-500/50 bg-amber-500/15 text-amber-200' };
    }
    if (st === 'error') {
      return { label: 'ERROR', cls: 'border-red-500/50 bg-red-500/15 text-red-200' };
    }
    return { label: 'IDLE', cls: 'border-sky-500/45 bg-sky-500/15 text-sky-200' };
  }, [liveSenderOn, liveSenderStatus?.state]);

  // SVG scale for visual stock/current vs new tire circle
  const stockRefDia = syncedTruckDiameterIn ?? 31.46;
  const stockR = 34;
  const newR = Math.min(54, Math.max(26, Math.round((tireCalc.effectiveDiameterIn / stockRefDia) * stockR)));

  const tireApplyDisabled =
    !writeUnlocked || busyCard !== null || (tireApplyScope !== 'gear' && !isDiameterValid);

  return (
    <div className="space-y-5">
      <OfflineLinkBanner />

      {/* Top Safety, Backup Trust, SGW Recovery & 1-Tap Stock Restore Bar */}
      <div className="uconnect-card rounded-2xl border border-slate-800/90 px-5 py-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldCheck
              className={`mt-0.5 h-5 w-5 shrink-0 ${
                writeUnlocked ? 'text-emerald-400' : 'text-amber-400'
              }`}
            />
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-slate-100">
                  {writeUnlocked
                    ? 'Ready to Customize — Automatic Factory Backup Active'
                    : 'Preview Mode — Calculators Active'}
                </span>
                <span className="rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-300">
                  {savedFactoryBlockCount} factory block{savedFactoryBlockCount === 1 ? '' : 's'}{' '}
                  saved ({isSim ? 'Demo' : vin ? `VIN …${vin.slice(-6)}` : 'Current VIN'})
                </span>
              </div>
              <div className="text-xs text-slate-300">
                {lockReason ||
                  'Original factory bytes are backed up automatically before every change and verified by 0x22 read-back.'}
              </div>
              <div className="text-xs text-slate-400">
                Backups live in browser IndexedDB until exported — download a JSON copy to keep an
                off-device recovery file.
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadBackupJson}
              className="flex min-h-[44px] items-center gap-2 rounded-xl border border-sky-500/45 bg-sky-500/15 px-3.5 py-2 text-xs font-bold text-sky-100 transition hover:bg-sky-500/25"
            >
              <Download className="h-4 w-4 text-sky-300" />
              Download Backup JSON
            </button>

            <button
              type="button"
              onClick={() => setSleepCountdownSec((s) => (s && s > 0 ? null : 60))}
              title="Start 60-second FCA BCM bus-sleep countdown so new tire/lighting settings latch cleanly"
              className="flex min-h-[44px] items-center gap-2 rounded-xl border border-orange-500/45 bg-orange-500/15 px-3.5 py-2 text-xs font-bold text-orange-200 transition hover:bg-orange-500/25"
            >
              <Timer className="h-4 w-4 text-orange-400" />
              {sleepCountdownSec !== null && sleepCountdownSec > 0
                ? `BCM Sleep: ${sleepCountdownSec}s`
                : '60s BCM Latch Timer'}
            </button>

            {bcmBaselineSnapshot && (
              <button
                type="button"
                onClick={requestRestoreAllStock}
                disabled={!writeUnlocked || busyCard !== null}
                className="flex min-h-[44px] items-center gap-2 rounded-xl border border-emerald-500/45 bg-emerald-500/15 px-4 py-2 text-xs font-bold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-40"
              >
                <RotateCcw className="h-4 w-4" />
                {busyCard === 'restore'
                  ? 'Restoring Stock...'
                  : `1-Tap Restore Stock (${savedFactoryBlockCount})`}
              </button>
            )}
          </div>
        </div>

        {/* Inline SGW / Voltage Recovery Actions (replaces nonexistent "Re-Probe SGW in top bar" copy) */}
        {session && (!canWriteThroughSgw(sgwState) || (batteryVolts === null && !isSim) || (batteryVolts !== null && batteryVolts < 12.0)) && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-3">
            <button
              type="button"
              onClick={reprobeSgw}
              disabled={probingSgw || snifferRunning}
              className="flex min-h-[44px] items-center gap-2 rounded-xl border border-amber-500/50 bg-amber-500/15 px-3.5 text-xs font-bold text-amber-100 transition hover:bg-amber-500/25 disabled:opacity-40"
            >
              <RefreshCw className={`h-4 w-4 ${probingSgw ? 'animate-spin' : ''}`} />
              {probingSgw ? 'Checking Access...' : 'Re-Check Access'}
            </button>

            {!canWriteThroughSgw(sgwState) && (
              <button
                type="button"
                onClick={attemptSoftwareSgwUnlock}
                disabled={probingSgw || snifferRunning}
                className="flex min-h-[44px] items-center gap-2 rounded-xl border border-sky-500/50 bg-sky-500/15 px-3.5 text-xs font-bold text-sky-100 transition hover:bg-sky-500/25 disabled:opacity-40"
              >
                <KeyRound className="h-4 w-4" />
                Try Experimental Software Unlock (0x27)
              </button>
            )}

            {simTransport && !canWriteThroughSgw(sgwState) && (
              <button
                type="button"
                onClick={() => setSimulatorBypass(true)}
                disabled={probingSgw}
                className="flex min-h-[44px] items-center gap-2 rounded-xl border border-emerald-500/50 bg-emerald-500/15 px-3.5 text-xs font-bold text-emerald-100 transition hover:bg-emerald-500/25 disabled:opacity-40"
              >
                Switch Demo to 12+8 Cable
              </button>
            )}
          </div>
        )}
      </div>

      {/* 60s BCM Sleep Countdown & Post-Tire ABS Re-Learn Next Step */}
      {sleepCountdownSec !== null && (
        <div className="uconnect-card rounded-2xl border border-orange-500/50 bg-gradient-to-r from-orange-950/35 via-slate-900/90 to-slate-900/90 p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-orange-300">
              {sleepCountdownSec === 0 && (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              )}
              <span>
                {sleepCountdownSec > 0
                  ? `FCA BCM Bus-Sleep Reboot Procedure (${sleepCountdownSec}s remaining)`
                  : '60s Bus Sleep Complete — Safe to Cycle Ignition ON!'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setSleepCountdownSec(null);
                setShowAbsRelearnPrompt(false);
              }}
              className="min-h-[36px] rounded-lg px-2.5 text-xs font-semibold text-slate-300 hover:bg-slate-800 hover:text-slate-100"
            >
              Dismiss
            </button>
          </div>
          <div className="text-xs text-slate-300">
            1. Turn Ignition <strong>OFF</strong> · 2. Open &amp; close driver door once · 3. Wait
            for cluster screen blackout until timer reaches <strong>0s</strong> so ABS, TCM &amp;
            IPC latch the updated BCM configuration without fault codes.
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full rounded-full bg-orange-500 transition-all duration-700"
              style={{ width: `${((60 - sleepCountdownSec) / 60) * 100}%` }}
            />
          </div>
          {showAbsRelearnPrompt && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-950/25 px-3.5 py-2.5">
              <span className="text-xs text-emerald-200">
                <strong>Tire Size Next Step:</strong> Run the ABS Tire/ESC Initialization routine
                after ignition cycle to clear wheel-speed mismatch alerts.
              </span>
              <button
                type="button"
                onClick={() => setActiveTab('trailbox')}
                className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-emerald-500/55 bg-emerald-500/20 px-3.5 text-xs font-bold text-emerald-100 transition hover:bg-emerald-500/30"
              >
                Open Trail Box → ABS Re-Learn
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Inline Feedback Banner (correct AlertTriangle vs CheckCircle2 icon) */}
      {feedback && (
        <div
          role={feedback.ok ? 'status' : 'alert'}
          className={`flex items-center gap-2.5 rounded-xl border px-4 py-3 text-xs font-semibold ${
            feedback.ok
              ? 'border-emerald-500/40 bg-emerald-950/35 text-emerald-200'
              : 'border-amber-500/40 bg-amber-950/35 text-amber-200'
          }`}
        >
          {feedback.ok ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          ) : (
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
          )}
          <span className="break-words">{feedback.text}</span>
        </div>
      )}

      {/* Top Sub-Tabs: Quick Truck Mods FIRST, VehConfig Auto-Locator 1-Tap Away */}
      <div
        role="tablist"
        aria-label="Truck Mods sections"
        className="grid grid-cols-1 gap-2 rounded-2xl border border-slate-800/90 bg-slate-950/75 p-1.5 sm:grid-cols-2"
      >
        <button
          type="button"
          role="tab"
          aria-selected={modsSubTab === 'quick'}
          onClick={() => setModsSubTab('quick')}
          className={`flex min-h-[48px] items-center justify-center gap-2 rounded-xl border px-4 text-xs font-extrabold transition ${
            modsSubTab === 'quick'
              ? 'border-orange-500/60 bg-orange-500/20 text-orange-100 shadow-sm'
              : 'border-transparent bg-transparent text-slate-300 hover:bg-slate-900 hover:text-slate-100'
          }`}
        >
          <Wrench className="h-4 w-4 text-orange-400" />
          <span>Quick Truck Mods</span>
          <span className="rounded-md bg-slate-900/90 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-300">
            Tires · LEDs · TPMS · Aux
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={modsSubTab === 'vehconfig'}
          onClick={() => setModsSubTab('vehconfig')}
          className={`flex min-h-[48px] items-center justify-center gap-2 rounded-xl border px-4 text-xs font-extrabold transition ${
            modsSubTab === 'vehconfig'
              ? 'border-orange-500/60 bg-orange-500/20 text-orange-100 shadow-sm'
              : 'border-transparent bg-transparent text-slate-300 hover:bg-slate-900 hover:text-slate-100'
          }`}
        >
          <Radio className="h-4 w-4 text-orange-400" />
          <span>VehConfig Auto-Locator</span>
          <span
            className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-bold ${
              vehConfigMappedCount > 0
                ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                : 'border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            VC {vehConfigMappedCount}/8 mapped
          </span>
        </button>
      </div>

      {modsSubTab === 'vehconfig' ? (
        <VehConfigDiscoveryPanel
          writeUnlocked={writeUnlocked}
          onFeedback={(fb) => reportFeedback(fb, fb.ok ? 'VehConfig Updated' : 'VehConfig Notice')}
          onStartSleepTimer={() => setSleepCountdownSec(60)}
          onMappedCountChange={setVehConfigMappedCount}
        />
      ) : (
        <div className="space-y-5">
          {/* Street / Overland / Trail Quick Profile Switcher */}
          <div className="uconnect-card rounded-2xl border border-slate-800/90 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-200">
                  1-Tap Street / Overland / Trail Profiles
                </h3>
                <p className="text-xs text-slate-400">
                  Applies TPMS thresholds, Fog High-Beam Drop-Out &amp; Seatbelt Chime together in
                  one reviewed confirmation modal.
                </p>
              </div>
              <span className="rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                0x0130 · 0x0131 · 0x0132
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
              {QUICK_MOD_PROFILES.map((profile) => {
                const isCurrent =
                  syncedTpms !== null &&
                  syncedTpms.front === profile.tpmsFrontPsi &&
                  syncedTpms.rear === profile.tpmsRearPsi &&
                  syncedLighting !== null &&
                  syncedLighting.fogDropOutDisable === profile.fogDropOutDisable &&
                  syncedComfort !== null &&
                  syncedComfort.seatbeltChimeDisabled === profile.seatbeltChimeDisabled;
                const isBusy = busyCard === `profile-${profile.id}`;
                return (
                  <button
                    key={profile.id}
                    type="button"
                    disabled={!writeUnlocked || busyCard !== null}
                    onClick={() => requestApplyQuickProfile(profile)}
                    className={`flex min-h-[56px] flex-col items-start justify-between gap-1 rounded-xl border p-3.5 text-left transition disabled:opacity-45 ${
                      isCurrent
                        ? 'border-emerald-500/55 bg-emerald-500/12'
                        : 'border-slate-800 bg-slate-950/65 hover:border-orange-500/50 hover:bg-orange-500/10'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="text-xs font-extrabold text-slate-100">
                        {isBusy ? `Applying ${profile.label}...` : profile.label}
                      </span>
                      {isCurrent && (
                        <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                          ACTIVE
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-slate-400">{profile.subtitle}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Balanced 2-Column Visual Mod Cards Grid */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* CARD 1: Tire Size, Axle Gear & Speedo / 8HP75 Wizard */}
            <div className="uconnect-card flex flex-col justify-between rounded-2xl border border-slate-800/90 p-5 space-y-4">
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Gauge className="h-4 w-4 text-orange-400" />
                    <h3 className="text-sm font-bold text-slate-100">
                      Tire Size &amp; Axle Gear Calibration
                    </h3>
                  </div>
                  <div className="flex items-center gap-1.5 font-mono text-xs">
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-orange-300">
                      {tireCalc.circumferenceMm} mm
                    </span>
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-300">
                      {tireCalc.revsPerMile} rev/mi
                    </span>
                  </div>
                </div>

                {/* Live Current-in-Truck Readout */}
                {syncedTruckDiameterIn !== null && syncedTruckCircMm !== null && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-950/20 px-3.5 py-2 text-xs">
                    <span className="font-semibold text-emerald-200">
                      Current in Truck:{' '}
                      <strong className="font-mono text-emerald-100">
                        {syncedTruckDiameterIn.toFixed(1)}&quot; ({syncedTruckCircMm} mm) ·{' '}
                        {(syncedAxleRatio ?? axleRatio).toFixed(2)}
                      </strong>
                    </span>
                    <span className="font-mono text-[11px] text-emerald-300">DID 0x0130</span>
                  </div>
                )}

                {/* Visual Concentric Tire Comparison + Impact Readouts */}
                <div className="flex flex-col items-center gap-4 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 sm:flex-row">
                  <svg
                    width="116"
                    height="116"
                    viewBox="0 0 120 120"
                    className="shrink-0"
                    aria-label={`Tire size comparison: target ${previewDiameterIn.toFixed(1)} inches vs baseline ${stockRefDia.toFixed(1)} inches`}
                  >
                    {/* New Tire Circle */}
                    <circle
                      cx="60"
                      cy="60"
                      r={newR}
                      fill="rgba(249,115,22,0.08)"
                      stroke="#f97316"
                      strokeWidth="4"
                    />
                    {/* Baseline Reference Circle */}
                    <circle
                      cx="60"
                      cy="60"
                      r={stockR}
                      fill="none"
                      stroke="#94a3b8"
                      strokeWidth="1.5"
                      strokeDasharray="4 3"
                    />
                    {/* 17" Wheel Hub */}
                    <circle
                      cx="60"
                      cy="60"
                      r="16"
                      fill="#111827"
                      stroke="#334155"
                      strokeWidth="2"
                    />
                    <text
                      x="60"
                      y="64"
                      textAnchor="middle"
                      className="fill-slate-100 font-mono text-[10px] font-bold"
                    >
                      {previewDiameterIn.toFixed(1)}&quot;
                    </text>
                  </svg>

                  <div className="w-full space-y-1.5 text-xs">
                    <div className="text-slate-300">
                      Uncalibrated Speedo at <strong className="text-slate-100">65 MPH</strong>{' '}
                      <span className="text-slate-400">
                        (vs {syncedTruckDiameterIn !== null ? 'truck' : '31.5" stock'})
                      </span>
                      :
                    </div>
                    <div className="font-mono text-base font-extrabold text-orange-300">
                      {drivetrainImpact.actualGpsMphAt65} MPH actual{' '}
                      <span className="text-xs font-normal text-slate-300">
                        ({drivetrainImpact.speedoDeltaMph >= 0 ? '+' : ''}
                        {drivetrainImpact.speedoDeltaMph} mph)
                      </span>
                    </div>
                    <div className="pt-1 text-slate-300">
                      70 MPH in 8th Gear (8HP75):{' '}
                      <strong
                        className={
                          drivetrainImpact.inEcoDieselSweetSpot
                            ? 'font-mono text-emerald-300'
                            : 'font-mono text-amber-300'
                        }
                      >
                        {drivetrainImpact.rpmAt70Mph8thGear} RPM
                      </strong>
                    </div>
                    <div className="text-slate-400">
                      Effective loaded height:{' '}
                      <span className="font-mono text-slate-200">
                        {tireCalc.effectiveDiameterIn.toFixed(2)}&quot; · {tireCalc.revsPerMile}{' '}
                        revs/mile
                      </span>
                    </div>
                  </div>
                </div>

                {/* Quick Tire Presets */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-300">
                      Quick Tire Diameter Presets
                    </span>
                    <button
                      type="button"
                      aria-expanded={showMetricCalc}
                      onClick={() => setShowMetricCalc(!showMetricCalc)}
                      className="flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs font-semibold text-sky-300 hover:border-sky-500/50"
                    >
                      <Calculator className="h-3.5 w-3.5" />
                      Metric Calc
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      { label: 'Stock 31.5"', val: 31.46 },
                      { label: '33" Trail', val: 33.0 },
                      { label: '35" Mud/AT', val: 35.0 },
                      { label: '37" Crawl', val: 37.0 },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          setDiameterInput(preset.val.toFixed(1));
                          setSquatFactor(0.97);
                        }}
                        className={`min-h-[44px] rounded-lg border font-mono text-xs font-bold transition ${
                          parsedDiameterIn !== null && Math.abs(parsedDiameterIn - preset.val) < 0.1
                            ? 'border-orange-500 bg-orange-500/25 text-orange-100'
                            : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-600'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Compact Optional Metric Tire Calculator */}
                {showMetricCalc && (
                  <div className="rounded-xl border border-sky-500/35 bg-sky-950/15 p-3 space-y-2.5">
                    <div className="text-xs font-bold text-sky-200">
                      Metric Sidewall Calculator (Width / Aspect / Rim)
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label
                          htmlFor={metricWidthId}
                          className="mb-1 block text-xs text-slate-300"
                        >
                          Width (mm)
                        </label>
                        <input
                          id={metricWidthId}
                          type="number"
                          value={metricWidth}
                          onChange={(e) => setMetricWidth(e.target.value)}
                          className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 font-mono text-xs text-slate-100"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={metricAspectId}
                          className="mb-1 block text-xs text-slate-300"
                        >
                          Aspect (%)
                        </label>
                        <input
                          id={metricAspectId}
                          type="number"
                          value={metricAspect}
                          onChange={(e) => setMetricAspect(e.target.value)}
                          className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 font-mono text-xs text-slate-100"
                        />
                      </div>
                      <div>
                        <label htmlFor={metricRimId} className="mb-1 block text-xs text-slate-300">
                          Rim (in)
                        </label>
                        <input
                          id={metricRimId}
                          type="number"
                          value={metricRim}
                          onChange={(e) => setMetricRim(e.target.value)}
                          className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 font-mono text-xs text-slate-100"
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs text-slate-300">
                        {metricCalcDiameterIn !== null
                          ? `${metricWidth}/${metricAspect}R${metricRim} = ${metricCalcDiameterIn.toFixed(2)}" nominal`
                          : 'Enter valid metric dimensions (e.g. 285 / 70 / 17)'}
                      </span>
                      <button
                        type="button"
                        disabled={metricCalcDiameterIn === null}
                        onClick={() => {
                          if (metricCalcDiameterIn !== null) {
                            setDiameterInput(metricCalcDiameterIn.toFixed(1));
                            setSquatFactor(0.97);
                            setShowMetricCalc(false);
                          }
                        }}
                        className="min-h-[40px] rounded-lg border border-sky-500/50 bg-sky-500/20 px-3 text-xs font-bold text-sky-100 hover:bg-sky-500/30 disabled:opacity-40"
                      >
                        Use {metricCalcDiameterIn !== null ? `${metricCalcDiameterIn.toFixed(1)}"` : 'Size'}
                      </button>
                    </div>
                  </div>
                )}

                {/* Measurement Mode Segmented Toggle (replaces confusing Squat Factor dropdown) */}
                <div>
                  <span className="mb-1.5 block text-xs font-semibold text-slate-300">
                    Tire Measurement Basis
                  </span>
                  <div
                    role="group"
                    aria-label="Tire measurement basis"
                    className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                  >
                    <button
                      type="button"
                      onClick={() => setSquatFactor(0.97)}
                      className={`min-h-[44px] rounded-xl border px-3 py-2 text-xs font-bold transition ${
                        squatFactor < 0.99
                          ? 'border-orange-500/60 bg-orange-500/20 text-orange-100'
                          : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      Sidewall Size (-3% loaded squat)
                    </button>
                    <button
                      type="button"
                      onClick={() => setSquatFactor(1.0)}
                      className={`min-h-[44px] rounded-xl border px-3 py-2 text-xs font-bold transition ${
                        squatFactor >= 0.99
                          ? 'border-orange-500/60 bg-orange-500/20 text-orange-100'
                          : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      Tape-Measured Height (Exact)
                    </button>
                  </div>
                </div>

                {/* Fine Diameter, Axle Ratio & Sidewall Preset */}
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <div>
                    <label
                      htmlFor={exactDiaId}
                      className="mb-1 block text-xs font-semibold text-slate-300"
                    >
                      Diameter (26–44 in)
                    </label>
                    <input
                      id={exactDiaId}
                      type="text"
                      inputMode="decimal"
                      value={diameterInput}
                      onChange={(e) => setDiameterInput(e.target.value)}
                      placeholder="31.5"
                      aria-invalid={!isDiameterValid}
                      className={`min-h-[44px] w-full rounded-lg border bg-slate-900 px-3 font-mono text-xs text-slate-100 ${
                        isDiameterValid ? 'border-slate-700' : 'border-red-500'
                      }`}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label
                      htmlFor={axleSelectId}
                      className="mb-1 block text-xs font-semibold text-slate-300"
                    >
                      Axle Gear Ratio
                    </label>
                    <select
                      id={axleSelectId}
                      value={axleRatio}
                      onChange={(e) => setAxleRatio(Number(e.target.value))}
                      className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 font-mono text-xs text-slate-100"
                    >
                      {GLADIATOR_AXLE_RATIOS.map((g) => (
                        <option key={g.ratio} value={g.ratio}>
                          {g.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {!isDiameterValid && (
                  <div role="alert" className="text-xs font-semibold text-red-300">
                    Enter a valid tire diameter between 26.0&quot; and 44.0&quot;.
                  </div>
                )}

                {/* Extra Preset Dropdown */}
                <div>
                  <label
                    htmlFor={metricPresetId}
                    className="mb-1 block text-xs font-semibold text-slate-400"
                  >
                    Common Gladiator Sidewall Presets
                  </label>
                  <select
                    id={metricPresetId}
                    value=""
                    onChange={(e) => {
                      if (e.target.value) {
                        setDiameterInput(Number(e.target.value).toFixed(1));
                        setSquatFactor(0.97);
                      }
                    }}
                    className="min-h-[44px] w-full rounded-lg border border-slate-800 bg-slate-950 px-3 text-xs text-slate-300"
                  >
                    <option value="">
                      Choose sidewall metric preset (285/70R17, 315/70R17...)
                    </option>
                    {GLADIATOR_TIRE_PRESETS.map((p) => (
                      <option key={p.label} value={p.diameterIn}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Apply Scope: Tires Only / Gears Only / Both */}
                <div
                  role="group"
                  aria-label="Calibration write scope"
                  className="grid grid-cols-3 gap-1.5 rounded-xl border border-slate-800 bg-slate-950/75 p-1"
                >
                  {(
                    [
                      { id: 'both', label: 'Both' },
                      { id: 'tire', label: 'Tires Only' },
                      { id: 'gear', label: 'Gears Only' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setTireApplyScope(opt.id)}
                      className={`min-h-[40px] rounded-lg text-xs font-bold transition ${
                        tireApplyScope === opt.id
                          ? 'bg-orange-500/25 text-orange-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={requestApplyTireAndAxle}
                disabled={tireApplyDisabled}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-orange-500/60 bg-orange-500/25 px-4 text-xs font-bold text-orange-100 transition hover:bg-orange-500/35 disabled:opacity-40"
              >
                <UploadCloud className="h-4 w-4" />
                {busyCard === 'tire'
                  ? 'Applying Calibration...'
                  : tireApplyScope === 'tire'
                    ? `Apply ${previewDiameterIn.toFixed(1)}" Tires Only`
                    : tireApplyScope === 'gear'
                      ? `Apply ${axleRatio.toFixed(2)} Gears Only`
                      : `Apply ${previewDiameterIn.toFixed(1)}" Tires & ${axleRatio.toFixed(2)} Gears`}
              </button>
            </div>

            {/* CARD 2: LED Conversion & Trail Lighting */}
            <div className="uconnect-card flex flex-col justify-between rounded-2xl border border-slate-800/90 p-5 space-y-4">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Lightbulb className="h-4 w-4 text-orange-400" />
                    <h3 className="text-sm font-bold text-slate-100">
                      LED Conversion &amp; Trail Lighting
                    </h3>
                  </div>
                  <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                    DID 0x0131
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <RockerToggle
                    label="LED Headlights"
                    hint="Stops PWM flicker & bulb-out alerts"
                    checked={lighting.ledHeadlamps}
                    onChange={(v) => setLighting({ ...lighting, ledHeadlamps: v })}
                  />
                  <RockerToggle
                    label="LED Fog Lights"
                    hint="Configures BCM for LED fog draw"
                    checked={lighting.ledFogLamps}
                    onChange={(v) => setLighting({ ...lighting, ledFogLamps: v })}
                  />
                  <RockerToggle
                    label="Fogs ON w/ High Beams"
                    hint="Disables high-beam fog drop-out!"
                    checked={lighting.fogDropOutDisable}
                    onChange={(v) => setLighting({ ...lighting, fogDropOutDisable: v })}
                  />
                  <RockerToggle
                    label="LED Turn Signals"
                    hint="Eliminates turn-signal hyperflash"
                    checked={lighting.ledFrontTurns}
                    onChange={(v) => setLighting({ ...lighting, ledFrontTurns: v })}
                  />
                  <RockerToggle
                    label="LED Tail Lights"
                    hint="Configures rear lamp current sense"
                    checked={lighting.ledTailLamps}
                    onChange={(v) => setLighting({ ...lighting, ledTailLamps: v })}
                  />
                  <RockerToggle
                    label="Halo / Daytime Running"
                    hint="Enables dedicated DRL signature"
                    checked={lighting.dedicatedDrl}
                    onChange={(v) => setLighting({ ...lighting, dedicatedDrl: v })}
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={requestApplyLighting}
                disabled={!writeUnlocked || busyCard !== null}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-orange-500/60 bg-orange-500/25 px-4 text-xs font-bold text-orange-100 transition hover:bg-orange-500/35 disabled:opacity-40"
              >
                <UploadCloud className="h-4 w-4" />
                {busyCard === 'lighting' ? 'Saving Lighting Setup...' : 'Apply Lighting Setup'}
              </button>
            </div>

            {/* CARD 3: Trail Air-Down TPMS Thresholds */}
            <div className="uconnect-card flex flex-col justify-between rounded-2xl border border-slate-800/90 p-5 space-y-4">
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Compass className="h-4 w-4 text-orange-400" />
                    <h3 className="text-sm font-bold text-slate-100">
                      Trail Air-Down TPMS Thresholds
                    </h3>
                  </div>
                  <span className="font-mono text-xs font-bold text-sky-300">
                    F {frontPsi} / R {rearPsi} PSI
                  </span>
                </div>

                {/* Quick Terrain Presets */}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {[
                    { label: 'Street 37', f: 37, r: 37 },
                    { label: 'Overland 30', f: 30, r: 30 },
                    { label: 'Sand 20', f: 20, r: 20 },
                    { label: 'Crawl 15', f: 15, r: 15 },
                  ].map((m) => (
                    <button
                      key={m.label}
                      type="button"
                      onClick={() => {
                        setFrontPsi(m.f);
                        setRearPsi(m.r);
                      }}
                      className={`min-h-[44px] rounded-lg border font-mono text-xs font-bold transition ${
                        frontPsi === m.f && rearPsi === m.r
                          ? 'border-sky-400 bg-sky-500/20 text-sky-100'
                          : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {/* Sliders (12–65 PSI) + 44px Steppers */}
                <div className="space-y-4 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor={frontPsiSliderId} className="font-semibold text-slate-200">
                        Front Axle Alert Threshold (12–65 PSI)
                      </label>
                      <span className="font-mono font-bold text-sky-300">{frontPsi} PSI</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        aria-label="Decrease front TPMS threshold by 1 PSI"
                        onClick={() => setFrontPsi((v) => Math.max(12, v - 1))}
                        className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-500"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <input
                        id={frontPsiSliderId}
                        type="range"
                        min={12}
                        max={65}
                        value={frontPsi}
                        onChange={(e) => setFrontPsi(Number(e.target.value))}
                        className="w-full accent-orange-500"
                      />
                      <button
                        type="button"
                        aria-label="Increase front TPMS threshold by 1 PSI"
                        onClick={() => setFrontPsi((v) => Math.min(65, v + 1))}
                        className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-500"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor={rearPsiSliderId} className="font-semibold text-slate-200">
                        Rear Axle Alert Threshold (12–65 PSI)
                      </label>
                      <span className="font-mono font-bold text-sky-300">{rearPsi} PSI</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        aria-label="Decrease rear TPMS threshold by 1 PSI"
                        onClick={() => setRearPsi((v) => Math.max(12, v - 1))}
                        className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-500"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <input
                        id={rearPsiSliderId}
                        type="range"
                        min={12}
                        max={65}
                        value={rearPsi}
                        onChange={(e) => setRearPsi(Number(e.target.value))}
                        className="w-full accent-orange-500"
                      />
                      <button
                        type="button"
                        aria-label="Increase rear TPMS threshold by 1 PSI"
                        onClick={() => setRearPsi((v) => Math.min(65, v + 1))}
                        className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-500"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </div>

                {(frontPsi < 25 || rearPsi < 25) && (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-500/45 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-200">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <span>
                      <strong>Highway Safety Reminder (&lt; 25 PSI):</strong> Low TPMS thresholds
                      are intended for aired-down off-road trails. Re-inflate to street PSI before
                      returning to paved highway speeds.
                    </span>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={requestApplyTpms}
                disabled={!writeUnlocked || busyCard !== null}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-orange-500/60 bg-orange-500/25 px-4 text-xs font-bold text-orange-100 transition hover:bg-orange-500/35 disabled:opacity-40"
              >
                <UploadCloud className="h-4 w-4" />
                {busyCard === 'tpms'
                  ? 'Updating TPMS Thresholds...'
                  : `Apply ${frontPsi}/${rearPsi} PSI TPMS Thresholds`}
              </button>
            </div>

            {/* CARD 4: Aux Switch Bank & Cabin Convenience */}
            <div className="uconnect-card flex flex-col justify-between rounded-2xl border border-slate-800/90 p-5 space-y-4">
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Sliders className="h-4 w-4 text-orange-400" />
                    <h3 className="text-sm font-bold text-slate-100">
                      OEM Aux Switches &amp; Trail Convenience
                    </h3>
                  </div>
                  <span
                    title="FCA does not publish DID 0x0132 — bit positions are inferred from community coding tools"
                    className="rounded-md border border-amber-500/40 bg-amber-500/12 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-200"
                  >
                    Community-Inferred Map (0x0132)
                  </span>
                </div>

                <RockerToggle
                  label="OEM 4-Switch Aux Bank (Uconnect Settings)"
                  hint="Enables factory Aux 1–4 latching/momentary menu in Uconnect"
                  checked={comfort.auxSwitchBankEnabled}
                  onChange={(v) => setComfort({ ...comfort, auxSwitchBankEnabled: v })}
                />

                <div
                  className={`space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/60 p-3 transition ${
                    comfort.auxSwitchBankEnabled ? 'opacity-100' : 'opacity-45'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1 text-xs font-bold text-slate-300">
                    <span>Aux 1–4 Trigger &amp; Power</span>
                    {!comfort.auxSwitchBankEnabled && (
                      <span className="text-[11px] font-normal text-amber-300">
                        Enable Aux Bank above to show in Uconnect
                      </span>
                    )}
                  </div>
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="grid grid-cols-1 gap-2 rounded-lg border border-slate-800/80 bg-slate-900/40 p-2 sm:grid-cols-[3.5rem_1fr_1fr] sm:items-center"
                    >
                      <span className="text-xs font-bold text-slate-200">Aux {i + 1}</span>
                      <div className="grid grid-cols-2 overflow-hidden rounded-lg border border-slate-700">
                        {([false, true] as const).map((momentary) => (
                          <button
                            key={String(momentary)}
                            type="button"
                            onClick={() =>
                              setComfort({
                                ...comfort,
                                auxMomentary: (comfort.auxMomentary ?? []).map((m, j) =>
                                  j === i ? momentary : m
                                ),
                              })
                            }
                            className={`min-h-[44px] px-2 text-xs font-bold transition ${
                              (comfort.auxMomentary?.[i] ?? false) === momentary
                                ? 'bg-orange-500/30 text-orange-100'
                                : 'bg-slate-900 text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {momentary ? 'Momentary' : 'Latching'}
                          </button>
                        ))}
                      </div>
                      <div className="grid grid-cols-2 overflow-hidden rounded-lg border border-slate-700">
                        {([false, true] as const).map((battery) => (
                          <button
                            key={String(battery)}
                            type="button"
                            onClick={() =>
                              setComfort({
                                ...comfort,
                                auxBatteryPowered: (comfort.auxBatteryPowered ?? []).map((s, j) =>
                                  j === i ? battery : s
                                ),
                              })
                            }
                            className={`min-h-[44px] px-2 text-xs font-bold transition ${
                              (comfort.auxBatteryPowered?.[i] ?? false) === battery
                                ? battery
                                  ? 'bg-amber-500/30 text-amber-100'
                                  : 'bg-sky-500/30 text-sky-100'
                                : 'bg-slate-900 text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {battery ? 'Battery' : 'Ignition'}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}

                  {alwaysHotAuxNumbers.length > 0 && (
                    <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
                      <BatteryWarning className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                      <span>
                        <strong>Always-Hot Drain Warning:</strong> {alwaysHotAuxNumbers.join(', ')}{' '}
                        set to <strong>Battery</strong> power — remains energized with ignition OFF
                        and can drain the battery if left switched on.
                      </span>
                    </div>
                  )}
                </div>

                <RockerToggle
                  label="Trail Seatbelt Chime Silence"
                  hint="Mutes repetitive chime during low-speed off-road spotting (dash icon stays active)"
                  checked={comfort.seatbeltChimeDisabled}
                  onChange={(v) => setComfort({ ...comfort, seatbeltChimeDisabled: v })}
                />

                <RockerToggle
                  label="Front / Cargo Camera Input Unlock"
                  hint={
                    'Unlocks the hidden second camera input on 7"/8.4" Uconnect (e.g., Z Automotive front cam). Radio reflects it after a reboot.'
                  }
                  checked={comfort.cargoCamEnabled}
                  onChange={(v) => setComfort({ ...comfort, cargoCamEnabled: v })}
                />

                <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                  <div className="flex items-center justify-between gap-2 text-xs font-bold uppercase tracking-wide text-slate-300">
                    <span>Splash Screen / Boot Theme (Uconnect + Cluster)</span>
                    {comfort.splashThemeId > 3 && (
                      <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-amber-300">
                        ECU ID: 0x0{comfort.splashThemeId}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {SPLASH_THEME_OPTIONS.map((theme) => (
                      <button
                        key={theme.id}
                        type="button"
                        onClick={() => setComfort({ ...comfort, splashThemeId: theme.id })}
                        className={`min-h-[44px] rounded-lg border px-2 text-xs font-bold transition ${
                          comfort.splashThemeId === theme.id
                            ? 'border-orange-500/70 bg-orange-500/25 text-orange-100'
                            : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500'
                        }`}
                      >
                        {theme.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={requestApplyComfort}
                disabled={!writeUnlocked || busyCard !== null}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-orange-500/60 bg-orange-500/25 px-4 text-xs font-bold text-orange-100 transition hover:bg-orange-500/35 disabled:opacity-40"
              >
                <UploadCloud className="h-4 w-4" />
                {busyCard === 'comfort'
                  ? 'Saving Convenience Setup...'
                  : 'Apply Aux & Convenience Setup'}
              </button>
            </div>

            {/* CARD 5: Tazer-Style Live Features (Full-width balanced 2-column card on desktop) */}
            <div className="uconnect-card rounded-2xl border border-slate-800/90 p-5 space-y-4 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Camera className="h-4 w-4 text-orange-400" />
                  <h3 className="text-sm font-bold text-slate-100">
                    Tazer-Style Live Features (TurnCam &amp; Nav-in-Motion)
                  </h3>
                </div>
                <span
                  title="FCA does not publish DID 0x0132 — bit positions are inferred from community coding tools"
                  className="rounded-md border border-amber-500/40 bg-amber-500/12 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-200"
                >
                  Community-Inferred Map (0x0132)
                </span>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {/* Step 1: Persistent Config on Truck */}
                <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-3">
                  <div className="space-y-3">
                    <div>
                      <div className="text-xs font-extrabold uppercase tracking-wider text-orange-300">
                        Step 1: Save Config on Truck
                      </div>
                      <p className="mt-0.5 text-xs text-slate-400">
                        Persistent config bits stored in BCM DID 0x0132 byte 6 (survives power
                        cycles).
                      </p>
                    </div>

                    <RockerToggle
                      label="TurnCam (Camera on Turn Signal)"
                      hint="Signals a camera pop-up when you indicate. Live re-assertion needs Step 2 while driving."
                      checked={liveFeatures.turnCamEnabled}
                      onChange={(v) => setLiveFeatures({ ...liveFeatures, turnCamEnabled: v })}
                    />

                    <RockerToggle
                      label="Nav-in-Motion"
                      hint="Keeps navigation/map entry active while rolling — Step 2 asserts status above 0.5 mph."
                      checked={liveFeatures.navInMotionEnabled}
                      onChange={(v) => setLiveFeatures({ ...liveFeatures, navInMotionEnabled: v })}
                    />
                  </div>

                  <button
                    type="button"
                    onClick={requestApplyLiveFeatures}
                    disabled={!writeUnlocked || busyCard !== null}
                    className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-orange-500/60 bg-orange-500/25 px-4 text-xs font-bold text-orange-100 transition hover:bg-orange-500/35 disabled:opacity-40"
                  >
                    <UploadCloud className="h-4 w-4" />
                    {busyCard === 'live'
                      ? 'Saving Live Feature Config...'
                      : 'Apply TurnCam / Nav-in-Motion Config'}
                  </button>
                </div>

                {/* Step 2: Live Drive Session */}
                <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-3">
                  <div className="space-y-3">
                    <div>
                      <div className="text-xs font-extrabold uppercase tracking-wider text-sky-300">
                        Step 2: Live Drive Session
                      </div>
                      <p className="mt-0.5 text-xs text-slate-400">
                        Requires app open &amp; screen awake; sends 0x2E to byte 7 only on &gt;0.5
                        mph transitions (resets automatically on disconnect).
                      </p>
                    </div>

                    <RockerToggle
                      label="Live Sender (2s Poll, Write on Transition Only)"
                      hint={
                        canEnableLiveSender || liveSenderOn
                          ? 'Checks BCM 0x0132 byte 7 every 2s and writes 0x2E only when status changes. Pauses while passive sniffer runs.'
                          : 'Connect + unlock SGW and enable TurnCam or Nav-in-Motion first.'
                      }
                      checked={liveSenderOn}
                      disabled={!liveSenderOn && !canEnableLiveSender}
                      onChange={setLiveSenderOn}
                    />

                    {liveFeaturesUnsaved && (
                      <div className="rounded-lg border border-amber-500/40 bg-amber-950/25 px-3 py-2 text-xs text-amber-200">
                        Step 1 toggles changed — tap <strong>Apply TurnCam / Nav-in-Motion Config</strong>{' '}
                        so the BCM stores your updated choices.
                      </div>
                    )}
                  </div>

                  {/* Structured Status + Wake-Lock Readout */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-300">Sender State:</span>
                        <span
                          className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-bold ${liveSenderBadge.cls}`}
                        >
                          {liveSenderBadge.label}
                        </span>
                      </div>

                      <span
                        className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-bold ${
                          awakeLocked
                            ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                            : 'border-slate-700 bg-slate-900 text-slate-300'
                        }`}
                      >
                        {awakeLocked ? 'Screen Wake-Lock: ON' : 'Screen Wake-Lock: OFF'}
                      </span>
                    </div>

                    <div className="text-slate-300">
                      {liveSenderStatus ? (
                        <span className={liveSenderStatus.ok ? 'text-emerald-200' : 'text-red-300'}>
                          {liveSenderStatus.detail} · {liveSenderStatus.ticks} write
                          {liveSenderStatus.ticks === 1 ? '' : 's'} sent
                        </span>
                      ) : (
                        <span className="text-slate-400">
                          Sender idle — no live transition writes sent this session.
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Tucked Away Accordion: Advanced Raw Hex & Bit Matrix for Power Users */}
          <div className="uconnect-card rounded-2xl border border-slate-800/90">
            <button
              type="button"
              aria-expanded={showExpertHex}
              onClick={() => setShowExpertHex(!showExpertHex)}
              className="flex min-h-[52px] w-full items-center justify-between px-5 py-4 text-left"
            >
              <div className="flex items-center gap-2.5">
                <Settings2 className="h-4 w-4 text-slate-300" />
                <span className="text-xs font-bold uppercase tracking-wider text-slate-200">
                  Advanced: Direct DID Hex &amp; Bit Matrix Editor
                </span>
              </div>
              {showExpertHex ? (
                <ChevronUp className="h-4 w-4 text-slate-300" />
              ) : (
                <ChevronDown className="h-4 w-4 text-slate-300" />
              )}
            </button>

            {showExpertHex && (
              <div className="border-t border-slate-800 p-5 space-y-4">
                {isSafetyCriticalExpertEcu && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-red-500/45 bg-red-950/30 px-3.5 py-2.5 text-xs text-red-200">
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                    <span>
                      {isExpertPcmLocked ? (
                        <>
                          <strong>Stage 2 ECM Tune-Lock Active:</strong> PCM (7E0) is Read-Only to
                          protect your EcoDiesel calibration. Raw 0x2E writes to PCM are blocked.
                        </>
                      ) : (
                        <>
                          <strong>Safety-Critical Module ({expertEcu.shortName}):</strong> Writing
                          raw hex to {expertEcu.id} requires typed confirmation (
                          <code className="font-mono font-bold text-red-100">
                            WRITE {expertEcu.id}
                          </code>
                          ) in the safety dialog.
                        </>
                      )}
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                  <div className="sm:col-span-4">
                    <label
                      htmlFor={expertEcuSelectId}
                      className="mb-1 block text-xs font-semibold text-slate-300"
                    >
                      Target Module (ECU)
                    </label>
                    <select
                      id={expertEcuSelectId}
                      value={expertEcuId}
                      onChange={(e) => setExpertEcuId(e.target.value)}
                      className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 font-mono text-xs text-slate-100"
                    >
                      {GLADIATOR_MODULES.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.shortName} ({m.txId}→{m.rxId})
                          {SAFETY_CRITICAL_ECU_IDS.has(m.id) ? ' ⚠' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-2">
                    <label
                      htmlFor={expertDidInputId}
                      className="mb-1 block text-xs font-semibold text-slate-300"
                    >
                      DID (4 Hex)
                    </label>
                    <input
                      id={expertDidInputId}
                      value={expertDid}
                      onChange={(e) => setExpertDid(e.target.value.toUpperCase().slice(0, 4))}
                      placeholder="0130"
                      className={`min-h-[44px] w-full rounded-lg border bg-slate-900 px-3 font-mono text-xs font-bold text-orange-300 ${
                        expertDidValid ? 'border-slate-700' : 'border-red-500'
                      }`}
                    />
                  </div>

                  <div className="sm:col-span-4">
                    <label
                      htmlFor={expertHexInputId}
                      className="mb-1 block text-xs font-semibold text-slate-300"
                    >
                      Payload Bytes (Even-Length Hex)
                    </label>
                    <input
                      id={expertHexInputId}
                      value={expertHex}
                      onChange={(e) => setExpertHex(e.target.value.toUpperCase())}
                      placeholder="Click Read 0x22 to load live bytes..."
                      className={`min-h-[44px] w-full rounded-lg border bg-slate-950 px-3 font-mono text-xs text-slate-100 ${
                        !expertHex || expertHexValid ? 'border-slate-700' : 'border-red-500'
                      }`}
                    />
                  </div>

                  <div className="flex items-end gap-2 sm:col-span-2">
                    <button
                      type="button"
                      onClick={handleExpertRead}
                      disabled={!session || busyCard !== null || snifferRunning || !expertDidValid}
                      className="min-h-[44px] flex-1 rounded-lg border border-sky-500/40 bg-sky-500/15 font-mono text-xs font-bold text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-40"
                    >
                      {busyCard === 'expert-read' ? '...' : 'Read'}
                    </button>
                    <button
                      type="button"
                      onClick={requestExpertWrite}
                      disabled={
                        !writeUnlocked ||
                        busyCard !== null ||
                        snifferRunning ||
                        !expertDidValid ||
                        !expertHexValid ||
                        isExpertPcmLocked
                      }
                      className="min-h-[44px] flex-1 rounded-lg border border-orange-500/50 bg-orange-500/20 font-mono text-xs font-bold text-orange-200 transition hover:bg-orange-500/30 disabled:opacity-40"
                    >
                      Write
                    </button>
                  </div>
                </div>

                {expertHex.trim().length > 0 && !expertHexValid && (
                  <div role="alert" className="text-xs font-semibold text-red-300">
                    Invalid hex payload — enter valid even-length hexadecimal bytes (0–9, A–F).
                  </div>
                )}

                {expertByteLenChanged && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-xl border border-amber-500/50 bg-amber-950/35 px-3.5 py-2.5 text-xs text-amber-200"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <span>
                      <strong>Byte Length Mismatch:</strong> Last 0x22 read of{' '}
                      {expertEcu.shortName} DID 0x{cleanExpertDid} returned{' '}
                      <strong>{expertPrevByteLen} bytes</strong>, but current payload is{' '}
                      <strong>{expertCurrByteLen} bytes</strong>. Changing ECU DID length can be
                      rejected or corrupt adjacent settings.
                    </span>
                  </div>
                )}

                {/* Interactive Bit Flipper when valid bytes are loaded */}
                {expertHexValid && hexToBytes(expertHex).length > 0 && (
                  <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                    {hexToBytes(expertHex).map((bv, bIdx) => (
                      <div
                        key={bIdx}
                        className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs"
                      >
                        <span className="text-slate-300">
                          Byte[{bIdx}] ={' '}
                          <strong className="text-slate-100">
                            0x{bv.toString(16).toUpperCase().padStart(2, '0')}
                          </strong>
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {[7, 6, 5, 4, 3, 2, 1, 0].map((bit) => {
                            const on = ((bv >> bit) & 1) === 1;
                            return (
                              <button
                                key={bit}
                                type="button"
                                aria-label={`Byte ${bIdx} Bit ${bit}`}
                                aria-pressed={on}
                                onClick={() =>
                                  setExpertHex(
                                    applySurgicalBitFlip(expertHex, bIdx, bit, on ? 0 : 1)
                                  )
                                }
                                className={`min-h-[40px] min-w-[40px] rounded-lg border text-xs font-bold transition ${
                                  on
                                    ? 'border-orange-500/60 bg-orange-500/25 text-orange-100'
                                    : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500'
                                }`}
                              >
                                {on ? '1' : '0'}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Pre-Write Safety Confirmation Modal for ALL 0x2E Writes */}
      <ConfirmDialog
        open={pendingConfirm !== null}
        title={pendingConfirm?.title ?? ''}
        description={pendingConfirm?.description ?? ''}
        tone={pendingConfirm?.tone ?? 'warning'}
        confirmLabel={pendingConfirm?.confirmLabel ?? 'Write to Truck'}
        diffs={pendingConfirm?.diffs}
        prechecks={liveWritePrechecks}
        checklist={STANDARD_WRITE_CHECKLIST}
        requireTypedPhrase={pendingConfirm?.requireTypedPhrase}
        busy={confirmBusy}
        onConfirm={handleConfirmExecute}
        onCancel={() => {
          if (!confirmBusy) setPendingConfirm(null);
        }}
      />
    </div>
  );
};
