import assert from 'node:assert/strict';
import OpenAI from 'openai';
import test from 'node:test';
import {
  ModelTextFilter, applyProviderFailure, classifyProviderError, cleanModelJson, defaultProfile, describeCapabilities, forgetProfiles,
  probeProviderCapabilities, profileCacheKey, rememberedProfile, runIntentAnnotation, withProviderDegradation, type ProviderClient, type ProviderProfile,
} from './providerAdapter';
import type { IntentAnnotationBlock } from './intentAnnotation';

const block = { type: 'region', label: 'Deadline', note: 'Payment due date.', bbox: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 }, extractedText: 'Due 30 days after invoice', latex: null, uncertain: false, uncertaintyReason: '' };
const finalJson = JSON.stringify({ blocks: [block], warnings: [] });
const input = { imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=', instruction: 'Mark every deadline as Deadline.', pageNumber: 1, model: 'qwen2.5vl:7b' as string, labelRules: [{ name: 'Deadline', description: 'A date something is due.' }] };
const apiError = (status: number, message: string) => Object.assign(new Error(message), { status });

async function* chunks(text: string, size = 7, usage = true) {
  for (let offset = 0; offset < text.length; offset += size) yield { choices: [{ delta: { content: text.slice(offset, offset + size) }, finish_reason: null }] };
  yield { choices: [{ delta: {}, finish_reason: 'stop' }], ...(usage ? { usage: { prompt_tokens: 900, completion_tokens: 120, total_tokens: 1020 } } : {}) };
}

/** A fake OpenAI-compatible server whose behaviour is a list of responses per call. */
function fakeClient(script: { responses?: Array<unknown>; chat?: Array<unknown>; models?: string[] }, requests: Array<Record<string, unknown>> = []): ProviderClient {
  const next = (list: Array<unknown> | undefined) => {
    const value = list?.shift();
    if (value instanceof Error) throw value;
    if (value === undefined) throw new Error('Unexpected request in fake provider.');
    return value;
  };
  return {
    models: { list: async () => ({ async *[Symbol.asyncIterator]() { for (const id of script.models ?? []) yield { id }; } }) },
    responses: {
      create: async (body: Record<string, unknown>) => { requests.push({ kind: 'responses', ...body }); return next(script.responses); },
      stream: (body: Record<string, unknown>) => { requests.push({ kind: 'responses-stream', ...body }); const value = next(script.responses); return value; },
    },
    chat: { completions: { create: async (body: Record<string, unknown>) => { requests.push({ kind: 'chat', ...body }); return next(script.chat); } } },
  } as unknown as ProviderClient;
}

test.beforeEach(() => forgetProfiles());

test('errors map to the exact feature to drop, and each fallback is applied once', () => {
  const responses = defaultProfile('openai-compatible');
  assert.equal(responses.transport, 'responses');
  assert.equal(classifyProviderError(apiError(404, '404 page not found'), responses), 'no-responses', 'Ollama answers /v1/responses with a plain 404');
  assert.equal(classifyProviderError(apiError(404, "model 'nope' not found"), { ...responses, transport: 'chat' }), 'fatal');
  assert.equal(classifyProviderError(apiError(404, '404 page not found'), responses, 'responses'), 'fatal', 'a forced transport never switches');
  assert.equal(classifyProviderError(apiError(400, 'Unrecognized request argument supplied: reasoning'), { ...responses, reasoning: true }), 'no-reasoning');
  const chat = applyProviderFailure(responses, 'no-responses');
  assert.deepEqual([chat.transport, chat.structuredOutput, chat.reasoning], ['chat', 'json_schema', false]);
  assert.equal(classifyProviderError(apiError(400, 'response_format json_schema is not supported by this model'), chat), 'no-json-schema');
  const jsonObject = applyProviderFailure(chat, 'no-json-schema');
  assert.equal(classifyProviderError(apiError(400, 'invalid response_format'), jsonObject), 'no-json-object');
  assert.equal(classifyProviderError(apiError(400, 'invalid response_format'), applyProviderFailure(jsonObject, 'no-json-object')), 'fatal');
  assert.equal(classifyProviderError(apiError(400, 'stream_options is not supported'), chat), 'no-stream-usage');
  assert.equal(classifyProviderError(apiError(400, 'This model does not support image input'), chat), 'no-vision');
  assert.equal(classifyProviderError(apiError(500, 'internal'), chat), 'fatal');
  assert.equal(classifyProviderError(apiError(401, 'bad key'), responses), 'fatal');
});

test('degradation retries with weaker profiles, remembers the winner, and never loops on a repeated failure', async () => {
  const seen: ProviderProfile[] = [];
  const outcome = await withProviderDegradation({ key: 'k', profile: defaultProfile('openai-compatible'), attempt: async (profile) => {
    seen.push(profile);
    if (profile.transport === 'responses') throw apiError(404, '404 page not found');
    if (profile.structuredOutput === 'json_schema') throw apiError(400, 'response_format.type json_schema unsupported');
    return 'ok';
  } });
  assert.equal(outcome.result, 'ok');
  assert.deepEqual(seen.map((profile) => `${profile.transport}/${profile.structuredOutput}`), ['responses/json_schema', 'chat/json_schema', 'chat/json_object']);
  assert.deepEqual(rememberedProfile('k'), outcome.profile);
  let calls = 0;
  await assert.rejects(withProviderDegradation({ key: 'loop', profile: defaultProfile('openai-compatible'), attempt: async () => { calls += 1; throw apiError(404, '404 page not found'); } }), /page not found/);
  assert.equal(calls, 2, 'the same fallback is not applied twice');
  assert.equal(rememberedProfile('loop'), undefined);
});

test('a browser CORS failure on /responses falls back to chat, and a server that is really down is reported', async () => {
  const blocked = () => new OpenAI.APIConnectionError({ message: 'Failed to fetch' });
  const client = fakeClient({ responses: [blocked()], chat: [chunks(finalJson)] });
  assert.equal((await runIntentAnnotation({ ...input, client, provider: 'openai-compatible' })).blocks.length, 1);
  forgetProfiles();
  const down = fakeClient({ responses: [blocked()], chat: [blocked()] });
  await assert.rejects(runIntentAnnotation({ ...input, client: down, provider: 'openai-compatible' }), OpenAI.APIConnectionError);
  assert.equal(classifyProviderError(new OpenAI.APIConnectionTimeoutError(), defaultProfile('openai-compatible')), 'fatal', 'a slow model is not sent the page twice');
});

test('text filter streams JSON through think blocks and fences; cleaner extracts the object for final parsing', () => {
  const filter = new ModelTextFilter();
  const forwarded = ['<thi', 'nk>plan {"blocks": []}</thi', 'nk>\n```json\n{"blocks":[', ']}\n```'].map((delta) => filter.push(delta)).join('');
  assert.equal(forwarded, '{"blocks":[]}\n```');
  assert.equal(cleanModelJson('<think>x</think>\n```json\n{"blocks":[]}\n```'), '{"blocks":[]}');
  assert.equal(cleanModelJson('Sure! {"a":1} done'), '{"a":1}');
  assert.equal(cleanModelJson('<think>still thinking'), '');
  assert.equal(new ModelTextFilter().push('{"a":'), '{"a":', 'plain JSON passes untouched');
});

test('chat completions fallback streams provisional regions, validates the final object and records usage', async () => {
  const requests: Array<Record<string, unknown>> = [];
  const client = fakeClient({ responses: [apiError(404, '404 page not found')], chat: [chunks(`<think>Look for dates.</think>\n\`\`\`json\n${finalJson}\n\`\`\``)] }, requests);
  const streamed: IntentAnnotationBlock[] = [];
  const result = await runIntentAnnotation({ ...input, client, baseURL: 'http://127.0.0.1:11434/v1', provider: 'openai-compatible', onBlock: (value) => streamed.push(value) });
  assert.equal(streamed.length, 1, 'a region streamed before the final object');
  assert.equal(result.blocks[0]?.label, 'Deadline');
  assert.equal(result.provider, 'openai-compatible');
  assert.deepEqual(result.usage, { inputTokens: 900, outputTokens: 120, reasoningTokens: 0, cachedInputTokens: 0, totalTokens: 1020 });
  const chat = requests.find((request) => request.kind === 'chat')!;
  assert.equal((chat.response_format as { type: string }).type, 'json_schema');
  assert.equal(chat.stream, true);
  assert.equal(chat.temperature, 0);
  assert.deepEqual(chat.stream_options, { include_usage: true });
  assert.equal(rememberedProfile(profileCacheKey('http://127.0.0.1:11434/v1/', input.model))?.transport, 'chat');
  const second = fakeClient({ chat: [chunks(finalJson)] }, requests);
  await runIntentAnnotation({ ...input, client: second, baseURL: 'http://127.0.0.1:11434/v1', provider: 'openai-compatible' });
  assert.equal(requests.filter((request) => request.kind === 'responses-stream').length, 1, 'the remembered profile skips the failed Responses attempt');
});

test('an invalid final answer gets one repair round, and a forced chat transport never touches /responses', async () => {
  const requests: Array<Record<string, unknown>> = [];
  const client = fakeClient({ chat: [chunks('{"blocks":[{"type":"region"', 7, false), { choices: [{ message: { content: finalJson } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }] }, requests);
  const result = await runIntentAnnotation({ ...input, client, provider: 'openai-compatible', transport: 'chat' });
  assert.equal(result.blocks.length, 1);
  assert.equal(requests.length, 2);
  assert.equal(requests[1]!.stream, undefined, 'the repair request is a plain completion');
  assert.match(String((requests[1]!.messages as Array<{ content: unknown }>).at(-1)!.content), /not valid/);
  assert.equal(result.usage.totalTokens, 15);
  const truncated = fakeClient({ chat: [(async function* () { yield { choices: [{ delta: { content: '{"blocks":[' }, finish_reason: 'length' }] }; })()] });
  await assert.rejects(runIntentAnnotation({ ...input, client: truncated, provider: 'openai-compatible', transport: 'chat' }), /ran out of output tokens/);
});

test('capability probe lists models, finds the working request shape and reports missing vision', async () => {
  const client = fakeClient({ models: ['qwen2.5vl:7b', 'llama3.2:3b'], responses: [apiError(404, '404 page not found')], chat: [apiError(400, 'response_format json_schema not supported'), { choices: [{ message: { content: '```json\n{"ready": true}\n```' } }] }] });
  const capabilities = await probeProviderCapabilities({ client, baseURL: 'http://127.0.0.1:11434/v1', model: 'qwen2.5vl:7b', provider: 'openai-compatible' });
  assert.deepEqual(capabilities, { model: 'qwen2.5vl:7b', transport: 'chat', structuredOutput: 'json_object', vision: true, reasoning: false, models: ['llama3.2:3b', 'qwen2.5vl:7b'] });
  assert.match(describeCapabilities(capabilities, 'ja'), /Chat Completions · JSONモード/);
  assert.match(describeCapabilities(capabilities, 'en'), /image input OK/);
  const textOnly = fakeClient({ responses: [apiError(404, '404 page not found')], chat: [apiError(400, 'this model does not support images'), { choices: [{ message: { content: '{"ready":true}' } }] }] });
  const noVision = await probeProviderCapabilities({ client: textOnly, model: 'llama3.2:3b', provider: 'openai-compatible' });
  assert.equal(noVision.vision, false);
  assert.match(describeCapabilities(noVision, 'en'), /no image input/);
  const cloud = fakeClient({ responses: [{ output_text: '{"ready":true}' }] });
  const openai = await probeProviderCapabilities({ client: cloud, model: 'gpt-6-astra', provider: 'openai-api' });
  assert.deepEqual([openai.transport, openai.structuredOutput, openai.reasoning, openai.vision], ['responses', 'json_schema', true, true]);
});
