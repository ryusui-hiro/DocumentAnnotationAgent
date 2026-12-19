import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmBlocks, matchSnippet, moveBox, resizeBox, restoreBlock, revertBlocks, searchAnnotations } from './annotationEditing';
import type { PaperBlock, PaperPageResult } from './paperOcrTypes';

const block = (id: string, extra: Partial<PaperBlock> = {}): PaperBlock => ({ id, type: 'region', bbox: { x: .1, y: .2, width: .3, height: .1 }, extractedText: '', latex: null, uncertain: false, uncertaintyReason: '', ...extra });
const page = (pageNumber: number, blocks: PaperBlock[]): PaperPageResult => ({ pageNumber, sourcePageNumber: pageNumber, blocks, warnings: [], model: '', provider: '', generatedAt: '' });
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);

test('search finds annotations on every page in page order, once per block', () => {
  const pages = [
    page(3, [block('c', { note: 'Revenue grew 12%' })]),
    page(1, [block('a', { label: 'Revenue', note: 'revenue again' }), block('b', { extractedText: 'Costs' })]),
  ];
  const matches = searchAnnotations(pages, 'revenue');
  assert.deepEqual(matches.map((item) => [item.pageNumber, item.block.id, item.field, item.index]), [[1, 'a', 'label', 0], [3, 'c', 'note', 0]]);
});

test('search ignores case and full-width differences and returns nothing for a blank query', () => {
  const pages = [page(1, [block('a', { extractedText: 'ＡＢＣ株式会社の売上' }), block('b', { latex: 'E = mc^2' })])];
  assert.deepEqual(searchAnnotations(pages, 'abc').map((item) => item.block.id), ['a']);
  assert.deepEqual(searchAnnotations(pages, 'MC^2').map((item) => item.field), ['latex']);
  assert.deepEqual(searchAnnotations(pages, '   '), []);
});

test('snippets centre on the hit and mark trimmed text', () => {
  const text = `${'x'.repeat(60)} needle ${'y'.repeat(60)}`;
  const snippet = matchSnippet(text, 'needle', 10);
  assert.ok(snippet.startsWith('…') && snippet.endsWith('…'));
  assert.ok(snippet.includes('needle'));
  assert.equal(matchSnippet('short\n text', 'short'), 'short text');
});

test('moving keeps the whole box on the page', () => {
  const moved = moveBox({ x: .8, y: .05, width: .3, height: .1 }, .5, -.5);
  close(moved.x, .7); close(moved.y, 0); close(moved.width, .3); close(moved.height, .1);
  const inside = moveBox({ x: .1, y: .2, width: .3, height: .1 }, .1, .1);
  close(inside.x, .2); close(inside.y, .3);
});

test('resizing keeps the opposite corner fixed, stays on the page and never collapses', () => {
  const box = { x: .2, y: .2, width: .4, height: .4 };
  const grown = resizeBox(box, 'se', .1, .1);
  close(grown.x, .2); close(grown.y, .2); close(grown.width, .5); close(grown.height, .5);
  const nw = resizeBox(box, 'nw', -.5, -.5);
  close(nw.x, 0); close(nw.y, 0); close(nw.width, .6); close(nw.height, .6);
  const collapsed = resizeBox(box, 'ne', -1, 1, .01);
  close(collapsed.x, .2); close(collapsed.width, .01); close(collapsed.y + collapsed.height, .6); close(collapsed.height, .01);
  const past = resizeBox(box, 'sw', .9, 0, .01);
  close(past.x + past.width, .6); close(past.width, .01);
});

test('undo puts a deleted block back at its old position', () => {
  const original = page(1, [block('a'), block('b'), block('c')]);
  const removed = { ...original, blocks: original.blocks.filter((item) => item.id !== 'b') };
  assert.deepEqual(restoreBlock(removed, original.blocks[1], 1).blocks.map((item) => item.id), ['a', 'b', 'c']);
  assert.deepEqual(restoreBlock({ ...removed, blocks: [] }, original.blocks[1], 5).blocks.map((item) => item.id), ['b']);
  assert.equal(restoreBlock(original, original.blocks[1], 1), original);
});

test('bulk confirm clears review flags only on the listed blocks, and revert restores them', () => {
  const original = page(1, [block('a', { uncertain: true, uncertaintyReason: 'Low contrast' }), block('b', { provisional: true }), block('c', { uncertain: true })]);
  const confirmed = confirmBlocks(original, new Set(['a', 'b']));
  assert.deepEqual(confirmed.blocks.map((item) => [item.id, item.uncertain, Boolean(item.provisional), item.uncertaintyReason]), [['a', false, false, ''], ['b', false, false, ''], ['c', true, false, '']]);
  assert.ok(confirmed.blocks[0].editedByHuman && !confirmed.blocks[2].editedByHuman);
  const afterDelete = { ...confirmed, blocks: confirmed.blocks.filter((item) => item.id !== 'b') };
  const reverted = revertBlocks(afterDelete, original.blocks.slice(0, 2));
  assert.deepEqual(reverted.blocks.map((item) => item.id), ['a', 'c']);
  assert.deepEqual(reverted.blocks[0], original.blocks[0]);
});
