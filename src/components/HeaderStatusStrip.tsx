import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bluetooth,
  Cable,
  ChevronDown,
  Cpu,
  Flame,
  KeyRound,
  Loader2,
  Moon,
  Power,
  Radio,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Terminal,
  X,
  Zap,
} from 'lucide-react';
import { ThemeMode, useGladiator } from '../context/GladiatorContext';
import { canWriteThroughSgw } from '../lib/gladiator/sgwUnlock';
import { ConfirmDialog } from './ConfirmDialog';

const THEME_META: Record<
  ThemeMode,
  {
    label: string;
    shortLabel: string;
    nextLabel: string;
    icon: React.FC<{ className?: string }>;
    pillClass: string;
  }
> = {
  dark: {
    label: 'Dark Cab',
    shortLabel: 'Dark',
    nextLabel: 'Sun High-Contrast',
    icon: Moon,
    pillClass: 'border-slate-700/80 bg-slate-900/80 text-slate-300 hover:text-slate-100',
  },
  sun: {
    label: 'Sun High-Contrast',
    shortLabel: 'Sun',
    nextLabel: 'Night Vision',
    icon: Sun,
    pillClass: 'border-amber-500/60 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30',
  },
  night: {
    label: 'Night Vision',
    shortLabel: 'Night',
    nextLabel: 'Dark Cab',
    icon: Flame,
    pillClass: 'border-orange-500/60 bg-orange-500/20 text-orange-200 hover:bg-orange-500/30',
  },
};

export const HeaderStatusStrip: React.FC = () => {
  const {
    session,
    simTransport,
    deviceName,
    connecting,
    connectingMode,
    connectingStep,
    connectionError,
    clearConnectionError,
    activeBus,
    activeBcm,
    sgwState,
    sgwProbe,
    probingSgw,
    vin,
    batteryVolts,
    connectBle,
    connectSerial,
    connectSimulator,
    setSimulatorBypass,
    disconnect,
    reprobeSgw,
    attemptSoftwareSgwUnlock,
    terminalOpen,
    setTerminalOpen,
    themeMode,
    cycleThemeMode,
    liveSenderOn,
    setLiveSenderOn,
    liveSenderStatus,
    activeOverrides,
    recordedRows,
    activeTab,
    setActiveTab,
  } = useGladiator();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [accessPopoverOpen, setAccessPopoverOpen] = useState(false);
  const [confirmDisconnectOpen, setConfirmDisconnectOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  const accessPopoverRef = useRef<HTMLDivElement | null>(null);
  const mobileSheetRef = useRef<HTMLDivElement | null>(null);

  const hasWebSerial = typeof navigator !== 'undefined' && 'serial' in navigator;
  const isWriteCapable = canWriteThroughSgw(sgwState);
  const isLowVoltage = batteryVolts !== null && batteryVolts < 12.0;
  const themeInfo = THEME_META[themeMode];
  const ThemeIcon = themeInfo.icon;

  // Close popovers on session drop
  useEffect(() => {
    if (!session) {
      setAccessPopoverOpen(false);
    }
  }, [session]);

  // Close desktop access popover or mobile tools sheet on outside click / Escape
  useEffect(() => {
    if (!accessPopoverOpen && !mobileMenuOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setAccessPopoverOpen(false);
        setMobileMenuOpen(false);
      }
    };

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        accessPopoverOpen &&
        accessPopoverRef.current &&
        !accessPopoverRef.current.contains(target)
      ) {
        setAccessPopoverOpen(false);
      }
      if (
        mobileMenuOpen &&
        mobileSheetRef.current &&
        !mobileSheetRef.current.contains(target)
      ) {
        setMobileMenuOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [accessPopoverOpen, mobileMenuOpen]);

  const requestDisconnect = () => {
    setMobileMenuOpen(false);
    setAccessPopoverOpen(false);
    if (simTransport) {
      void disconnect();
      return;
    }
    setConfirmDisconnectOpen(true);
  };

  const confirmRealDisconnect = async () => {
    setDisconnecting(true);
    try {
      await disconnect();
    } finally {
      setDisconnecting(false);
      setConfirmDisconnectOpen(false);
    }
  };

  const handleLiveSenderBadgeClick = () => {
    if (activeTab === 'trailbox') {
      setLiveSenderOn(false);
    } else {
      setActiveTab('trailbox');
    }
  };

  const compactAccessLabel =
    sgwState === 'bypass_active'
      ? '12+8'
      : sgwState === 'sgw_software_unlocked'
        ? 'SW'
        : 'READ';

  const desktopAccessLabel =
    sgwState === 'bypass_active'
      ? 'Full R/W · 12+8'
      : sgwState === 'sgw_software_unlocked'
        ? 'Full R/W · Software'
        : 'Read-Only · SGW';

  const busLabel = activeBus === 'CAN_IHS' ? 'CAN-IHS' : 'CAN-C';

  const subtitleText = session
    ? `${deviceName || 'Connected'}${vin ? ` · ${vin}` : ''}`
    : connecting && connectingStep
      ? connectingStep
      : 'OFF-ROAD PAGES · Ready to Link';

  const renderSoftwareUnlockAttempts = () => {
    const attempts = sgwProbe?.softwareUnlock?.attempts;
    if (!attempts || attempts.length === 0) return null;
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2.5 space-y-1.5">
        <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
          0x27 Unlock Attempt Log ({attempts.length})
        </div>
        <ul className="max-h-28 space-y-1 overflow-y-auto font-mono text-[11px]">
          {attempts.map((a, idx) => (
            <li
              key={`${a.level}-${a.algorithm}-${idx}`}
              className="flex items-start justify-between gap-2 text-slate-300"
            >
              <span className="truncate">
                0x{a.level.toString(16).padStart(2, '0').toUpperCase()} · {a.algorithm}
              </span>
              <span
                className={`shrink-0 font-bold ${
                  a.outcome === 'accepted'
                    ? 'text-emerald-300'
                    : a.outcome === 'locked_out'
                      ? 'text-red-300'
                      : 'text-amber-300'
                }`}
              >
                {a.outcome}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  };

  return (
    <>
      <header
        ref={mobileSheetRef}
        className="uconnect-bezel sticky top-0 z-30 border-b border-slate-800/90 pt-[env(safe-area-inset-top)] backdrop-blur-md"
      >
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 py-1.5 md:py-2 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] md:pl-[max(1rem,env(safe-area-inset-left))] md:pr-[max(1rem,env(safe-area-inset-right))]">
          {/* Brand Emblem + Live Device Title */}
          <div className="flex min-w-0 items-center gap-2.5 md:gap-3">
            <div className="flex h-9 w-9 md:h-10 md:w-10 shrink-0 items-center justify-center rounded-xl border border-orange-500/50 bg-gradient-to-b from-orange-500/25 to-orange-950/40 font-mono text-xs font-extrabold text-orange-300 shadow-[0_0_16px_rgba(249,115,22,0.2)]">
              JT
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-xs font-extrabold tracking-wide text-slate-100 sm:text-sm md:text-base">
                  <span className="sm:hidden">
                    JT <span className="text-orange-400">PILOT</span>
                  </span>
                  <span className="hidden sm:inline">
                    GLADIATOR <span className="text-orange-400">PILOT</span>
                  </span>
                </h1>
                <span className="hidden rounded border border-orange-500/35 bg-orange-500/10 px-1.5 py-0.5 font-mono text-[10px] font-bold text-orange-300 lg:inline">
                  OFF-ROAD PAGES
                </span>
                <span className="hidden rounded border border-slate-700/80 bg-slate-900/90 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-300 xl:inline">
                  3.0L ECODIESEL
                </span>
              </div>
              <div
                title={subtitleText}
                className="max-w-[180px] truncate font-mono text-[11px] text-slate-400 sm:max-w-[340px]"
              >
                {subtitleText}
              </div>
            </div>
          </div>

          {/* Compact 1-Row Mobile Controls (< md) */}
          <div className="flex shrink-0 items-center gap-1.5 md:hidden">
            {session && (
              <button
                type="button"
                onClick={() => setMobileMenuOpen((prev) => !prev)}
                aria-label={`Vehicle status: ${compactAccessLabel}, ${
                  batteryVolts !== null ? `${batteryVolts.toFixed(1)} volts` : 'voltage unavailable'
                }${isLowVoltage ? ', low voltage warning' : ''}. Tap for link tools.`}
                className={`flex min-h-[44px] items-center gap-1.5 rounded-xl border px-2 py-1 font-mono text-[11px] font-bold transition ${
                  isLowVoltage
                    ? 'border-red-500/60 bg-red-500/20 text-red-100'
                    : isWriteCapable
                      ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                      : 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                }`}
              >
                {probingSgw ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
                ) : isWriteCapable ? (
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>{compactAccessLabel}</span>
                <span className="text-slate-500" aria-hidden="true">
                  ·
                </span>
                {isLowVoltage && (
                  <AlertTriangle className="h-3 w-3 shrink-0 text-red-300" aria-hidden="true" />
                )}
                <span>
                  {batteryVolts !== null ? `${batteryVolts.toFixed(1)}V` : '—V'}
                  {isLowVoltage ? ' LOW' : ''}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={cycleThemeMode}
              aria-label={`Theme: ${themeInfo.label}. Switch to ${themeInfo.nextLabel}`}
              title={`Theme: ${themeInfo.label} (tap for ${themeInfo.nextLabel})`}
              className={`flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border transition ${themeInfo.pillClass}`}
            >
              <ThemeIcon className="h-4 w-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-header-tools-sheet"
              aria-label={mobileMenuOpen ? 'Close vehicle tools menu' : 'Open vehicle link and tools menu'}
              className={`relative flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border transition ${
                mobileMenuOpen
                  ? 'border-orange-500/60 bg-orange-500/20 text-orange-200'
                  : 'border-slate-700/80 bg-slate-900/80 text-slate-200 hover:bg-slate-800'
              }`}
            >
              {mobileMenuOpen ? (
                <X className="h-4 w-4" aria-hidden="true" />
              ) : (
                <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
              )}
              {liveSenderOn && !mobileMenuOpen && (
                <span
                  className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-orange-400"
                  aria-hidden="true"
                />
              )}
            </button>
          </div>

          {/* Desktop Controls (>= md) */}
          <div className="hidden shrink-0 items-center gap-2 md:flex">
            {/* 3-Mode Theme Cycle Pill */}
            <button
              type="button"
              onClick={cycleThemeMode}
              aria-label={`Theme: ${themeInfo.label}. Switch to ${themeInfo.nextLabel}`}
              title={`Theme: ${themeInfo.label} — click to switch to ${themeInfo.nextLabel}`}
              className={`flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${themeInfo.pillClass}`}
            >
              <ThemeIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="xl:hidden">{themeInfo.shortLabel}</span>
              <span className="hidden xl:inline">{themeInfo.label}</span>
            </button>

            {!session ? (
              <>
                <button
                  type="button"
                  onClick={connectBle}
                  disabled={connecting}
                  title={connectingMode === 'ble' ? connectingStep ?? 'Pairing Bluetooth...' : 'Connect Bluetooth LE OBD adapter'}
                  className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-orange-500/50 bg-orange-500/20 px-3.5 py-1.5 text-xs font-bold text-orange-200 transition hover:bg-orange-500/30 disabled:opacity-50"
                >
                  {connectingMode === 'ble' ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Bluetooth className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>{connectingMode === 'ble' ? 'Pairing...' : 'Bluetooth'}</span>
                </button>

                {hasWebSerial && (
                  <button
                    type="button"
                    onClick={connectSerial}
                    disabled={connecting}
                    title={connectingMode === 'serial' ? connectingStep ?? 'Opening COM port...' : 'Connect USB / Bluetooth Classic Serial COM port'}
                    className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3.5 py-1.5 text-xs font-bold text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-50"
                  >
                    {connectingMode === 'serial' ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Cable className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>{connectingMode === 'serial' ? 'Opening...' : 'Serial'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => connectSimulator(true)}
                  disabled={connecting}
                  title={connectingMode === 'simulator' ? connectingStep ?? 'Starting Demo Truck...' : 'Launch interactive 3.0L EcoDiesel Demo Truck'}
                  className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-1.5 text-xs font-bold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  {connectingMode === 'simulator' ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Cpu className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>{connectingMode === 'simulator' ? 'Starting...' : 'Demo Truck'}</span>
                </button>

                {/* Raw Hex Console always accessible even when disconnected */}
                <button
                  type="button"
                  onClick={() => setTerminalOpen(!terminalOpen)}
                  aria-label="Toggle Raw Hex Console"
                  aria-expanded={terminalOpen}
                  title="Toggle Raw AT / UDS Hex Console"
                  className={`flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border font-mono text-xs font-semibold transition ${
                    terminalOpen
                      ? 'border-orange-500/60 bg-orange-500/25 text-orange-200'
                      : 'border-slate-700/80 bg-slate-900/80 text-slate-300 hover:text-slate-100'
                  }`}
                >
                  <Terminal className="h-4 w-4" aria-hidden="true" />
                </button>
              </>
            ) : (
              <>
                {/* Simulator Cable Mode Switcher (purple exclusively for Demo Sim) */}
                {simTransport && (
                  <button
                    type="button"
                    onClick={() => setSimulatorBypass(!simTransport.sgwBypassInstalled)}
                    disabled={probingSgw}
                    title="Switch simulated cable between Stock OBD Port and 12+8 SGW Bypass"
                    className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-purple-500/45 bg-purple-500/15 px-3 py-1.5 text-xs font-bold text-purple-200 transition hover:bg-purple-500/25 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${probingSgw ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>
                      {simTransport.sgwBypassInstalled ? 'Sim: 12+8 Cable' : 'Sim: Stock OBD'}
                    </span>
                  </button>
                )}

                {/* Access Mode Pill + SGW Popover */}
                <div ref={accessPopoverRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setAccessPopoverOpen((prev) => !prev)}
                    aria-expanded={accessPopoverOpen}
                    aria-haspopup="dialog"
                    title="Inspect Security Gateway status, re-check gateway, or try experimental software unlock"
                    className={`flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                      isWriteCapable
                        ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                        : 'border-amber-500/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                    }`}
                  >
                    {probingSgw ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : isWriteCapable ? (
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{probingSgw ? 'Checking SGW...' : desktopAccessLabel}</span>
                    <ChevronDown className="h-3.5 w-3.5 opacity-75" aria-hidden="true" />
                  </button>

                  {accessPopoverOpen && (
                    <div
                      role="dialog"
                      aria-label="Security Gateway Access Controls"
                      className="uconnect-card absolute right-0 mt-2 w-80 rounded-2xl border border-slate-700/90 p-4 shadow-2xl z-40 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-xs font-extrabold text-slate-100">
                            {sgwState === 'bypass_active'
                              ? '12+8 SGW Bypass Active'
                              : sgwState === 'sgw_software_unlocked'
                                ? 'Software SGW Unlock Active'
                                : 'Stock OBD Port (Read-Only)'}
                          </div>
                          <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                            {sgwProbe?.detail ||
                              'Gateway status ready. Re-check if you swapped between stock OBD and 12+8 bypass.'}
                          </p>
                          <div className="mt-1.5 font-mono text-[10px] text-slate-400">
                            Active BCM: {activeBcm.id} ({activeBcm.txId}→{activeBcm.rxId})
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setAccessPopoverOpen(false)}
                          aria-label="Close gateway status popover"
                          className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                        >
                          <X className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>

                      <div className="space-y-2">
                        <button
                          type="button"
                          onClick={() => void reprobeSgw()}
                          disabled={probingSgw}
                          className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-900/90 px-3 py-2 text-xs font-bold text-slate-200 transition hover:bg-slate-800 disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${probingSgw ? 'animate-spin' : ''}`}
                            aria-hidden="true"
                          />
                          <span>{probingSgw ? 'Probing Gateway...' : 'Re-Check Gateway'}</span>
                        </button>

                        {!isWriteCapable && (
                          <div className="space-y-1.5">
                            <button
                              type="button"
                              onClick={() => void attemptSoftwareSgwUnlock()}
                              disabled={probingSgw}
                              className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-amber-500/50 bg-amber-500/15 px-3 py-2 text-xs font-bold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-50"
                            >
                              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Try Software SGW Unlock (0x27)</span>
                            </button>
                            <p className="text-[10px] leading-relaxed text-slate-400">
                              Opt-in experimental UDS 0x27 seed/key attempt on SGW 47E. A physical
                              12+8 bypass cable remains the most reliable path for writes.
                            </p>
                          </div>
                        )}
                      </div>

                      {renderSoftwareUnlockAttempts()}
                    </div>
                  )}
                </div>

                {/* Active Bus Badge */}
                <span
                  title={
                    activeBus === 'CAN_IHS'
                      ? 'Active Bus: CAN-IHS 125 kbps (Pins 3 & 11 / Gateway Relay)'
                      : 'Active Bus: CAN-C 500 kbps (Pins 6 & 14)'
                  }
                  className={`flex min-h-[44px] items-center gap-1.5 rounded-xl border px-2.5 py-1.5 font-mono text-xs font-bold ${
                    activeBus === 'CAN_IHS'
                      ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                      : 'border-slate-700/80 bg-slate-900/90 text-slate-300'
                  }`}
                >
                  <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{busLabel}</span>
                </span>

                {/* Live Sender Active Badge (when enabled) */}
                {liveSenderOn && (
                  <button
                    type="button"
                    onClick={handleLiveSenderBadgeClick}
                    title={
                      activeTab === 'trailbox'
                        ? `Live Sender active (${liveSenderStatus?.detail || 'running'}). Click to turn off.`
                        : `Live Sender active (${liveSenderStatus?.detail || 'running'}). Click to open Trail Box.`
                    }
                    className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-orange-500/60 bg-orange-500/20 px-2.5 py-1.5 font-mono text-xs font-extrabold text-orange-200 transition hover:bg-orange-500/30"
                  >
                    <Radio className="h-3.5 w-3.5 text-orange-400" aria-hidden="true" />
                    <span>{activeTab === 'trailbox' ? 'Live: Stop' : 'Live On'}</span>
                  </button>
                )}

                {/* Battery Voltage Pill */}
                <span
                  title={
                    isLowVoltage
                      ? 'Low battery voltage (< 12.0V). Avoid ECU writes until voltage recovers.'
                      : 'OBD Pin 16 battery voltage'
                  }
                  className={`flex min-h-[44px] items-center gap-1 rounded-xl border px-2.5 py-1.5 font-mono text-xs font-bold ${
                    isLowVoltage
                      ? 'border-red-500/60 bg-red-500/20 text-red-100'
                      : 'border-slate-700/80 bg-slate-900/90 text-emerald-300'
                  }`}
                >
                  {isLowVoltage ? (
                    <AlertTriangle className="h-3.5 w-3.5 text-red-300" aria-hidden="true" />
                  ) : (
                    <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {batteryVolts !== null ? `${batteryVolts.toFixed(1)}V` : '—V'}
                    {isLowVoltage ? ' LOW' : ''}
                  </span>
                </span>

                {/* Developer Hex Console Button */}
                <button
                  type="button"
                  onClick={() => setTerminalOpen(!terminalOpen)}
                  aria-label="Toggle Raw Hex Console"
                  aria-expanded={terminalOpen}
                  title="Toggle Raw AT / UDS Hex Console"
                  className={`flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border font-mono text-xs font-semibold transition ${
                    terminalOpen
                      ? 'border-orange-500/60 bg-orange-500/25 text-orange-200'
                      : 'border-slate-700/80 bg-slate-900/80 text-slate-300 hover:text-slate-100'
                  }`}
                >
                  <Terminal className="h-4 w-4" aria-hidden="true" />
                </button>

                {/* Disconnect Button */}
                <button
                  type="button"
                  onClick={requestDisconnect}
                  aria-label="Disconnect OBD adapter"
                  title="Disconnect OBD adapter"
                  className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-red-500/40 bg-red-500/15 text-red-200 transition hover:bg-red-500/25"
                >
                  <Power className="h-4 w-4" aria-hidden="true" />
                </button>
              </>
            )}
          </div>
        </div>

        {/* Mobile Tools & Link Dropdown Sheet (< md) */}
        {mobileMenuOpen && (
          <div
            id="mobile-header-tools-sheet"
            className="border-t border-slate-800/90 bg-slate-950/95 px-4 py-3.5 shadow-2xl md:hidden space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
              <span>OFF-ROAD PAGES · 3.0L ECODIESEL</span>
              <span>Theme: {themeInfo.label}</span>
            </div>

            {!session ? (
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    void connectBle();
                  }}
                  disabled={connecting}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-orange-500/50 bg-orange-500/20 px-4 py-2 text-xs font-bold text-orange-100 hover:bg-orange-500/30 disabled:opacity-50"
                >
                  {connectingMode === 'ble' ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Bluetooth className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>
                    {connectingMode === 'ble'
                      ? connectingStep || 'Pairing Bluetooth...'
                      : 'Connect Bluetooth LE'}
                  </span>
                </button>

                {hasWebSerial && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      void connectSerial();
                    }}
                    disabled={connecting}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-sky-500/45 bg-sky-500/15 px-4 py-2 text-xs font-bold text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
                  >
                    {connectingMode === 'serial' ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Cable className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>
                      {connectingMode === 'serial'
                        ? connectingStep || 'Opening Serial...'
                        : 'Connect Serial / USB'}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    void connectSimulator(true);
                  }}
                  disabled={connecting}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/45 bg-emerald-500/15 px-4 py-2 text-xs font-bold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  {connectingMode === 'simulator' ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Cpu className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>
                    {connectingMode === 'simulator' ? 'Starting Demo...' : 'Launch Demo Truck (12+8)'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setTerminalOpen(!terminalOpen);
                    setMobileMenuOpen(false);
                  }}
                  aria-expanded={terminalOpen}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-900/90 px-4 py-2 font-mono text-xs font-bold text-slate-200 hover:bg-slate-800"
                >
                  <Terminal className="h-4 w-4" aria-hidden="true" />
                  <span>{terminalOpen ? 'Hide Raw Hex Console' : 'Open Raw Hex Console'}</span>
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                {/* Connected Vitals Summary Pills */}
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`flex min-h-[36px] items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-xs font-bold ${
                      activeBus === 'CAN_IHS'
                        ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                        : 'border-slate-700 bg-slate-900 text-slate-200'
                    }`}
                  >
                    <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                    Bus: {busLabel}
                  </span>
                  <span
                    className={`flex min-h-[36px] items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-xs font-bold ${
                      isLowVoltage
                        ? 'border-red-500/60 bg-red-500/20 text-red-100'
                        : 'border-slate-700 bg-slate-900 text-emerald-300'
                    }`}
                  >
                    {isLowVoltage ? (
                      <AlertTriangle className="h-3.5 w-3.5 text-red-300" aria-hidden="true" />
                    ) : (
                      <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {batteryVolts !== null ? `${batteryVolts.toFixed(1)}V` : '—V'}
                    {isLowVoltage ? ' LOW' : ''}
                  </span>
                  <span className="flex min-h-[36px] items-center rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-1 font-mono text-[11px] text-slate-300">
                    BCM: {activeBcm.id}
                  </span>
                </div>

                {/* Live Sender Control (when active) */}
                {liveSenderOn && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-orange-500/45 bg-orange-950/30 p-2.5">
                    <div className="flex min-w-0 items-center gap-2 text-xs font-bold text-orange-200">
                      <Radio className="h-4 w-4 shrink-0 text-orange-400" aria-hidden="true" />
                      <span className="truncate">
                        Live Sender Active ({liveSenderStatus?.state || 'running'})
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveTab('trailbox');
                          setMobileMenuOpen(false);
                        }}
                        className="min-h-[44px] rounded-lg border border-orange-500/40 bg-orange-500/15 px-3 text-xs font-bold text-orange-100"
                      >
                        Open
                      </button>
                      <button
                        type="button"
                        onClick={() => setLiveSenderOn(false)}
                        className="min-h-[44px] rounded-lg border border-red-500/45 bg-red-500/15 px-3 text-xs font-bold text-red-200"
                      >
                        Stop
                      </button>
                    </div>
                  </div>
                )}

                {/* Demo Sim Cable Switcher */}
                {simTransport && (
                  <button
                    type="button"
                    onClick={() => void setSimulatorBypass(!simTransport.sgwBypassInstalled)}
                    disabled={probingSgw}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-purple-500/45 bg-purple-500/15 px-4 py-2 text-xs font-bold text-purple-200 hover:bg-purple-500/25 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-4 w-4 ${probingSgw ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>
                      {simTransport.sgwBypassInstalled
                        ? 'Sim: 12+8 Cable (Switch to Stock OBD)'
                        : 'Sim: Stock OBD (Switch to 12+8 Cable)'}
                    </span>
                  </button>
                )}

                {/* SGW Access & Experimental Unlock */}
                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3 space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-100">
                    {isWriteCapable ? (
                      <ShieldCheck className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                    ) : (
                      <ShieldAlert className="h-4 w-4 text-amber-400" aria-hidden="true" />
                    )}
                    <span>{desktopAccessLabel}</span>
                  </div>
                  {sgwProbe?.detail && (
                    <p className="text-[11px] leading-relaxed text-slate-400">{sgwProbe.detail}</p>
                  )}
                  <div className="grid grid-cols-1 gap-2">
                    <button
                      type="button"
                      onClick={() => void reprobeSgw()}
                      disabled={probingSgw}
                      className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-950/90 px-3 py-2 text-xs font-bold text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${probingSgw ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>{probingSgw ? 'Checking Gateway...' : 'Re-Check Gateway'}</span>
                    </button>

                    {!isWriteCapable && (
                      <button
                        type="button"
                        onClick={() => void attemptSoftwareSgwUnlock()}
                        disabled={probingSgw}
                        className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-amber-500/50 bg-amber-500/15 px-3 py-2 text-xs font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                      >
                        <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Try Experimental Software SGW Unlock (0x27)</span>
                      </button>
                    )}
                  </div>
                  {renderSoftwareUnlockAttempts()}
                </div>

                {/* Console + Disconnect Row */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setTerminalOpen(!terminalOpen);
                      setMobileMenuOpen(false);
                    }}
                    aria-expanded={terminalOpen}
                    className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-3 py-2 font-mono text-xs font-bold ${
                      terminalOpen
                        ? 'border-orange-500/60 bg-orange-500/20 text-orange-200'
                        : 'border-slate-700 bg-slate-900 text-slate-200'
                    }`}
                  >
                    <Terminal className="h-4 w-4" aria-hidden="true" />
                    <span>Hex Console</span>
                  </button>

                  <button
                    type="button"
                    onClick={requestDisconnect}
                    className="flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-red-500/45 bg-red-500/15 px-3 py-2 text-xs font-bold text-red-200 hover:bg-red-500/25"
                  >
                    <Power className="h-4 w-4" aria-hidden="true" />
                    <span>Disconnect</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Dismissible Connection Error Banner */}
        {connectionError && (
          <div
            role="alert"
            className="border-t border-red-500/40 bg-red-950/80 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] py-1.5"
          >
            <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 text-xs text-red-100">
              <div className="flex min-w-0 items-center gap-2 py-1">
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-300" aria-hidden="true" />
                <span className="break-words">{connectionError}</span>
              </div>
              <button
                type="button"
                onClick={clearConnectionError}
                aria-label="Dismiss error"
                className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-red-200 transition hover:bg-red-900/60 hover:text-red-100"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </header>

      {/* Rendered outside <header> so header's backdrop-blur-md never traps position: fixed */}
      <ConfirmDialog
        open={confirmDisconnectOpen}
        title="Disconnect OBD Adapter?"
        description={`Closing the live connection to ${deviceName || 'your OBD adapter'} stops active gauges and bus monitoring.${
          activeOverrides.length > 0
            ? ` ${activeOverrides.length} active Trail Box 0x2F override${
                activeOverrides.length === 1 ? '' : 's'
              } will be released back to stock control before closing.`
            : ''
        }${
          recordedRows.length > 0
            ? ` Your ${recordedRows.length}-row CSV pull log will remain saved for download.`
            : ''
        }`}
        tone="warning"
        confirmLabel="Disconnect Adapter"
        cancelLabel="Stay Connected"
        busy={disconnecting}
        onConfirm={confirmRealDisconnect}
        onCancel={() => setConfirmDisconnectOpen(false)}
      />
    </>
  );
};
