import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAnnotation } from './embed/session';
import { changedContent, changesBetween, emptyStack, historyLimits, moveStep, pushStep, recordEdit, stepKey, versions, type EditStack } from './editHistory';
import type { PaperBlock, PaperPageResult } from './paperOcrTypes';

const block = (id: string, patch: Partial<PaperBlock> = {}): PaperBlock => ({ id, type: 'region', bbox: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 }, extractedText: '', latex: null, uncertain: false, uncertaintyReason: '', source: 'ai', ...patch });
const page = (blocks: PaperBlock[], pageNumber = 1): PaperPageResult => ({ pageNumber, sourcePageNumber: pageNumber, blocks, warnings: [], model: 'm', provider: 'p', generatedAt: '2026-01-01T00:00:00Z' });
const at = (seconds: number) => new Date(Date.UTC(2026, 0, 2) + seconds * 1000).toISOString();

test('the first answer stays readable behind a person’s edits, and typing is one revision', () => {
  const answer = block('a', { label: 'Pmup', uncertain: true, uncertaintyReason: 'blurred' }); let now = answer;
  for (const [index, label] of ['Pu', 'Pum', 'Pump'].entries()) now = recordEdit(now, { ...now, label, editedByHuman: true }, at(index));
  now = recordEdit(now, { ...now, uncertain: false, uncertaintyReason: '' }, at(60));
  const states = versions(now, page([])); assert.deepEqual(states.map((state) => [state.by, state.block.label, state.block.uncertain, Boolean(state.block.editedByHuman)]), [['ai', 'Pmup', true, false], ['person', 'Pump', true, true], ['person', 'Pump', false, true]]);
  assert.equal(states[0]!.at, '2026-01-01T00:00:00Z'); assert.deepEqual(states[0]!.block, answer); assert.deepEqual(changedContent(states[0]!.block, now), ['label']);
  const back = recordEdit(answer, { ...answer, label: 'x' }, at(0)); assert.equal(recordEdit(back, { ...back, label: 'Pmup' }, at(1)).revisions, undefined);
});

test('a long history keeps its first state', () => {
  let now = block('a', { label: '0' }); for (let index = 1; index <= historyLimits.revisions + 20; index += 1) now = recordEdit(now, { ...now, label: String(index), ...(index === 3 ? { note: 'n' } : {}) }, at(index * 60));
  assert.equal(now.revisions!.length, historyLimits.revisions); assert.deepEqual([versions(now)[0]!.block.label, versions(now)[0]!.block.note, versions(now).at(-1)!.block.label], ['0', undefined, String(historyLimits.revisions + 20)]);
});

test('saved revisions are read back, and a damaged one is refused', () => {
  const now = recordEdit(block('a', { shape: { kind: 'arrow', points: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.3 }] } }), block('a', { bbox: { x: 0.5, y: 0.5, width: 0.1, height: 0.1 }, label: 'L' }), at(0));
  assert.deepEqual(parseAnnotation(JSON.parse(JSON.stringify(now))).revisions, JSON.parse(JSON.stringify(now.revisions)));
  for (const was of [{ bbox: { x: 2, y: 0, width: 1, height: 1 } }, { type: 'script' }, { shape: { kind: 'arrow', points: [] } }]) assert.throws(() => parseAnnotation({ ...now, revisions: [{ by: 'person', at: at(0), was }] }));
  assert.throws(() => parseAnnotation({ ...now, revisions: [{ by: 'nobody', at: at(0), was: {} }] }));
});

test('undo and redo cover adding, editing and deleting, around a run that replaced the page', () => {
  let pages = [page([block('a'), block('b'), block('c')]), page([block('d')], 2)]; let stack: EditStack = emptyStack; const states = [pages];
  const step = (next: PaperPageResult[], seconds: number) => { const changes = changesBetween(pages, next); stack = pushStep(stack, { kind: 'edit', key: stepKey(changes), at: seconds * 1000, changes }); pages = next; states.push(next); };
  const on = (change: (blocks: PaperBlock[]) => PaperBlock[]) => pages.map((item) => item.pageNumber === 1 ? { ...item, blocks: change(item.blocks) } : item);
  step(on((blocks) => [...blocks, block('new', { source: 'manual' })]), 0); step(on((blocks) => blocks.map((item) => item.id === 'b' ? { ...item, label: 'B' } : item)), 10); step(on((blocks) => blocks.filter((item) => item.id !== 'a' && item.id !== 'c')), 20);
  for (const expected of [2, 1, 0]) { pages = moveStep(pages, stack.done[expected]!, 'undo'); assert.deepEqual(pages, states[expected]); }
  for (const expected of [0, 1, 2]) { pages = moveStep(pages, stack.done[expected]!, 'redo'); assert.deepEqual(pages, states[expected + 1]); }
  const rerun = [page([{ ...block('b', { label: 'B' }), run: { provider: 'p', model: 'old', generatedAt: '' } }, block('z')])];
  assert.deepEqual(moveStep(rerun, stack.done[1]!, 'undo')[0]!.blocks.map((item) => [item.id, item.label, item.run?.model]), [['b', undefined, 'old'], ['z', undefined, undefined]]);
});

test('typing joins into one step, and a new step clears redo', () => {
  const from = [page([block('a')])]; const typed = (label: string, base = from) => base.map((item) => ({ ...item, blocks: item.blocks.map((entry) => ({ ...entry, label })) }));
  const one = changesBetween(from, typed('P')); const two = changesBetween(typed('P'), typed('Pu', typed('P'))); let stack = pushStep({ done: [], undone: [{ kind: 'edit', key: '', at: 0, changes: one }] }, { kind: 'edit', key: stepKey(one), at: 0, changes: one });
  stack = pushStep(stack, { kind: 'edit', key: stepKey(two), at: 900, changes: two }); assert.deepEqual([stack.done.length, stack.undone.length], [1, 0]); assert.deepEqual(moveStep(typed('Pu'), stack.done[0]!, 'undo'), from);
  assert.equal(pushStep(stack, { kind: 'edit', key: stepKey(two), at: 9000, changes: two }).done.length, 2);
});
