import type { Trial } from './measurements';
import { nearestIndex } from './plotSegments';

const inClip = (time: number, duration: number) =>
  Number.isFinite(duration) && duration > 0 && Number.isFinite(time) && time >= 0 && time <= duration;

/** Offset is the video's time in seconds when the first sample was recorded. */
export function videoOffset(trial: Trial, index: number, time: number, duration: number): number | null {
  if (trial.axis === 'sample' || !trial.samples[index] || !inClip(time, duration)) return null;
  const offset = time - (trial.samples[index].timeMs - trial.samples[0].timeMs) / 1000;
  return Number.isFinite(offset) ? offset : null;
}

export function videoSeek(trial: Trial, index: number, offset: number | null, duration: number): number | null {
  if (trial.axis === 'sample' || offset === null || !trial.samples[index]) return null;
  const time = offset + (trial.samples[index].timeMs - trial.samples[0].timeMs) / 1000;
  return inClip(time, duration) ? time : null;
}

/** A match names a recorded row, never a new reading between samples. */
export function videoSample(trial: Trial, time: number, offset: number | null, duration: number) {
  const { samples } = trial;
  if (trial.axis === 'sample' || !samples.length || offset === null || !inClip(time, duration)) return null;
  const end = offset + (samples[samples.length - 1].timeMs - samples[0].timeMs) / 1000;
  if (time < offset || time > end || !Number.isFinite(end)) return null;
  const index = nearestIndex(samples, samples[0].timeMs + (time - offset) * 1000);
  const target = videoSeek(trial, index, offset, duration);
  return target === null ? null : { index, deltaMs: (time - target) * 1000 };
}
