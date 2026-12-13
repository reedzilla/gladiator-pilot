import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  DownloadCloud,
  Gauge,
  Loader2,
  Radio,
  RotateCcw,
  ShieldAlert,
  Sliders,
  Unplug,
  X,
  Zap,
} from 'lucide-react';
import { CockpitView } from './components/CockpitView';
import { CodingCalibratorView } from './components/CodingCalibratorView';
import { HeaderStatusStrip } from './components/HeaderStatusStrip';
import { LabVaultView } from './components/LabVaultView';
import { RawTerminalDrawer } from './components/RawTerminalDrawer';
import { ToastStack } from './components/ToastStack';
import { TopologyDtcView } from './components/TopologyDtcView';
import { TrailBoxView } from './components/TrailBoxView';
import { GladiatorProvider, TabId, useGladiator } from './context/GladiatorContext';
import { applyPwaUpdate, onPwaUpdateAvailable } from './lib/pwaUpdate';

const TABS: Array<{
  id: TabId;
  label: string;
  shortLabel: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'cockpit', label: 'Off-Road Gauges', shortLabel: 'Gauges', icon: Gauge },
  { id: 'health', label: 'Health Scan', shortLabel: 'Scan', icon: ShieldAlert },
  { id: 'mods', label: 'Truck Mods', shortLabel: 'Mods', icon: Sliders },
  { id: 'trailbox', label: 'Trail Box', shortLabel: 'Trail Box', icon: Zap },
  { id: 'lab', label: 'Backups & Lab', shortLabel: 'Backups', icon: Archive },
];

const ShellContent: React.FC = () => {
  const {
    activeTab,
    setActiveTab,
    session,
    simTransport,
    toasts,
    dismissToast,
    activeOverrides,
    releaseAllOverrides,
    snifferRunning,
    stopSniffer,
    lastDisconnectNotice,
    clearDisconnectNotice,
    connectBle,
    connectSerial,
    connecting,
    recordedRows,
    terminalOpen,
  } = useGladiator();

  const [releasingOverrides, setReleasingOverrides] = useState(false);
  const [stoppingSniffer, setStoppingSniffer] = useState(false);
  const [pwaUpdateReady, setPwaUpdateReady] = useState(false);
  const [pwaBannerDismissed, setPwaBannerDismissed] = useState(false);

  useEffect(() => {
    return onPwaUpdateAvailable((ready) => {
      setPwaUpdateReady(ready);
      if (ready) setPwaBannerDismissed(false);
    });
  }, []);

  const handleReleaseAll = async () => {
    if (releasingOverrides) return;
    setReleasingOverrides(true);
    try {
      await releaseAllOverrides();
    } finally {
      setReleasingOverrides(false);
    }
  };

  const handleStopSniffer = async () => {
    if (stoppingSniffer) return;
    setStoppingSniffer(true);
    try {
      await stopSniffer();
    } finally {
      setStoppingSniffer(false);
    }
  };

  const handleReconnect = () => {
    if (!lastDisconnectNotice || connecting) return;
    if (lastDisconnectNotice.kind === 'ble') {
      void connectBle();
    } else {
      void connectSerial();
    }
  };

  const showPwaUpdateBanner = pwaUpdateReady && !pwaBannerDismissed;
  const isRealTruckSession = Boolean(session && !simTransport);

  const hasGlobalBanners =
    showPwaUpdateBanner ||
    activeOverrides.length > 0 ||
    snifferRunning ||
    lastDisconnectNotice !== null;

  return (
    <div
      className={`topo-bg min-h-screen text-slate-100 ${
        terminalOpen
          ? 'pb-[calc(24.5rem+env(safe-area-inset-bottom))] md:pb-[21rem]'
          : 'pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pb-16'
      }`}
    >
      {/* Keyboard Skip Link */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-xl focus:border-2 focus:border-orange-500 focus:bg-slate-950 focus:px-4 focus:py-2.5 focus:text-xs focus:font-extrabold focus:text-orange-200 focus:shadow-2xl"
      >
        Skip to Main Content
      </a>

      <HeaderStatusStrip />

      {/* Persistent Global Safety & Link Status Banners */}
      {hasGlobalBanners && (
        <section aria-label="Global vehicle safety and status alerts" className="divide-y divide-slate-800/80">
          {/* 1-Tap PWA Update Ready Banner */}
          {showPwaUpdateBanner && (
            <div
              role="status"
              className="border-b border-emerald-500/55 bg-gradient-to-r from-emerald-950/90 via-sky-950/80 to-emerald-950/90"
            >
              <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2.5 py-2.5 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]">
                <div className="flex min-w-0 items-center gap-2.5 text-xs text-emerald-100">
                  <DownloadCloud className="h-4 w-4 shrink-0 text-emerald-300" aria-hidden="true" />
                  <span className="leading-snug">
                    <strong className="font-extrabold">New Gladiator Pilot Update Ready</strong>
                    {isRealTruckSession
                      ? ' — reload when parked (saved Vault backups stay intact).'
                      : ' — tap to refresh now (saved Vault backups stay intact).'}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={applyPwaUpdate}
                    className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-emerald-400/80 bg-emerald-500/25 px-3.5 py-2 text-xs font-extrabold text-emerald-100 transition hover:bg-emerald-500/35"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Reload to Update</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPwaBannerDismissed(true)}
                    aria-label="Dismiss update banner"
                    className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-950/60 text-emerald-200 transition hover:bg-emerald-900/60 hover:text-emerald-100"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Active Trail Box 0x2F Overrides Banner */}
          {activeOverrides.length > 0 && (
            <div
              role="alert"
              className="border-b border-orange-500/60 bg-gradient-to-r from-red-950/90 via-orange-950/85 to-red-950/90"
            >
              <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2.5 py-2.5 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]">
                <div className="flex min-w-0 items-start gap-2.5">
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0 text-orange-300"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 text-xs leading-snug text-orange-100">
                    <span className="font-extrabold uppercase tracking-wide text-orange-200">
                      Active Trail Box Override{activeOverrides.length === 1 ? '' : 's'} ({activeOverrides.length}):
                    </span>{' '}
                    <span className="font-semibold">
                      {activeOverrides.map((m) => m.name).join(', ')}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleReleaseAll}
                  disabled={releasingOverrides}
                  className="flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border border-orange-400/80 bg-orange-500/25 px-3.5 py-2 font-mono text-xs font-extrabold text-orange-100 transition hover:bg-orange-500/35 disabled:opacity-50"
                >
                  {releasingOverrides ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{releasingOverrides ? 'Releasing...' : 'Release All (0x2F 00)'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Passive CAN Sniffer Active Banner */}
          {snifferRunning && (
            <div
              role="status"
              className="border-b border-sky-500/55 bg-gradient-to-r from-sky-950/90 via-amber-950/75 to-sky-950/90"
            >
              <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2.5 py-2.5 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]">
                <div className="flex min-w-0 items-center gap-2.5 text-xs font-bold text-sky-100">
                  <Radio className="h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
                  <span>Passive CAN Sniffer Active — live scans &amp; writes paused</span>
                </div>
                <button
                  type="button"
                  onClick={handleStopSniffer}
                  disabled={stoppingSniffer}
                  className="flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border border-amber-400/75 bg-amber-500/20 px-3.5 py-2 text-xs font-extrabold text-amber-100 transition hover:bg-amber-500/30 disabled:opacity-50"
                >
                  {stoppingSniffer && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  )}
                  <span>{stoppingSniffer ? 'Stopping...' : 'Stop Sniffer'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Unexpected Disconnect Recovery Banner */}
          {lastDisconnectNotice && (
            <div
              role="alert"
              className="border-b border-red-500/55 bg-gradient-to-r from-red-950/90 via-amber-950/70 to-red-950/90"
            >
              <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2.5 py-2.5 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]">
                <div className="flex min-w-0 items-start gap-2.5">
                  <Unplug className="mt-0.5 h-4 w-4 shrink-0 text-red-300" aria-hidden="true" />
                  <div className="min-w-0 text-xs leading-snug text-red-100">
                    <span className="font-extrabold">
                      Link dropped: {lastDisconnectNotice.deviceName}
                    </span>
                    {recordedRows.length > 0 && (
                      <span className="ml-2 text-amber-200">
                        Your {recordedRows.length}-row CSV log was preserved in Gauges.
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={handleReconnect}
                    disabled={connecting}
                    className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-orange-400/75 bg-orange-500/25 px-3.5 py-2 text-xs font-extrabold text-orange-100 transition hover:bg-orange-500/35 disabled:opacity-50"
                  >
                    {connecting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{connecting ? 'Reconnecting...' : 'Reconnect'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={clearDisconnectNotice}
                    aria-label="Dismiss disconnect notice"
                    className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-red-500/40 bg-red-950/60 text-red-200 transition hover:bg-red-900/60 hover:text-red-100"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Desktop / Tablet Uconnect Top Tab Bar */}
      <nav
        aria-label="Primary Navigation"
        className="hidden border-b border-slate-800/80 bg-[#0b0e14]/90 backdrop-blur md:block"
      >
        <div className="mx-auto flex max-w-7xl gap-2 py-2 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            const showOverrideDot = tab.id === 'trailbox' && activeOverrides.length > 0;
            const showSnifferDot = tab.id === 'lab' && snifferRunning;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative flex min-h-[44px] items-center gap-2 rounded-xl border px-4 py-2 text-xs font-bold transition ${
                  isActive
                    ? 'border-orange-500/60 bg-gradient-to-b from-orange-500/25 to-orange-950/30 text-orange-100 shadow-[0_0_16px_rgba(249,115,22,0.16)]'
                    : 'border-transparent text-slate-400 hover:bg-slate-800/50 hover:text-slate-200'
                }`}
              >
                <Icon className={`h-4 w-4 ${isActive ? 'text-orange-400' : ''}`} aria-hidden="true" />
                <span>{tab.label}</span>
                {showOverrideDot && (
                  <span
                    className="ml-0.5 inline-flex h-2 w-2 rounded-full bg-orange-400 ring-2 ring-orange-500/40"
                    title={`${activeOverrides.length} active override${activeOverrides.length === 1 ? '' : 's'}`}
                    aria-hidden="true"
                  />
                )}
                {showSnifferDot && (
                  <span
                    className="ml-0.5 inline-flex h-2 w-2 rounded-full bg-sky-400 ring-2 ring-sky-500/40"
                    title="Passive CAN Sniffer active"
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Main Content Area */}
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-7xl py-5 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] focus:outline-none"
      >
        {activeTab === 'cockpit' && <CockpitView />}
        {activeTab === 'health' && <TopologyDtcView />}
        {activeTab === 'mods' && <CodingCalibratorView />}
        {activeTab === 'trailbox' && <TrailBoxView />}
        {activeTab === 'lab' && <LabVaultView />}
      </main>

      {/* Mobile Cab Thumb Dock (Fixed Bottom Navigation) */}
      <nav
        aria-label="Mobile Bottom Navigation"
        className="uconnect-bezel fixed inset-x-0 bottom-0 z-30 border-t border-slate-800/90 px-2 pt-1.5 pb-[max(0.45rem,env(safe-area-inset-bottom))] md:hidden"
      >
        <div className="grid grid-cols-5 gap-1">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            const showOverrideDot = tab.id === 'trailbox' && activeOverrides.length > 0;
            const showSnifferDot = tab.id === 'lab' && snifferRunning;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative flex min-h-[52px] flex-col items-center justify-center gap-1 rounded-xl text-[11px] font-bold transition ${
                  isActive
                    ? 'bg-orange-500/20 text-orange-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <span className="relative inline-flex">
                  <Icon
                    className={`h-4 w-4 ${isActive ? 'text-orange-400' : ''}`}
                    aria-hidden="true"
                  />
                  {showOverrideDot && (
                    <span
                      className="absolute -top-1 -right-1.5 h-2 w-2 rounded-full bg-orange-400 ring-2 ring-slate-950"
                      aria-hidden="true"
                    />
                  )}
                  {showSnifferDot && (
                    <span
                      className="absolute -top-1 -right-1.5 h-2 w-2 rounded-full bg-sky-400 ring-2 ring-slate-950"
                      aria-hidden="true"
                    />
                  )}
                </span>
                <span>{tab.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
      <RawTerminalDrawer />
    </div>
  );
};

export const App: React.FC = () => (
  <GladiatorProvider>
    <ShellContent />
  </GladiatorProvider>
);

export default App;
