import assert from 'node:assert/strict';
import { test } from 'node:test';
import { elapsedMs, hitIndex, tickLabels, nearestIndex, plotSegments } from './bench/plotSegments';

test('keeps first, peak, dip and last of a bin in timestamp order', () => {
  const samples = [5, 9, 6, -3, 4, 5].map((v, i) => ({ timeMs: i, values: { v } }));
  assert.deepEqual(plotSegments(samples, 'v', [], 1), [
    [
      { timeMs: 0, value: 5 },
      { timeMs: 1, value: 9 },
      { timeMs: 3, value: -3 },
      { timeMs: 5, value: 5 },
    ],
  ]);
});

test('splits on null, absent keys and gaps, even within one bin', () => {
  const rows: Record<string, number | null>[] = [{ v: 1 }, { v: 2 }, { v: null }, { v: 3 }, {}, { v: 4 }, { v: 5 }, { v: 6 }];
  const samples = rows.map((values, timeMs) => ({ timeMs, values }));
  for (const pixels of [1, 100]) {
    const times = plotSegments(samples, 'v', [6], pixels).map((segment) => segment.map((point) => point.timeMs));
    assert.deepEqual(times, [[0, 1], [3], [5], [6, 7]]);
  }
});

test('bounds output for 100k points while retaining extremes', () => {
  const pixels = 500;
  const samples = Array.from({ length: 100_000 }, (_, i) => ({
    timeMs: i * 10,
    values: { v: i === 50_001 ? 99 : i === 50_002 ? -99 : Math.sin(i / 50) },
  }));
  const segments = plotSegments(samples, 'v', [], pixels);
  assert.equal(segments.length, 1);

  const points = segments[0]!;
  assert.ok(points.length <= pixels * 4);
  assert.ok(points.some((p) => p.timeMs === 500_010 && p.value === 99));
  assert.ok(points.some((p) => p.timeMs === 500_020 && p.value === -99));
  assert.equal(points[0]!.timeMs, 0);
  assert.equal(points[points.length - 1]!.timeMs, 999_990);
  assert.ok(points.every((p, i) => i === 0 || p.timeMs > points[i - 1]!.timeMs));
});

test('an isolated reading stays visible and a final gap starts a new segment', () => {
  const samples = [0, 1, 2, 3].map((timeMs) => ({ timeMs, values: { v: timeMs === 1 ? NaN : 0 } }));
  assert.deepEqual(
    plotSegments(samples, 'v', [3], 1).map((segment) => segment.map((p) => p.timeMs)),
    [[0], [2], [3]],
  );
  assert.deepEqual(plotSegments(samples.slice(0, 1), 'v', [], 500), [[{ timeMs: 0, value: 0 }]]);
  assert.deepEqual(plotSegments(samples, 'v', [], 0), []);
  assert.deepEqual(plotSegments([], 'v', [], 500), []);
});

test('cursor picks original samples, including omitted rows, endpoints and ties', () => {
  const samples = [20, 40, 70, 200, 210].map((timeMs) => ({ timeMs, values: { v: timeMs } }));
  assert.equal(plotSegments(samples, 'v', [], 1)[0].length, 2);
  assert.deepEqual(
    [-30, 20, 21, 40, 70, 135, 136, 211].map((time) => nearestIndex(samples, time)),
    [0, 0, 0, 1, 2, 2, 3, 4],
  );
  assert.equal(nearestIndex([], 0), -1);
});

test('tick labels stay distinct and accurate without binary noise', () => {
  assert.deepEqual(tickLabels([1000.001, 1000.002, 1000.003]), ['1000.001', '1000.002', '1000.003']);
  assert.deepEqual(tickLabels([1000.04, 1000.06]), ['1000.04', '1000.06']);
  assert.deepEqual(tickLabels([0, 0.1, 0.2, 0.1 * 3]), ['0', '0.1', '0.2', '0.3']);
  assert.deepEqual(tickLabels([1000.001]), ['1000.001']);
  assert.deepEqual(tickLabels([]), []);
});

test('elapsed time preserves decimals for offset and epoch timestamps', () => {
  assert.equal(elapsedMs(4200, 4200), 0);
  assert.equal(elapsedMs(4300.3, 4200.1), 100.2);
  assert.equal(elapsedMs(1_700_000_000_000.25, 1_700_000_000_000), 0.25);
  assert.equal(elapsedMs(3e-7, 1e-7), 2e-7);
});

test('a click near a compressed spike selects its original row', () => {
  const start = 1_700_000_000_000;
  const samples = Array.from({ length: 1000 }, (_, i) => ({
    timeMs: start + i,
    values: { v: i === 503 ? 100 : i === 501 ? null : 0 },
  }));
  const nearby = nearestIndex(samples, 500, (ms) => ms - start);
  const dx = (ms: number) => (ms - start - 500) / 100;
  assert.equal(nearby, 500);
  assert.equal(
    hitIndex(samples, 'v', nearby, dx, (v) => v - 100),
    503,
  );
  assert.equal(
    hitIndex(samples, 'v', nearby, dx, (v) => v - 50),
    -1,
  );
});
