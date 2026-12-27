/** Descriptive statistics for annotated video kinematics (not for command generation). */
export interface PostureStats {
  /** Samples with a finite time and a finite angle in 0..180. Only these are used. */
  count: number;
  min: number | null;
  max: number | null;
  /** Largest speed magnitude, deg/s. */
  peakSpeed: number | null;
  mae: number | null;
  rmse: number | null;
  /** Number of samples (not a fraction) within tolerance, inclusive. */
  within: number | null;
  /** Longest contiguous in-tolerance run in seconds, first to last sample. */
  longest: number | null;
  /** Original index of the largest absolute error; the first one wins ties. */
  worstIndex: number | null;
}

/** Rounding slack in degrees and seconds; also covers epoch-second timestamps. */
const SLACK = 1e-6;

const isAngle = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 180;

/**
 * Rows and metrics are paired by index; unpaired entries are ignored.
 * An invalid target or tolerance is treated as null.
 * Runs break on unusable samples, non-increasing time, and gaps over maxGap.
 */
export function postureStats(
  rows: readonly { t: number }[],
  metrics: readonly { angle: number | null; speed: number | null }[],
  target: number | null,
  tolerance: number | null,
  maxGap: number,
): PostureStats {
  const goal = isAngle(target) ? target : null;
  const tol = goal !== null && tolerance !== null && Number.isFinite(tolerance) && tolerance >= 0 ? tolerance : null;

  let count = 0;
  let min: number | null = null;
  let max: number | null = null;
  let peakSpeed: number | null = null;
  let sumAbs = 0;
  let sumSq = 0;
  let within = 0;
  let longest = 0;
  let worstIndex: number | null = null;
  let worstError = -1;
  let runStart: number | null = null;
  let previousT = 0; // Only read while a run is open.

  const length = Math.min(rows.length, metrics.length);
  for (let i = 0; i < length; i++) {
    const t = rows[i]?.t;
    const angle = metrics[i]?.angle;
    const speed = metrics[i]?.speed;

    if (typeof t !== 'number' || !Number.isFinite(t) || !isAngle(angle)) {
      runStart = null;
      continue;
    }

    count++;
    min = min === null ? angle : Math.min(min, angle);
    max = max === null ? angle : Math.max(max, angle);
    if (typeof speed === 'number' && Number.isFinite(speed)) {
      peakSpeed = Math.max(peakSpeed ?? 0, Math.abs(speed));
    }

    if (goal === null) continue;
    const error = Math.abs(angle - goal);
    sumAbs += error;
    sumSq += error * error;
    if (error > worstError) {
      worstError = error;
      worstIndex = i;
    }

    if (tol === null) continue;
    if (error > tol + SLACK) {
      runStart = null;
      continue;
    }

    within++;
    const dt = t - previousT;
    if (runStart === null || !(dt > 0 && dt <= maxGap + SLACK)) runStart = t;
    longest = Math.max(longest, t - runStart);
    previousT = t;
  }

  const hasErrors = goal !== null && count > 0;
  return {
    count,
    min,
    max,
    peakSpeed,
    mae: hasErrors ? sumAbs / count : null,
    rmse: hasErrors ? Math.sqrt(sumSq / count) : null,
    within: tol === null ? null : within,
    longest: tol === null ? null : longest,
    worstIndex,
  };
}
