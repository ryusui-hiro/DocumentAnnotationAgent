import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoseKeypoint, PoseTrack } from './types';
import {
  angleDeg, angleFromVerticalDeg, BlazePose, buildMotionSeries, countSubmovements, derivative, detectCycles, idleIntervals,
  logDimensionlessJerk, motionSummary, poseAt, proposeSegments, ramp, scoreVeteranLikeness, segmentFeatures, smooth, trackCycles, trajectoryVariability, type MotionFeatures,
} from './videoMotion';
import { createSampleClip } from './videoSample';

const close = (actual: number, expected: number, tolerance: number, message?: string) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? 'value'}: expected ${expected} ± ${tolerance}, got ${actual}`);

test('joint angles are measured at the middle point and against image-up', () => {
  close(angleDeg({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 1 }), 90, 1e-9);
  close(angleDeg({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: -1, y: 0 }), 180, 1e-9);
  close(angleDeg({ x: 1, y: 1 }, { x: 0, y: 0 }, { x: 1, y: 1 }), 0, 1e-5);
  assert.equal(angleDeg({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 }), 0, 'a zero-length limb has no angle');
  close(angleFromVerticalDeg({ x: 0, y: -1 }), 0, 1e-9, 'upright');
  close(angleFromVerticalDeg({ x: 1, y: -1 }), 45, 1e-9, 'leaning forward');
  close(angleFromVerticalDeg({ x: 1, y: 0 }), 90, 1e-9, 'horizontal');
});

test('derivatives and smoothing keep length and recover a known slope', () => {
  const dt = 0.1;
  const position = Array.from({ length: 20 }, (_, index) => 3 * index * dt);
  assert.deepEqual(derivative(position, dt).map((value) => Number(value.toFixed(9))), position.map(() => 3));
  const quadratic = Array.from({ length: 30 }, (_, index) => (index * dt) ** 2);
  const acceleration = derivative(derivative(quadratic, dt), dt);
  close(acceleration[15], 2, 1e-9, 'second derivative of t²');
  const noisy = [0, 10, 0, 10, 0, 10, 0];
  const smoothed = smooth(noisy, 3);
  assert.equal(smoothed.length, noisy.length);
  close(smoothed[3], 10 / 3, 1e-9);
});

test('poseAt interpolates between frames and refuses to bridge long gaps', () => {
  const pose = (x: number): PoseKeypoint[] => Array.from({ length: 33 }, () => ({ x, y: 0.5, visibility: 0.9 }));
  const frames = [{ t: 0, keypoints: pose(0.2) }, { t: 0.2, keypoints: pose(0.4) }, { t: 2, keypoints: pose(0.8) }];
  close(poseAt(frames, 0.1)![0].x, 0.3, 1e-9);
  assert.equal(poseAt(frames, 1), null, 'gap longer than 0.5 s');
  assert.equal(poseAt([], 0), null);
});

test('idle intervals require the minimum duration', () => {
  const t = Array.from({ length: 30 }, (_, index) => index * 0.1);
  const speed = t.map((time) => (time >= 1 && time < 1.6) || (time >= 2.2 && time < 2.4) ? 0.05 : 1);
  assert.deepEqual(idleIntervals(t, speed, 0.25, 0.4), [{ start: 1, end: 1.6 }]);
});

test('log dimensionless jerk ranks a minimum-jerk reach smoother than a corrected one', () => {
  const dt = 1 / 30;
  const minJerk = (tau: number) => 10 * tau ** 3 - 15 * tau ** 4 + 6 * tau ** 5;
  const smoothReach = Array.from({ length: 31 }, (_, index) => ({ x: minJerk(index / 30), y: 0 }));
  const corrected = Array.from({ length: 31 }, (_, index) => {
    const tau = index / 30;
    return { x: tau < 0.5 ? 1.15 * minJerk(tau * 2) : 1.15 - 0.15 * minJerk((tau - 0.5) * 2), y: 0 };
  });
  const smoothScore = logDimensionlessJerk(smoothReach, dt);
  const correctedScore = logDimensionlessJerk(corrected, dt);
  assert.ok(smoothScore > correctedScore, `${smoothScore} should exceed ${correctedScore}`);
  // Analytically, a minimum-jerk reach has DLJ = 720 / 1.875² = 204.8, so LDLJ = −ln(204.8) ≈ −5.32.
  close(smoothScore, -5.32, 0.4, 'minimum-jerk LDLJ');
  assert.equal(countSubmovements(smoothReach.map((_, index, all) => index === 0 || index === all.length - 1 ? 0 : Math.abs(all[index + 1].x - all[index - 1].x) / (2 * dt))), 1);
});

test('cycle detection finds repetitions of a periodic signal', () => {
  const dt = 0.05;
  const t = Array.from({ length: Math.round(20 / dt) }, (_, index) => index * dt);
  const signal = t.map((time) => 1 - Math.cos((2 * Math.PI * time) / 4)); // home (0) every 4 s
  const cycles = detectCycles(t, signal, { minPeriod: 0.8 });
  close(cycles.period, 4, 0.1, 'period');
  assert.ok(cycles.boundaries.length >= 5 && cycles.boundaries.length <= 6, `boundaries ${cycles.boundaries}`);
  // Cuts fall where the signal arrives at home, slightly before the exact minimum.
  cycles.boundaries.slice(1).forEach((time) => close(time % 4 < 2 ? time % 4 : time % 4 - 4, 0, 0.3, 'boundary at home'));
  assert.deepEqual(detectCycles(t.slice(0, 5), signal.slice(0, 5)), { period: 0, boundaries: [] }, 'too short');
  assert.deepEqual(detectCycles(t, t.map(() => 1)), { period: 0, boundaries: [] }, 'flat');
});

test('trajectory variability is zero for identical repetitions and grows with deviation', () => {
  const cycle = Array.from({ length: 20 }, (_, index) => ({ x: Math.cos(index / 3), y: Math.sin(index / 3) }));
  close(trajectoryVariability([cycle, cycle, cycle]), 0, 1e-12);
  const shifted = cycle.map((point) => ({ x: point.x + 5, y: point.y - 2 }));
  close(trajectoryVariability([cycle, shifted]), 0, 1e-9, 'position offset is removed');
  const bent = cycle.map((point, index) => ({ x: point.x, y: point.y + (index > 10 ? 0.4 : 0) }));
  assert.ok(trajectoryVariability([cycle, bent]) > 0.05);
});

test('features from the sample clip recover its ground truth and separate the two operators', () => {
  const clip = createSampleClip();
  const series = buildMotionSeries(clip.track);
  assert.equal(series.dominant, 'right');
  const cycles = trackCycles(series);
  // Every true cycle boundary after the first has a detected boundary within 0.2 s.
  for (const cycle of clip.cycles.slice(1)) assert.ok(cycles.boundaries.some((time) => Math.abs(time - cycle.start) < 0.2), `boundary near ${cycle.start}: ${cycles.boundaries}`);
  const veteran = segmentFeatures(series, { start: clip.cycles[0].start, end: clip.cycles[2].end }, cycles);
  const trainee = segmentFeatures(series, { start: clip.cycles[3].start, end: clip.cycles[5].end }, cycles);
  assert.equal(veteran.cycleCount, 3);
  assert.equal(trainee.cycleCount, 3);
  assert.ok(veteran.cycleTimeCv < trainee.cycleTimeCv, 'steadier rhythm');
  assert.ok(veteran.idleRatio < trainee.idleRatio, 'less waiting');
  assert.ok(veteran.submovementsPerCycle < trainee.submovementsPerCycle, 'fewer corrections');
  assert.ok(veteran.smoothnessLdlj > trainee.smoothnessLdlj, 'smoother hand');
  assert.ok(veteran.trunkFlexionP90Deg < 30 && trainee.trunkFlexionP90Deg > 45, 'trainee bends over');
  assert.equal(veteran.stoopRatio, 0);
  assert.ok(trainee.stoopRatio > 0.1, 'trainee stoops with straight legs');
  assert.equal(veteran.trackedRatio, 1);
  const veteranScore = scoreVeteranLikeness(veteran);
  const traineeScore = scoreVeteranLikeness(trainee);
  assert.equal(veteranScore.assessment, 'veteran');
  assert.equal(traineeScore.assessment, 'novice');
  assert.ok(veteranScore.aspects.safety > traineeScore.aspects.safety);
});

test('scoring against a reference veteran is relative and tolerates identical input', () => {
  const clip = createSampleClip({ operators: ['veteran', 'veteran', 'veteran'] });
  const series = buildMotionSeries(clip.track);
  const features = segmentFeatures(series, { start: clip.cycles[0].start, end: clip.cycles[2].end });
  const self = scoreVeteranLikeness(features, features);
  assert.equal(self.score, 1, 'a clip matches itself');
  const worse: MotionFeatures = { ...features, idleRatio: features.idleRatio + 0.3, stoopRatio: 0.3, submovementsPerCycle: features.submovementsPerCycle + 4 };
  assert.ok(scoreVeteranLikeness(worse, features).score < 0.7);
  assert.equal(scoreVeteranLikeness({ ...features, trackedRatio: 0.2 }).assessment, 'unclear', 'poor tracking is unclear, not novice');
});

test('ramp maps good-to-bad linearly in either direction', () => {
  assert.equal(ramp(0.05, 0.05, 0.3), 1);
  assert.equal(ramp(0.3, 0.05, 0.3), 0);
  close(ramp(0.175, 0.05, 0.3), 0.5, 1e-9);
  close(ramp(-6, -8, -14), 1, 1e-9, 'beyond good clamps to 1');
  close(ramp(-11, -8, -14), 0.5, 1e-9, 'higher-is-better metrics use a reversed range');
});

test('buildMotionSeries tolerates dropouts and missing people', () => {
  const clip = createSampleClip({ operators: ['veteran'] });
  const frames = clip.track.frames.map((frame, index) => index % 7 === 3 ? { ...frame, keypoints: null } : frame);
  const series = buildMotionSeries({ ...clip.track, frames });
  assert.ok(series.tracked.filter(Boolean).length / series.tracked.length > 0.8);
  assert.ok(series.handSpeed.every(Number.isFinite));
  const empty: PoseTrack = { ...clip.track, frames: clip.track.frames.map((frame) => ({ ...frame, keypoints: null })) };
  const none = buildMotionSeries(empty);
  assert.ok(none.tracked.every((value) => !value));
  const features = segmentFeatures(none, { start: 0, end: 2 });
  assert.equal(features.trackedRatio, 0);
  assert.equal(BlazePose.rightWrist, 16);
});

test('an exact pose keeps its own confidence and is never projected across a dropout or outside the observed range', () => {
  const p = (visibility: number): PoseKeypoint[] => [{ x: 0.5, y: 0.5, visibility }];
  const frames = [{ t: 3, keypoints: p(1) }, { t: 3.1, keypoints: p(0.8) }, { t: 3.2, keypoints: p(0.1) },
    { t: 5, keypoints: p(1) }, { t: 6, keypoints: null }, { t: 6.1, keypoints: p(1) }];
  assert.equal(poseAt(frames, 2), null);
  assert.equal(poseAt(frames, 10), null);
  assert.equal(poseAt(frames, 3.1)?.[0].visibility, 0.8, 'future visibility does not contaminate an exact match');
  assert.equal(poseAt(frames, 3.2), frames[2].keypoints, 'the instant before a long gap is retained');
  assert.equal(poseAt(frames, 5.1), null);
  assert.equal(poseAt(frames, 6.08), null);
  assert.equal(poseAt(frames, NaN), null);
});

test('missing frames split idle runs and do not create motion when a stationary hand reappears elsewhere', () => {
  const track = createSampleClip().track;
  const points = track.frames[0].keypoints!;
  const frames = Array.from({ length: 31 }, (_, index) => ({
    t: index / 10,
    keypoints: index >= 10 && index <= 20 ? null : points.map(point => ({ ...point, x: point.x + (index >= 21 ? 0.18 : 0) })),
  }));
  const series = buildMotionSeries({ ...track, frames, sampleFps: 10 });
  const summary = motionSummary(series);
  assert.equal(series.tracked.filter(Boolean).length, 20);
  assert.equal(summary.overall.peakHandSpeed, 0);
  assert.equal(summary.overall.handPathPerCycle, 0);
  assert.equal(summary.overall.submovementsPerCycle, 0);
  assert.equal(summary.overall.cycleCount, 0);
  assert.equal(summary.overall.trackedRatio, 0.645);
  assert.equal(summary.overall.idleS, 2);
  assert.equal(summary.overall.idleRatio, 1, 'denominator is observed time only');
  const observed = [{ start: 0, end: 1 }, { start: 2.1, end: 3.1 }];
  assert.deepEqual(summary.idleIntervalsS, observed);
  assert.deepEqual(proposeSegments(series), observed);
  const hidden = segmentFeatures(series, { start: 1, end: 2.1 });
  assert.equal(hidden.idleRatio, 0);
  assert.equal(hidden.veteranScore, 0);
  assert.equal(scoreVeteranLikeness(hidden).assessment, 'unclear');
});

test('a missing wrist cannot become the working hand through low-confidence outliers', () => {
  const track = createSampleClip().track;
  const points = track.frames[0].keypoints!;
  const frames = Array.from({ length: 8 }, (_, index) => ({
    t: index / 10, keypoints: points.map((point, k) =>
      k === BlazePose.rightWrist ? { ...point, x: index / 8, visibility: 0.02 } : point),
  }));
  const series = buildMotionSeries({ ...track, frames, sampleFps: 10 });
  assert.equal(series.dominant, 'left');
  assert.ok(series.tracked.every(Boolean));
  assert.equal(motionSummary(series).overall.peakHandSpeed, 0);
});

test('timestamp rounding preserves 15 fps dropouts; detected cycles never cross a gap', () => {
  const track = createSampleClip().track;
  const frames = track.frames.map(frame => frame.t >= 6 && frame.t < 8 ? { ...frame, keypoints: null } : frame);
  const series = buildMotionSeries({ ...track, frames });
  assert.deepEqual(series.tracked, frames.map(frame => frame.keypoints !== null));
  const cycles = trackCycles(series);
  const segments = proposeSegments(series, cycles);
  assert.ok(segments.length > 1);
  assert.ok(segments.every(({ start, end }) => end <= 6 || start >= 8));
  assert.equal(motionSummary(series).overall.cycleCount, segments.length);
});

test('one visible leg measures a stoop; no visible leg leaves it unknown', () => {
  const clip = createSampleClip();
  const range = { start: clip.cycles[3].start, end: clip.cycles[5].end };
  const measure = (hidden: number[]) => segmentFeatures(buildMotionSeries({ ...clip.track, frames: clip.track.frames.map((frame) => ({
    ...frame, keypoints: frame.keypoints!.map((p, k) => hidden.includes(k) ? { ...p, visibility: 0.1 } : p),
  })) }), range);
  close(measure([25, 27]).stoopRatio, measure([]).stoopRatio, 0.04);
  const unseen = measure([25, 26, 27, 28]);
  assert.ok(unseen.stoopUnknownRatio! > 0.1);
  assert.ok(scoreVeteranLikeness(unseen).aspects.safety < 1);
});

test('missing motion is not scored as a perfectly smooth movement against a reference clip', () => {
  const track = createSampleClip().track;
  const frames = Array.from({ length: 31 }, (_, i) => ({ t: i / 10, keypoints: track.frames[0].keypoints }));
  const stationary = segmentFeatures(buildMotionSeries({ ...track, frames, sampleFps: 10 }), { start: 0, end: 3.1 });
  const reference = segmentFeatures(buildMotionSeries(track), { start: 0, end: 10 });
  assert.equal(scoreVeteranLikeness(stationary, reference).assessment, 'unclear');
});

test('a small clock drift does not erase low-rate observations or fill a missing sample', () => {
  const track = createSampleClip().track;
  for (const sampleFps of [1, 2]) {
    const frames = track.frames.slice(0, 8).map((frame, index) => ({
      t: index / sampleFps * 1.001,
      keypoints: index === 3 ? null : frame.keypoints,
    }));
    const series = buildMotionSeries({ ...track, sampleFps, frames });
    assert.deepEqual(series.tracked, [true, true, true, false, true, true, true, true]);
    assert.equal(poseAt(frames, 2.5 / sampleFps), null, 'overlay still refuses to bridge a gap');
  }
});
