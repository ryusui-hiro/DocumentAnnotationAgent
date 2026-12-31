// Browser-safe motion analysis shared by the video workspace, the model
// adapter and the server. Everything here is deterministic math over a pose
// track, so the numbers the model is asked to explain can be recomputed and
// checked locally.
import type { PoseFrame, PoseKeypoint, PoseTrack, VeteranAspect, VeteranAssessment, VideoTimeRange } from './types';

/** BlazePose (MediaPipe Pose Landmarker) indices used by the feature math. */
export const BlazePose = {
  nose: 0, leftShoulder: 11, rightShoulder: 12, leftElbow: 13, rightElbow: 14, leftWrist: 15, rightWrist: 16,
  leftHip: 23, rightHip: 24, leftKnee: 25, rightKnee: 26, leftAnkle: 27, rightAnkle: 28,
} as const;
export const BLAZEPOSE_KEYPOINT_COUNT = 33;
export const MAX_TRACK_FRAMES = 12_000;

/** A sparse track can cover many more instants than the number of input frames. */
export function gridSize(start: number, end: number, fps: number) {
  return Math.round((end - start) * fps) + 1;
}
/** Limb connections drawn on the overlay (a subset of MediaPipe's POSE_CONNECTIONS without the face mesh). */
export const skeletonConnections: ReadonlyArray<readonly [number, number]> = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [24, 26], [26, 28], [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32],
  [15, 17], [15, 19], [17, 19], [15, 21], [16, 18], [16, 20], [18, 20], [16, 22], [0, 11], [0, 12],
];

export type Vec2 = { x: number; y: number };
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const mid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const norm = (a: Vec2) => Math.hypot(a.x, a.y);
const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
const std = (values: number[]) => { if (values.length < 2) return 0; const m = mean(values); return Math.sqrt(values.reduce((sum, value) => sum + (value - m) ** 2, 0) / (values.length - 1)); };
const quantile = (values: number[], q: number) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * q; const lower = Math.floor(position); const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
};
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const round = (value: number, digits = 3) => Number.isFinite(value) ? Number(value.toFixed(digits)) : 0;

/** Interior angle at `b` in degrees (0–180). */
export function angleDeg(a: Vec2, b: Vec2, c: Vec2): number {
  const u = sub(a, b); const v = sub(c, b);
  // atan2 keeps precision when the limb is nearly straight or folded.
  const cross = u.x * v.y - u.y * v.x;
  const dot = u.x * v.x + u.y * v.y;
  if (cross === 0 && dot === 0) return 0;
  if (!Number.isFinite(cross) || !Number.isFinite(dot)) return NaN;
  return (Math.atan2(Math.abs(cross), dot) * 180) / Math.PI;
}

/** Angle between `vector` and image-up (0, -1) in degrees; 0 means upright. */
export function angleFromVerticalDeg(vector: Vec2): number {
  const length = norm(vector);
  if (length === 0) return 0;
  return (Math.acos(Math.min(1, Math.max(-1, -vector.y / length))) * 180) / Math.PI;
}

/** Grid and stored times are each rounded to four decimals, so equal instants can differ by 1e-4. */
const TIME_EPSILON = 1.5e-4;

/** Keypoints at `t`: the stored frame on a match, else interpolated. Null outside the track, beside a missing frame, or across gaps longer than `maxGap` seconds. */
export function poseAt(frames: PoseFrame[], t: number, maxGap = 0.5): PoseKeypoint[] | null {
  return samplePose(frames, t, maxGap, TIME_EPSILON);
}

function samplePose(frames: PoseFrame[], t: number, maxGap: number, matchTolerance: number): PoseKeypoint[] | null {
  if (!frames.length || !Number.isFinite(t)) return null;
  let low = 0; let high = frames.length - 1;
  if (t < frames[0].t - matchTolerance || t > frames[high].t + matchTolerance) return null;
  while (high - low > 1) { const middle = (low + high) >> 1; if (frames[middle].t <= t) low = middle; else high = middle; }
  const a = frames[low]; const b = frames[high];
  const nearest = Math.abs(t - a.t) <= Math.abs(b.t - t) ? a : b;
  if (Math.abs(nearest.t - t) <= matchTolerance) return nearest.keypoints;
  if (!a.keypoints || !b.keypoints || b.t - a.t > maxGap + 1e-9) return null;
  const ratio = (t - a.t) / (b.t - a.t);
  return a.keypoints.map((point, index) => {
    const next = b.keypoints![index] ?? point;
    return { x: point.x + (next.x - point.x) * ratio, y: point.y + (next.y - point.y) * ratio, visibility: Math.min(point.visibility, next.visibility) };
  });
}

/** Central first derivative of a uniformly sampled series. */
export function derivative(values: number[], dt: number): number[] {
  if (values.length < 2 || dt <= 0) return values.map(() => 0);
  return values.map((_, index) => {
    if (index === 0) return (values[1] - values[0]) / dt;
    if (index === values.length - 1) return (values[index] - values[index - 1]) / dt;
    return (values[index + 1] - values[index - 1]) / (2 * dt);
  });
}

/** Centered moving average; keeps the series length. */
export function smooth(values: number[], window = 5): number[] {
  const half = Math.max(0, Math.floor(window / 2));
  if (!half) return [...values];
  return values.map((_, index) => {
    const from = Math.max(0, index - half); const to = Math.min(values.length, index + half + 1);
    let sum = 0; for (let cursor = from; cursor < to; cursor++) sum += values[cursor];
    return sum / (to - from);
  });
}

/** Half-open index runs [from, to) of contiguous observed samples. */
function observedRuns(observed: readonly boolean[]): Array<[number, number]> {
  const runs: Array<[number, number]> = []; let from = -1;
  for (let index = 0; index <= observed.length; index++) {
    if (observed[index] && from < 0) from = index;
    if (!observed[index] && from >= 0) { runs.push([from, index]); from = -1; }
  }
  return runs;
}

/** Applies a length-preserving filter inside each observed run; other samples keep their input value. */
function perRun(values: number[], observed: readonly boolean[], apply: (run: number[]) => number[]): number[] {
  const out = [...values];
  for (const [from, to] of observedRuns(observed)) apply(values.slice(from, to)).forEach((value, index) => { out[from + index] = value; });
  return out;
}

export interface MotionSeries {
  dt: number;
  t: number[];
  /** True when the torso and working arm were tracked. */
  tracked: boolean[];
  visibility: number[];
  /** Torso length in isotropic image units, used to make distances scale-invariant. */
  torsoScale: number;
  /** Wrist positions in torso lengths. */
  leftWrist: Vec2[];
  rightWrist: Vec2[];
  /** Index of the wrist that travels further: the working hand. */
  dominant: 'left' | 'right';
  handSpeed: number[];
  dominantSpeed: number[];
  trunkFlexion: number[];
  leftElbow: number[];
  rightElbow: number[];
  leftShoulderElevation: number[];
  rightShoulderElevation: number[];
  kneeAngle: number[];
  kneeVisible?: boolean[];
}

/**
 * Resamples a pose track to a uniform grid, fills short gaps, smooths it, and
 * derives the per-frame series every feature is computed from. Keypoint x is
 * multiplied by the frame aspect ratio so angles and distances are isotropic.
 */
export function buildMotionSeries(track: Pick<PoseTrack, 'frames' | 'frameWidth' | 'frameHeight' | 'sampleFps'>, options: { minVisibility?: number; smoothingWindow?: number } = {}): MotionSeries {
  const minVisibility = options.minVisibility ?? 0.5;
  const aspect = track.frameHeight > 0 ? track.frameWidth / track.frameHeight : 1;
  const frames = [...track.frames].filter((frame) => Number.isFinite(frame.t)).sort((a, b) => a.t - b.t);
  const fps = Math.min(60, Math.max(1, track.sampleFps || 10));
  const dt = 1 / fps;
  const start = frames[0]?.t ?? 0; const end = frames.at(-1)?.t ?? 0;
  const requested = frames.length ? gridSize(start, end, fps) : 0;
  // The import/API schema rejects an oversized grid. Also bound direct callers such as the local preview.
  const count = requested <= MAX_TRACK_FRAMES ? requested : 0;
  const t: number[] = []; const raw: Array<PoseKeypoint[] | null> = [];
  // At 1–2 Hz even a millisecond of jitter can move every sample off the grid
  // and beyond the interpolation limit. Snap a nearby observation to its own
  // grid slot, without joining samples across the 0.5 s gap.
  const matchTolerance = dt >= 0.5 ? dt * 0.05 : TIME_EPSILON;
  for (let index = 0; index < count; index++) {
    const time = round(start + index * dt, 4);
    t.push(time); raw.push(samplePose(frames, time, 0.5, matchTolerance));
  }
  const torso = [BlazePose.leftShoulder, BlazePose.rightShoulder, BlazePose.leftHip, BlazePose.rightHip];
  const upper = [...torso, BlazePose.leftWrist, BlazePose.rightWrist];
  const visibility = raw.map((points) => points ? mean(upper.map((index) => points[index]?.visibility ?? 0)) : 0);
  const at = (points: PoseKeypoint[], index: number): Vec2 => ({ x: points[index].x * aspect, y: points[index].y });
  const visible = (p: PoseKeypoint) => p && p.visibility >= minVisibility && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
  const trunk = (p: PoseKeypoint[]) => sub(mid(at(p, BlazePose.leftShoulder), at(p, BlazePose.rightShoulder)), mid(at(p, BlazePose.leftHip), at(p, BlazePose.rightHip)));
  const upperTracked = raw.map((p) => !!p && p.length >= BLAZEPOSE_KEYPOINT_COUNT && torso.every(k => visible(p[k])) && norm(trunk(p)) * track.frameHeight >= 2);
  const arm = (elbow: number, wrist: number) => raw.map((p, i) => !!p && upperTracked[i] && visible(p[elbow]) && visible(p[wrist]));
  const left = arm(BlazePose.leftElbow, BlazePose.leftWrist); const right = arm(BlazePose.rightElbow, BlazePose.rightWrist);
  const torsoLengths = raw.flatMap((points, i) => points && (left[i] || right[i]) ? [norm(trunk(points))] : []);
  const torsoScale = Math.max(1e-3, quantile(torsoLengths, 0.5) || 0.3);
  // Zero keeps the public arrays finite. Missing slots never enter filters or measurements.
  const series = (mask: boolean[], pick: (points: PoseKeypoint[]) => number) => perRun(
    raw.map((points, i) => points && mask[i] ? pick(points) : 0), mask,
    (run) => smooth(run, options.smoothingWindow ?? 3),
  );
  const wrist = (index: number, mask: boolean[]) => {
    const xs = series(mask, (points) => at(points, index).x / torsoScale); const ys = series(mask, (points) => at(points, index).y / torsoScale);
    return xs.map((x, cursor) => ({ x, y: ys[cursor] }));
  };
  const leftWrist = wrist(BlazePose.leftWrist, left); const rightWrist = wrist(BlazePose.rightWrist, right);
  const speedOf = (path: Vec2[], mask: boolean[]) => {
    const velocity = (values: number[]) => perRun(values, mask, (run) => derivative(run, dt));
    const vx = velocity(path.map((point) => point.x)); const vy = velocity(path.map((point) => point.y));
    return vx.map((x, index) => mask[index] ? Math.hypot(x, vy[index]) : 0);
  };
  const leftSpeed = speedOf(leftWrist, left); const rightSpeed = speedOf(rightWrist, right);
  const distanceDelta = mean(rightSpeed) - mean(leftSpeed);
  const preferRight = Math.abs(distanceDelta) > 1e-9 ? distanceDelta > 0 : right.filter(Boolean).length >= left.filter(Boolean).length;
  const dominant = preferRight ? 'right' : 'left';
  const tracked = dominant === 'right' ? right : left;
  const trunkFlexion = series(tracked, (p) => angleFromVerticalDeg(trunk(p)));
  const elbow = (mask: boolean[], shoulder: number, elbowIndex: number, wristIndex: number) => series(mask, (points) => angleDeg(at(points, shoulder), at(points, elbowIndex), at(points, wristIndex)));
  const elevation = (mask: boolean[], hip: number, shoulder: number, elbowIndex: number) => series(mask, (points) => angleDeg(at(points, hip), at(points, shoulder), at(points, elbowIndex)));
  const leg = (knee: number, ankle: number) => raw.map((p, i) => !!p && tracked[i] && visible(p[knee]) && visible(p[ankle]));
  const leftLeg = leg(BlazePose.leftKnee, BlazePose.leftAnkle); const rightLeg = leg(BlazePose.rightKnee, BlazePose.rightAnkle);
  const leftKnee = series(leftLeg, (p) => angleDeg(at(p, BlazePose.leftHip), at(p, BlazePose.leftKnee), at(p, BlazePose.leftAnkle)));
  const rightKnee = series(rightLeg, (p) => angleDeg(at(p, BlazePose.rightHip), at(p, BlazePose.rightKnee), at(p, BlazePose.rightAnkle)));
  const kneeAngle = leftKnee.map((angle, i) => leftLeg[i] && rightLeg[i] ? (angle + rightKnee[i]) / 2 : leftLeg[i] ? angle : rightKnee[i]);
  return {
    dt, t, tracked, visibility, torsoScale, leftWrist, rightWrist, dominant,
    handSpeed: leftSpeed.map((speed, index) => Math.max(speed, rightSpeed[index])),
    dominantSpeed: dominant === 'right' ? rightSpeed : leftSpeed,
    trunkFlexion,
    leftElbow: elbow(left, BlazePose.leftShoulder, BlazePose.leftElbow, BlazePose.leftWrist),
    rightElbow: elbow(right, BlazePose.rightShoulder, BlazePose.rightElbow, BlazePose.rightWrist),
    leftShoulderElevation: elevation(left, BlazePose.leftHip, BlazePose.leftShoulder, BlazePose.leftElbow),
    rightShoulderElevation: elevation(right, BlazePose.rightHip, BlazePose.rightShoulder, BlazePose.rightElbow),
    kneeAngle, kneeVisible: leftLeg.map((seen, i) => seen || rightLeg[i]),
  };
}

/** Intervals where the hand speed stays below `threshold` (torso lengths/s) for at least `minDuration` seconds. */
export function idleIntervals(t: number[], speed: number[], threshold = 0.25, minDuration = 0.4, observed?: readonly boolean[]): VideoTimeRange[] {
  const intervals: VideoTimeRange[] = [];
  let startIndex = -1;
  for (let index = 0; index <= speed.length; index++) {
    const known = !observed || (observed[index] && (observed[index - 1] || observed[index + 1]));
    const idle = index < speed.length && known && speed[index] < threshold;
    if (idle && startIndex < 0) startIndex = index;
    if (!idle && startIndex >= 0) {
      const start = t[startIndex]; const end = t[index - 1] + (t[1] !== undefined ? t[1] - t[0] : 0);
      if (end - start >= minDuration - 1e-9) intervals.push({ start: round(start, 3), end: round(end, 3) });
      startIndex = -1;
    }
  }
  return intervals;
}

/**
 * Log dimensionless jerk of a movement (Balasubramanian et al. 2015, velocity form):
 * −ln((T³ / v_peak²) ∫ |d²v/dt²|² dt). Higher (closer to zero) means smoother.
 */
export function logDimensionlessJerk(path: Vec2[], dt: number): number {
  if (path.length < 5 || dt <= 0) return 0;
  const vx = derivative(path.map((point) => point.x), dt); const vy = derivative(path.map((point) => point.y), dt);
  const speed = vx.map((x, index) => Math.hypot(x, vy[index]));
  const peak = Math.max(...speed);
  if (peak <= 1e-9) return 0;
  const jx = derivative(derivative(vx, dt), dt); const jy = derivative(derivative(vy, dt), dt);
  const integral = jx.reduce((sum, x, index) => sum + (x * x + jy[index] * jy[index]) * dt, 0);
  const duration = dt * (path.length - 1);
  const dimensionless = (duration ** 3 / peak ** 2) * integral;
  return dimensionless > 0 ? -Math.log(dimensionless) : 0;
}

/** Number of local speed maxima above `fraction` of the peak: each is one sub-movement. */
export function countSubmovements(speed: number[], fraction = 0.2): number {
  const peak = Math.max(0, ...speed);
  if (peak <= 0) return 0;
  let count = 0;
  for (let index = 1; index < speed.length - 1; index++) {
    if (speed[index] > peak * fraction && speed[index] >= speed[index - 1] && speed[index] > speed[index + 1]) count++;
  }
  return count;
}

/** Projects a 2-D path onto its principal axis of motion (first PCA component). */
export function principalProjection(path: Vec2[]): number[] {
  const cx = mean(path.map((point) => point.x)); const cy = mean(path.map((point) => point.y));
  let sxx = 0; let syy = 0; let sxy = 0;
  for (const point of path) { const dx = point.x - cx; const dy = point.y - cy; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const axis = { x: Math.cos(theta), y: Math.sin(theta) };
  return path.map((point) => (point.x - cx) * axis.x + (point.y - cy) * axis.y);
}

/**
 * Cuts repetitions at prominent minima of a 1-D motion signal. Minima must
 * stand out by `prominence` × the signal's 5–95% range and be at least
 * `minPeriod` seconds apart. `period` is the median cycle length.
 */
export function detectCycles(t: number[], signal: number[], options: { minPeriod?: number; maxPeriod?: number; prominence?: number; range?: number; edgeCeiling?: number } = {}): { period: number; boundaries: number[] } {
  if (signal.length < 8) return { period: 0, boundaries: [] };
  const dt = t[1] - t[0];
  const range = options.range ?? quantile(signal, 0.95) - quantile(signal, 0.05);
  const edgeCeiling = options.edgeCeiling ?? Infinity;
  if (range <= 1e-9) return { period: 0, boundaries: [] };
  const smoothed = smooth(signal, Math.max(3, Math.round(0.3 / dt) | 1));
  const minima: Array<{ index: number; prominence: number }> = [];
  // The clip edges count as higher ground, so a clip that starts or ends at home keeps that boundary.
  for (let index = 0; index < smoothed.length; index++) {
    if (!((index === 0 || smoothed[index] <= smoothed[index - 1]) && (index === smoothed.length - 1 || smoothed[index] < smoothed[index + 1]))) continue;
    // Prominence: climb each side until a lower point; the smaller of the two peaks found sets the height.
    // A side that reaches the clip edge without a lower point does not limit prominence.
    let left = smoothed[index]; let cursor = index - 1;
    for (; cursor >= 0 && smoothed[cursor] >= smoothed[index]; cursor--) left = Math.max(left, smoothed[cursor]);
    if (cursor < 0) left = smoothed[index] <= edgeCeiling ? Infinity : smoothed[index];
    let right = smoothed[index]; cursor = index + 1;
    for (; cursor < smoothed.length && smoothed[cursor] >= smoothed[index]; cursor++) right = Math.max(right, smoothed[cursor]);
    if (cursor >= smoothed.length) right = smoothed[index] <= edgeCeiling ? Infinity : smoothed[index];
    const bound = Math.min(left, right);
    minima.push({ index, prominence: (Number.isFinite(bound) ? bound : Math.max(...smoothed)) - smoothed[index] });
  }
  const spacing = Math.max(1, Math.round((options.minPeriod ?? 0.8) / dt));
  const kept: number[] = [];
  for (const candidate of minima.filter((item) => item.prominence >= (options.prominence ?? 0.5) * range)) {
    const previous = kept.at(-1);
    if (previous === undefined || candidate.index - previous >= spacing) kept.push(candidate.index);
    else if (smoothed[candidate.index] < smoothed[previous]) kept[kept.length - 1] = candidate.index;
  }
  // In a dwell at the minimum, cut where the hand arrives: waiting counts toward the next
  // repetition. The opening dwell has no repetition before it, so cut where the hand leaves.
  for (let cursor = 0; cursor < kept.length; cursor++) {
    let index = kept[cursor]; const floor = smoothed[index] + range * 0.04;
    if (cursor === 0) { const limit = kept[1] ?? smoothed.length; while (index + 1 < limit && smoothed[index + 1] <= floor) index++; }
    else { const limit = kept[cursor - 1]; while (index - 1 > limit && smoothed[index - 1] <= floor) index--; }
    kept[cursor] = index;
  }
  const maxLag = Math.round((options.maxPeriod ?? 60) / dt);
  const lengths = kept.slice(1).map((index, cursor) => index - kept[cursor]).filter((length) => length <= maxLag);
  return { period: round(quantile(lengths, 0.5) * dt, 3), boundaries: kept.map((index) => t[index]) };
}

/** Resamples a path to `count` points by normalized time. */
export function resamplePath(path: Vec2[], count = 50): Vec2[] {
  if (!path.length) return [];
  if (path.length === 1) return Array.from({ length: count }, () => ({ ...path[0] }));
  return Array.from({ length: count }, (_, index) => {
    const position = (index / (count - 1)) * (path.length - 1);
    const low = Math.floor(position); const high = Math.min(path.length - 1, low + 1); const ratio = position - low;
    return { x: path[low].x + (path[high].x - path[low].x) * ratio, y: path[low].y + (path[high].y - path[low].y) * ratio };
  });
}

/** Mean RMS distance (torso lengths) between each repetition and the mean repetition. */
export function trajectoryVariability(cycles: Vec2[][]): number {
  const samples = cycles.filter((cycle) => cycle.length >= 3).map((cycle) => resamplePath(cycle, 50));
  if (samples.length < 2) return 0;
  // Compare shapes, not where the operator stood: remove each cycle's centroid first.
  const centered = samples.map((cycle) => { const cx = mean(cycle.map((point) => point.x)); const cy = mean(cycle.map((point) => point.y)); return cycle.map((point) => ({ x: point.x - cx, y: point.y - cy })); });
  const template = centered[0].map((_, index) => ({ x: mean(centered.map((cycle) => cycle[index].x)), y: mean(centered.map((cycle) => cycle[index].y)) }));
  return mean(centered.map((cycle) => Math.sqrt(mean(cycle.map((point, index) => norm(sub(point, template[index])) ** 2)))));
}

export type MotionMetricKey =
  | 'durationS' | 'trackedRatio' | 'cycleCount' | 'meanCycleTimeS' | 'cycleTimeCv' | 'idleRatio' | 'idleS'
  | 'meanHandSpeed' | 'peakHandSpeed' | 'handPathPerCycle' | 'submovementsPerCycle' | 'smoothnessLdlj' | 'trajectoryRms'
  | 'trunkFlexionMeanDeg' | 'trunkFlexionP90Deg' | 'highFlexionRatio' | 'overheadRatio' | 'stoopRatio' | 'elbowRangeDeg' | 'veteranScore';

export type MotionMetricInfo = { unit: string; aspect: VeteranAspect | 'quality'; better: 'lower' | 'higher' | 'neutral'; description: string; tolerance: number };
/** Every metric the model may cite. A citation of anything else is dropped. */
export const motionMetricCatalog: Record<MotionMetricKey, MotionMetricInfo> = {
  durationS: { unit: 's', aspect: 'timing', better: 'neutral', description: 'Length of the time range.', tolerance: 0.2 },
  trackedRatio: { unit: 'ratio', aspect: 'quality', better: 'higher', description: 'Share of frames with a tracked torso and working arm.', tolerance: 0.05 },
  cycleCount: { unit: 'count', aspect: 'consistency', better: 'neutral', description: 'Complete repetitions detected in the range.', tolerance: 0.5 },
  meanCycleTimeS: { unit: 's', aspect: 'timing', better: 'lower', description: 'Mean time per repetition.', tolerance: 0.2 },
  cycleTimeCv: { unit: 'ratio', aspect: 'consistency', better: 'lower', description: 'Coefficient of variation of the repetition time.', tolerance: 0.03 },
  idleRatio: { unit: 'ratio', aspect: 'timing', better: 'lower', description: 'Share of time both hands are nearly still (≥0.4 s).', tolerance: 0.03 },
  idleS: { unit: 's', aspect: 'timing', better: 'lower', description: 'Total idle time in the range.', tolerance: 0.3 },
  meanHandSpeed: { unit: 'torso/s', aspect: 'economy', better: 'neutral', description: 'Mean speed of the faster wrist, in torso lengths per second.', tolerance: 0.1 },
  peakHandSpeed: { unit: 'torso/s', aspect: 'economy', better: 'neutral', description: 'Peak wrist speed.', tolerance: 0.2 },
  handPathPerCycle: { unit: 'torso', aspect: 'economy', better: 'lower', description: 'Working-hand path length per repetition.', tolerance: 0.15 },
  submovementsPerCycle: { unit: 'count', aspect: 'economy', better: 'lower', description: 'Hand speed peaks per repetition (reaches, corrections and tool strokes); fewer means more direct movement for the same task.', tolerance: 0.5 },
  smoothnessLdlj: { unit: 'ldlj', aspect: 'economy', better: 'higher', description: 'Log dimensionless jerk of the working hand; closer to zero is smoother.', tolerance: 0.5 },
  trajectoryRms: { unit: 'torso', aspect: 'consistency', better: 'lower', description: 'RMS deviation of each repetition from the mean repetition path.', tolerance: 0.03 },
  trunkFlexionMeanDeg: { unit: 'deg', aspect: 'posture', better: 'lower', description: 'Mean forward trunk lean from vertical.', tolerance: 3 },
  trunkFlexionP90Deg: { unit: 'deg', aspect: 'posture', better: 'lower', description: '90th percentile trunk lean.', tolerance: 4 },
  highFlexionRatio: { unit: 'ratio', aspect: 'posture', better: 'lower', description: 'Share of time the trunk leans more than 45°.', tolerance: 0.04 },
  overheadRatio: { unit: 'ratio', aspect: 'safety', better: 'lower', description: 'Share of time an upper arm is raised above shoulder height (>90°).', tolerance: 0.04 },
  stoopRatio: { unit: 'ratio', aspect: 'safety', better: 'lower', description: 'Share of time bending over (trunk >45°) with nearly straight knees (>150°).', tolerance: 0.04 },
  elbowRangeDeg: { unit: 'deg', aspect: 'economy', better: 'neutral', description: 'Range of the working elbow angle.', tolerance: 6 },
  veteranScore: { unit: 'score', aspect: 'consistency', better: 'higher', description: 'Deterministic veteran-likeness score from the metrics above (0–1).', tolerance: 0.05 },
};
export const motionMetricKeys = Object.keys(motionMetricCatalog) as MotionMetricKey[];
export type MotionFeatures = Record<MotionMetricKey, number> & {
  /** Share of tracked frames where the torso bent but neither knee angle could be measured. */
  stoopUnknownRatio?: number;
};

function indicesIn(series: MotionSeries, range: VideoTimeRange) {
  const indices: number[] = [];
  for (let index = 0; index < series.t.length; index++) if (series.t[index] >= range.start - 1e-9 && series.t[index] < range.end - 1e-9) indices.push(index);
  return indices;
}

/**
 * Home position of the working hand: its median position over the first tracked
 * half second. Work cycles usually start and end there.
 */
export function homePosition(series: MotionSeries): Vec2 {
  const path = series.dominant === 'right' ? series.rightWrist : series.leftWrist;
  const [from, to] = observedRuns(series.tracked)[0] ?? [0, 0];
  const window = path.slice(from, Math.min(to, from + Math.max(1, Math.round(0.5 / series.dt))));
  return { x: quantile(window.map((point) => point.x), 0.5), y: quantile(window.map((point) => point.y), 0.5) };
}

type Cycles = { period: number; boundaries: number[]; ranges?: VideoTimeRange[] };
const pairs = (boundaries: number[]) => boundaries.slice(1).map((end, index) => ({ start: boundaries[index], end }));
function repetitionsIn(series: MotionSeries, cycles: Cycles) {
  return cycles.ranges ?? pairs(cycles.boundaries).filter(range => indicesIn(series, range).every(i => series.tracked[i]));
}

/** Keep cycle ranges paired within their own observed run. A flat list of markers alone loses that distinction. */
export function trackCycles(series: MotionSeries): Cycles {
  const path = series.dominant === 'right' ? series.rightWrist : series.leftWrist;
  const home = homePosition(series);
  const signal = path.map((point) => norm(sub(point, home)));
  const observed = signal.filter((_, index) => series.tracked[index]);
  const low = quantile(observed, 0.05); const range = quantile(observed, 0.95) - low;
  const runs = observedRuns(series.tracked);
  // Share one range so jitter in a still run is not a cycle. A dropout edge is a boundary only near home.
  const edgeCeiling = runs.length > 1 ? low + range * 0.25 : Infinity;
  const detected = runs.map(([from, to]) => detectCycles(series.t.slice(from, to), signal.slice(from, to), { minPeriod: 0.8, maxPeriod: 60, range, edgeCeiling }).boundaries);
  const ranges = detected.flatMap(pairs).filter(({ start, end }) => end - start <= 60);
  const lengths = ranges.map(({ start, end }) => end - start);
  return { period: round(quantile(lengths, 0.5)), boundaries: detected.flat(), ranges };
}

/** Computes every catalog metric for a time range from measured samples only. Pure and deterministic. */
export function segmentFeatures(series: MotionSeries, range: VideoTimeRange, cycles = trackCycles(series)): MotionFeatures {
  const indices = indicesIn(series, range);
  const trackedIndices = indices.filter((index) => series.tracked[index]);
  const trackedRatio = indices.length ? round(trackedIndices.length / indices.length) : 0;
  const empty = Object.fromEntries(motionMetricKeys.map((key) => [key, 0])) as MotionFeatures;
  if (trackedIndices.length < 3) return { ...empty, durationS: round(Math.max(0, range.end - range.start)) };
  const path = series.dominant === 'right' ? series.rightWrist : series.leftWrist;
  const duration = Math.max(series.dt, range.end - range.start);
  // An isolated sample has a pose but no measurable speed.
  const hasSpeed = (index: number) => series.tracked[index] && Boolean(series.tracked[index - 1] || series.tracked[index + 1]);
  const speeds = indices.filter(hasSpeed).map((index) => series.handSpeed[index]);
  const idleS = idleIntervals(indices.map((index) => series.t[index]), indices.map((index) => series.handSpeed[index]), 0.25, 0.4, indices.map(hasSpeed))
    .reduce((sum, interval) => sum + Math.max(0, Math.min(interval.end, range.end) - Math.max(interval.start, range.start)), 0);
  const measuredS = Math.min(duration, series.dt * speeds.length);
  // A repetition belongs to the range when it has no missing samples and at least half of it falls inside.
  const cycleRanges = repetitionsIn(series, cycles)
    .filter((cycle) => Math.min(cycle.end, range.end) - Math.max(cycle.start, range.start) >= (cycle.end - cycle.start) * 0.5);
  const cycleTimes = cycleRanges.map((cycle) => cycle.end - cycle.start);
  const cyclePaths = cycleRanges.map((cycle) => indicesIn(series, cycle).map((index) => path[index]));
  // Each unit is a list of unbroken paths. Without a repetition, the whole range is one unit.
  const units = cyclePaths.length ? cyclePaths.map(points => [points]) : [
    observedRuns(indices.map(index => series.tracked[index])).map(([from, to]) => indices.slice(from, to).map(index => path[index])),
  ];
  const pathLength = (points: Vec2[]) => points.slice(1).reduce((sum, point, index) => sum + norm(sub(point, points[index])), 0);
  // Zero speed at both ends keeps joined runs separate while they share one peak threshold.
  const pathSpeeds = (points: Vec2[]) => points.map((_, index) => index === 0 || index === points.length - 1 ? 0 : norm(sub(points[index + 1], points[index - 1])) / (2 * series.dt));
  const ldlj = units.flat().filter((points) => points.length >= 5).map((points) => logDimensionlessJerk(points, series.dt));
  const trunk = trackedIndices.map((index) => series.trunkFlexion[index]);
  const elbow = series.dominant === 'right' ? series.rightElbow : series.leftElbow;
  const workingElbow = trackedIndices.map((index) => elbow[index]);
  const share = (predicate: (index: number) => boolean) => trackedIndices.filter(predicate).length / trackedIndices.length;
  const stoopUnknownRatio = share(index => series.trunkFlexion[index] > 45 && series.kneeVisible?.[index] === false);
  const features: MotionFeatures = {
    ...(stoopUnknownRatio ? { stoopUnknownRatio: round(stoopUnknownRatio, 6) } : {}),
    durationS: round(duration),
    trackedRatio,
    cycleCount: cycleRanges.length,
    meanCycleTimeS: round(mean(cycleTimes)),
    cycleTimeCv: round(cycleTimes.length >= 2 ? std(cycleTimes) / Math.max(1e-6, mean(cycleTimes)) : 0),
    idleRatio: round(measuredS > 0 ? clamp01(idleS / measuredS) : 0),
    idleS: round(idleS),
    meanHandSpeed: round(mean(speeds)),
    peakHandSpeed: round(Math.max(0, ...speeds)),
    handPathPerCycle: round(mean(units.map((runs) => runs.reduce((sum, points) => sum + pathLength(points), 0)))),
    submovementsPerCycle: round(mean(units.map((runs) => countSubmovements(runs.flatMap(pathSpeeds))))),
    smoothnessLdlj: round(mean(ldlj), 2),
    trajectoryRms: round(trajectoryVariability(cyclePaths)),
    trunkFlexionMeanDeg: round(mean(trunk), 1),
    trunkFlexionP90Deg: round(quantile(trunk, 0.9), 1),
    highFlexionRatio: round(share((index) => series.trunkFlexion[index] > 45)),
    overheadRatio: round(share((index) => Math.max(series.leftShoulderElevation[index], series.rightShoulderElevation[index]) > 90)),
    stoopRatio: round(share((index) => series.trunkFlexion[index] > 45 && series.kneeAngle[index] > 150)),
    elbowRangeDeg: round(Math.max(...workingElbow) - Math.min(...workingElbow), 1),
    veteranScore: 0,
  };
  features.veteranScore = round(scoreVeteranLikeness(features).score);
  return features;
}

/** 1 at or better than `good`, 0 at or worse than `bad`, linear between. */
export function ramp(value: number, good: number, bad: number): number {
  if (good === bad) return value <= good ? 1 : 0;
  return clamp01((bad - value) / (bad - good));
}

export type VeteranScore = { score: number; aspects: Record<VeteranAspect, number>; assessment: VeteranAssessment };

/**
 * Deterministic veteran-likeness. Without a reference clip, the thresholds
 * encode common work-study and ergonomics heuristics: steady cycle time,
 * repeatable hand paths, few corrective sub-movements, little waiting, and
 * neutral trunk/arm posture (REBA/RULA-style ranges, not a full assessment).
 * With a reference veteran, each metric is judged relative to the veteran's.
 */
export function scoreVeteranLikeness(features: MotionFeatures, reference?: MotionFeatures): VeteranScore {
  if (!features.trackedRatio || features.peakHandSpeed === 0) return { score: 0, aspects: { consistency: 0, timing: 0, economy: 0, posture: 0, safety: 0 }, assessment: 'unclear' };
  const relative = (key: MotionMetricKey, tolerance: number) => {
    const value = features[key]; const ref = reference![key];
    const info = motionMetricCatalog[key];
    if (info.better === 'higher') return ramp(Math.max(0, ref - value), 0, tolerance);
    return ramp(Math.max(0, value - ref), 0, Math.max(tolerance, Math.abs(ref)));
  };
  const hasCycles = features.cycleCount >= 2 && (!reference || reference.cycleCount >= 2);
  const unknownKnees = !!features.stoopUnknownRatio || !!reference?.stoopUnknownRatio;
  const aspects: Record<VeteranAspect, number> = reference ? {
    consistency: hasCycles ? (relative('cycleTimeCv', 0.15) + relative('trajectoryRms', 0.2)) / 2 : 0.5,
    timing: (relative('idleRatio', 0.2) + (reference.meanCycleTimeS > 0 && features.meanCycleTimeS > 0 ? relative('meanCycleTimeS', reference.meanCycleTimeS * 0.5) : 0.5)) / 2,
    economy: (relative('submovementsPerCycle', 2) + relative('handPathPerCycle', reference.handPathPerCycle * 0.5) + relative('smoothnessLdlj', 3)) / 3,
    posture: (relative('trunkFlexionP90Deg', 25) + relative('highFlexionRatio', 0.3)) / 2,
    safety: Math.min(unknownKnees ? 0.5 : relative('stoopRatio', 0.2), relative('overheadRatio', 0.2)),
  } : {
    consistency: hasCycles ? (ramp(features.cycleTimeCv, 0.05, 0.3) + ramp(features.trajectoryRms, 0.05, 0.35)) / 2 : 0.5,
    timing: ramp(features.idleRatio, 0.05, 0.35),
    economy: (ramp(features.submovementsPerCycle, 5, 12) + ramp(-features.smoothnessLdlj, 9, 15)) / 2,
    posture: (ramp(features.trunkFlexionP90Deg, 20, 60) + ramp(features.highFlexionRatio, 0.02, 0.3)) / 2,
    // Any single hazard is enough to lower safety.
    safety: Math.min(unknownKnees ? 0.5 : ramp(features.stoopRatio, 0.02, 0.2), ramp(features.overheadRatio, 0.02, 0.25)),
  };
  const weights: Record<VeteranAspect, number> = { consistency: 0.25, timing: 0.2, economy: 0.25, posture: 0.15, safety: 0.15 };
  const score = (Object.keys(weights) as VeteranAspect[]).reduce((sum, aspect) => sum + weights[aspect] * aspects[aspect], 0);
  const assessment: VeteranAssessment = features.trackedRatio < 0.5 ? 'unclear' : score >= 0.7 ? 'veteran' : score >= 0.45 ? 'developing' : 'novice';
  return { score: round(score), aspects: Object.fromEntries(Object.entries(aspects).map(([key, value]) => [key, round(value)])) as Record<VeteranAspect, number>, assessment };
}

/** Local candidate segments: one per unbroken repetition, or one per tracked run when there are none. */
export function proposeSegments(series: MotionSeries, cycles = trackCycles(series)): VideoTimeRange[] {
  const repetitions = repetitionsIn(series, cycles);
  if (repetitions.length) return repetitions;
  return observedRuns(series.tracked).filter(([from, to]) => to - from >= 3).map(([from, to]) => ({ start: series.t[from], end: series.t[to] ?? (series.t[to - 1] + series.dt) }));
}

/** A compact, bounded summary of the whole clip sent to the model alongside frames. */
export function motionSummary(series: MotionSeries, segments: VideoTimeRange[] = proposeSegments(series)) {
  const cycles = trackCycles(series);
  const duration = series.t.length ? series.t.at(-1)! + series.dt : 0;
  return {
    durationS: round(duration),
    sampleFps: round(1 / series.dt, 2),
    workingHand: series.dominant,
    repetitionPeriodS: cycles.period,
    cycleBoundariesS: cycles.boundaries.slice(0, 120).map((time) => round(time, 2)),
    idleIntervalsS: idleIntervals(series.t, series.handSpeed, undefined, undefined, series.tracked).slice(0, 60),
    overall: segmentFeatures(series, { start: series.t[0] ?? 0, end: duration }, cycles),
    candidates: segments.slice(0, 60).map((range) => ({ ...range, features: segmentFeatures(series, range, cycles) })),
  };
}
export type MotionSummary = ReturnType<typeof motionSummary>;
