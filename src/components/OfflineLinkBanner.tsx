import React from 'react';
import { Bluetooth, Cable, Cpu, Loader2, Unplug } from 'lucide-react';
import { useGladiator } from '../context/GladiatorContext';

export const OfflineLinkBanner: React.FC = () => {
  const {
    session,
    connecting,
    connectingMode,
    connectingStep,
    connectBle,
    connectSerial,
    connectSimulator,
  } = useGladiator();

  if (session) return null;

  const hasWebSerial = typeof navigator !== 'undefined' && 'serial' in navigator;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-orange-500/35 bg-gradient-to-r from-orange-950/30 via-slate-900/90 to-slate-900/90 px-4 py-3">
      <div className="flex min-w-0 items-start gap-2.5 sm:items-center">
        <Unplug className="mt-0.5 h-4 w-4 shrink-0 text-orange-400 sm:mt-0" aria-hidden="true" />
        <div className="text-xs leading-relaxed text-slate-200">
          <strong className="text-orange-200">Not Connected to Truck (Preview)</strong> —{' '}
          {connecting && connectingStep
            ? connectingStep
            : 'Browse modules & calculators freely, or link your adapter / demo truck to run live commands.'}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={connectBle}
          disabled={connecting}
          title={connectingMode === 'ble' ? connectingStep ?? undefined : 'Connect Bluetooth LE adapter'}
          className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-orange-500/50 bg-orange-500/20 px-3.5 py-2 text-xs font-bold text-orange-100 transition hover:bg-orange-500/30 disabled:opacity-50"
        >
          {connectingMode === 'ble' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Bluetooth className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{connectingMode === 'ble' ? 'Pairing Bluetooth...' : 'Bluetooth'}</span>
        </button>

        {hasWebSerial && (
          <button
            type="button"
            onClick={connectSerial}
            disabled={connecting}
            title={
              connectingMode === 'serial'
                ? connectingStep ?? undefined
                : 'Connect USB / Bluetooth Classic Serial COM port'
            }
            className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3.5 py-2 text-xs font-bold text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-50"
          >
            {connectingMode === 'serial' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Cable className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{connectingMode === 'serial' ? 'Opening Serial...' : 'Serial / USB'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => connectSimulator(true)}
          disabled={connecting}
          title={
            connectingMode === 'simulator'
              ? connectingStep ?? undefined
              : 'Launch interactive 12+8 unlocked Demo Truck'
          }
          className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-emerald-500/45 bg-emerald-500/15 px-3.5 py-2 text-xs font-bold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
        >
          {connectingMode === 'simulator' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{connectingMode === 'simulator' ? 'Starting Demo...' : '12+8 Demo'}</span>
        </button>
      </div>
    </div>
  );
};
