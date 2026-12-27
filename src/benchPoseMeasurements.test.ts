import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTrial } from './bench/measurements';
import { measureRows, metricsCsv, trackRows, type Point, type PoseRow } from './bench/poseMeasurements';
import type { PoseKeypoint, PoseTrack } from './types';

const base = { x: 0.75, y: 0.5 };
const pivot = { x: 0.5, y: 0.5 };
const vertical = { x: 0.5, y: 0.25 };
const straight = { x: 0.25, y: 0.5 };
const sample = (t: number, tip: Point = vertical): PoseRow => ({ t, points: [base, pivot, tip], source: 'manual' });
const close = (value: number | null, expected: number) => {
  assert.ok(value !== null && Math.abs(value - expected) < 1e-7, `${value} != ${expected}`);
};

test('projects coordinates into a 16:9 frame before computing the inner angle and signed target error', () => {
  const tip = { x: 0.625, y: 0.5 + 2 / 9 };
  const [a, b, c] = measureRows([sample(0, tip), sample(1, base), sample(2, straight)], 1600, 900, 50, 1);
  close(a.angle, 45);
  close(a.error, -5);
  close(b.angle, 0);
  close(c.angle, 180);
  close(c.error, 130);
  assert.equal(a.speed, null);
  assert.equal(a.tipSpeed, null);
});

test('rates are signed degrees per second and image pixels per second at adjacent timestamps', () => {
  const rows = [sample(1, straight), sample(1.1), sample(1.2, straight)];
  const result = measureRows(rows, 1600, 900, null, 0.1);
  close(result[1].speed, -900);
  close(result[2].speed, 900);
  close(result[1].tipSpeed, Math.hypot(400, 225) / 0.1);
  assert.equal(result[1].error, null);
  assert.equal(measureRows(rows, 1600, 900, 0, 0)[1].speed, null);
});

test('does not differentiate across missing, repeated, reversed or widely separated samples', () => {
  const rows = [sample(0), { ...sample(0.1), points: null }, sample(0.2), sample(0.2), sample(0.1), sample(1), sample(1.1)];
  const result = measureRows(rows, 200, 100, 90, 0.2);
  assert.equal(result.length, rows.length);
  assert.deepEqual(result[1], { angle: null, speed: null, error: null, tipSpeed: null });
  assert.deepEqual(
    result.map((r) => r.speed),
    [null, null, null, null, null, null, 0],
  );
  assert.deepEqual(
    result.map((r) => r.tipSpeed),
    [null, null, null, null, null, null, 0],
  );
  assert.equal(result[3].angle, 90);
});

test('both limbs must span at least two pixels and all points must lie in the frame', () => {
  const rows = [
    sample(0),
    sample(0.1, { x: 0.5, y: 0.49 }),
    sample(0.2, { x: 0.5, y: 0.48 }),
    sample(0.3, { x: Number.NaN, y: 0.5 }),
    sample(0.4, { x: 1.01, y: 0.25 }),
    { ...sample(0.5), points: [pivot, pivot, vertical] },
    { ...sample(0.6), points: [base, pivot] },
  ];
  const result = measureRows(rows, 160, 100, 90, 1);
  assert.deepEqual(
    result.map((r) => r.angle),
    [90, null, 90, null, null, null, null],
  );
  assert.ok(result.every((r) => r.speed === null && r.tipSpeed === null));
  assert.equal(measureRows(rows, 160, 0, 90, 1)[0].angle, null);
});

test('BlazePose uses the selected limb and never substitutes a robot or low-confidence points', () => {
  const points: PoseKeypoint[] = Array.from({ length: 33 }, (_, i) => ({ x: i / 40, y: 0.1, visibility: 0.6 }));
  const track: PoseTrack = {
    keypointFormat: 'blazepose-33',
    source: 'imported',
    model: 'fixture',
    frameWidth: 1280,
    frameHeight: 720,
    sampleFps: 10,
    frames: [
      { t: 0, keypoints: points },
      { t: 0.1, keypoints: points.map((p, i) => (i === 13 ? { ...p, visibility: 0.599 } : p)) },
      { t: 0.2, keypoints: points.map((p, i) => (i === 15 ? { ...p, x: -0.01 } : p)) },
      { t: 0.3, keypoints: null },
    ],
  };
  for (const [joint, ids] of [
    ['leftElbow', [11, 13, 15]],
    ['rightElbow', [12, 14, 16]],
    ['leftKnee', [23, 25, 27]],
    ['rightKnee', [24, 26, 28]],
  ] as const) {
    const rows = trackRows(track, joint);
    assert.deepEqual(rows[0], { t: 0, points: ids.map((i) => ({ x: i / 40, y: 0.1 })), source: 'track' });
    assert.equal(rows[1].points === null, joint === 'leftElbow');
    assert.equal(rows[2].points === null, joint === 'leftElbow');
    assert.deepEqual(rows[3], { t: 0.3, points: null, source: 'track' });
  }
  assert.ok(trackRows(track, 'robot').every((row) => row.points === null));
});

test('CSV round-trips through the bench with missing values, signs, units and source indicators intact', () => {
  const rows: PoseRow[] = [sample(1, straight), { ...sample(1.001), source: 'astra' }, { t: 1.2, points: null, source: 'track' }];
  const csv = metricsCsv(rows, 1600, 900, 100, 0.1);
  const trial = parseTrial(csv, 'pose.csv');
  assert.deepEqual(
    trial.samples.map((row) => row.timeMs),
    [1000, 1001, 1200],
  );
  assert.deepEqual(
    trial.samples.map((row) => row.values.angle_deg),
    [180, 90, null],
  );
  assert.deepEqual(
    trial.samples.map((row) => row.values.signed_error_deg),
    [80, -10, null],
  );
  assert.deepEqual(
    trial.samples.map((row) => row.values.error_deg),
    [80, 10, null],
  );
  assert.deepEqual(
    trial.samples.map(({ values }) => [values.source_manual, values.source_astra, values.source_track]),
    [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
  );
  assert.equal(trial.samples[0].values.tip_x, straight.x);
  assert.equal(trial.samples[2].values.tip_x, null);
  assert.equal(trial.samples[2].values['tip_speed [px/s]'], null);
  assert.equal(trial.metrics.find((m) => m.key === 'tip_speed [px/s]')?.unit, 'px/s');
  close(trial.samples[1].values['angular_speed_deg/s'], -90_000);
  assert.equal(parseTrial(metricsCsv([sample(0)], 1600, 900, null, 1), 'empty-target.csv').samples[0].values.target_deg, null);
  assert.throws(() => metricsCsv([sample(0), sample(0)], 1600, 900, 100, 1), /increase strictly/);
});

test('gripper distance is a pixel distance and corrected proposals keep both sources', () => {
  const trial = parseTrial(
    metricsCsv(
      [
        {
          t: 4.5,
          points: [
            { x: 0.2, y: 0.3 },
            { x: 0.4, y: 0.2 },
            { x: 0.5, y: 0.7 },
          ],
          source: 'corrected',
        },
      ],
      100,
      100,
      null,
      0.5,
    ),
    'gripper.csv',
  );
  const values = trial.samples[0].values;
  close(values['span [px]'], 50);
  assert.equal(values.source_astra, 1);
  assert.equal(values.source_manual, 1);
  assert.equal(values.source_corrected, 1);
});

test('one pixel sensitivity flags a boundary decision, not a confidence estimate', async () => {
  const { pixelSensitive } = await import('./bench/poseMeasurements');
  const r = sample(0);
  assert.equal(pixelSensitive(r, 200, 100, 90, 5), false);
  assert.equal(pixelSensitive(r, 200, 100, 95, 5), true);
  assert.equal(pixelSensitive({ ...r, points: null }, 200, 100, 90, 0), false);
  assert.equal(pixelSensitive(r, 200, 100, null, 5), false);
});
