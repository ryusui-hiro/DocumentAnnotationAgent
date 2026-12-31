import { z } from 'zod';
import { parseTrial, type Trial } from './measurements';
import { metricsCsv, type Joint, type PoseRow } from './poseMeasurements';

export const poseGap = 0.5;
export const videoBlockSize = 4 * 1024 * 1024;
const jointNames = ['robot', 'gripper', 'leftElbow', 'rightElbow', 'leftKnee', 'rightKnee'] as const satisfies readonly Joint[];

const coordinate = z.number().min(0).max(1);
const point = z.strictObject({ x: coordinate, y: coordinate });
const degrees = z.number().min(0).max(180).nullable();
const row = z.strictObject({
  t: z.number().min(0),
  // One or two points are an unfinished edit, not a measurement.
  points: z.array(point).min(1).max(3).nullable(),
  source: z.enum(['manual', 'astra', 'corrected']),
});
export const reviewSchema = z.strictObject({
  provider: z.literal('codex-app-server'),
  model: z.string().min(1).max(180),
  observations: z.string().min(1).max(1600),
  uncertainty: z.string().min(1).max(800),
  proposals: z
    .array(z.strictObject({ points: z.array(point).length(3).nullable() }))
    .min(1)
    .max(3),
});
export type PoseReview = z.infer<typeof reviewSchema>;

export function samePoints(a: PoseRow['points'], b: PoseRow['points']) {
  if (!a || !b) return a === b;
  return a.length === b.length && a.every((p, i) => p.x === b[i].x && p.y === b[i].y);
}

/** Mirrors the source labels assigned by PoseStudio. */
function attributed({ points, source }: z.infer<typeof row>, saved: PoseReview | null, i: number) {
  const original = saved?.proposals[i]?.points ?? null;
  if (source === 'astra') return !!saved && samePoints(points, original);
  if (source === 'corrected') return !!original && !!points && !samePoints(points, original);
  return !original || !points;
}

export const poseSchema = z
  .strictObject({
    version: z.literal(1),
    video: z.strictObject({
      fileName: z.string().min(1).max(512),
      size: z.number().int().positive(),
      algorithm: z.literal('sha256-blocks-4MiB'),
      hash: z.string().regex(/^[a-f0-9]{64}$/),
    }),
    width: z.number().int().positive().max(65536),
    height: z.number().int().positive().max(65536),
    duration: z.number().positive().max(86400),
    joint: z.enum(jointNames),
    target: degrees,
    tolerance: degrees,
    rows: z.array(row).min(1).max(3),
    review: reviewSchema.nullable(),
  })
  .refine((p) => p.rows.every((r, i) => r.t < p.duration && (!i || r.t > p.rows[i - 1].t)), 'Invalid pose times.')
  .refine((p) => p.tolerance === null || p.target !== null, 'Tolerance needs a target.')
  .refine((p) => !p.review || p.review.proposals.length === p.rows.length, 'Proposal count differs.')
  .refine((p) => p.rows.every((r, i) => attributed(r, p.review, i)), 'Invalid pose attribution.');
export type PoseArchive = z.infer<typeof poseSchema>;

const digests = new WeakMap<Blob, string>();

/** SHA-256 of the concatenated SHA-256 digests of 4 MiB blocks. This is not
 * the file's ordinary SHA-256. Only one block is requested at a time. */
export async function videoDigest(file: Blob, signal?: AbortSignal): Promise<string> {
  const cached = digests.get(file);
  signal?.throwIfAborted();
  if (cached) return cached;
  const hashes = new Uint8Array(Math.ceil(file.size / videoBlockSize) * 32);
  for (let i = 0; i * 32 < hashes.length; i++) {
    signal?.throwIfAborted();
    const block = await file.slice(i * videoBlockSize, (i + 1) * videoBlockSize).arrayBuffer();
    hashes.set(new Uint8Array(await crypto.subtle.digest('SHA-256', block)), i * 32);
  }
  signal?.throwIfAborted();
  const root = new Uint8Array(await crypto.subtle.digest('SHA-256', hashes));
  const fingerprint = Array.from(root, (b) => b.toString(16).padStart(2, '0')).join('');
  signal?.throwIfAborted();
  digests.set(file, fingerprint);
  return fingerprint;
}

type PoseInput = Pick<PoseArchive, 'width' | 'height' | 'duration' | 'joint' | 'target' | 'tolerance' | 'review'> & {
  fileName: string;
  rows: PoseRow[];
};

/** Parsing copies the edits and rejects full-track rows. */
export async function archivePose(file: Blob, input: PoseInput, signal?: AbortSignal): Promise<PoseArchive> {
  const { fileName, width, height, duration, joint, target, tolerance, rows, review } = structuredClone(input);
  const hash = await videoDigest(file, signal);
  return poseSchema.parse({
    version: 1,
    video: { fileName, size: file.size, algorithm: 'sha256-blocks-4MiB', hash },
    width,
    height,
    duration,
    joint,
    target,
    tolerance,
    rows,
    review,
  });
}

function allowedDrift(key: string, value: number, seconds: number) {
  switch (key) {
    case 'angle_deg':
    case 'signed_error_deg':
    case 'error_deg':
      return 1e-5; // Inverse trig can amplify rounding near 0 and 180 degrees.
    case 'angular_speed_deg/s':
      return 2e-5 / seconds;
    case 'tip_speed [px/s]':
    case 'span [px]':
      return 1e-9 * Math.max(1, Math.abs(value));
    default:
      return 0; // Coordinates, target, dimensions and source flags are inputs.
  }
}

/** Recompute every column. Time and inputs match exactly; derived values allow rounding. */
export function checkPose(pose: PoseArchive, saved: Trial): void {
  const expected = parseTrial(metricsCsv(pose.rows, pose.width, pose.height, pose.target, poseGap), 'pose');
  const same =
    saved.axis === expected.axis &&
    JSON.stringify(saved.metrics) === JSON.stringify(expected.metrics) &&
    saved.samples.length === expected.samples.length &&
    expected.samples.every((sample, i) => {
      const other = saved.samples[i];
      const seconds = i ? (sample.timeMs - expected.samples[i - 1].timeMs) / 1000 : 1;
      return (
        sample.timeMs === other.timeMs &&
        expected.metrics.every(({ key }) => {
          const a = sample.values[key];
          const b = other.values[key];
          return a === b || (a !== null && b !== null && Math.abs(a - b) <= allowedDrift(key, a, seconds));
        })
      );
    });
  if (!same) throw new Error('Pose data does not match CSV.');
}

/** Use the returned copy only after this resolves. */
export async function restorePose(
  raw: unknown,
  trial: Trial,
  file: Blob,
  video: { width: number; height: number; duration: number },
  signal?: AbortSignal,
): Promise<PoseArchive> {
  const pose = poseSchema.parse(raw);
  checkPose(pose, trial);
  // Decoders can report slightly different durations for identical bytes.
  if (
    file.size !== pose.video.size ||
    video.width !== pose.width ||
    video.height !== pose.height ||
    !Number.isFinite(video.duration) ||
    pose.rows.some((r) => r.t >= video.duration) ||
    (await videoDigest(file, signal)) !== pose.video.hash
  ) {
    throw new Error('Pose video does not match.');
  }
  return pose;
}
