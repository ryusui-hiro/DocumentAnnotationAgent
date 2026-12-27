import type { Sample } from './measurements';
type Point = { timeMs: number; value: number };

/** Find an actual row, even when the chart omits that point for display. Earlier wins on a tie. */
export function nearestIndex(samples: readonly Pick<Sample, 'timeMs'>[], time: number): number {
  let lo = 0,
    hi = samples.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (samples[mid].timeMs < time) lo = mid + 1;
    else hi = mid;
  }
  if (lo === samples.length || (lo > 0 && time - samples[lo - 1].timeMs <= samples[lo].timeMs - time)) return lo - 1;
  return lo;
}

/**
 * Min/max envelope downsampling in O(samples + gaps).
 * Bins span the full sample time range, so different keys share the same bins.
 * Each segment emits at most 4 points per bin: first, min, max, last, in input order.
 * Null, absent and non-finite readings break the line, as does each index in `gaps`.
 * Returns [] when `pixels` is not a finite number >= 1.
 */
export function plotSegments(
  samples: readonly Pick<Sample, 'timeMs' | 'values'>[],
  key: string,
  gaps: readonly number[],
  pixels: number,
): Point[][] {
  if (!samples.length || !Number.isFinite(pixels) || pixels < 1) return [];

  const bins = Math.floor(pixels);
  const start = samples[0]!.timeMs;
  const span = samples[samples.length - 1]!.timeMs - start;
  const breaks = new Set(gaps);
  const segments: Point[][] = [];
  let segment: Point[] | null = null;
  let bin = -1; // -1 means no open bin
  let first = 0,
    min = 0,
    max = 0,
    last = 0; // sample indexes

  const valueAt = (i: number) => samples[i]!.values[key] as number;

  const flush = () => {
    if (bin < 0 || !segment) return;
    let previous = -1;
    for (const i of [first, Math.min(min, max), Math.max(min, max), last]) {
      if (i === previous) continue;
      segment.push({ timeMs: samples[i]!.timeMs, value: valueAt(i) });
      previous = i;
    }
    bin = -1;
  };

  for (let i = 0; i < samples.length; i++) {
    const { timeMs, values } = samples[i]!;
    const value = values[key];
    const missing = typeof value !== 'number' || !Number.isFinite(value);

    if (missing || breaks.has(i)) {
      flush();
      segment = null;
    }
    if (missing) continue;
    if (!segment) segments.push((segment = []));

    const nextBin = span > 0 ? Math.min(bins - 1, Math.floor(((timeMs - start) / span) * bins)) : 0;
    if (nextBin !== bin) {
      flush();
      bin = nextBin;
      first = min = max = i;
    } else {
      if (value < valueAt(min)) min = i;
      if (value > valueAt(max)) max = i;
    }
    last = i;
  }
  flush();
  return segments;
}
