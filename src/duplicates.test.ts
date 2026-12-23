import assert from 'node:assert/strict';
import test from 'node:test';
import { findDuplicates, mergeBlocks } from './duplicates';
import { elementsAt, type PageElements } from './elementPicking';
import { humanReviewed, type PaperBlock } from './paperOcrTypes';

const block = (id: string, patch: Partial<PaperBlock> = {}): PaperBlock => ({ id, type: 'region', bbox: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 }, extractedText: 'Limit 80 °C', latex: null, uncertain: false, uncertaintyReason: '', source: 'ai', label: 'Limit', ...patch });

test('only answers that agree about one place are duplicates', () => {
  const near = { x: 0.11, y: 0.2, width: 0.3, height: 0.1 }; const pair = (patch: Partial<PaperBlock>, first: Partial<PaperBlock> = {}) => findDuplicates([block('a', first), block('b', { bbox: near, ...patch })]);
  assert.deepEqual(pair({ extractedText: 'Limit 80°C' }), [['a', 'b']]); assert.deepEqual(pair({ extractedText: '', label: '新しい注釈' }), [['a', 'b']]);
  for (const patch of [{ label: 'Reading' }, { extractedText: 'Limit 90 °C' }, { bbox: { x: 0.3, y: 0.2, width: 0.3, height: 0.1 } }, { provisional: true }, { link: { from: 'a', to: 'c' } }, { shape: { kind: 'point' as const, points: [{ x: 0.2, y: 0.2 }] } }]) assert.deepEqual(pair(patch), []);
  assert.deepEqual(pair({ editedByHuman: true }, { source: 'manual' }), []); assert.deepEqual(pair({}, { source: 'manual' }), [['a', 'b']]);
});

test('a person’s work wins a merge, empty fields are filled and relations follow', () => {
  const line = { kind: 'arrow' as const, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }; const link = (id: string, from: string, to: string) => block(id, { source: 'manual', link: { from, to }, shape: line });
  const merged = mergeBlocks([block('ai', { note: 'from the model' }), block('mine', { source: 'manual', extractedText: '', label: '', note: 'mine' }), block('other'), link('l1', 'ai', 'other'), link('l2', 'mine', 'other'), link('l3', 'ai', 'mine')], new Set(['ai', 'mine']));
  assert.deepEqual(merged.map((item) => item.id), ['mine', 'other', 'l1']); assert.deepEqual([merged[0]!.label, merged[0]!.extractedText, merged[0]!.note], ['Limit', 'Limit 80 °C', 'mine\nfrom the model']); assert.deepEqual(merged[2]!.link, { from: 'mine', to: 'other' });
  // Two answers of a model that agree have still not been seen to be right.
  const answers = mergeBlocks([block('a', { uncertain: true }), block('b')], new Set(['a', 'b'])); assert.deepEqual([answers.length, answers[0]!.id, humanReviewed(answers[0]!)], [1, 'b', false]);
});

test('a click offers the texts under it and the cell that holds several', () => {
  const element = (text: string, y: number, sourceId = '', height = 0.02) => ({ text, boundingBox: { x: 0.1, y, width: 0.2, height }, lineNumber: 0, ...(sourceId ? { sourceId } : {}) }) as unknown as PageElements[number];
  const page = [element('line one', 0.1, 'S!A1'), element('line two', 0.13, 'S!A1'), element('B', 0.3, 'S!A2'), element('font', 0.5, 'page:1:font:x'), element('font 2', 0.6, 'page:1:font:x'), element('behind', 0.09, '', 0.1)];
  const names = (y: number) => elementsAt({ x: 0.15, y }, page).map((choice) => [choice.name, choice.elements.length]);
  assert.deepEqual([names(0.11), names(0.31), names(0.51), names(0.9)], [[['line one', 1], ['behind', 1], ['S!A1', 2]], [['B', 1]], [['font', 1]], []]);
});
