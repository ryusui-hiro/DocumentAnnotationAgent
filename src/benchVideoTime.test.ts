import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTrial } from './bench/measurements';
import { videoOffset, videoSample, videoSeek } from './bench/videoTime';

const trial = parseTrial('time_ms,rpm\n5000,10\n5250,15\n6000,25\n7500,40', 'recording');

test('alignment is explicit and uses elapsed time from the first sample', () => {
  assert.equal(videoSeek(trial, 0, null, 4), null);
  assert.equal(videoSample(trial, 1, null, 4), null);
  const offset = videoOffset(trial, 1, 1.5, 4);
  assert.equal(offset, 1.25);
  assert.equal(videoSeek(trial, 2, offset, 4), 2.25);
  assert.deepEqual(videoSample(trial, 1.5, offset, 4), { index: 1, deltaMs: 0 });
  assert.deepEqual(videoSample(trial, 1.875, offset, 4), { index: 1, deltaMs: 375 });
  assert.deepEqual(videoSample(trial, 2, offset, 4), { index: 2, deltaMs: -250 });
  assert.equal(videoSample(trial, 1, offset, 4), null);
  assert.equal(videoSample(trial, 4, offset, 4), null);
});

test('negative offsets are allowed but neither timeline is clamped to an endpoint', () => {
  const offset = videoOffset(trial, 2, 0.5, 1);
  assert.equal(offset, -0.5);
  assert.equal(videoSeek(trial, 0, offset, 1), null);
  assert.equal(videoSeek(trial, 2, offset, 1), 0.5);
  assert.equal(videoSeek(trial, 3, offset, 1), null);
  assert.equal(videoSample(trial, 0, offset, 1), null);
  assert.equal(videoSample(trial, 1.1, offset, 1), null);
  assert.equal(videoOffset(trial, 4, 0, 1), null);
  assert.equal(videoOffset(trial, 2, 1, NaN), null);
  assert.equal(videoOffset(trial, 2, -0.1, 1), null);
});

test('sample ordinals do not become elapsed milliseconds', () => {
  const ordinal = { ...trial, axis: 'sample' as const };
  assert.equal(videoOffset(ordinal, 0, 0, 5), null);
  assert.equal(videoSeek(ordinal, 0, 0, 5), null);
  assert.equal(videoSample(ordinal, 0, 0, 5), null);
});

test('an exact endpoint stays selectable despite decimal-second rounding', () => {
  const run = parseTrial('time_ms,current_mA\n0,5\n200,10', 'aligned.csv');
  const offset = videoOffset(run, 0, 0.1, 0.3);
  assert.equal(videoSeek(run, 1, offset, 0.3), 0.3);
  assert.deepEqual(videoSample(run, 0.3, offset, 0.3), { index: 1, deltaMs: 0 });
  assert.equal(videoSeek(run, 1, offset, 0.299999), null, 'do not clamp a truly out-of-range row');
  const reverse = videoOffset(run, 1, 0.3, 2);
  assert.deepEqual(videoSample(run, 0.1, reverse, 2), { index: 0, deltaMs: 0 });
});

const pair = parseTrial('time_ms,v\n0,5\n200,10', 'v');

test('the last row survives binary rounding at the clip end', () => {
  assert.equal(videoSeek(pair, 1, 0.1, 0.3), 0.3);
  assert.deepEqual(videoSample(pair, 0.3, 0.1, 0.3), { index: 1, deltaMs: 0 });
});

test('a duration that is not a whole nanosecond is never exceeded', () => {
  const duration = 20 / 3;
  const offset = videoOffset(pair, 1, duration, duration);
  assert.equal(videoSeek(pair, 1, offset, duration), duration);
  assert.deepEqual(videoSample(pair, duration, offset, duration), { index: 1, deltaMs: 0 });
});

test('rounding tolerance does not permit microsecond extrapolation', () => {
  assert.equal(videoSeek(pair, 1, 0.1, 0.299999), null);
  assert.equal(videoSeek(pair, 0, -0.000001, 1), null);
  assert.equal(videoSample(pair, 0.099999, 0.1, 1), null);
  assert.equal(videoSample(pair, 0.300001, 0.1, 1), null);
});

test('the earlier row wins a tie despite decimal subtraction error', () => {
  assert.deepEqual(videoSample(pair, 0.8, 0.7, 2), { index: 0, deltaMs: 100 });
});

test('epoch timestamps do not change the nearest row', () => {
  const run = parseTrial('time_ms,v\n0,5\n1,10', 'v');
  const epoch = {
    ...run,
    samples: run.samples.map((sample) => ({ ...sample, timeMs: sample.timeMs + 1_700_000_000_000 })),
  };
  // Just past halfway: adding this to the epoch would round it back to a tie.
  assert.deepEqual(videoSample(epoch, 0.0005001, 0, 1), { index: 1, deltaMs: -0.4999 });
  assert.equal(videoSeek(epoch, 1, 0.1, 0.101), 0.101);
});
