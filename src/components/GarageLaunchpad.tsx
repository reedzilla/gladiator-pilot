import React, { useState } from 'react';
import {
  AlertTriangle,
  Bluetooth,
  Cable,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Download,
  Info,
  Loader2,
  LockOpen,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useGladiator } from '../context/GladiatorContext';
import { exportTelemetryCsv } from '../lib/gladiator/telemetryLogger';

export const GarageLaunchpad: React.FC = () => {
  const {
    connecting,
    connectingMode,
    connectingStep,
    connectBle,
    connectSerial,
    connectSimulator,
    recordedRows,
    clearRecordedRows,
    pushToast,
  } = useGladiator();

  const [showBypassGuide, setShowBypassGuide] = useState(false);

  const isSecureContext = typeof window !== 'undefined' ? window.isSecureContext : true;
  const hasWebBluetooth = typeof navigator !== 'undefined' && 'bluetooth' in navigator;
  const hasWebSerial = typeof navigator !== 'undefined' && 'serial' in navigator;
  const isIosDevice =
    typeof navigator !== 'undefined' &&
    (/iPad|iPhone|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

  const handleDownloadSavedCsv = () => {
    if (recordedRows.length === 0) return;
    const csv = exportTelemetryCsv(recordedRows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const link = document.createElement('a');
    link.href = url;
    link.download = `gladiator-ecodiesel-pull-${stamp}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    pushToast({
      tone: 'success',
      title: `Downloaded CSV Pull Log (${recordedRows.length} rows)`,
      detail: 'Saved telemetry snapshot exported from buffered session memory.',
    });
  };

  return (
    <div className="space-y-5">
      {/* Preserved CSV Pull Log Recovery Card (if disconnected with recorded rows) */}
      {recordedRows.length > 0 && (
        <div className="uconnect-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-500/45 bg-emerald-950/20 p-4 sm:px-5">
          <div className="flex min-w-0 items-start gap-3">
            <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
              <Download className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-emerald-100">
                Saved CSV Pull Log Ready ({recordedRows.length.toLocaleString()} rows)
              </h3>
              <p className="mt-0.5 text-xs text-slate-300">
                Your EcoDiesel pull log was preserved after disconnect. Export it now or reconnect
                to continue monitoring.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadSavedCsv}
              className="flex min-h-[44px] items-center gap-2 rounded-xl border border-emerald-500/60 bg-emerald-500/20 px-4 py-2 text-xs font-extrabold text-emerald-100 transition hover:bg-emerald-500/30"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>Download Saved CSV Pull Log ({recordedRows.length} rows)</span>
            </button>
            <button
              type="button"
              onClick={clearRecordedRows}
              aria-label="Clear saved CSV pull log"
              className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/90 px-3 py-2 text-xs font-bold text-slate-300 transition hover:bg-slate-800 hover:text-slate-100"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Clear</span>
            </button>
          </div>
        </div>
      )}

      {/* Upfront OS / Browser Hardware Capability Detection Banner */}
      {!isSecureContext ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-2xl border border-red-500/55 bg-red-950/35 p-4 text-xs leading-relaxed text-red-100"
        >
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-400" aria-hidden="true" />
          <div>
            <strong className="font-extrabold text-red-100">HTTPS Required for Adapter Access:</strong>{' '}
            This page is not running in a secure context (<code className="rounded bg-slate-900 px-1 py-0.5 font-mono text-[11px] text-red-200">https://</code> or{' '}
            <code className="rounded bg-slate-900 px-1 py-0.5 font-mono text-[11px] text-red-200">localhost</code>). Browsers block Web Bluetooth and Web Serial over plain HTTP. Serve over HTTPS to connect hardware, or use the Demo Truck below.
          </div>
        </div>
      ) : !hasWebBluetooth ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-2xl border border-amber-500/50 bg-amber-950/25 p-4 text-xs leading-relaxed text-amber-100"
        >
          <Info className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" aria-hidden="true" />
          <div className="space-y-1">
            {isIosDevice ? (
              <>
                <div className="font-extrabold text-amber-100">
                  iPhone / iPad Notice — Apple Blocks Web Bluetooth in Safari, Chrome &amp; Edge
                </div>
                <p className="text-slate-300">
                  To pair a Bluetooth LE OBD dongle on iOS/iPadOS, open Gladiator Pilot inside{' '}
                  <strong className="text-amber-200">Bluefy</strong> (Web BLE Browser on the App
                  Store), or use <strong className="text-amber-200">Chrome on Android / Desktop</strong>.
                  You can still run the <strong className="text-emerald-200">Interactive 3.0D Demo Truck</strong>{' '}
                  below in 1 tap right now.
                </p>
              </>
            ) : (
              <>
                <div className="font-extrabold text-amber-100">
                  Web Bluetooth Unavailable in This Browser
                </div>
                <p className="text-slate-300">
                  {hasWebSerial
                    ? 'Web Serial is available below for USB / COM adapters. For wireless Bluetooth LE adapters, use Chrome or Edge on Desktop/Android (or Bluefy on iOS).'
                    : 'This browser does not support Web Bluetooth or Web Serial. Switch to Chrome or Edge on Desktop/Android (or Bluefy on iOS) to link a live adapter, or explore the Demo Truck below in 1 tap.'}
                </p>
              </>
            )}
          </div>
        </div>
      ) : null}

      {/* Hero Jeep JT 7-Slot Grille Banner */}
      <div className="uconnect-card relative overflow-hidden rounded-2xl border border-slate-800/90 p-5 sm:p-7">
        <div className="flex flex-col items-center gap-6 md:flex-row md:justify-between">
          <div className="space-y-2 text-center md:text-left">
            <div className="inline-flex items-center gap-2 rounded-full border border-orange-500/35 bg-orange-500/10 px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-orange-300">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              2021 Jeep Gladiator JT · 3.0L V6 EcoDiesel · Zero VIN Lock
            </div>
            <h2 className="text-2xl font-bold tracking-tight text-slate-100 sm:text-3xl">
              Select How You Want to Connect
            </h2>
            <p className="max-w-xl text-sm text-slate-400">
              High-speed Stage 2 EcoDiesel pyrometer &amp; boost gauges, Pitch &amp; Roll
              inclinometer, CSV pull logger, fault scans, and factory backups work today on your
              stock OBD port. Add a 12+8 cable to unlock full Truck Mods &amp; Trail Box switches.
            </p>
          </div>

          {/* Iconic 7-Slot Jeep Grille + Halo LED SVG */}
          <svg
            aria-hidden="true"
            viewBox="0 0 260 92"
            className="h-20 w-56 shrink-0 drop-shadow-[0_0_24px_rgba(249,115,22,0.22)]"
            fill="none"
          >
            <rect
              x="6"
              y="8"
              width="248"
              height="76"
              rx="18"
              fill="#0d1219"
              stroke="#273142"
              strokeWidth="2.5"
            />
            {/* Left Halo Headlamp */}
            <circle cx="38" cy="44" r="19" fill="#090c10" stroke="#f97316" strokeWidth="3" />
            <circle
              cx="38"
              cy="44"
              r="11"
              stroke="#38bdf8"
              strokeWidth="1.5"
              strokeDasharray="4 3"
            />
            {/* 7 Grille Slots */}
            {[74, 92, 110, 128, 146, 164, 182].map((x) => (
              <rect
                key={x}
                x={x}
                y="20"
                width="10"
                height="52"
                rx="5"
                fill="#07090d"
                stroke="#334155"
                strokeWidth="1.5"
              />
            ))}
            {/* Right Halo Headlamp */}
            <circle cx="222" cy="44" r="19" fill="#090c10" stroke="#f97316" strokeWidth="3" />
            <circle
              cx="222"
              cy="44"
              r="11"
              stroke="#38bdf8"
              strokeWidth="1.5"
              strokeDasharray="4 3"
            />
          </svg>
        </div>

        {/* Concise 3-Step Before You Connect Strip */}
        <div
          aria-label="Before You Connect Checklist"
          className="mt-6 rounded-xl border border-slate-800 bg-slate-950/70 px-4 py-3"
        >
          <div className="mb-2 font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Before You Connect
          </div>
          <ol className="grid grid-cols-1 gap-2 text-xs text-slate-300 sm:grid-cols-3">
            <li className="flex items-start gap-2">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-orange-500/40 bg-orange-500/15 font-mono text-[10px] font-extrabold text-orange-300">
                1
              </span>
              <span>
                <strong className="text-slate-100">Key to RUN</strong> (push-button RUN, engine off
                for coding or idling for gauges).
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-orange-500/40 bg-orange-500/15 font-mono text-[10px] font-extrabold text-orange-300">
                2
              </span>
              <span>
                <strong className="text-slate-100">Plug in adapter</strong> into stock OBD-II port
                or your 12+8 SGW bypass harness.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-orange-500/40 bg-orange-500/15 font-mono text-[10px] font-extrabold text-orange-300">
                3
              </span>
              <span>
                Pick <strong className="text-slate-100">vLinker FD-IOS / VEEPEAK</strong> for BLE,
                or <strong className="text-slate-100">Outgoing COM</strong> on Windows.
              </span>
            </li>
          </ol>
        </div>

        {/* 3 One-Tap Connection Cards */}
        <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
          {/* Card 1: Wireless BLE */}
          <button
            type="button"
            onClick={connectBle}
            disabled={connecting || !hasWebBluetooth || !isSecureContext}
            className={`group flex min-h-[44px] flex-col justify-between rounded-xl border p-5 text-left transition ${
              hasWebBluetooth && isSecureContext
                ? 'border-orange-500/45 bg-gradient-to-b from-orange-500/15 to-slate-950/80 hover:border-orange-400 hover:from-orange-500/25 disabled:opacity-60'
                : 'cursor-not-allowed border-slate-800 bg-slate-950/60 opacity-65'
            }`}
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-orange-500/40 bg-orange-500/20 text-orange-300">
                  {connectingMode === 'ble' ? (
                    <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Bluetooth className="h-5 w-5" aria-hidden="true" />
                  )}
                </div>
                <span className="rounded-md bg-orange-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-orange-200">
                  {hasWebBluetooth && isSecureContext ? 'CAB WIRELESS' : 'REQUIRES WEB BLE'}
                </span>
              </div>
              <h3 className="mt-4 text-base font-bold text-slate-100">Connect Bluetooth LE</h3>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Best for <strong className="text-slate-200">Veepeak BLE</strong> or{' '}
                <strong className="text-slate-200">vLinker FD+ BLE</strong>. Starts live EcoDiesel
                gauges immediately.
              </p>
            </div>
            <div className="mt-5 flex items-center justify-between gap-2 border-t border-orange-500/20 pt-3 font-mono text-xs font-bold text-orange-300">
              <span className="truncate">
                {connectingMode === 'ble'
                  ? connectingStep || 'Pairing...'
                  : hasWebBluetooth && isSecureContext
                    ? 'Tap to Pair Dongle'
                    : isIosDevice
                      ? 'Open in Bluefy on iOS'
                      : 'Use Chrome / Edge'}
              </span>
              <span className="shrink-0 transition group-hover:translate-x-1" aria-hidden="true">
                →
              </span>
            </div>
          </button>

          {/* Card 2: Bluetooth Classic SPP / USB Serial */}
          {hasWebSerial && isSecureContext ? (
            <button
              type="button"
              onClick={connectSerial}
              disabled={connecting}
              className="group flex min-h-[44px] flex-col justify-between rounded-xl border border-sky-500/35 bg-gradient-to-b from-sky-500/12 to-slate-950/80 p-5 text-left transition hover:border-sky-400 hover:from-sky-500/20 disabled:opacity-60"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-sky-500/40 bg-sky-500/20 text-sky-300">
                    {connectingMode === 'serial' ? (
                      <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Cable className="h-5 w-5" aria-hidden="true" />
                    )}
                  </div>
                  <span className="rounded-md bg-sky-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-sky-200">
                    FASTEST CODING
                  </span>
                </div>
                <h3 className="mt-4 text-base font-bold text-slate-100">
                  Connect Serial / BT Classic
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  Use on Windows/Mac laptop for <strong className="text-slate-200">vLinker FD+</strong>{' '}
                  paired over Bluetooth Classic Outgoing COM port or USB adapters.
                </p>
              </div>
              <div className="mt-5 flex items-center justify-between gap-2 border-t border-sky-500/20 pt-3 font-mono text-xs font-bold text-sky-300">
                <span className="truncate">
                  {connectingMode === 'serial'
                    ? connectingStep || 'Opening Port...'
                    : 'Select COM Port'}
                </span>
                <span className="shrink-0 transition group-hover:translate-x-1" aria-hidden="true">
                  →
                </span>
              </div>
            </button>
          ) : (
            <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/55 p-4 opacity-75">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-700 bg-slate-900 text-slate-400">
                    <Cable className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <span className="rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-bold text-slate-300">
                    Desktop Chrome/Edge Only
                  </span>
                </div>
                <h3 className="mt-3 text-sm font-bold text-slate-300">Serial / USB COM Port</h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  Web Serial (USB &amp; BT Classic Outgoing COM) is supported in Chrome and Edge on
                  Windows, macOS, and Linux desktops. On mobile, use Bluetooth LE or Demo Truck.
                </p>
              </div>
              <div className="mt-4 border-t border-slate-800 pt-2.5 font-mono text-[11px] font-semibold text-slate-400">
                Unavailable on this browser
              </div>
            </div>
          )}

          {/* Card 3: Interactive 3.0D Demo Truck */}
          <div className="flex flex-col justify-between rounded-xl border border-emerald-500/35 bg-gradient-to-b from-emerald-500/12 to-slate-950/80 p-5">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-500/20 text-emerald-300">
                  {connectingMode === 'simulator' ? (
                    <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Cpu className="h-5 w-5" aria-hidden="true" />
                  )}
                </div>
                <span className="rounded-md bg-emerald-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-200">
                  TEST AT DESK
                </span>
              </div>
              <h3 className="mt-4 text-base font-bold text-slate-100">
                Interactive 3.0D Demo Truck
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Try the live Uconnect gauges, DPF flow diagram, 35&quot; tire &amp; LED mods, and
                1-click factory restore right now.
              </p>
            </div>

            <div className="mt-5 grid grid-cols-2 gap-2 border-t border-emerald-500/20 pt-3">
              <button
                type="button"
                onClick={() => connectSimulator(false)}
                disabled={connecting}
                className="min-h-[44px] rounded-xl border border-slate-700 bg-slate-900/90 px-2.5 py-2 font-mono text-[11px] font-bold text-slate-200 transition hover:border-slate-500 hover:bg-slate-800 disabled:opacity-50"
              >
                {connectingMode === 'simulator' ? 'Starting...' : 'Stock OBD Sim'}
              </button>
              <button
                type="button"
                onClick={() => connectSimulator(true)}
                disabled={connecting}
                className="min-h-[44px] rounded-xl border border-emerald-500/50 bg-emerald-500/20 px-2.5 py-2 font-mono text-[11px] font-bold text-emerald-200 transition hover:bg-emerald-500/30 disabled:opacity-50"
              >
                {connectingMode === 'simulator' ? 'Starting...' : '12+8 Unlocked Sim'}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Collapsible Visual Guide: Stock OBD Today vs 12+8 Bypass Cable */}
      <div className="uconnect-card rounded-2xl border border-slate-800/90">
        <button
          type="button"
          onClick={() => setShowBypassGuide(!showBypassGuide)}
          aria-expanded={showBypassGuide}
          aria-controls="hardware-quick-guide-body"
          className="flex min-h-[44px] w-full items-center justify-between gap-3 px-5 py-4 text-left"
        >
          <div className="flex items-center gap-3">
            <LockOpen className="h-4 w-4 shrink-0 text-orange-400" aria-hidden="true" />
            <span className="text-sm font-bold text-slate-200">
              Hardware Quick Guide: What Works Today vs. With the 12+8 SGW Bypass Cable
            </span>
          </div>
          {showBypassGuide ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
          )}
        </button>

        {showBypassGuide && (
          <div
            id="hardware-quick-guide-body"
            className="grid grid-cols-1 gap-4 border-t border-slate-800 p-5 md:grid-cols-2"
          >
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-sky-300">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                Today — Stock OBD-II Port (No Cable Needed)
              </div>
              <ul className="space-y-1.5 text-xs text-slate-300">
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                  <span>Live 3.0L EcoDiesel Radial Gauges, 8HP75 Trans Temp &amp; 4x EGTs</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                  <span>DPF Soot Load % &amp; Active Regeneration Alert</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                  <span>
                    Read Powertrain, ABS (
                    <code className="rounded bg-slate-800/90 px-1 py-0.5 font-mono text-[11px] text-slate-200">
                      747→4C7
                    </code>
                    ) &amp; BCM Faults + Back Up Stock Config
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                  <span>Y-Splitter Passive Sniffer alongside your shop Autel</span>
                </li>
              </ul>
            </div>

            <div className="rounded-xl border border-orange-500/30 bg-orange-950/10 p-4 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-orange-300">
                <LockOpen className="h-4 w-4" aria-hidden="true" />
                With 12+8 SGW Bypass + vLinker FD+
              </div>
              <p className="text-xs leading-relaxed text-slate-400">
                Behind the driver&apos;s knee panel (left of steering column, behind the headlight
                switch), unplug the{' '}
                <strong className="text-slate-200">
                  12-pin (
                  <code className="rounded bg-slate-900 px-1 py-0.5 font-mono text-[11px] text-orange-200">
                    CAN-C
                  </code>
                  )
                </strong>{' '}
                and{' '}
                <strong className="text-slate-200">
                  8-pin (
                  <code className="rounded bg-slate-900 px-1 py-0.5 font-mono text-[11px] text-orange-200">
                    CAN-IHS
                  </code>
                  )
                </strong>{' '}
                plugs from the SGW box into your 12+8 adapter:
              </p>
              <ul className="space-y-1.5 text-xs text-slate-200">
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-orange-400" aria-hidden="true" />
                  <span>
                    1-Click Tire Size, Axle Gear Ratio, LED Lighting &amp; Trail TPMS Coding
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-orange-400" aria-hidden="true" />
                  <span>
                    Full Dual-Bus Scan &amp; Clear across all 17{' '}
                    <code className="rounded bg-slate-900 px-1 py-0.5 font-mono text-[11px] text-orange-200">
                      CAN-C
                    </code>{' '}
                    +{' '}
                    <code className="rounded bg-slate-900 px-1 py-0.5 font-mono text-[11px] text-orange-200">
                      CAN-IHS
                    </code>{' '}
                    modules
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-orange-400" aria-hidden="true" />
                  <span>
                    Trail Box Live Rocker Switches &amp; 1-Tap Factory Restore (Zero VIN Lock)
                  </span>
                </li>
              </ul>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
