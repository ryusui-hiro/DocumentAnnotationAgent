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
