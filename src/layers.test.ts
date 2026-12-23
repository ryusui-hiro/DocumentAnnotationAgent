import assert from 'node:assert/strict';
import test from 'node:test';
import { hiddenBlocks, layerOf, type Layer } from './layers';
import type { PaperBlock } from './paperOcrTypes';

const block = (id: string, patch: Partial<PaperBlock> = {}): PaperBlock => ({ id, type: 'region', bbox: { x: 0, y: 0, width: 0.1, height: 0.1 }, extractedText: '', latex: null, uncertain: false, uncertaintyReason: '', source: 'ai', ...patch });

test('every annotation is on one layer and doubt comes first', () => {
  assert.deepEqual([block('a'), block('a', { editedByHuman: true }), block('a', { source: 'manual', editedByHuman: true }), block('a', { source: 'manual', uncertain: true }), block('a', { provisional: true }), block('a', { source: 'recipe' })].map(layerOf), ['candidate', 'approved', 'manual', 'warning', 'warning', 'candidate']);
});

test('a hidden end takes its relation along, and a selected annotation stays', () => {
  const blocks = [block('ai'), block('mine', { source: 'manual' }), block('line', { source: 'manual', link: { from: 'mine', to: 'ai' } })]; const hide = (layers: Layer[], selected: string[] = []) => [...hiddenBlocks(blocks, new Set(layers), selected)];
  assert.deepEqual([hide(['source']), hide(['candidate']), hide(['candidate'], ['ai']), hide(['candidate'], ['line']), hide(['manual'])], [[], ['ai', 'line'], [], ['ai'], ['mine', 'line']]);
});
