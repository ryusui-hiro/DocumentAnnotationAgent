import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesVideo, studyFile } from './bench/poseNotebook';
import { readBook } from './bench/notebook';
import { createSampleClip } from './videoSample';
test('posture dataset transfers missing joints, bounds, provenance and raw coordinates to experiment notebook', async () => {
  const file = await studyFile({
    fileName: 'test.mp4',
    width: 1280,
    height: 720,
    duration: 4,
    joint: 'robot',
    target: 90,
    tolerance: 5,
    origin: 'gpt-6.3-astra',
    rows: [
      {
        t: 0.25,
        points: [
          { x: 0, y: 0 },
          { x: 0.5, y: 0 },
          { x: 0.5, y: 0.5 },
        ],
        source: 'astra',
      },
      { t: 0.55, points: null, source: 'manual' },
    ],
  });
  const book = await readBook(await file.text());
  assert.deepEqual(book.settings, [{ key: 'angle_deg', min: 85, max: 95, gapMs: 500 }]);
  assert.match(book.runs[0].name, /test.mp4/);
  assert.match(book.notes[0].note, /gpt-6.3-astra/);
  assert.equal(book.notes[0].label, 'unclear');
  const [first, last] = book.runs[0].trial.samples;
  assert.equal(first.timeMs, 250);
  assert.equal(first.values.angle_deg, 90);
  assert.equal(first.values.source_astra, 1);
  assert.equal(first.values.pivot_x, 0.5);
  assert.equal(last.values.angle_deg, null);
});
test('an unrelated track with wrong dimensions or timestamps cannot drive posture measurement', () => {
  const { track, durationS } = createSampleClip();
  const ok = () => matchesVideo(track, track.frameWidth, track.frameHeight, durationS);
  assert.ok(ok());
  assert.equal(matchesVideo(track, 1, 1, durationS), false);
  track.frames[1].t = track.frames[0].t;
  assert.equal(ok(), false);
});
