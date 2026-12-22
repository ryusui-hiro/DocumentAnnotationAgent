import assert from 'node:assert/strict';
import test from 'node:test';
import { changedLayoutPages, flagAnnotationsOnChangedPages, LAYOUT_CHANGED_REASON, pageLayoutMap } from './layoutRebinding';
import type { Annotation } from './types';

const annotation = (id: string, pageNumber: number, extra: Partial<Annotation> = {}): Annotation => ({ id, pageNumber, x: 0.1, y: 0.1, width: 0.2, height: 0.1, label: id, note: '', color: '#000', source: 'manual', ...extra });

test('only pages whose saved and current hashes are both known and differ count as changed', () => {
  const current = pageLayoutMap([{ pageNumber: 1, layoutHash: 'a' }, { pageNumber: 2, layoutHash: 'b2' }, { pageNumber: 3 }]);
  assert.deepEqual(current, { 1: 'a', 2: 'b2' });
  assert.deepEqual([...changedLayoutPages({ 1: 'a', 2: 'b', 3: 'c', 4: 'd' }, current)], [2]);
  assert.equal(changedLayoutPages(undefined, current).size, 0);
  assert.equal(changedLayoutPages(['a'], current).size, 0);
});

test('annotations on changed pages go back to review and keep their content and review history', () => {
  const approved = annotation('approved', 2, { reviewedByHuman: true, reviewOutcome: 'approved', reason: 'Fee clause' });
  const result = flagAnnotationsOnChangedPages(
    [annotation('kept', 1), approved],
    [annotation('pending', 2, { requiresReview: true })],
    new Set([2]),
  );
  assert.deepEqual(result.annotations.map((item) => item.id), ['kept']);
  assert.deepEqual(result.candidates.map((item) => item.id), ['pending', 'approved']);
  assert.equal(result.flagged, 2);
  const moved = result.candidates.find((item) => item.id === 'approved')!;
  assert.equal(moved.requiresReview, true);
  assert.equal(moved.reviewedByHuman, true);
  assert.equal(moved.reviewOutcome, 'approved');
  assert.equal(moved.reason, `${LAYOUT_CHANGED_REASON} Fee clause`);
  assert.deepEqual([moved.x, moved.y, moved.width, moved.height], [0.1, 0.1, 0.2, 0.1]);
  const again = flagAnnotationsOnChangedPages(result.annotations, result.candidates, new Set([2]));
  assert.equal(again.candidates.find((item) => item.id === 'approved')!.reason, `${LAYOUT_CHANGED_REASON} Fee clause`);
});

test('nothing changes when no page layout changed', () => {
  const annotations = [annotation('a', 1)];
  const result = flagAnnotationsOnChangedPages(annotations, [], new Set());
  assert.equal(result.annotations, annotations);
  assert.equal(result.flagged, 0);
});
