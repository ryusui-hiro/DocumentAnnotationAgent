import test from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { annotateWithOpus, opusModel } from './anthropicAnnotation';

const args = {
  imageDataUrl: 'data:image/png;base64,AAAA', instruction: 'Mark total', pageNumber: 1, sourcePageNumber: 8,
  labelRules: [{ name: 'Total', description: 'Total due' }],
};
const block = {
  type: 'text', label: 'Total', note: '', extractedText: '110', latex: null, uncertain: false,
  uncertaintyReason: '', bbox: { x: 0.1, y: 0.2, width: 0.2, height: 0.1 },
};

function fixture(stop: string, label = 'Total') {
  const text = JSON.stringify({ blocks: [{ ...block, label }], warnings: [] });
  const events = [
    { type: 'message_start', message: { type: 'message', role: 'assistant', model: opusModel, content: [], usage: { input_tokens: 50, cache_read_input_tokens: 10, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ...[text.slice(0, 40), text.slice(40)].map(part => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } })),
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 12 } },
    { type: 'message_stop' },
  ];
  return new Anthropic({ apiKey: 'fixture', maxRetries: 0, fetch: async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, opusModel);
    assert.equal(body.messages[0].content[0].source.data, 'AAAA');
    const schema = body.output_config.format.schema;
    const item = schema.properties.blocks.items;
    const region = item.$ref ? schema.$defs[item.$ref.split('/').pop()] : item;
    assert.deepEqual(region.properties.label.enum, ['Total']);
    return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });
  } });
}

test('Opus streams validated page regions and counts cache reads', async () => {
  const seen: unknown[] = [];
  const result = await annotateWithOpus({ ...args, onBlock: value => seen.push(value) }, fixture('end_turn'));
  assert.equal(result.sourcePageNumber, 8);
  assert.equal(result.provider, 'anthropic');
  assert.equal(result.usage.totalTokens, 72);
  assert.deepEqual(seen, result.blocks);
  assert.equal(result.blocks[0].label, 'Total');
});

test('Opus rejects truncated results and labels outside the supplied rules', async () => {
  await assert.rejects(annotateWithOpus(args, fixture('max_tokens')), /did not return valid/);
  await assert.rejects(annotateWithOpus(args, fixture('end_turn', 'Subtotal')), /did not return valid/);
});
