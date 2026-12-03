import { wakeBadge } from './dom';

let wakeLockSentinel: WakeLockSentinel | null = null;

export async function acquireWakeLock(): Promise<void> {
  if (!('wakeLock' in navigator) || wakeLockSentinel) return;
  try {
    wakeLockSentinel = await navigator.wakeLock.request('screen');
    wakeBadge.style.display = 'inline-flex';
    wakeLockSentinel.addEventListener('release', () => {
      wakeLockSentinel = null;
      wakeBadge.style.display = 'none';
    });
  } catch {
    wakeBadge.style.display = 'none';
  }
}

export async function releaseWakeLock(): Promise<void> {
  if (!wakeLockSentinel) {
    wakeBadge.style.display = 'none';
    return;
  }
  try {
    await wakeLockSentinel.release();
  } catch {
    // Ignore if already released
  } finally {
    wakeLockSentinel = null;
    wakeBadge.style.display = 'none';
  }
}

/** Re-acquire the screen wake lock when the tab becomes visible during a job. */
export function initWakeLock(isBusy: () => boolean): void {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isBusy()) {
      void acquireWakeLock();
    }
  });
}
