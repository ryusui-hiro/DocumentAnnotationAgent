import type { Sample } from './measurements';
type Point = { timeMs: number; value: number };

/** Find an actual row, even when the chart omits that point for display. Earlier wins on a tie. */
export function nearestIndex(
  samples: readonly Pick<Sample, 'timeMs'>[],
  time: number,
  coordinate: (originalMs: number) => number = (t) => t,
): number {
  let lo = 0,
    hi = samples.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (coordinate(samples[mid].timeMs) < time) lo = mid + 1;
    else hi = mid;
  }
  if (lo === samples.length || (lo > 0 && time - coordinate(samples[lo - 1].timeMs) <= coordinate(samples[lo].timeMs) - time))
    return lo - 1;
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

/** Use enough digits that rounding error is at most 0.1% of the tick spacing. */
export function tickLabels(values: readonly number[]): string[] {
  const steps = values
    .slice(1)
    .map((v, i) => Math.abs(v - values[i]!))
    .filter((n) => n > 0);
  if (!steps.length) return values.map(String);
  const tolerance = Math.min(...steps) / 1000;
  for (let digits = 5; digits < 17; digits++) {
    const rounded = values.map((v) => Number(v.toPrecision(digits)));
    if (rounded.every((v, i) => Number.isFinite(v) && Math.abs(v - values[i]!) <= tolerance)) return rounded.map(String);
  }
  return values.map(String);
}

function decimalPlaces(value: number) {
  const [mantissa = '', exponent = '0'] = String(value).split('e');
  return Math.max(0, (mantissa.split('.')[1]?.length ?? 0) - Number(exponent));
}

/** Display only: remove binary subtraction noise without dropping recorded decimals. */
export function elapsedMs(time: number, start: number): number {
  const places = Math.max(decimalPlaces(time), decimalPlaces(start));
  return places > 100 ? time - start : Number((time - start).toFixed(places));
}

/** Nearest actual reading within a pixel radius, or -1. `nearby` is the nearest row in time. */
export function hitIndex(
  samples: readonly Pick<Sample, 'timeMs' | 'values'>[],
  key: string,
  nearby: number,
  dx: (timeMs: number) => number,
  dy: (value: number) => number,
  radius = 8,
): number {
  let best = -1;
  let distance = radius;
  const visit = (i: number) => {
    const x = dx(samples[i]!.timeMs);
    if (Math.abs(x) > radius) return false;
    const value = samples[i]!.values[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) return true;
    const d = Math.hypot(x, dy(value));
    if (d < distance || (d === distance && (best < 0 || i < best))) {
      best = i;
      distance = d;
    }
    return true;
  };
  for (let i = nearby; i >= 0 && visit(i); i--);
  for (let i = nearby + 1; i < samples.length && visit(i); i++);
  return best;
}
