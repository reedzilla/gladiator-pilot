import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ToastItem } from '../components/ToastStack';
import { useWakeLockStatus, WakeLockStatus } from '../hooks/useWakeLock';
import { ModuleScanResult, scanAllGladiatorModules } from '../lib/gladiator/dtcEngine';
import { EcoDieselSnapshot } from '../lib/gladiator/ecodieselPids';
import { tickLiveFeatures } from '../lib/gladiator/liveFeatures';
import {
  detectSgwState,
  findModuleById,
  resolveActiveBcm,
  SgwProbeResult,
} from '../lib/gladiator/moduleCatalog';
import { canWriteThroughSgw, unlockSgwSoftware } from '../lib/gladiator/sgwUnlock';
import { LoggedTelemetryRow } from '../lib/gladiator/telemetryLogger';
import { TpmsReading, TpmsReadOutcome } from '../lib/gladiator/tpmsDiagnostics';
import {
  DecodedUdsTransaction,
  PassiveUdsSnifferEngine,
  SniffedCanFrame,
} from '../lib/gladiator/udsSniffer';
import { AsBuiltSnapshot, SavedUdsMacro, vaultDb } from '../lib/storage/vaultDb';
import { BleTransport } from '../lib/transport/bleTransport';
import { ElmSession } from '../lib/transport/elmSession';
import { GladiatorSimTransport } from '../lib/transport/gladiatorSimTransport';
import { SerialTransport } from '../lib/transport/serialTransport';
import {
  AdapterCapabilities,
  BusTarget,
  EcuEndpoint,
  SgwState,
  TerminalLogEntry,
} from '../lib/transport/types';

export type TabId = 'cockpit' | 'health' | 'mods' | 'trailbox' | 'lab';
export type ThemeMode = 'dark' | 'sun' | 'night';
export type ConnectingMode = 'ble' | 'serial' | 'simulator' | null;

export interface LiveSenderStatusState {
  state: 'off' | 'waiting_prereq' | 'paused_sniffer' | 'idle' | 'synced' | 'error';
  ok: boolean;
  detail: string;
  ticks: number;
}

export interface DisconnectNotice {
  deviceName: string;
  kind: 'ble' | 'serial';
  at: number;
}

export interface TelemetryPeaks {
  boost: number | null;
  egt1: number | null;
  coolant: number | null;
  oil: number | null;
  trans: number | null;
}

const THEME_META_COLORS: Record<ThemeMode, string> = {
  dark: '#090b0e',
  sun: '#eef2f6',
  night: '#050202',
};

function isUserCanceledPickerError(err: unknown): boolean {
  const e = err as { name?: string; message?: string } | null;
  const name = e?.name || '';
  const msg = e?.message || '';
  return (
    name === 'NotFoundError' ||
    name === 'AbortError' ||
    /user cancelled|user canceled|no port selected/i.test(msg)
  );
}

interface GladiatorContextValue {
  activeTab: TabId;
  setActiveTab: (tab: TabId) => void;

  session: ElmSession | null;
  simTransport: GladiatorSimTransport | null;
  deviceName: string | null;
  connecting: boolean;
  connectingMode: ConnectingMode;
  connectingStep: string | null;
  connectionError: string | null;
  clearConnectionError: () => void;
  lastDisconnectNotice: DisconnectNotice | null;
  clearDisconnectNotice: () => void;

  capabilities: AdapterCapabilities | null;
  activeBus: BusTarget;
  activeBcm: EcuEndpoint;
  sgwState: SgwState;
  sgwProbe: SgwProbeResult | null;
  probingSgw: boolean;
  vin: string | null;
  batteryVolts: number | null;
  speedMph: number | null;
  updateLiveVitals: (volts: number | null, mph: number | null) => void;

  connectBle: () => Promise<void>;
  connectSerial: () => Promise<void>;
  connectSimulator: (bypassInstalled?: boolean) => Promise<void>;
  setSimulatorBypass: (bypassInstalled: boolean) => Promise<void>;
  disconnect: () => Promise<void>;
  reprobeSgw: () => Promise<void>;
  attemptSoftwareSgwUnlock: () => Promise<SgwProbeResult | null>;

  snapshots: AsBuiltSnapshot[];
  macros: SavedUdsMacro[];
  refreshVault: () => Promise<void>;

  terminalLogs: TerminalLogEntry[];
  clearTerminalLogs: () => void;
  terminalOpen: boolean;
  setTerminalOpen: (open: boolean) => void;

  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
  cycleThemeMode: () => void;
  nightTrailMode: boolean;
  setNightTrailMode: (on: boolean) => void;

  stage2DeleteMode: boolean;
  setStage2DeleteMode: (on: boolean) => void;

  awakeLocked: boolean;
  wakeLockStatus: WakeLockStatus;

  toasts: ToastItem[];
  pushToast: (toast: Omit<ToastItem, 'id'>, durationMs?: number) => void;
  dismissToast: (id: string) => void;

  liveSenderOn: boolean;
  setLiveSenderOn: (on: boolean) => void;
  liveSenderStatus: LiveSenderStatusState | null;

  // Lifted Trail Box 0x2F Active Overrides (persists across tabs + global Release All)
  activeOverrides: SavedUdsMacro[];
  registerActiveOverride: (macro: SavedUdsMacro) => void;
  unregisterActiveOverride: (macroKey: string) => void;
  releaseOverride: (macro: SavedUdsMacro) => Promise<boolean>;
  releaseAllOverrides: () => Promise<void>;

  // Lifted Telemetry, Peaks, Sparklines & Flight Recorder (persists across tabs)
  telemetryData: EcoDieselSnapshot | null;
  setTelemetryData: React.Dispatch<React.SetStateAction<EcoDieselSnapshot | null>>;
  telemetryPolling: boolean;
  setTelemetryPolling: React.Dispatch<React.SetStateAction<boolean>>;
  telemetryRecording: boolean;
  setTelemetryRecording: React.Dispatch<React.SetStateAction<boolean>>;
  recordedRows: LoggedTelemetryRow[];
  appendRecordedRow: (row: LoggedTelemetryRow) => void;
  clearRecordedRows: () => void;
  peaks: TelemetryPeaks;
  updatePeaks: (snap: EcoDieselSnapshot) => void;
  resetPeaks: () => void;
  egtHistory: number[];
  railHistory: number[];
  iatHistory: number[];
  pushSparklineSample: (snap: EcoDieselSnapshot) => void;
  baroKpa: number | null;
  setBaroKpa: React.Dispatch<React.SetStateAction<number | null>>;

  // Lifted Health Scan State (survives tab switches, cancellable, live streaming)
  healthScanResults: ModuleScanResult[];
  healthScanning: boolean;
  healthScanProgress: { current: number; total: number; label: string } | null;
  healthScanRevision: number;
  bumpHealthScanRevision: () => void;
  runHealthScan: (includeCanIhs: boolean) => Promise<void>;
  cancelHealthScan: () => void;
  clearHealthScanResults: () => void;

  // Lifted Shared TPMS State (shared between Health Scan & Trail Box)
  tpmsReading: TpmsReading | null;
  tpmsOutcome: TpmsReadOutcome | null;
  tpmsUpdatedAt: number | null;
  setTpmsState: (reading: TpmsReading | null, outcome: TpmsReadOutcome | null) => void;

  snifferRunning: boolean;
  snifferFrames: SniffedCanFrame[];
  udsTransactions: DecodedUdsTransaction[];
  startSniffer: (bus: BusTarget, filterCanId?: string) => Promise<void>;
  stopSniffer: () => Promise<void>;
  clearSniffer: () => void;
}

const GladiatorContext = createContext<GladiatorContextValue | null>(null);

export const macroOverrideKey = (m: Pick<SavedUdsMacro, 'id' | 'name' | 'txId'>): string =>
  m.id !== undefined ? `id:${m.id}` : `name:${m.txId}:${m.name}`;

export const GladiatorProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [activeTab, setActiveTabState] = useState<TabId>(() => {
    try {
      const saved = sessionStorage.getItem('gladiator_active_tab') as TabId | null;
      if (saved && ['cockpit', 'health', 'mods', 'trailbox', 'lab'].includes(saved)) {
        return saved;
      }
    } catch {
      // Ignore storage errors
    }
    return 'cockpit';
  });

  const setActiveTab = useCallback((tab: TabId) => {
    setActiveTabState(tab);
    try {
      sessionStorage.setItem('gladiator_active_tab', tab);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const [session, setSession] = useState<ElmSession | null>(null);
  const [simTransport, setSimTransport] = useState<GladiatorSimTransport | null>(null);
  const [connectingMode, setConnectingMode] = useState<ConnectingMode>(null);
  const [connectingStep, setConnectingStep] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [lastDisconnectNotice, setLastDisconnectNotice] = useState<DisconnectNotice | null>(null);

  const [capabilities, setCapabilities] = useState<AdapterCapabilities | null>(null);
  const [activeBus, setActiveBus] = useState<BusTarget>('CAN_C');
  const [activeBcm, setActiveBcm] = useState<EcuEndpoint>(() => findModuleById('BCM_C'));
  const [sgwProbe, setSgwProbe] = useState<SgwProbeResult | null>(null);
  const [probingSgw, setProbingSgw] = useState(false);
  const [vin, setVin] = useState<string | null>(null);
  const [batteryVolts, setBatteryVolts] = useState<number | null>(null);
  const [speedMph, setSpeedMph] = useState<number | null>(null);

  const [snapshots, setSnapshots] = useState<AsBuiltSnapshot[]>([]);
  const [macros, setMacros] = useState<SavedUdsMacro[]>([]);

  const [terminalLogs, setTerminalLogs] = useState<TerminalLogEntry[]>([]);
  const [terminalOpen, setTerminalOpen] = useState(false);

  const [themeMode, setThemeModeState] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem('gladiator_theme_mode') as ThemeMode | null;
      if (saved === 'dark' || saved === 'sun' || saved === 'night') return saved;
    } catch {
      // Ignore storage errors
    }
    return 'dark';
  });

  const setThemeMode = useCallback((mode: ThemeMode) => {
    setThemeModeState(mode);
    try {
      localStorage.setItem('gladiator_theme_mode', mode);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const cycleThemeMode = useCallback(() => {
    setThemeModeState((prev) => {
      const next: ThemeMode = prev === 'dark' ? 'sun' : prev === 'sun' ? 'night' : 'dark';
      try {
        localStorage.setItem('gladiator_theme_mode', next);
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', themeMode);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', THEME_META_COLORS[themeMode]);
    }
  }, [themeMode]);

  // Personal Stage 2 EcoDiesel default: true unless user explicitly toggles to Stock DPF
  const [stage2DeleteMode, setStage2DeleteModeState] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('gladiator_stage2_delete');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });

  const setStage2DeleteMode = useCallback((on: boolean) => {
    setStage2DeleteModeState(on);
    try {
      localStorage.setItem('gladiator_stage2_delete', String(on));
    } catch {
      // Ignore private browsing storage failures
    }
  }, []);

  // Global Toasts
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const t = toastTimersRef.current.get(id);
    if (t) {
      clearTimeout(t);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: Omit<ToastItem, 'id'>, durationMs = 4500) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
      if (durationMs > 0) {
        const timer = setTimeout(() => {
          toastTimersRef.current.delete(id);
          setToasts((prev) => prev.filter((item) => item.id !== id));
        }, durationMs);
        toastTimersRef.current.set(id, timer);
      }
    },
    []
  );

  // Session-scoped (never persisted across sessions via localStorage) so enabling the sender in
  // Demo Truck mode cannot auto-fire background BCM 0x2E writes upon connecting to a real truck.
  const [liveSenderOn, setLiveSenderOnState] = useState<boolean>(false);
  const [liveSenderStatus, setLiveSenderStatus] = useState<LiveSenderStatusState | null>(null);
  const consecutiveLiveErrsRef = useRef(0);

  const setLiveSenderOn = useCallback((on: boolean) => {
    consecutiveLiveErrsRef.current = 0;
    setLiveSenderOnState(on);
    if (!on) setLiveSenderStatus(null);
  }, []);

  // Lifted Active Trail Box 0x2F Overrides
  const [activeOverrides, setActiveOverrides] = useState<SavedUdsMacro[]>([]);
  const activeOverridesRef = useRef<SavedUdsMacro[]>([]);
  useEffect(() => {
    activeOverridesRef.current = activeOverrides;
  }, [activeOverrides]);

  const registerActiveOverride = useCallback((macro: SavedUdsMacro) => {
    const key = macroOverrideKey(macro);
    setActiveOverrides((prev) => {
      if (prev.some((m) => macroOverrideKey(m) === key)) return prev;
      return [...prev, macro];
    });
  }, []);

  const unregisterActiveOverride = useCallback((macroKey: string) => {
    setActiveOverrides((prev) => prev.filter((m) => macroOverrideKey(m) !== macroKey));
  }, []);

  // Lifted Telemetry / Peaks / Sparklines / Flight Recorder
  const [telemetryData, setTelemetryData] = useState<EcoDieselSnapshot | null>(null);
  const [telemetryPolling, setTelemetryPolling] = useState<boolean>(false);
  const [telemetryRecording, setTelemetryRecording] = useState<boolean>(false);
  const [recordedRows, setRecordedRows] = useState<LoggedTelemetryRow[]>([]);
  const [peaks, setPeaks] = useState<TelemetryPeaks>({
    boost: null,
    egt1: null,
    coolant: null,
    oil: null,
    trans: null,
  });
  const [egtHistory, setEgtHistory] = useState<number[]>([]);
  const [railHistory, setRailHistory] = useState<number[]>([]);
  const [iatHistory, setIatHistory] = useState<number[]>([]);
  const [baroKpa, setBaroKpa] = useState<number | null>(null);

  const appendRecordedRow = useCallback((row: LoggedTelemetryRow) => {
    setRecordedRows((prev) => (prev.length >= 18000 ? [...prev.slice(-17999), row] : [...prev, row]));
  }, []);

  const clearRecordedRows = useCallback(() => {
    setRecordedRows([]);
  }, []);

  const updatePeaks = useCallback((snap: EcoDieselSnapshot) => {
    setPeaks((prev) => ({
      boost: snap.boostPsi !== null ? (prev.boost === null ? snap.boostPsi : Math.max(prev.boost, snap.boostPsi)) : prev.boost,
      egt1: snap.egt1PreTurboF !== null ? (prev.egt1 === null ? snap.egt1PreTurboF : Math.max(prev.egt1, snap.egt1PreTurboF)) : prev.egt1,
      coolant: snap.coolantF !== null ? (prev.coolant === null ? snap.coolantF : Math.max(prev.coolant, snap.coolantF)) : prev.coolant,
      oil: snap.oilTempF !== null ? (prev.oil === null ? snap.oilTempF : Math.max(prev.oil, snap.oilTempF)) : prev.oil,
      trans: snap.transFluidF !== null ? (prev.trans === null ? snap.transFluidF : Math.max(prev.trans, snap.transFluidF)) : prev.trans,
    }));
  }, []);

  const resetPeaks = useCallback(() => {
    setPeaks({ boost: null, egt1: null, coolant: null, oil: null, trans: null });
  }, []);

  const pushSparklineSample = useCallback((snap: EcoDieselSnapshot) => {
    if (snap.egt1PreTurboF !== null) {
      const v = snap.egt1PreTurboF;
      setEgtHistory((prev) => [...prev.slice(-59), v]);
    }
    if (snap.railPressurePsi !== null) {
      const v = snap.railPressurePsi;
      setRailHistory((prev) => [...prev.slice(-59), v]);
    }
    if (snap.intakeTempF !== null) {
      const v = snap.intakeTempF;
      setIatHistory((prev) => [...prev.slice(-59), v]);
    }
  }, []);

  // Lifted Health Scan State
  const [healthScanResults, setHealthScanResults] = useState<ModuleScanResult[]>([]);
  const [healthScanning, setHealthScanning] = useState(false);
  const [healthScanProgress, setHealthScanProgress] = useState<{
    current: number;
    total: number;
    label: string;
  } | null>(null);
  const [healthScanRevision, setHealthScanRevision] = useState(0);
  const healthScanAbortRef = useRef<AbortController | null>(null);

  const bumpHealthScanRevision = useCallback(() => {
    setHealthScanRevision((r) => r + 1);
  }, []);

  const clearHealthScanResults = useCallback(() => {
    setHealthScanResults([]);
  }, []);

  const cancelHealthScan = useCallback(() => {
    healthScanAbortRef.current?.abort();
  }, []);

  // Lifted Shared TPMS State
  const [tpmsReading, setTpmsReading] = useState<TpmsReading | null>(null);
  const [tpmsOutcome, setTpmsOutcome] = useState<TpmsReadOutcome | null>(null);
  const [tpmsUpdatedAt, setTpmsUpdatedAt] = useState<number | null>(null);

  const setTpmsState = useCallback((reading: TpmsReading | null, outcome: TpmsReadOutcome | null) => {
    if (reading !== null) {
      setTpmsReading(reading);
      setTpmsUpdatedAt(Date.now());
    } else {
      setTpmsReading(null);
      setTpmsUpdatedAt(null);
    }
    setTpmsOutcome(outcome);
  }, []);

  // Sniffer
  const [snifferRunning, setSnifferRunning] = useState(false);
  const [snifferFrames, setSnifferFrames] = useState<SniffedCanFrame[]>([]);
  const [udsTransactions, setUdsTransactions] = useState<DecodedUdsTransaction[]>([]);
  const snifferEngineRef = useRef(new PassiveUdsSnifferEngine());

  const refreshVault = useCallback(async () => {
    const [snaps, macs] = await Promise.all([
      vaultDb.snapshots.orderBy('createdAt').reverse().toArray(),
      vaultDb.macros.orderBy('createdAt').reverse().toArray(),
    ]);
    setSnapshots(snaps);
    setMacros(macs);
  }, []);

  useEffect(() => {
    refreshVault().catch(() => undefined);
  }, [refreshVault]);

  const appendLog = useCallback((entry: TerminalLogEntry) => {
    setTerminalLogs((prev) => (prev.length >= 400 ? [...prev.slice(-399), entry] : [...prev, entry]));
  }, []);

  const handleMonitorFrame = useCallback((rawLine: string, bus: BusTarget) => {
    const { frame, udsTransaction } = snifferEngineRef.current.ingestRawLine(rawLine, bus);
    if (frame) {
      setSnifferFrames((prev) => (prev.length >= 600 ? [...prev.slice(-599), frame] : [...prev, frame]));
    }
    if (udsTransaction) {
      setUdsTransactions((prev) =>
        prev.length >= 250 ? [...prev.slice(-249), udsTransaction] : [...prev, udsTransaction]
      );
    }
  }, []);

  const releaseOverrideWithSession = useCallback(
    async (elm: ElmSession, macro: SavedUdsMacro): Promise<boolean> => {
      const steps = macro.releaseStepsHex;
      if (!steps || steps.length === 0) {
        unregisterActiveOverride(macroOverrideKey(macro));
        return true;
      }
      const ecu: EcuEndpoint = {
        id: macro.txId,
        shortName: macro.name,
        fullName: macro.name,
        bus: macro.bus,
        bits: macro.bits,
        txId: macro.txId,
        rxId: macro.rxId,
        scheme: macro.scheme,
        category: 'body',
        provenance: 'jl_jt_architecture',
      };
      try {
        const run = async () => {
          let allOk = true;
          for (const step of steps) {
            const r = await elm.requestUds(ecu, step, 2000);
            if (!r.ok) allOk = false;
          }
          return allOk;
        };
        const ok =
          ecu.bus === 'CAN_IHS' || ecu.bits === 29
            ? await elm.withBusSafetyRestore(ecu.bus, ecu.bits, run)
            : await run();
        // Only clear override tracking once the ECU confirms release; keep unconfirmed overrides
        // visible in the global safety banner so the driver can retry via Release All.
        if (ok) {
          unregisterActiveOverride(macroOverrideKey(macro));
        }
        return ok;
      } catch {
        return false;
      }
    },
    [unregisterActiveOverride]
  );

  const releaseOverride = useCallback(
    async (macro: SavedUdsMacro): Promise<boolean> => {
      if (!session) {
        pushToast({
          tone: 'error',
          title: `Cannot release ${macro.name}`,
          detail: 'OBD adapter is disconnected. Reconnect or cycle ignition OFF/ON to reset ECU overrides.',
        });
        return false;
      }
      const ok = await releaseOverrideWithSession(session, macro);
      pushToast({
        tone: ok ? 'success' : 'error',
        title: ok ? `Released ${macro.name}` : `Release NOT confirmed: ${macro.name}`,
        detail: ok
          ? 'ECU control returned to stock (0x2F .. 00).'
          : 'ECU did not acknowledge 0x2F release — override remains tracked in banner; tap Release All to retry.',
      });
      return ok;
    },
    [pushToast, releaseOverrideWithSession, session]
  );

  const releaseAllOverrides = useCallback(async () => {
    const current = [...activeOverridesRef.current];
    if (current.length === 0) return;
    if (!session) {
      pushToast({
        tone: 'error',
        title: 'Cannot Release Overrides While Disconnected',
        detail: 'Reconnect your OBD adapter or cycle ignition OFF/ON to return ECUs to stock control.',
      });
      return;
    }
    let releasedCount = 0;
    const failedNames: string[] = [];
    for (const m of current) {
      const ok = await releaseOverrideWithSession(session, m);
      if (ok) {
        releasedCount++;
      } else {
        failedNames.push(m.name);
      }
    }
    if (failedNames.length === 0) {
      pushToast({
        tone: 'success',
        title: `Released ${releasedCount} active override${releasedCount === 1 ? '' : 's'}`,
        detail: 'All live 0x2F ECU overrides confirmed returned to stock control.',
      });
    } else {
      pushToast(
        {
          tone: 'error',
          title:
            releasedCount > 0
              ? `Partial Release (${releasedCount}/${current.length} confirmed)`
              : `Release Failed (${failedNames.length}/${current.length})`,
          detail: `Still tracked: ${failedNames.join(', ')}. Tap Release All to retry or cycle ignition.`,
        },
        7000
      );
    }
  }, [pushToast, releaseOverrideWithSession, session]);

  // Explicitly pause CSV flight recording when switching away from Off-Road Gauges
  // so leaving the tab cannot leave `telemetryRecording` active over an unsampled gap.
  useEffect(() => {
    if (activeTab !== 'cockpit' && telemetryRecording) {
      setTelemetryRecording(false);
      pushToast({
        tone: 'info',
        title: 'CSV Pull Recording Paused',
        detail: 'Paused while away from Off-Road Gauges to avoid silent log gaps. Return to Gauges to resume or export.',
      });
    }
  }, [activeTab, pushToast, telemetryRecording]);

  const resetVehicleSessionState = useCallback((preserveCsvLog: boolean) => {
    healthScanAbortRef.current?.abort();
    setHealthScanning(false);
    setHealthScanProgress(null);
    setHealthScanResults([]);
    setSession(null);
    setSimTransport(null);
    setCapabilities(null);
    setSgwProbe(null);
    setVin(null);
    setBatteryVolts(null);
    setSpeedMph(null);
    setActiveBcm(findModuleById('BCM_C'));
    setActiveBus('CAN_C');
    setSnifferRunning(false);
    setLiveSenderOnState(false);
    setLiveSenderStatus(null);
    setActiveOverrides([]);
    setTelemetryPolling(false);
    setTelemetryRecording(false);
    setTelemetryData(null);
    setBaroKpa(null);
    setTpmsReading(null);
    setTpmsOutcome(null);
    setTpmsUpdatedAt(null);
    if (!preserveCsvLog) {
      setRecordedRows([]);
      setPeaks({ boost: null, egt1: null, coolant: null, oil: null, trans: null });
      setEgtHistory([]);
      setRailHistory([]);
      setIatHistory([]);
    }
  }, []);

  const bootstrapSession = useCallback(
    async (elm: ElmSession, sim: GladiatorSimTransport | null) => {
      try {
        setConnectingStep('Initializing OBD adapter (ATZ / framing)...');
        const caps = await elm.initialize();

        setConnectingStep('Reading battery voltage & resolving BCM...');
        const volts = await elm.readPin16Voltage();
        const bcm = await resolveActiveBcm(elm);

        setConnectingStep('Reading chassis VIN...');
        const pcm = findModuleById('PCM');
        let resolvedVin: string | null = null;
        let vinResp =
          bcm.bits === 29
            ? await elm.withBusSafetyRestore('CAN_C', 29, () => elm.requestUds(bcm, '22F190', 1400))
            : await elm.requestUds(bcm, '22F190', 1400);
        if (!vinResp.ok || vinResp.bytes.length < 20) {
          vinResp = await elm.requestUds(pcm, '22F190', 1600);
        }
        if (vinResp.ok && vinResp.bytes.length >= 20) {
          const ascii = vinResp.bytes
            .slice(3, 20)
            .map((b) => String.fromCharCode(b))
            .join('')
            .trim();
          if (ascii.length === 17) resolvedVin = ascii;
        }

        // Passive SGW probe ONLY on connect (never silently brute-force 0x27 keys!)
        setConnectingStep('Checking Security Gateway / 12+8 Bypass...');
        elm.ihsViaGateway = false;
        const sgw = await detectSgwState(elm, bcm);

        // Commit session atomically AFTER bootstrap finishes so polling never races init!
        setCapabilities({ ...caps, deviceName: elm.deviceName });
        setActiveBcm(bcm);
        setVin(resolvedVin);
        setBatteryVolts(volts);
        setSpeedMph(0);
        setSgwProbe(sgw);
        setSimTransport(sim);
        setLastDisconnectNotice(null);
        setSession(elm);
        setTelemetryPolling(true);
      } catch (err) {
        await elm.close().catch(() => undefined);
        throw err;
      }
    },
    []
  );

  const handleUnexpectedDisconnect = useCallback(
    (deviceLabel: string, kind: 'ble' | 'serial') => {
      resetVehicleSessionState(true); // Preserve CSV pull logs!
      setLastDisconnectNotice({ deviceName: deviceLabel, kind, at: Date.now() });
      pushToast(
        {
          tone: 'error',
          title: `Connection Lost (${deviceLabel})`,
          detail: 'Link dropped. Any recorded CSV pull log was kept — tap Reconnect in the banner.',
        },
        7000
      );
    },
    [pushToast, resetVehicleSessionState]
  );

  const disconnect = useCallback(async () => {
    if (session && activeOverridesRef.current.length > 0 && !snifferRunning) {
      for (const m of [...activeOverridesRef.current]) {
        await releaseOverrideWithSession(session, m).catch(() => undefined);
      }
    }
    if (session) {
      await session.close().catch(() => undefined);
    }
    resetVehicleSessionState(true);
    setLastDisconnectNotice(null);
  }, [releaseOverrideWithSession, resetVehicleSessionState, session, snifferRunning]);

  const connectBle = useCallback(async () => {
    setConnectingMode('ble');
    setConnectingStep('Select your Bluetooth OBD adapter...');
    setConnectionError(null);
    try {
      if (session) await disconnect();
      const transport = new BleTransport();
      const elm = new ElmSession(transport, {
        onLog: appendLog,
        onMonitorFrame: handleMonitorFrame,
        onBusChange: setActiveBus,
        onDisconnect: () => handleUnexpectedDisconnect(transport.deviceName, 'ble'),
      });
      await bootstrapSession(elm, null);
      pushToast({ tone: 'success', title: `Connected: ${elm.deviceName}` });
    } catch (err) {
      if (!isUserCanceledPickerError(err)) {
        setConnectionError((err as Error).message);
      }
    } finally {
      setConnectingMode(null);
      setConnectingStep(null);
    }
  }, [appendLog, bootstrapSession, disconnect, handleMonitorFrame, handleUnexpectedDisconnect, pushToast, session]);

  const connectSerial = useCallback(async () => {
    setConnectingMode('serial');
    setConnectingStep('Select your Outgoing Serial / USB COM port...');
    setConnectionError(null);
    try {
      if (session) await disconnect();
      const transport = new SerialTransport();
      const elm = new ElmSession(transport, {
        onLog: appendLog,
        onMonitorFrame: handleMonitorFrame,
        onBusChange: setActiveBus,
        onDisconnect: () => handleUnexpectedDisconnect(transport.deviceName, 'serial'),
      });
      await bootstrapSession(elm, null);
      pushToast({ tone: 'success', title: `Connected: ${elm.deviceName}` });
    } catch (err) {
      if (!isUserCanceledPickerError(err)) {
        setConnectionError((err as Error).message);
      }
    } finally {
      setConnectingMode(null);
      setConnectingStep(null);
    }
  }, [appendLog, bootstrapSession, disconnect, handleMonitorFrame, handleUnexpectedDisconnect, pushToast, session]);

  const connectSimulator = useCallback(
    async (bypassInstalled = false) => {
      setConnectingMode('simulator');
      setConnectingStep('Starting 3.0L EcoDiesel Demo Truck...');
      setConnectionError(null);
      try {
        if (session) await disconnect();
        const sim = new GladiatorSimTransport({ sgwBypassInstalled: bypassInstalled });
        const elm = new ElmSession(sim, {
          onLog: appendLog,
          onMonitorFrame: handleMonitorFrame,
          onBusChange: setActiveBus,
        });
        await bootstrapSession(elm, sim);
        pushToast({
          tone: 'info',
          title: bypassInstalled ? 'Demo Truck: 12+8 Unlocked' : 'Demo Truck: Stock OBD (Read-Only)',
          detail: bypassInstalled
            ? 'Full simulated CAN-C & CAN-IHS read/write enabled.'
            : 'SGW is in-line. Use "Try Software Unlock" or switch to 12+8 Cable to test writes.',
        });
      } catch (err) {
        setConnectionError((err as Error).message);
      } finally {
        setConnectingMode(null);
        setConnectingStep(null);
      }
    },
    [appendLog, bootstrapSession, disconnect, handleMonitorFrame, pushToast, session]
  );

  const setSimulatorBypass = useCallback(
    async (bypassInstalled: boolean) => {
      if (!simTransport || !session) return;
      setProbingSgw(true);
      try {
        simTransport.sgwBypassInstalled = bypassInstalled;
        session.ihsViaGateway = !bypassInstalled && simTransport.softwareUnlocked;
        const sgw = await detectSgwState(session, activeBcm);
        if (!bypassInstalled && simTransport.softwareUnlocked) {
          setSgwProbe({
            ...sgw,
            state: 'sgw_software_unlocked',
            detail: 'Software SGW Unlock Active (UDS 0x27) on Stock OBD port',
          });
        } else {
          setSgwProbe(sgw);
        }
        setCapabilities((prev) => (prev ? { ...prev, deviceName: session.deviceName } : prev));
      } finally {
        setProbingSgw(false);
      }
    },
    [activeBcm, session, simTransport]
  );

  const reprobeSgw = useCallback(async () => {
    if (!session || probingSgw) return;
    setProbingSgw(true);
    try {
      const bcm = await resolveActiveBcm(session);
      setActiveBcm(bcm);
      const sgw = await detectSgwState(session, bcm);
      if (sgw.state === 'bypass_active') {
        session.ihsViaGateway = false;
        setSgwProbe(sgw);
      } else if (session.ihsViaGateway && sgwProbe?.state === 'sgw_software_unlocked') {
        // Keep active software unlock intact
        setSgwProbe(sgwProbe);
      } else {
        session.ihsViaGateway = false;
        setSgwProbe(sgw);
      }
      const v = await session.readPin16Voltage();
      if (v !== null) setBatteryVolts(v);
      setCapabilities((prev) => (prev ? { ...prev, deviceName: session.deviceName } : prev));
      pushToast({
        tone: canWriteThroughSgw(sgw.state) ? 'success' : 'info',
        title:
          sgw.state === 'bypass_active'
            ? '12+8 SGW Bypass Detected'
            : 'SGW In-Line (Read-Only)',
        detail: sgw.detail,
      });
    } finally {
      setProbingSgw(false);
    }
  }, [probingSgw, pushToast, session, sgwProbe]);

  const attemptSoftwareSgwUnlock = useCallback(async (): Promise<SgwProbeResult | null> => {
    if (!session || probingSgw) return null;
    setProbingSgw(true);
    try {
      session.ihsViaGateway = false;
      const sgw = await detectSgwState(session, activeBcm);
      if (!sgw.sgwAnswered47E) {
        setSgwProbe(sgw);
        pushToast({
          tone: sgw.state === 'bypass_active' ? 'success' : 'warn',
          title: sgw.state === 'bypass_active' ? '12+8 Cable Already Active' : 'SGW 47E Did Not Respond',
          detail: sgw.detail,
        });
        return sgw;
      }

      const softwareUnlock = await unlockSgwSoftware(session);
      if (softwareUnlock.unlocked) {
        session.ihsViaGateway = true;
        const levelHex = (softwareUnlock.level ?? 0).toString(16).padStart(2, '0').toUpperCase();
        const nextProbe: SgwProbeResult = {
          ...sgw,
          state: 'sgw_software_unlocked',
          detail: `Software SGW Unlock Active — UDS 0x27 accepted via "${softwareUnlock.algorithm}" (level 0x${levelHex}); writes & IHS relay open on stock OBD port`,
          softwareUnlock,
        };
        setSgwProbe(nextProbe);
        setCapabilities((prev) => (prev ? { ...prev, deviceName: session.deviceName } : prev));
        pushToast({
          tone: 'success',
          title: 'Software SGW Unlock Succeeded',
          detail: `Level 0x${levelHex} accepted (${softwareUnlock.algorithm}). Writes & Uconnect relay open.`,
        });
        return nextProbe;
      }

      const lockedOut = softwareUnlock.attempts.some((a) => a.outcome === 'locked_out');
      const failedProbe: SgwProbeResult = {
        ...sgw,
        detail: lockedOut
          ? 'SGW temporarily locked out (NRC 0x36/0x37) — cycle ignition OFF/ON or use your 12+8 cable.'
          : `Software unlock rejected (${softwareUnlock.attempts.length} attempt${softwareUnlock.attempts.length === 1 ? '' : 's'}). Use your 12+8 cable for reliable writes.`,
        softwareUnlock,
      };
      setSgwProbe(failedProbe);
      pushToast({
        tone: 'warn',
        title: lockedOut ? 'SGW Temporary Lockout (NRC 0x36/0x37)' : 'Software SGW Unlock Rejected',
        detail: failedProbe.detail,
      }, 6500);
      return failedProbe;
    } finally {
      setProbingSgw(false);
    }
  }, [activeBcm, probingSgw, pushToast, session]);

  const lastSpeedUpdateAtRef = useRef<number>(0);
  const updateLiveVitals = useCallback((volts: number | null, mph: number | null) => {
    if (volts !== null) setBatteryVolts(volts);
    if (mph !== null) {
      lastSpeedUpdateAtRef.current = Date.now();
      setSpeedMph(mph);
    }
  }, []);

  // Centralized Wake Lock across ALL connected vehicle workflows (gauges, coding, scans, TPMS, sniffer)
  const { awakeLocked, status: wakeLockStatus } = useWakeLockStatus(Boolean(session));

  // Protect real hardware connections or active CSV pull logs from accidental reload / pull-to-refresh
  useEffect(() => {
    const shouldWarn = Boolean(session && !simTransport) || (telemetryRecording && recordedRows.length > 0);
    if (!shouldWarn) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [recordedRows.length, session, simTransport, telemetryRecording]);

  // Keep-Alive TesterPresent (`3E 80`) while Trail Box 0x2F overrides are active so FCA ECUs hold 10 03
  useEffect(() => {
    if (!session || activeOverrides.length === 0 || snifferRunning) return;
    const timer = setInterval(() => {
      const first = activeOverridesRef.current[0];
      if (!first) return;
      const ecu: EcuEndpoint = {
        id: first.txId,
        shortName: first.name,
        fullName: first.name,
        bus: first.bus,
        bits: first.bits,
        txId: first.txId,
        rxId: first.rxId,
        scheme: first.scheme,
        category: 'body',
        provenance: 'jl_jt_architecture',
      };
      if (ecu.bus === 'CAN_C' && ecu.bits === 11) {
        session.requestUds(ecu, '3E00', 800).catch(() => undefined);
      }
    }, 3500);
    return () => clearInterval(timer);
  }, [activeOverrides.length, session, snifferRunning]);

  // Lifted Health Scan runner
  const runHealthScan = useCallback(
    async (includeCanIhs: boolean) => {
      if (!session || healthScanning || snifferRunning) return;
      const controller = new AbortController();
      healthScanAbortRef.current = controller;
      setHealthScanning(true);
      setHealthScanResults([]);
      setHealthScanProgress({ current: 0, total: includeCanIhs ? 17 : 10, label: 'Starting scan...' });

      try {
        const res = await scanAllGladiatorModules(session, {
          includeCanIhs,
          sgwState: sgwProbe?.state,
          signal: controller.signal,
          onProgress: (current, total, ecu) => {
            setHealthScanProgress({ current, total, label: `${ecu.shortName}` });
          },
          onModuleResult: (row) => {
            setHealthScanResults((prev) => [...prev, row]);
          },
        });
        if (!controller.signal.aborted) {
          setHealthScanResults(res);
          const faultCount = res.reduce((acc, r) => acc + r.dtcs.length, 0);
          pushToast({
            tone: faultCount > 0 ? 'warn' : 'success',
            title: faultCount > 0 ? `Health Scan: ${faultCount} fault${faultCount === 1 ? '' : 's'} found` : 'Health Scan: All reachable modules clean',
          });
        } else {
          pushToast({ tone: 'info', title: 'Health Scan cancelled', detail: 'CAN-C primary bus restored.' });
        }
      } catch (err) {
        pushToast({ tone: 'error', title: 'Health Scan error', detail: (err as Error).message });
      } finally {
        healthScanAbortRef.current = null;
        setHealthScanning(false);
        setHealthScanProgress(null);
      }
    },
    [healthScanning, pushToast, session, sgwProbe?.state, snifferRunning]
  );

  // v7 live-feature sender (TurnCam / Nav-in-Motion)
  const speedMphRef = useRef<number | null>(speedMph);
  useEffect(() => {
    speedMphRef.current = speedMph;
  }, [speedMph]);

  const batteryVoltsRef = useRef<number | null>(batteryVolts);
  useEffect(() => {
    batteryVoltsRef.current = batteryVolts;
  }, [batteryVolts]);

  const liveTickInFlightRef = useRef(false);
  const liveSenderActive =
    liveSenderOn &&
    Boolean(session) &&
    !snifferRunning &&
    canWriteThroughSgw(sgwProbe?.state ?? 'unknown');

  useEffect(() => {
    if (!liveSenderOn) return;
    if (!session || !canWriteThroughSgw(sgwProbe?.state ?? 'unknown')) {
      setLiveSenderStatus({
        state: 'waiting_prereq',
        ok: false,
        detail: !session
          ? 'Waiting for OBD connection'
          : 'Waiting for 12+8 cable or Software SGW Unlock',
        ticks: 0,
      });
      return;
    }
    if (snifferRunning) {
      setLiveSenderStatus((prev) => ({
        state: 'paused_sniffer',
        ok: true,
        detail: 'Paused while Passive CAN Sniffer is running',
        ticks: prev?.ticks ?? 0,
      }));
    }
  }, [liveSenderOn, session, sgwProbe?.state, snifferRunning]);

  useEffect(() => {
    if (!liveSenderActive || !session) return;
    let cancelled = false;
    const timer = setInterval(async () => {
      if (cancelled || liveTickInFlightRef.current) return;
      liveTickInFlightRef.current = true;
      try {
        const res = await tickLiveFeatures(session, activeBcm, () => speedMphRef.current, {
          getBatteryVolts: () => batteryVoltsRef.current,
          isSpeedStale: () => Date.now() - lastSpeedUpdateAtRef.current > 2500,
          onSpeedSample: (mph) => {
            if (!cancelled) {
              lastSpeedUpdateAtRef.current = Date.now();
              setSpeedMph(mph);
            }
          },
        });
        if (!cancelled) {
          if (res.ok) {
            consecutiveLiveErrsRef.current = 0;
          } else {
            consecutiveLiveErrsRef.current += 1;
          }
          const nextState: LiveSenderStatusState['state'] = !res.ok
            ? 'error'
            : res.detail.startsWith('Idle')
              ? 'idle'
              : res.detail.startsWith('Paused')
                ? 'paused_sniffer'
                : 'synced';
          setLiveSenderStatus((prev) => ({
            state: nextState,
            ok: res.ok,
            detail: res.detail,
            ticks: (prev?.ticks ?? 0) + (res.ok && res.wrote ? 1 : 0),
          }));

          // Circuit breaker: auto-pause after 3 consecutive real errors so we never spam failing 0x2E writes
          if (consecutiveLiveErrsRef.current >= 3) {
            setLiveSenderOnState(false);
            pushToast(
              {
                tone: 'error',
                title: 'Live Sender Auto-Paused',
                detail: `Stopped after 3 consecutive errors: ${res.detail}`,
              },
              6500
            );
          }
        }
      } catch (err) {
        if (!cancelled) {
          consecutiveLiveErrsRef.current += 1;
          setLiveSenderStatus((prev) => ({
            state: 'error',
            ok: false,
            detail: (err as Error).message || 'Live sender tick failed',
            ticks: prev?.ticks ?? 0,
          }));
        }
      } finally {
        liveTickInFlightRef.current = false;
      }
    }, 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeBcm, liveSenderActive, pushToast, session]);

  const startSniffer = useCallback(
    async (bus: BusTarget, filterCanId?: string) => {
      if (!session) return;
      snifferEngineRef.current.reset();
      await session.startPassiveMonitor(bus, filterCanId);
      setSnifferRunning(true);
    },
    [session]
  );

  const stopSniffer = useCallback(async () => {
    if (!session) return;
    await session.stopPassiveMonitor();
    setSnifferRunning(false);
  }, [session]);

  const clearSniffer = useCallback(() => {
    snifferEngineRef.current.reset();
    setSnifferFrames([]);
    setUdsTransactions([]);
  }, []);

  return (
    <GladiatorContext.Provider
      value={{
        activeTab,
        setActiveTab,
        session,
        simTransport,
        deviceName: session?.deviceName ?? capabilities?.deviceName ?? null,
        connecting: connectingMode !== null,
        connectingMode,
        connectingStep,
        connectionError,
        clearConnectionError: () => setConnectionError(null),
        lastDisconnectNotice,
        clearDisconnectNotice: () => setLastDisconnectNotice(null),
        capabilities,
        activeBus,
        activeBcm,
        sgwState: sgwProbe?.state ?? 'unknown',
        sgwProbe,
        probingSgw,
        vin,
        batteryVolts,
        speedMph,
        updateLiveVitals,
        connectBle,
        connectSerial,
        connectSimulator,
        setSimulatorBypass,
        disconnect,
        reprobeSgw,
        attemptSoftwareSgwUnlock,
        snapshots,
        macros,
        refreshVault,
        terminalLogs,
        clearTerminalLogs: () => setTerminalLogs([]),
        terminalOpen,
        setTerminalOpen,
        themeMode,
        setThemeMode,
        cycleThemeMode,
        nightTrailMode: themeMode === 'night',
        setNightTrailMode: (on: boolean) => setThemeMode(on ? 'night' : 'dark'),
        stage2DeleteMode,
        setStage2DeleteMode,
        awakeLocked,
        wakeLockStatus,
        toasts,
        pushToast,
        dismissToast,
        liveSenderOn,
        setLiveSenderOn,
        liveSenderStatus,
        activeOverrides,
        registerActiveOverride,
        unregisterActiveOverride,
        releaseOverride,
        releaseAllOverrides,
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
        healthScanResults,
        healthScanning,
        healthScanProgress,
        healthScanRevision,
        bumpHealthScanRevision,
        runHealthScan,
        cancelHealthScan,
        clearHealthScanResults,
        tpmsReading,
        tpmsOutcome,
        tpmsUpdatedAt,
        setTpmsState,
        snifferRunning,
        snifferFrames,
        udsTransactions,
        startSniffer,
        stopSniffer,
        clearSniffer,
      }}
    >
      {children}
    </GladiatorContext.Provider>
  );
};

export function useGladiator(): GladiatorContextValue {
  const ctx = useContext(GladiatorContext);
  if (!ctx) throw new Error('useGladiator must be used within GladiatorProvider');
  return ctx;
}
