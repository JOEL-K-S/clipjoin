/**
 * Fade envelope for one clip: 0 at its start and end, 1 in the middle, with linear ramps
 * of `fadeSec` (shortened to half the clip if the clip is very short).
 * `t` is seconds from the start of the clip's kept part.
 */
export function fadeFactor(t: number, clipDur: number, fadeSec: number): number {
  if (fadeSec <= 0 || clipDur <= 0) return 1;
  const f = Math.min(fadeSec, clipDur / 2);
  const v = Math.min(t / f, (clipDur - t) / f, 1);
  return v <= 0 ? 0 : v;
}

/** True when [t0, t1] touches a fade ramp, i.e. the audio/video there must be processed. */
export function inFadeZone(t0: number, t1: number, clipDur: number, fadeSec: number): boolean {
  if (fadeSec <= 0) return false;
  const f = Math.min(fadeSec, clipDur / 2);
  return t0 < f || t1 > clipDur - f;
}
