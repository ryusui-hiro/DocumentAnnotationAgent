import { nearestIndex } from './plotSegments';
import type { Trial } from './measurements';

/**
 * Compare times as whole nanoseconds. This absorbs binary rounding (0.1 + 0.2 > 0.3)
 * without accepting a row that is really outside the clip.
 */
const toNs = (seconds: number) => Math.round(seconds * 1e9);

/** Subtract first: adding elapsed time to an epoch timestamp loses precision. */
const elapsedNs = ({ samples }: Trial, index: number) => Math.round((samples[index].timeMs - samples[0].timeMs) * 1e6);

const inClip = (ns: number, duration: number) =>
  Number.isFinite(duration) && duration > 0 && Number.isSafeInteger(ns) && ns >= 0 && ns <= toNs(duration);
const validTime = (time: number, duration: number) => time >= 0 && time <= duration && inClip(toNs(time), duration);

/** Offset is the video's time in seconds when the first sample was recorded. */
export function videoOffset(trial: Trial, index: number, time: number, duration: number): number | null {
  if (trial.axis === 'sample' || !trial.samples[index] || !validTime(time, duration)) return null;
  const elapsed = elapsedNs(trial, index);
  const offset = toNs(time) - elapsed;
  return Number.isSafeInteger(elapsed) && Number.isSafeInteger(offset) ? offset / 1e9 : null;
}

export function videoSeek(trial: Trial, index: number, offset: number | null, duration: number): number | null {
  if (trial.axis === 'sample' || offset === null || !trial.samples[index]) return null;
  const elapsed = elapsedNs(trial, index);
  if (!Number.isSafeInteger(elapsed) || !Number.isSafeInteger(toNs(offset))) return null;
  const target = toNs(offset) + elapsed;
  // min() only removes sub-nanosecond rounding; real overshoot has already been rejected.
  return inClip(target, duration) ? Math.min(target / 1e9, duration) : null;
}

/** A match names a recorded row, never a new reading between samples. Earlier wins on a tie. */
export function videoSample(trial: Trial, time: number, offset: number | null, duration: number) {
  const { samples } = trial;
  if (trial.axis === 'sample' || !samples.length || offset === null || !validTime(time, duration)) return null;
  const at = toNs(time) - toNs(offset);
  if (!(at >= 0 && at <= elapsedNs(trial, samples.length - 1))) return null;

  const index = nearestIndex(samples, at, (t) => Math.round((t - samples[0].timeMs) * 1e6));
  if (videoSeek(trial, index, offset, duration) === null) return null;
  return { index, deltaMs: (at - elapsedNs(trial, index)) / 1e6 };
}
