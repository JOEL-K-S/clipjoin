/**
 * Silent, adaptive offline support.
 *
 * Joel's rule: never disturb the user for this feature — no "ready
 * offline" notification, ever — and never compete with their actual work.
 * On a fast connection and capable device, offline caching happens
 * promptly; on a slow connection, data-saver, or weak device, it waits
 * for idle time instead of rushing.
 *
 * Registration itself lives in the inline <head> boot script in
 * index.html (it must run before the main bundle on fast connections).
 * `offlineRegistrationTiming` below is the same decision in testable
 * form — keep the two in sync. Once the worker is active, its precache
 * is complete and a normal refresh lands in ClipJoin with no network
 * (Workbox navigation fallback; see vite.config.ts).
 */

export type OfflineRegistrationTiming = 'immediate' | 'after-load' | 'idle';

export interface OfflineSignals {
  /** navigator.connection.effectiveType ('slow-2g' | '2g' | '3g' | '4g'), if known. */
  effectiveType?: string;
  /** navigator.connection.saveData — user asked to save data. */
  saveData?: boolean;
  /** navigator.connection.downlink, estimated Mbps, if known. */
  downlink?: number;
  /** navigator.hardwareConcurrency, if known. */
  hardwareConcurrency?: number;
  /** navigator.deviceMemory (GB, Chromium only), if known. */
  deviceMemory?: number;
}

/**
 * When to register the service worker:
 * - 'immediate': fast connection + capable device — precache promptly.
 * - 'idle': slow connection, data-saver, or weak device — register in
 *   idle time after load so caching never competes with first paint or
 *   the user's media work. It still happens during the session.
 * - 'after-load': everything else (including browsers that expose no
 *   connection signals, e.g. Safari/Firefox).
 */
export function offlineRegistrationTiming(signals: OfflineSignals): OfflineRegistrationTiming {
  const et = signals.effectiveType ?? '';
  const slowNet =
    signals.saveData === true ||
    et === 'slow-2g' ||
    et === '2g' ||
    (typeof signals.downlink === 'number' && signals.downlink > 0 && signals.downlink < 0.4);
  const hc = signals.hardwareConcurrency ?? 0;
  const dm = signals.deviceMemory ?? 0;
  const slowDevice = (hc > 0 && hc <= 2) || (dm > 0 && dm <= 2);
  const fastNet =
    et === '4g' || (typeof signals.downlink === 'number' && signals.downlink >= 5);

  if (fastNet && !slowNet && !slowDevice) return 'immediate';
  if (slowNet || slowDevice) return 'idle';
  return 'after-load';
}

/**
 * Silently check for a service-worker update whenever connectivity
 * returns. autoUpdate (skipWaiting + clientsClaim) applies it in the
 * background; this never reloads the page or shows anything. All
 * failures are swallowed — unsupported/private-mode browsers simply
 * keep working online.
 */
export function initSilentOfflineUpdates(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.ready
    .then((registration) => {
      window.addEventListener('online', () => {
        registration.update().catch(() => {});
      });
    })
    .catch(() => {});
}
