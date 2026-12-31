import type { PoseTrack } from '../types';
import { BlazePose, angleDeg } from '../videoMotion';
import { POSE_ANGLE_SLACK, trialLimits } from './measurements';

export type Point = { x: number; y: number };
export type Joint = 'robot' | 'gripper' | 'leftElbow' | 'rightElbow' | 'leftKnee' | 'rightKnee';
/** Seconds and normalized image coordinates, in base, pivot, tip order. */
export type PoseRow = { t: number; points: Point[] | null; source: 'manual' | 'astra' | 'track' | 'corrected' };
type Measurement = { angle: number | null; speed: number | null; error: number | null; tipSpeed: number | null };

const joints = {
  leftElbow: [BlazePose.leftShoulder, BlazePose.leftElbow, BlazePose.leftWrist],
  rightElbow: [BlazePose.rightShoulder, BlazePose.rightElbow, BlazePose.rightWrist],
  leftKnee: [BlazePose.leftHip, BlazePose.leftKnee, BlazePose.leftAnkle],
  rightKnee: [BlazePose.rightHip, BlazePose.rightKnee, BlazePose.rightAnkle],
};
const inFrame = (p: Point) => p && Number.isFinite(p.x) && p.x >= 0 && p.x <= 1 && Number.isFinite(p.y) && p.y >= 0 && p.y <= 1;
const finite = (n: number) => (Number.isFinite(n) ? n : null);
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** Canonical CSV time. Null for negative, non-finite or overflowing times. */
export function poseTimeMs(t: number | undefined): number | null {
  if (t === undefined || !Number.isFinite(t) || t < 0) return null;
  return finite(Number((t * 1000).toPrecision(15)));
}

/** Inclusive maxGap in seconds; same comparison as analyzeTrial on exported times. */
export function contiguous(previousMs: number, ms: number, maxGap: number): boolean {
  const gapMs = poseTimeMs(maxGap);
  if (gapMs === null || gapMs <= 0) return false;
  const dt = ms - previousMs;
  const slack = Number.isSafeInteger(ms) && Number.isSafeInteger(previousMs) ? 0 : Number.EPSILON * Math.max(ms, previousMs);
  return dt > 0 && dt - gapMs <= slack;
}

export const validTarget = (n: number | null) => (n !== null && Number.isFinite(n) && n >= 0 && n <= 180 ? n : null);
export const validTolerance = (n: number | null) => (n !== null && Number.isFinite(n) && n >= 0 ? n : null);
export const inBand = (angle: number, target: number, tolerance: number) =>
  Math.abs(angle - target) - tolerance <= POSE_ANGLE_SLACK;

/** Never substitute anatomical landmarks for a robot, or interpolate a missed frame. */
export function trackRows(track: PoseTrack, joint: Joint): PoseRow[] {
  const ids = joint === 'robot' || joint === 'gripper' ? null : joints[joint];
  return track.frames.map(({ t, keypoints }) => {
    const points = ids && keypoints ? ids.map((i) => keypoints[i]) : null;
    const visible = points?.every((p) => inFrame(p) && p.visibility >= 0.6 && p.visibility <= 1);
    return { t, points: points && visible ? points.map(({ x, y }) => ({ x, y })) : null, source: 'track' };
  });
}

/**
 * Projected interior angle in degrees, signed angle change in deg/s, signed
 * angle minus target and tip displacement per second in image pixels.
 * Speeds use adjacent valid samples only. maxGap is inclusive, in seconds.
 */
export function measureRows(rows: PoseRow[], width: number, height: number, target: number | null, maxGap: number): Measurement[] {
  const usable = Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0;
  const pixels = ({ x, y }: Point): Point => ({ x: x * width, y: y * height });
  const result: Measurement[] = [];
  const goal = validTarget(target);
  let previous: { angle: number; tip: Point; ms: number } | null = null;
  for (const { t, points } of rows) {
    const row: Measurement = { angle: null, speed: null, error: null, tipSpeed: null };
    result.push(row);
    if (!usable || points?.length !== 3 || !inFrame(points[0]) || !inFrame(points[1]) || !inFrame(points[2])) {
      previous = null;
      continue;
    }
    const [a, b, c] = points.map(pixels);
    // Normalizing and projecting the same pixel back may introduce a small rounding error.
    const tolerance = Number.EPSILON * Math.max(width, height);
    if (distance(a, b) + tolerance < 2 || distance(b, c) + tolerance < 2) {
      previous = null;
      continue;
    }
    const angle = finite(angleDeg(a, b, c));
    if (angle === null) {
      previous = null;
      continue;
    }
    row.angle = angle;
    row.error = goal === null ? null : angle - goal;
    const ms = poseTimeMs(t);
    if (ms === null) {
      previous = null; // Geometry is valid, but it cannot anchor a rate.
      continue;
    }
    if (previous && contiguous(previous.ms, ms, maxGap)) {
      const dt = (ms - previous.ms) / 1000;
      row.speed = finite((angle - previous.angle) / dt);
      row.tipSpeed = finite(distance(c, previous.tip) / dt);
    }
    previous = { angle, tip: c, ms };
  }
  return result;
}

export function span(row: PoseRow, width: number, height: number) {
  if (!(width > 0 && height > 0)) return null;
  const p = row.points;
  return p?.length === 3 && p.every(inFrame) ? finite(Math.hypot((p[0].x - p[2].x) * width, (p[0].y - p[2].y) * height)) : null;
}

/** The bench derives its own absolute error_deg. Use a distinct column for the signed error. */
export function metricsCsv(rows: PoseRow[], width: number, height: number, target: number | null, maxGap: number): string {
  const header = [
    'time_ms',
    'angle_deg',
    'target_deg',
    'signed_error_deg',
    'angular_speed_deg/s',
    'tip_speed [px/s]',
    'base_x',
    'base_y',
    'pivot_x',
    'pivot_y',
    'tip_x',
    'tip_y',
    'source_manual',
    'source_astra',
    'source_track',
    'width [px]',
    'height [px]',
    'span [px]',
    'source_corrected',
  ];
  if (!rows.length || rows.length > trialLimits.samples || rows.length * header.length > trialLimits.cells) {
    throw new RangeError('Invalid number of pose samples.');
  }
  const metrics = measureRows(rows, width, height, target, maxGap);
  const lines = [header.join(',')];
  let lastMs = -Infinity;
  for (const [i, { t, source, points }] of rows.entries()) {
    const ms = poseTimeMs(t);
    if (ms === null || ms <= lastMs) throw new RangeError('Pose times must increase strictly.');
    lastMs = ms;
    const { angle, speed, error, tipSpeed } = metrics[i];
    const coordinates =
      points?.length === 3 && inFrame(points[0]) && inFrame(points[1]) && inFrame(points[2])
        ? points.flatMap((p) => [p.x, p.y])
        : Array<null>(6).fill(null);
    lines.push(
      [
        ms,
        angle,
        validTarget(target),
        error,
        speed,
        tipSpeed,
        ...coordinates,
        Number(source === 'manual' || source === 'corrected'),
        Number(source === 'astra' || source === 'corrected'),
        Number(source === 'track'),
        finite(width),
        finite(height),
        span(rows[i], width, height),
        Number(source === 'corrected'),
      ].join(','),
    );
  }
  const csv = '\uFEFF' + lines.join('\r\n');
  if (new TextEncoder().encode(csv).length > trialLimits.bytes) throw new RangeError('Pose CSV exceeds the bench size limit.');
  return csv;
}

/** Perturb one landmark at a time by one image pixel along one axis. This is a
 * reproducible sensitivity check, not a confidence interval or an error bound. */
export function pixelSensitive(row: PoseRow, width: number, height: number, target: number | null, tolerance: number | null) {
  const goal = validTarget(target);
  const band = validTolerance(tolerance);
  if (goal === null || band === null || row.points?.length !== 3 || poseTimeMs(row.t) === null) return false;
  const original = measureRows([row], width, height, target, 0)[0].angle;
  if (original === null) return false;
  const within = (a: number) => inBand(a, goal, band);
  const neighbors: PoseRow[] = [];
  for (let i = 0; i < 3; i++) {
    for (const [x, y] of [
      [1 / width, 0],
      [-1 / width, 0],
      [0, 1 / height],
      [0, -1 / height],
    ]) {
      const points = row.points.slice();
      points[i] = { x: points[i].x + x, y: points[i].y + y };
      neighbors.push({ ...row, points });
    }
  }
  return measureRows(neighbors, width, height, target, 0).some((m) => m.angle !== null && within(m.angle) !== within(original));
}
