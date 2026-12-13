import { useEffect, useState } from 'react';

interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener: (type: string, listener: () => void) => void;
}

export type WakeLockStatus = 'idle' | 'active' | 'unsupported' | 'denied';

/**
 * Keeps mobile/tablet screen awake while gauges or passive sniffer are active in the Jeep cab,
 * exposing granular wake-lock status so the UI can warn if Wake Lock is unsupported or denied.
 */
export function useWakeLockStatus(shouldKeepAwake: boolean): {
  awakeLocked: boolean;
  status: WakeLockStatus;
} {
  const [awakeLocked, setAwakeLocked] = useState(false);
  const [status, setStatus] = useState<WakeLockStatus>('idle');

  useEffect(() => {
    if (!shouldKeepAwake) {
      setAwakeLocked(false);
      setStatus('idle');
      return;
    }

    if (typeof navigator === 'undefined') {
      setAwakeLocked(false);
      setStatus('unsupported');
      return;
    }

    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
    };
    if (!nav.wakeLock) {
      setAwakeLocked(false);
      setStatus('unsupported');
      return;
    }

    let cancelled = false;
    let sentinel: WakeLockSentinelLike | null = null;

    const acquire = async () => {
      try {
        if (cancelled || document.visibilityState !== 'visible') return;
        if (sentinel && !sentinel.released) return;

        const nextSentinel = await nav.wakeLock!.request('screen');
        if (cancelled) {
          nextSentinel.release().catch(() => undefined);
          return;
        }

        sentinel = nextSentinel;
        setAwakeLocked(true);
        setStatus('active');
        nextSentinel.addEventListener('release', () => {
          if (!cancelled && sentinel === nextSentinel) {
            setAwakeLocked(false);
            setStatus('idle');
          }
        });
      } catch {
        if (!cancelled) {
          setAwakeLocked(false);
          if (document.visibilityState === 'visible') {
            setStatus('denied');
          }
        }
      }
    };

    void acquire();
    const onVisChange = () => {
      if (document.visibilityState === 'visible' && shouldKeepAwake) {
        void acquire();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisChange);
      sentinel?.release().catch(() => undefined);
      sentinel = null;
      setAwakeLocked(false);
      setStatus('idle');
    };
  }, [shouldKeepAwake]);

  return { awakeLocked, status };
}

/**
 * Keeps mobile/tablet screen awake while gauges or passive sniffer are active in the Jeep cab.
 */
export function useWakeLock(shouldKeepAwake: boolean): boolean {
  return useWakeLockStatus(shouldKeepAwake).awakeLocked;
}
