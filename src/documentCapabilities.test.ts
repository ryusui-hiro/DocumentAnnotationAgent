import assert from 'node:assert/strict';
import test from 'node:test';
import { documentCapabilities } from './documentCapabilities';

test('the view states what is missing instead of assuming a link to the original', () => {
  const server = { name: 'document-svg', version: '2.3.0' }; const browser = { name: 'astra-browser-preview', version: '1' };
  const of = (fileType: string, converter?: typeof server) => { const { layout, elements, motion } = documentCapabilities({ fileType, converter, demo: false }); return [layout, elements, motion]; };
  assert.deepEqual(of('xlsx', server), ['original', 'ids', 'still']); assert.deepEqual(of('pptx', browser), ['reflowed', 'text', 'still']);
  assert.deepEqual(of('pdf', browser), ['picture', 'none', 'still']); assert.deepEqual(of('PNG', server), ['picture', 'none', 'still']); assert.deepEqual(of('pdf'), ['original', 'none', 'still']);
});
