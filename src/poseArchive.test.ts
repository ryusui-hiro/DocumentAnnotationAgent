import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { parseTrial } from './bench/measurements';
import { readBook, snapshot } from './bench/notebook';
import { archivePose, checkPose, poseSchema, restorePose, videoBlockSize, videoDigest } from './bench/poseArchive';
import { studyCsv, studyFile } from './bench/poseNotebook';
import type { PoseRow } from './bench/poseMeasurements';

const file = new Blob(['original video']);
const video = { width: 1280, height: 720, duration: 4 };
const corner = [
  { x: 0, y: 0 },
  { x: 0.5, y: 0 },
  { x: 0.5, y: 0.5 },
];
const proposed = [
  { x: 0.1, y: 0 },
  { x: 0.5, y: 0 },
  { x: 0.5, y: 0.5 },
];

async function fixture() {
  const rows: PoseRow[] = [
    { t: 0.1 + 0.2, points: corner, source: 'corrected' },
    { t: 0.6, points: corner.slice(0, 2), source: 'manual' },
    { t: 0.9, points: proposed, source: 'astra' },
  ];
  const study = {
    ...video,
    fileName: 'arm.mp4',
    joint: 'robot' as const,
    target: 90,
    tolerance: 5,
    origin: 'test',
    rows,
  };
  const review = {
    provider: 'codex-app-server' as const,
    model: 'test-model',
    observations: 'Arm visible',
    uncertainty: 'Middle frame occluded',
    proposals: [{ points: proposed }, { points: null }, { points: proposed }],
  };
  const pose = await archivePose(file, { ...study, review });
  return { study, pose, trial: parseTrial(studyCsv(study), 'pose') };
}

test('notebook keeps partial edits, exact times and original proposals', async () => {
  const { study, pose } = await fixture();
  const book = await readBook(await (await studyFile({ ...study, pose })).text());
  assert.deepEqual(book.runs[0].pose, pose);
  assert.equal(book.runs[0].pose?.rows[0].t, 0.1 + 0.2);
  assert.equal(book.runs[0].pose?.rows[1].points?.length, 2);
  assert.equal(book.runs[0].trial.samples[1].values.angle_deg, null);

  const changed = JSON.parse(snapshot(book));
  changed.runs[0].pose.rows[0].points[0].x = 0.01;
  await assert.rejects(readBook(JSON.stringify(changed)), /does not match CSV/);
  delete changed.runs[0].pose;
  assert.equal((await readBook(JSON.stringify(changed))).runs[0].pose, undefined);
});

test('an edit with only one point can be saved', async () => {
  const { study } = await fixture();
  const rows: PoseRow[] = [{ t: 0.2, points: corner.slice(0, 1), source: 'manual' }];
  const partial = { ...study, rows };
  const pose = await archivePose(file, { ...partial, review: null });
  const book = await readBook(await (await studyFile({ ...partial, pose })).text());
  assert.deepEqual(book.runs[0].pose?.rows, rows);
});

test('digest covers every block, including a short final block', async () => {
  const bytes = new Uint8Array(videoBlockSize + 3).fill(7);
  const sha = (data: Uint8Array) => createHash('sha256').update(data).digest();
  const expected = sha(Buffer.concat([sha(bytes.subarray(0, videoBlockSize)), sha(bytes.subarray(videoBlockSize))]));
  assert.equal(await videoDigest(new Blob([bytes])), expected.toString('hex'));
  bytes[bytes.length - 1] = 8;
  assert.notEqual(await videoDigest(new Blob([bytes])), expected.toString('hex'));
  await assert.rejects(videoDigest(file, AbortSignal.abort()), { name: 'AbortError' });
});

test('restore requires the original bytes, dimensions and available times', async () => {
  const { pose, trial } = await fixture();
  assert.deepEqual(await restorePose(pose, trial, file, { ...video, duration: 3.999 }), pose);
  // Same size, different bytes.
  await assert.rejects(restorePose(pose, trial, new Blob(['Original video']), video), /video does not match/);
  await assert.rejects(restorePose(pose, trial, file, { ...video, width: 720 }), /video does not match/);
  await assert.rejects(restorePose(pose, trial, file, { ...video, duration: 0.9 }), /video does not match/);
});

test('CSV check permits rounding but rejects changed inputs, times and results', async () => {
  const { pose, trial } = await fixture();
  const rounded = structuredClone(trial);
  rounded.samples[0].values.angle_deg! += 1e-10;
  assert.doesNotThrow(() => checkPose(pose, rounded));

  for (const [key, delta] of [
    ['angle_deg', 0.01],
    ['pivot_x', 1e-10],
    ['target_deg', 1e-10],
  ] as const) {
    const changed = structuredClone(trial);
    changed.samples[0].values[key]! += delta;
    assert.throws(() => checkPose(pose, changed), /does not match CSV/, key);
  }
  const shifted = structuredClone(trial);
  shifted.samples[0].timeMs += 0.001;
  assert.throws(() => checkPose(pose, shifted), /does not match CSV/);
});

test('schema rejects embedded media, extra stills and false attribution', async () => {
  const { pose } = await fixture();
  const [first, second, third] = pose.rows;
  const invalid = [
    { ...pose, imageDataUrl: 'data:image/png;base64,AA' },
    { ...pose, rows: [...pose.rows, { t: 1.2, points: null, source: 'manual' }] },
    { ...pose, rows: [{ ...first, source: 'astra' }, second, third] },
    { ...pose, rows: [{ ...first, source: 'manual' }, second, third] },
    { ...pose, rows: [first, { ...second, t: first.t }, third] },
    { ...pose, rows: [first, { ...second, points: [] }, third] },
    { ...pose, review: null },
    { ...pose, target: null },
  ];
  for (const value of invalid) assert.equal(poseSchema.safeParse(value).success, false);
});
