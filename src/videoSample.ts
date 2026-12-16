// Deterministic sample: a side-view worker repeating "pick part → place on
// fixture → fasten → return". The first operator moves like a veteran; the
// second hesitates, corrects reaches and stoops. The same generator renders
// public/demos/video-veteran-sample.mp4 (scripts/create-video-demo.mjs) and
// supplies its ground-truth skeleton, so the demo does not depend on a pose
// model detecting a drawn figure.
import type { PoseKeypoint, PoseTrack, VideoTimeRange } from './types';
import { BlazePose, BLAZEPOSE_KEYPOINT_COUNT } from './videoMotion';

export const sampleVideo = {
  fileName: 'video-veteran-sample.mp4',
  width: 640,
  height: 360,
  fps: 15,
} as const;

type P = { x: number; y: number };
export type SampleStep = 'Pick part' | 'Place on fixture' | 'Fasten' | 'Return';
export type SampleCycle = VideoTimeRange & { operator: 'veteran' | 'trainee'; index: number; steps: Array<VideoTimeRange & { step: SampleStep }> };

const lerp = (a: number, b: number, ratio: number) => a + (b - a) * ratio;
const lerpP = (a: P, b: P, ratio: number): P => ({ x: lerp(a.x, b.x, ratio), y: lerp(a.y, b.y, ratio) });
/** Minimum-jerk profile (Flash & Hogan 1985). */
const minJerk = (tau: number) => { const s = Math.min(1, Math.max(0, tau)); return 10 * s ** 3 - 15 * s ** 4 + 6 * s ** 5; };

function seeded(seed: number) {
  let state = seed >>> 0;
  return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
}

type Pose = { wrist: P; trunk: number; squat: number; twist: number };
type Phase = { duration: number; to: Pose; step: SampleStep; via?: Pose; hold?: boolean };

const W = sampleVideo.width; const H = sampleVideo.height;
const floorY = H * 0.93;
const rest: Pose = { wrist: { x: W * 0.47, y: H * 0.56 }, trunk: 4, squat: 0, twist: 0 };
const bin: P = { x: W * 0.56, y: H * 0.63 };
const fixture: P = { x: W * 0.55, y: H * 0.43 };

function cyclePhases(operator: 'veteran' | 'trainee', random: () => number): Phase[] {
  if (operator === 'veteran') {
    const jitter = () => 1 + (random() - 0.5) * 0.04;
    return [
      { step: 'Pick part', duration: 0.9 * jitter(), to: { wrist: bin, trunk: 22, squat: 0.16, twist: 0 } },
      { step: 'Pick part', duration: 0.25, to: { wrist: bin, trunk: 22, squat: 0.16, twist: 0 }, hold: true },
      { step: 'Place on fixture', duration: 0.8 * jitter(), to: { wrist: fixture, trunk: 8, squat: 0, twist: 0 } },
      { step: 'Fasten', duration: 1.2 * jitter(), to: { wrist: fixture, trunk: 8, squat: 0, twist: 1 } },
      { step: 'Return', duration: 0.75 * jitter(), to: rest },
    ];
  }
  const jitter = () => 1 + (random() - 0.5) * 0.6;
  const hesitation = 0.3 + random() * 1.8;
  const overshoot: P = { x: bin.x + W * (0.02 + random() * 0.04), y: bin.y + H * (0.03 + random() * 0.04) };
  const phases: Phase[] = [
    { step: 'Pick part', duration: hesitation, to: rest, hold: true },
    { step: 'Pick part', duration: 0.8 * jitter(), to: { wrist: overshoot, trunk: 58, squat: 0, twist: 0 } },
  ];
  // Some reaches need a second correction before the grasp.
  if (random() < 0.5) phases.push({ step: 'Pick part', duration: 0.4 * jitter(), to: { wrist: { x: bin.x - W * 0.025, y: bin.y + H * 0.02 }, trunk: 56, squat: 0, twist: 0 } });
  phases.push(
    { step: 'Pick part', duration: 0.45 * jitter(), to: { wrist: bin, trunk: 55, squat: 0, twist: 0 } },
    { step: 'Pick part', duration: 0.5 * jitter(), to: { wrist: bin, trunk: 55, squat: 0, twist: 0 }, hold: true },
    { step: 'Place on fixture', duration: 0.6 * jitter(), to: { wrist: { x: fixture.x + W * 0.03, y: fixture.y - H * 0.05 }, trunk: 18, squat: 0, twist: 0 } },
    { step: 'Place on fixture', duration: 0.5 * jitter(), to: { wrist: fixture, trunk: 14, squat: 0, twist: 0 } },
    { step: 'Fasten', duration: 1.2 + random() * 1.4, to: { wrist: fixture, trunk: 14, squat: 0, twist: 1 } },
    { step: 'Return', duration: 0.6 * jitter(), to: { wrist: { x: W * 0.55, y: H * 0.5 }, trunk: 8, squat: 0, twist: 0 } },
    { step: 'Return', duration: 0.5 * jitter(), to: rest },
  );
  return phases;
}

function solveTwoLink(origin: P, target: P, upper: number, lower: number, bendSign: number): P {
  const dx = target.x - origin.x; const dy = target.y - origin.y;
  const distance = Math.min(upper + lower - 1e-6, Math.max(Math.abs(upper - lower) + 1e-6, Math.hypot(dx, dy)));
  const along = (upper ** 2 - lower ** 2 + distance ** 2) / (2 * distance);
  const height = Math.sqrt(Math.max(0, upper ** 2 - along ** 2));
  const ux = dx / Math.hypot(dx, dy || 1e-9); const uy = dy / Math.hypot(dx, dy || 1e-9);
  return { x: origin.x + ux * along - uy * height * bendSign, y: origin.y + uy * along + ux * height * bendSign };
}

/** Full-body keypoints (pixels) for one body pose. */
export function bodyKeypoints(pose: Pose, time: number): P[] {
  const torso = H * 0.23; const upperArm = H * 0.17; const forearm = H * 0.16; const thigh = H * 0.19; const shin = H * 0.19;
  const ankle: P = { x: W * 0.4, y: floorY };
  const hip: P = { x: W * 0.4 - pose.squat * H * 0.06, y: floorY - (thigh + shin) * (1 - pose.squat * 0.35) + 2 };
  const radians = (pose.trunk * Math.PI) / 180;
  const shoulder: P = { x: hip.x + Math.sin(radians) * torso, y: hip.y - Math.cos(radians) * torso };
  const head: P = { x: shoulder.x + Math.sin(radians) * H * 0.09, y: shoulder.y - Math.cos(radians) * H * 0.09 };
  // Fastening is a ratcheting back-and-forth arc around the fixture.
  const wrist: P = pose.twist > 0 ? { x: pose.wrist.x + Math.sin(time * 6) * H * 0.035 * pose.twist, y: pose.wrist.y + Math.cos(time * 12) * H * 0.01 * pose.twist } : pose.wrist;
  const elbow = solveTwoLink(shoulder, wrist, upperArm, forearm, 1);
  const knee = solveTwoLink(hip, ankle, thigh, shin, -1);
  // The far (left) arm hangs near the body; the near (right) arm works.
  const leftShoulder = { x: shoulder.x - 6, y: shoulder.y + 2 };
  const leftWrist = { x: hip.x + 10 + Math.sin(radians) * torso * 0.2, y: hip.y - 4 };
  const leftElbow = solveTwoLink(leftShoulder, leftWrist, upperArm, forearm, 1);
  const points: P[] = Array.from({ length: BLAZEPOSE_KEYPOINT_COUNT }, () => ({ ...head }));
  for (let index = 1; index <= 10; index++) points[index] = { x: head.x + 6 + (index % 3), y: head.y - 4 + (index > 8 ? 12 : index % 4) };
  points[BlazePose.nose] = { x: head.x + 10, y: head.y };
  points[BlazePose.leftShoulder] = leftShoulder; points[BlazePose.rightShoulder] = shoulder;
  points[BlazePose.leftElbow] = leftElbow; points[BlazePose.rightElbow] = elbow;
  points[BlazePose.leftWrist] = leftWrist; points[BlazePose.rightWrist] = wrist;
  for (const [index, base] of [[17, leftWrist], [19, leftWrist], [21, leftWrist], [18, wrist], [20, wrist], [22, wrist]] as const) points[index] = { x: base.x + 6, y: base.y + 3 };
  points[BlazePose.leftHip] = { x: hip.x - 5, y: hip.y }; points[BlazePose.rightHip] = hip;
  points[BlazePose.leftKnee] = { x: knee.x - 5, y: knee.y }; points[BlazePose.rightKnee] = knee;
  points[BlazePose.leftAnkle] = { x: ankle.x - 5, y: ankle.y }; points[BlazePose.rightAnkle] = ankle;
  points[29] = { x: ankle.x - 12, y: floorY + 3 }; points[30] = { x: ankle.x - 7, y: floorY + 3 };
  points[31] = { x: ankle.x + 14, y: floorY + 4 }; points[32] = { x: ankle.x + 19, y: floorY + 4 };
  return points;
}

export interface SampleClip {
  track: PoseTrack;
  cycles: SampleCycle[];
  durationS: number;
  /** Pixel keypoints per frame, for rendering. */
  pixelFrames: P[][];
}

/** Builds the sample deterministically. `operators` selects the cycle sequence. */
export function createSampleClip(options: { operators?: Array<'veteran' | 'trainee'>; seed?: number; fps?: number; noise?: number } = {}): SampleClip {
  const operators = options.operators ?? ['veteran', 'veteran', 'veteran', 'trainee', 'trainee', 'trainee'];
  const fps = options.fps ?? sampleVideo.fps;
  const random = seeded(options.seed ?? 7);
  const noise = options.noise ?? 0.6;
  const timeline: Array<{ start: number; end: number; from: Pose; to: Pose; step: SampleStep; hold: boolean; cycle: number }> = [];
  const cycles: SampleCycle[] = [];
  let cursor = 0.6; let current = rest;
  operators.forEach((operator, index) => {
    const start = cursor; const steps: SampleCycle['steps'] = [];
    for (const phase of cyclePhases(operator, random)) {
      timeline.push({ start: cursor, end: cursor + phase.duration, from: current, to: phase.to, step: phase.step, hold: Boolean(phase.hold), cycle: index });
      const previous = steps.at(-1);
      if (previous?.step === phase.step) previous.end = cursor + phase.duration; else steps.push({ start: cursor, end: cursor + phase.duration, step: phase.step });
      cursor += phase.duration; current = phase.to;
    }
    cycles.push({ start, end: cursor, operator, index: index + 1, steps });
  });
  const durationS = cursor + 0.6;
  const frames: PoseTrack['frames'] = []; const pixelFrames: P[][] = [];
  const count = Math.round(durationS * fps);
  for (let frame = 0; frame < count; frame++) {
    const time = frame / fps;
    const segment = timeline.find((item) => time >= item.start && time < item.end);
    let pose: Pose = rest;
    if (segment) {
      const ratio = segment.hold ? 0 : minJerk((time - segment.start) / (segment.end - segment.start));
      const from = segment.hold ? segment.to : segment.from;
      pose = { wrist: lerpP(from.wrist, segment.to.wrist, ratio), trunk: lerp(from.trunk, segment.to.trunk, ratio), squat: lerp(from.squat, segment.to.squat, ratio), twist: segment.to.twist };
    } else if (time >= cursor) pose = rest;
    const pixels = bodyKeypoints(pose, time).map((point) => ({ x: point.x + (random() - 0.5) * noise, y: point.y + (random() - 0.5) * noise }));
    pixelFrames.push(pixels);
    const keypoints: PoseKeypoint[] = pixels.map((point) => ({ x: Number((point.x / W).toFixed(5)), y: Number((point.y / H).toFixed(5)), visibility: 0.98 }));
    frames.push({ t: Number(time.toFixed(4)), keypoints });
  }
  return {
    track: { keypointFormat: 'blazepose-33', source: 'synthetic', model: 'sample-ground-truth', sampleFps: fps, frameWidth: W, frameHeight: H, frames },
    cycles, durationS: Number(durationS.toFixed(3)), pixelFrames,
  };
}

/** SVG for one frame of the sample, used by the MP4 renderer. */
export function sampleFrameSvg(clip: SampleClip, frame: number): string {
  const points = clip.pixelFrames[frame];
  const time = frame / sampleVideo.fps;
  const cycle = clip.cycles.find((item) => time >= item.start && time < item.end);
  const operator = cycle?.operator === 'trainee' ? 'Operator B' : 'Operator A';
  const limb = (a: number, b: number, width: number) => `<line x1="${points[a].x.toFixed(1)}" y1="${points[a].y.toFixed(1)}" x2="${points[b].x.toFixed(1)}" y2="${points[b].y.toFixed(1)}" stroke-width="${width}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<rect width="${W}" height="${H}" fill="#eef1ee"/>
<rect y="${floorY + 4}" width="${W}" height="${H - floorY}" fill="#d5dbd6"/>
<rect x="${W * 0.52}" y="${fixture.y + 14}" width="${W * 0.28}" height="10" fill="#8a948c"/>
<rect x="${W * 0.78}" y="${fixture.y + 22}" width="8" height="${floorY - fixture.y - 18}" fill="#8a948c"/>
<rect x="${W * 0.5}" y="${bin.y + 12}" width="${W * 0.11}" height="${floorY - bin.y - 8}" fill="#b7a27a"/>
<rect x="${W * 0.5 - 4}" y="${bin.y + 6}" width="${W * 0.11 + 8}" height="8" fill="#9c875f"/>
<rect x="${fixture.x - 6}" y="${fixture.y}" width="26" height="14" fill="#4f6b8a"/>
<g stroke="#9aa69d" stroke-linecap="round">${limb(11, 13, 9)}${limb(13, 15, 8)}${limb(23, 25, 11)}${limb(25, 27, 10)}</g>
<g stroke="#2f3a33" stroke-linecap="round">${limb(24, 12, 16)}${limb(24, 26, 12)}${limb(26, 28, 11)}${limb(28, 32, 7)}${limb(12, 14, 10)}${limb(14, 16, 9)}</g>
<circle cx="${points[0].x - 10}" cy="${points[0].y}" r="15" fill="#2f3a33"/>
<text x="16" y="28" font-family="Helvetica, Arial, sans-serif" font-size="16" fill="#2f3a33">${operator} · Station 3</text>
<text x="${W - 16}" y="28" font-family="Helvetica, Arial, sans-serif" font-size="14" fill="#5b665e" text-anchor="end">${time.toFixed(1)} s</text>
</svg>`;
}
