import assert from 'node:assert/strict';
import test from 'node:test';
import { annotationsForAgent, applyAgentChanges, type AgentChange } from './agentShare';
import { reconcileIntentPage } from './documentWorkspaceState';
import type { PaperBlock, PaperOcrDemo } from './paperOcrTypes';

const bbox = { x: 0.1, y: 0.2, width: 0.3, height: 0.05 };
const block = (id: string, patch: Partial<PaperBlock> = {}): PaperBlock => ({ id, type: 'region', bbox, extractedText: 'source', latex: null, uncertain: false, uncertaintyReason: '', source: 'manual', ...patch });
const session = (blocks: PaperBlock[] = []) => ({
  document: { documentId: 'doc', pages: [{ pageNumber: 1 }, { pageNumber: 2 }] },
  paper: { title: 'x', sourceUrl: '', pdfUrl: '', sourcePages: [7, 8] },
  pages: blocks.length ? [{ pageNumber: 1, sourcePageNumber: 7, blocks, warnings: [], model: '', provider: '', generatedAt: '' }] : [],
  provenance: {},
}) as unknown as PaperOcrDemo;
const add = (seq: number, id: string, patch: Partial<Extract<AgentChange, { kind: 'add' }>['annotation']> = {}): AgentChange => ({ seq, kind: 'add', annotation: { id, pageNumber: 1, bbox, label: 'Fee', note: 'n', excerpt: 'quote', needsReview: false, ...patch } });

test('agent annotations land once on the right page and keep the original page number', () => {
  const once = applyAgentChanges(session(), [add(1, 'mcp-1', { pageNumber: 2, needsReview: true })], 'check it');
  assert.equal(once.pages[0]!.sourcePageNumber, 8);
  assert.deepEqual([once.pages[0]!.blocks[0]!.uncertain, once.pages[0]!.blocks[0]!.uncertaintyReason], [true, 'check it']);
  assert.equal(applyAgentChanges(once, [add(1, 'mcp-1', { pageNumber: 2 })], ''), once);
  const outside = session();
  assert.equal(applyAgentChanges(outside, [add(1, 'mcp-9', { pageNumber: 9 })], ''), outside);
});

test('an agent can remove only its own annotations that nobody edited', () => {
  const value = session([block('manual-1'), block('mcp-1', { source: 'ai', agent: true }), block('mcp-2', { source: 'ai', agent: true, editedByHuman: true })]);
  const result = applyAgentChanges(value, ['manual-1', 'mcp-1', 'mcp-2'].map((annotationId, index) => ({ seq: index + 1, kind: 'remove' as const, annotationId })), '');
  assert.deepEqual(result.pages[0]!.blocks.map((item) => item.id), ['manual-1', 'mcp-2']);
});

test('a later run in the app keeps what the agent added', () => {
  const previous = session([block('old', { source: 'ai' }), block('mcp-1', { source: 'ai', agent: true })]).pages[0]!;
  const result = reconcileIntentPage(previous, { ...previous, blocks: [block('new', { source: 'ai' })] });
  assert.deepEqual(result.blocks.map((item) => item.id), ['mcp-1', 'new']);
});

test('the shared snapshot marks unfinished results for review and stays inside the page', () => {
  const [item] = annotationsForAgent(session([block('a', { provisional: true, source: 'ai', bbox: { x: -1e-9, y: 0, width: 1.0000001, height: 0.5 } })]));
  assert.deepEqual([item!.needsReview, item!.label, item!.bbox], [true, 'region', { x: 0, y: 0, width: 1, height: 0.5 }]);
});
