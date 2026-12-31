import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reconcileIntentPage } from './documentWorkspaceState';
import {
  extractionCsv, extractionRows, latestFields, planExtraction, reviewRedefinedFields, scopedDocument,
  type ExtractionDocument, type ExtractionScope, type PagePlan,
} from './extractionFields';
import type { PaperBlock, PaperPageResult } from './paperOcrTypes';

const rules = [{ name: '合計金額', description: '税込' }];
const changed = [{ name: '合計金額', description: '税抜' }];
const instruction = 'Find totals';
const block = (id: string, value: string): PaperBlock => ({
  id, label: rules[0].name, type: 'region', extractedText: value, latex: null, source: 'ai',
  uncertain: false, uncertaintyReason: '', bbox: { x: .2, y: .05, width: .1, height: .04 },
});
const page = (n: number, extra: Partial<PaperPageResult> = {}): PaperPageResult => ({
  pageNumber: n, sourcePageNumber: n + 8, blocks: [block(String(n), 'value-' + n)], status: 'complete',
  model: 'model', provider: 'provider', warnings: [], generatedAt: '2026-11-03T00:00:00Z',
  extractionFields: rules, extractionInstruction: instruction, ...extra,
});
const doc: ExtractionDocument = {
  id: 'id', fileName: 'a.pdf', sourceHash: 'a', pageCount: 4, sourcePages: [9, 10, 11, 12],
  pages: [page(1), page(2), page(3)],
};
const select = (plan?: PagePlan | 'failed') => {
  const scope: ExtractionScope = { ids: [doc.id], rules, run: { instruction, documents: new Map(plan ? [[doc.id, plan]] : []) } };
  return extractionRows([scopedDocument(doc, scope)], rules);
};

test('stopping a run never borrows older results from a document that could not be opened or was not reached', () => {
  for (const plan of [undefined, 'failed'] as const) {
    const rows = select(plan);
    assert.deepEqual(rows.filter(r => r.record === 'page').map(r => r.pageStatus),
      Array(4).fill(plan === 'failed' ? 'failed' : 'unprocessed'));
    assert.ok(!rows.some(r => r.record === 'value'));
    assert.equal(rows.at(-1)?.fieldStatus, 'unknown');
    assert.doesNotMatch(extractionCsv(rows), /value-/);
  }
});

test('a current page or interrupted rerun can supply only accepted pages, even if old results match the same instruction', () => {
  const before = structuredClone(doc);
  const plan: PagePlan = new Map([[1, 'accepted'], [2, 'cancelled'], [3, 'requested']]);
  const rows = select(plan);
  assert.deepEqual(rows.filter(r => r.record === 'value').map(r => r.value), ['value-1']);
  assert.deepEqual(rows.filter(r => r.record === 'page').map(r => [r.sourcePageNumber, r.pageStatus]),
    [[10, 'incomplete'], [11, 'unprocessed'], [12, 'unprocessed']]);
  assert.doesNotMatch(extractionCsv(rows), /value-[23]/);
  assert.deepEqual(doc, before, 'selecting run results leaves saved pages available for explicit collection');
});

test('explicit collection can combine saved instructions with matching fields, but cannot mix redefined fields', () => {
  const source = { ...doc, pages: [page(1), page(2, { extractionInstruction: 'different' }), page(3, { extractionFields: changed })] };
  const saved = scopedDocument(source, { ids: [doc.id], rules });
  assert.deepEqual(saved.pages.map(p => p.pageNumber), [1, 2]);
  const scope: ExtractionScope = {
    ids: [doc.id], rules, run: { instruction, documents: new Map([[doc.id, new Map([[1, 'accepted'], [2, 'reused'], [3, 'accepted']])]]) },
  };
  const rows = extractionRows([scopedDocument(source, scope)], rules);
  assert.deepEqual(rows.filter(r => r.record === 'value').map(r => r.value), ['value-1']);
});

test('resume reuses only complete pages matching source page, fields and instruction', () => {
  const pages = [
    page(1), page(2, { status: 'incomplete' }), page(3, { extractionFields: changed }),
    page(4, { extractionInstruction: 'new task' }), page(5, { sourcePageNumber: 80 }),
    page(6, { error: 'stale failure' }), page(7, { extractionFields: [{ description: '税込', name: '合計金額' }] }),
  ];
  const requested = [1, 2, 3, 4, 5, 6, 7, 8];
  const reusable = planExtraction(pages, requested, rules, instruction, true, n => n + 8);
  assert.deepEqual([...reusable].filter(([, state]) => state === 'reused').map(([n]) => n), [1, 7]);
  assert.ok([...planExtraction(pages, requested, rules, instruction, false, n => n + 8).values()].every(s => s === 'requested'));
  assert.deepEqual([...planExtraction(pages, [3], rules, instruction, false, n => n + 8)], [[3, 'requested']]);
});

test('a new definition or instruction requires rechecking retained edits and never marks fresh final blocks as old', () => {
  const previous = page(1, { blocks: [{ ...block('manual', '100'), editedByHuman: true },
    { ...block('new', '110'), provisional: true }] });
  const before = structuredClone(previous);
  for (const next of [page(1, { extractionFields: changed }), page(1, { extractionInstruction: 'Find net values' }), page(1)]) {
    const merged = reconcileIntentPage(previous, { ...next, blocks: [block('new', '110')] });
    const checked = reviewRedefinedFields(previous, merged, 'Review the definition');
    const different = next.extractionFields !== rules || next.extractionInstruction !== instruction;
    assert.equal(checked.blocks[0].uncertain, different);
    assert.equal(checked.blocks[1].uncertain, false);
    const values = extractionRows([{...doc, pageCount: 1, pages: [checked]}], next.extractionFields!);
    assert.deepEqual(values.map(r => r.reviewStatus), [different ? 'needs_review' : 'corrected', 'auto']);
  }
  assert.deepEqual(previous, before);
});

test('the most recent saved dictionary need not be on page 1', () => {
  assert.deepEqual(latestFields([page(1), page(2, { generatedAt: '2026-12-21T00:00:00Z', extractionFields: changed })]), changed);
  assert.equal(latestFields([]), undefined);
});
