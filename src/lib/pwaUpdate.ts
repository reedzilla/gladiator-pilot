/**
 * PWA Service Worker registration & 1-tap safe update controller.
 * Detects waiting/new builds on load and whenever the installed PWA returns to foreground,
 * and applies updates only when the user taps "Reload to Update" (sending SKIP_WAITING).
 */

type UpdateListener = (ready: boolean) => void;

let waitingWorker: ServiceWorker | null = null;
let reloadTriggered = false;
const listeners = new Set<UpdateListener>();

function notify(ready: boolean): void {
  for (const cb of listeners) cb(ready);
}

export function isPwaUpdateAvailable(): boolean {
  return waitingWorker !== null;
}

export function onPwaUpdateAvailable(listener: UpdateListener): () => void {
  listeners.add(listener);
  listener(waitingWorker !== null);
  return () => listeners.delete(listener);
}

export function applyPwaUpdate(): void {
  if (!waitingWorker) {
    window.location.reload();
    return;
  }
  waitingWorker.postMessage({ type: 'SKIP_WAITING' });
}

export function registerPwaServiceWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !import.meta.env.PROD) {
    return;
  }

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloadTriggered) return;
    reloadTriggered = true;
    window.location.reload();
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          waitingWorker = reg.waiting;
          notify(true);
        }

        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              waitingWorker = installing;
              notify(true);
            }
          });
        });

        // Re-check for a fresh deploy whenever the user reopens the installed PWA on Wi-Fi/cell
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            reg.update().catch(() => undefined);
          }
        });
      })
      .catch(() => undefined);
  });
}
