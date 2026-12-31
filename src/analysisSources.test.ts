import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pageBox, toSources } from './analysisSources';
import type { ExtractionRow } from './extractionFields';

const row = (change: Partial<ExtractionRow> = {}): ExtractionRow => ({
  record: 'value',
  documentId: 'd',
  fileName: 'a.pdf',
  sourceHash: 'h',
  pageNumber: 2,
  sourcePageNumber: 12,
  pageStatus: 'complete',
  field: '人口',
  fieldStatus: 'found',
  value: '10',
  note: null,
  provider: null,
  model: null,
  blockId: 'b',
  x: 0.1,
  y: 0.2,
  width: 0.3,
  height: 0.1,
  reviewStatus: 'auto',
  error: null,
  ...change,
});

test('PDF subsets keep the workspace page and original page separate', () => {
  const [source] = toSources([row()]);
  assert.equal(source.page, 2);
  assert.equal(source.sourcePageNumber, 12);
  assert.equal(source.auto, true);
});

test('rounding at any page edge keeps the value and clamps its box', () => {
  assert.equal(toSources([row({ x: -0.00005, y: -1e-9 })]).length, 1);
  const box = pageBox(0.3334, 0.3334, 0.6667, 0.6667);
  assert.ok(box);
  assert.ok(Math.abs(box.x + box.width - 1) < 1e-12);
  assert.ok(Math.abs(box.y + box.height - 1) < 1e-12);
  assert.deepEqual(pageBox(0.1, 0.2, 0.3, 0.1), { x: 0.1, y: 0.2, width: 0.3, height: 0.1 });
});

test('bad locations and values awaiting review stay excluded', () => {
  for (const change of [
    { x: -0.01 },
    { x: 0.8 },
    { width: 0 },
    { y: NaN },
    { sourcePageNumber: null },
    { reviewStatus: 'needs_review' as const },
    { pageStatus: 'incomplete' as const },
  ])
    assert.deepEqual(toSources([row(change)]), [], JSON.stringify(change));
});
