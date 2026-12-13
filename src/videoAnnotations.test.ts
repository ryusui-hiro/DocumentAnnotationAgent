import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeVideoSegmentResults, restoreDocumentAnnotationRecords, restoreVideoSegments, reviewVideoSegment, videoSegmentRecord, videoSegmentStatus } from './documentAnnotations';
import type { VideoSegmentAnnotation } from './types';

const segment = (id: string, start: number, end: number, patch: Partial<VideoSegmentAnnotation> = {}): VideoSegmentAnnotation => ({
  id, timeRange: { start, end }, label: 'Pick part', note: 'Bends the knees.', color: '#2f7d5b', source: 'ai', confidence: 0.8, reviewPriority: 'medium',
  requiresReview: false,
  detail: {
    action: 'Pick part', assessment: 'veteran', veteranLikeness: 0.82, keyFrameTimes: [start + 0.5],
    rationale: [{ aspect: 'safety', claim: 'Bends the knees.', evidence: [{ metric: 'stoopRatio', value: 0, unit: 'ratio', verified: true }] }],
    features: { stoopRatio: 0, veteranScore: 0.8 },
  },
  ...patch,
});

test('video segments map to canonical records with a video target and document review states', () => {
  const pending = segment('a', 1, 4, { requiresReview: true, reviewReason: 'Low confidence.', reviewPriority: 'high' });
  const record = videoSegmentRecord('video-1', 'hash', pending);
  assert.deepEqual(record.target, { kind: 'video', timeRange: { start: 1, end: 4 } });
  assert.equal(record.status, 'needs_review');
  assert.equal(record.reason, 'Low confidence.');
  assert.equal(record.evidence, 'stoopRatio=0');
  assert.equal(record.video?.assessment, 'veteran');
  assert.equal(videoSegmentStatus(segment('b', 0, 1)), 'auto');
  assert.equal(videoSegmentStatus(segment('c', 0, 1, { source: 'manual' })), 'approved');
  assert.equal(videoSegmentStatus(segment('d', 0, 1, { rejected: true })), 'rejected');
});

test('approve, correct and reject produce approved, corrected and rejected', () => {
  const pending = segment('a', 1, 4, { requiresReview: true, reviewReason: 'Check it.' });
  const approved = reviewVideoSegment(pending, { action: 'approve' });
  assert.equal(videoSegmentStatus(approved), 'approved');
  assert.equal(approved.reviewReason, undefined);
  const corrected = reviewVideoSegment(pending, { action: 'correct', patch: { label: 'Reach to bin', timeRange: { start: 1.2, end: 3.8 }, assessment: 'developing' } });
  assert.equal(videoSegmentStatus(corrected), 'corrected');
  assert.equal(corrected.detail.action, 'Reach to bin');
  assert.equal(corrected.detail.assessment, 'developing');
  assert.deepEqual(corrected.timeRange, { start: 1.2, end: 3.8 });
  const invalidRange = reviewVideoSegment(pending, { action: 'correct', patch: { timeRange: { start: 5, end: 2 } } });
  assert.deepEqual(invalidRange.timeRange, pending.timeRange, 'an inverted range is ignored');
  const rejected = reviewVideoSegment(approved, { action: 'reject' });
  assert.equal(videoSegmentStatus(rejected), 'rejected');
  assert.equal(rejected.reviewOutcome, undefined);
});

test('records round-trip through restore, and document restore ignores video records', () => {
  const segments = [
    reviewVideoSegment(segment('a', 1, 4), { action: 'approve' }),
    reviewVideoSegment(segment('b', 4, 8), { action: 'correct', patch: { label: 'Fasten' } }),
    reviewVideoSegment(segment('c', 8, 12), { action: 'reject' }),
    segment('d', 12, 16, { requiresReview: true, reviewReason: 'Occluded.' }),
  ];
  const records = JSON.parse(JSON.stringify(segments.map((item) => videoSegmentRecord('video-1', undefined, item))));
  const restored = restoreVideoSegments(records);
  assert.deepEqual(restored.map(videoSegmentStatus), ['approved', 'corrected', 'rejected', 'needs_review']);
  assert.equal(restored[1].label, 'Fasten');
  assert.equal(restored[3].reviewReason, 'Occluded.');
  assert.deepEqual(restored[0].detail.rationale, segments[0].detail.rationale);
  const documents = restoreDocumentAnnotationRecords(records);
  assert.equal(documents.annotations.length + documents.candidates.length + documents.rejectedCandidates.length, 0);
});

test('restore rejects malformed or hostile records', () => {
  const good = videoSegmentRecord('v', undefined, segment('a', 1, 2));
  const restored = restoreVideoSegments([
    { ...good, id: 'inverted', target: { kind: 'video', timeRange: { start: 3, end: 1 } } },
    { ...good, id: 'page', target: { kind: 'page', page: 1, boundingBox: { x: 0, y: 0, width: 1, height: 1 } } },
    { ...good, id: 'no-detail', video: undefined },
    { ...good, id: 'bad-color', color: 'url(javascript:alert(1))', video: { ...good.video, assessment: 'legend', veteranLikeness: 7, rationale: [{ aspect: 'magic', claim: 'x', evidence: [] }] } },
    'string',
  ]);
  assert.deepEqual(restored.map((item) => item.id), ['bad-color']);
  assert.equal(restored[0].color, undefined);
  assert.equal(restored[0].detail.assessment, 'unclear');
  assert.equal(restored[0].detail.veteranLikeness, 1);
  assert.deepEqual(restored[0].detail.rationale, []);
});

test('a new AI run keeps human decisions and replaces unreviewed AI segments', () => {
  const current = [
    reviewVideoSegment(segment('approved', 0, 4), { action: 'approve' }),
    reviewVideoSegment(segment('rejected', 4, 8, { label: 'Fasten' }), { action: 'reject' }),
    segment('stale', 8, 12),
    segment('manual', 12, 13, { source: 'manual', label: 'Safety check' }),
  ];
  const incoming = [
    segment('approved', 0, 4, { label: 'Renamed by model' }),
    segment('new-1', 4.1, 8.1, { label: 'fasten ' }),
    segment('new-2', 8, 12, { label: 'Return' }),
    segment('new-3', 14, 18),
  ];
  const merged = mergeVideoSegmentResults(current, incoming);
  assert.deepEqual(merged.map((item) => item.id), ['approved', 'rejected', 'new-2', 'manual', 'new-3']);
  assert.equal(merged[0].label, 'Pick part', 'the approved segment is not overwritten');
});
