import assert from 'node:assert/strict';
import { test } from 'node:test';
import { postureStats } from './bench/postureStats';

const at = (...times: number[]) => times.map((t) => ({ t }));
const angles = (...values: (number | null)[]) => values.map((angle) => ({ angle, speed: null }));

test('computes all statistics; the first worst sample wins ties', () => {
  const metrics = [
    { angle: 90, speed: 0 },
    { angle: 95, speed: 5 },
    { angle: 100, speed: -20 },
    { angle: 80, speed: null },
  ];
  assert.deepEqual(postureStats(at(0, 1, 2, 3), metrics, 90, 5, 1), {
    count: 4,
    min: 80,
    max: 100,
    peakSpeed: 20,
    mae: 6.25,
    rmse: 7.5,
    within: 2,
    longest: 1,
    worstIndex: 2,
  });
});

test('handles empty input', () => {
  assert.deepEqual(postureStats([], [], 90, 5, 1), {
    count: 0,
    min: null,
    max: null,
    peakSpeed: null,
    mae: null,
    rmse: null,
    within: 0,
    longest: 0,
    worstIndex: null,
  });
});

test('treats zero angle, speed, target, tolerance and time as real values', () => {
  const metrics = [
    { angle: 0, speed: 0 },
    { angle: 0, speed: 0 },
  ];
  assert.deepEqual(postureStats(at(0, 1), metrics, 0, 0, 1), {
    count: 2,
    min: 0,
    max: 0,
    peakSpeed: 0,
    mae: 0,
    rmse: 0,
    within: 2,
    longest: 1,
    worstIndex: 0,
  });
});

test('null target disables every target-based statistic', () => {
  const s = postureStats(at(0, 1), angles(10, 20), null, 5, 1);
  assert.equal(s.count, 2);
  assert.equal(s.min, 10);
  assert.equal(s.max, 20);
  for (const key of ['mae', 'rmse', 'within', 'longest', 'worstIndex'] as const) {
    assert.equal(s[key], null, key);
  }
});

test('null tolerance disables only within and longest', () => {
  const s = postureStats(at(0, 1), angles(10, 20), 10, null, 1);
  assert.equal(s.mae, 5);
  assert.equal(s.worstIndex, 1);
  assert.equal(s.within, null);
  assert.equal(s.longest, null);
});

test('invalid target or tolerance behaves as null', () => {
  for (const target of [NaN, Infinity, -1, 181]) {
    assert.equal(postureStats(at(0), angles(90), target, 5, 1).mae, null);
  }
  for (const tolerance of [NaN, Infinity, -1]) {
    const s = postureStats(at(0), angles(90), 90, tolerance, 1);
    assert.equal(s.mae, 0);
    assert.equal(s.within, null);
    assert.equal(s.longest, null);
  }
});

test('gaps over maxGap split runs; equal gaps do not', () => {
  const s = postureStats(at(0, 1, 2, 5, 6), angles(90, 90, 90, 90, 90), 90, 0, 1);
  assert.equal(s.within, 5);
  assert.equal(s.longest, 2);
});

test('unknown and invalid angles break runs and are excluded', () => {
  for (const bad of [null, NaN, Infinity, -1, 181]) {
    const s = postureStats(at(0, 1, 2, 3), angles(90, bad, 90, 90), 90, 1, 10);
    assert.equal(s.count, 3);
    assert.equal(s.min, 90);
    assert.equal(s.max, 90);
    assert.equal(s.within, 3);
    assert.equal(s.longest, 1);
  }
});

test('out-of-tolerance samples break runs', () => {
  const s = postureStats(at(0, 1, 2, 3, 4), angles(90, 90, 120, 90, 90), 90, 1, 10);
  assert.equal(s.within, 4);
  assert.equal(s.longest, 1);
  assert.equal(s.worstIndex, 2);
});

test('nonfinite, repeated and backward times break runs', () => {
  const nonfinite = postureStats(at(0, NaN, 2, 3), angles(90, 90, 90, 90), 90, 1, 10);
  assert.equal(nonfinite.count, 3);
  assert.equal(nonfinite.longest, 1);

  const repeated = postureStats(at(0, 1, 1, 2), angles(90, 90, 90, 90), 90, 1, 10);
  assert.equal(repeated.longest, 1);

  const backward = postureStats(at(5, 6, 0, 1), angles(90, 90, 90, 90), 90, 1, 10);
  assert.equal(backward.longest, 1);
});

test('isolated or absent in-tolerance samples have zero duration', () => {
  const isolated = postureStats(at(0, 1, 2), angles(0, 90, 0), 90, 1, 1);
  assert.equal(isolated.within, 1);
  assert.equal(isolated.longest, 0);

  const absent = postureStats(at(0, 1), angles(0, 0), 90, 1, 1);
  assert.equal(absent.within, 0);
  assert.equal(absent.longest, 0);
});

test('absorbs floating-point rounding at both limits', () => {
  // 0.1 + 0.2 slightly exceeds 0.3 in binary floating point.
  const value = 0.1 + 0.2;
  const s = postureStats(at(0, value), angles(value, value), 0, 0.3, 0.3);
  assert.equal(s.within, 2);
  assert.equal(s.longest, value);
});

test('does not accept values clearly beyond the limits', () => {
  const s = postureStats(at(0, 1.001), angles(95, 95.001), 90, 5, 1);
  assert.equal(s.within, 1);
  assert.equal(postureStats(at(0, 1.001), angles(90, 90), 90, 5, 1).longest, 0);
});

test('ignores nonfinite speeds and speeds on unusable samples', () => {
  const metrics = [
    { angle: 90, speed: NaN },
    { angle: 90, speed: -3 },
    { angle: null, speed: 500 },
    { angle: 90, speed: Infinity },
  ];
  assert.equal(postureStats(at(0, 1, 2, 3), metrics, null, null, 1).peakSpeed, 3);
});

test('ignores unpaired entries and keeps original indices', () => {
  assert.equal(postureStats(at(0, 1, 2), angles(90), 90, 1, 1).count, 1);
  assert.equal(postureStats(at(0), angles(90, 0), 90, 1, 1).count, 1);
  assert.equal(postureStats(at(0, 1, 2), angles(null, 90, 50), 90, 1, 1).worstIndex, 2);
});

test('band slack covers rounding, not visible excess', () => {
  assert.equal(postureStats(at(0), angles(95 + 5e-10), 90, 5, 1).within, 1);
  assert.equal(postureStats(at(0), angles(95.0000005), 90, 5, 1).within, 0);
  assert.equal(postureStats(at(0, 1), angles(90, 90), 90, 5, Infinity).longest, 0);
});
