import assert from 'node:assert/strict';
import test from 'node:test';
import { timesAround } from './bench/localFrames';
test('samples preserve the anchor and avoid spurious rates at clip boundaries', () => {
  assert.deepEqual(timesAround(9.998, 10), [9.698, 9.998]);
  assert.deepEqual(timesAround(1.5, 2), [1.2, 1.5, 1.8]);
  assert.deepEqual(timesAround(0.005, 2), [0.005, 0.305]);
  assert.deepEqual(timesAround(0, 0.09), [0]);
  assert.deepEqual(timesAround(1, 1), [0.699, 0.999]);
  assert.deepEqual(timesAround(0, 1), [0, 0.3]);
});
