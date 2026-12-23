// Browser-safe provider adapter: speaks the OpenAI Responses API when a provider has it and degrades,
// step by step, to Chat Completions with weaker structured-output guarantees for local servers such as
// Ollama, LM Studio, vLLM and llama.cpp. Every degraded step still ends in the same strict schema check.
import OpenAI from 'openai';
import {
  IntentBlockStream, createIntentAnnotationOutputSchema, intentAnnotationPrompt, parseIntentAnnotationOutput, runIntentAnnotationWithOpenAI,
  streamCallbacks, validateInput, zeroUsage, type IntentAnnotationInput, type IntentAnnotationResult, type IntentAnnotationUsage,
} from './intentAnnotation';
import { DEFAULT_MODEL_ID } from './modelCapabilities';

export type ProviderTransport = 'auto' | 'responses' | 'chat';
export type StructuredOutputMode = 'json_schema' | 'json_object' | 'prompt';
export type ApiProviderId = 'openai-api' | 'azure-openai' | 'openai-compatible';

/** How requests to one endpoint + model are shaped. Learned once, then reused for the session. */
export type ProviderProfile = {
  transport: 'responses' | 'chat';
  structuredOutput: StructuredOutputMode;
  reasoning: boolean;
  streamUsage: boolean;
  temperature: boolean;
  maxTokens: boolean;
};

export type ProviderCapabilities = {
  model: string;
  transport: ProviderProfile['transport'];
  structuredOutput: StructuredOutputMode;
  vision: boolean;
  reasoning: boolean;
  models: string[];
};

export type ProviderFailure = 'no-responses' | 'no-json-schema' | 'no-json-object' | 'no-reasoning' | 'no-stream-usage' | 'no-temperature' | 'no-max-tokens' | 'no-vision' | 'fatal';

/** The subset of the OpenAI SDK client the adapter touches; tests pass hand-written fakes. */
export type ProviderClient = Pick<OpenAI, 'responses' | 'chat' | 'models'>;

export function defaultProfile(provider: ApiProviderId, transport: ProviderTransport = 'auto'): ProviderProfile {
  const chat = transport === 'chat';
  return { transport: chat ? 'chat' : 'responses', structuredOutput: 'json_schema', reasoning: !chat && provider !== 'openai-compatible' ? true : !chat, streamUsage: true, temperature: true, maxTokens: true };
}

const profiles = new Map<string, ProviderProfile>();
export const profileCacheKey = (baseURL: string | undefined, model: string) => `${(baseURL ?? '').replace(/\/+$/, '')}|${model}`;
export function rememberedProfile(key: string) { return profiles.get(key); }
export function forgetProfiles() { profiles.clear(); }

function errorStatus(error: unknown): number {
  if (!error || typeof error !== 'object') return 0;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' ? status : 0;
}
function errorText(error: unknown): string {
  if (!error || typeof error !== 'object') return String(error ?? '');
  const value = error as { message?: unknown; error?: unknown };
  const nested = value.error && typeof value.error === 'object' ? JSON.stringify(value.error) : typeof value.error === 'string' ? value.error : '';
  return `${typeof value.message === 'string' ? value.message : ''} ${nested}`.toLowerCase();
}

/** Decide which request feature a provider rejected, so the next attempt can drop exactly that feature. */
export function classifyProviderError(error: unknown, profile: ProviderProfile, transport: ProviderTransport = 'auto'): ProviderFailure {
  const status = errorStatus(error);
  const text = errorText(error);
  const canSwitchTransport = profile.transport === 'responses' && transport !== 'responses';
  // A server without /responses often answers it without CORS headers. The browser then reports a
  // connection error instead of the 404, so try Chat Completions before calling the server unreachable.
  if (canSwitchTransport && error instanceof OpenAI.APIConnectionError && !(error instanceof OpenAI.APIConnectionTimeoutError)) return 'no-responses';
  if (status === 404 || status === 405 || status === 501) {
    if (/model/.test(text) && !/responses/.test(text) && !(status === 404 && /page not found/.test(text))) return 'fatal';
    return canSwitchTransport ? 'no-responses' : 'fatal';
  }
  if (status === 400 || status === 422 || status === 415) {
    if (profile.reasoning && /reasoning/.test(text)) return 'no-reasoning';
    if (profile.streamUsage && /stream_options/.test(text)) return 'no-stream-usage';
    if (profile.temperature && /temperature/.test(text)) return 'no-temperature';
    if (profile.maxTokens && /max_tokens|max_completion_tokens|max_output_tokens/.test(text)) return 'no-max-tokens';
    if (/image|vision|multimodal|input_image|image_url/.test(text)) return 'no-vision';
    if (/json_schema|response_format|text\.format|structured|schema|json_object/.test(text)) {
      if (profile.transport === 'responses') return canSwitchTransport ? 'no-responses' : 'fatal';
      if (profile.structuredOutput === 'json_schema') return 'no-json-schema';
      if (profile.structuredOutput === 'json_object') return 'no-json-object';
      return 'fatal';
    }
    if (canSwitchTransport) return 'no-responses';
  }
  return 'fatal';
}

export function applyProviderFailure(profile: ProviderProfile, failure: ProviderFailure): ProviderProfile {
  switch (failure) {
    case 'no-responses': return { ...profile, transport: 'chat', structuredOutput: 'json_schema', reasoning: false };
    case 'no-json-schema': return { ...profile, structuredOutput: 'json_object' };
    case 'no-json-object': return { ...profile, structuredOutput: 'prompt' };
    case 'no-reasoning': return { ...profile, reasoning: false };
    case 'no-stream-usage': return { ...profile, streamUsage: false };
    case 'no-temperature': return { ...profile, temperature: false };
    case 'no-max-tokens': return { ...profile, maxTokens: false };
    default: return profile;
  }
}

/**
 * Run `attempt` with the current profile and retry with a weaker profile whenever the provider rejects a
 * feature. Each failure kind is applied at most once, so a misclassified error cannot loop.
 */
export async function withProviderDegradation<T>(args: { key: string; profile: ProviderProfile; transport?: ProviderTransport; signal?: AbortSignal; attempt: (profile: ProviderProfile) => Promise<T> }): Promise<{ result: T; profile: ProviderProfile }> {
  let profile = profiles.get(args.key) ?? args.profile;
  const applied = new Set<ProviderFailure>();
  for (let attempts = 0; attempts < 8; attempts += 1) {
    args.signal?.throwIfAborted();
    try {
      const result = await args.attempt(profile);
      profiles.set(args.key, profile);
      return { result, profile };
    } catch (error) {
      args.signal?.throwIfAborted();
      const failure = classifyProviderError(error, profile, args.transport);
      // Missing image support cannot be worked around, and a fallback that failed once is not tried again.
      if (failure === 'fatal' || failure === 'no-vision' || applied.has(failure)) throw Object.assign(describeFailure(failure, error), { providerProfile: profile });
      applied.add(failure);
      profile = applyProviderFailure(profile, failure);
      profiles.delete(args.key);
    }
  }
  throw new Error('The provider kept rejecting the request after every fallback. Check the model and endpoint.');
}

function describeFailure(failure: ProviderFailure, error: unknown): Error {
  if (failure === 'no-vision') return new Error('This model does not accept page images. Choose a vision-capable model (for example a *-vl, llava, gemma3 or minicpm-v model).', { cause: error });
  return error instanceof Error ? error : new Error(String(error));
}

/** Drops <think> blocks and Markdown fences some local models add around JSON, keeping streaming intact. */
export class ModelTextFilter {
  private pending = '';
  private passthrough = false;
  push(delta: string): string {
    if (this.passthrough) return delta;
    this.pending += delta;
    let text = this.pending.replace(/^\s+/u, '');
    while (/^<think>/iu.test(text)) {
      const end = text.search(/<\/think>/iu);
      if (end < 0) return '';
      text = text.slice(end + '</think>'.length).replace(/^\s+/u, '');
    }
    if (text.startsWith('```')) {
      const newline = text.indexOf('\n');
      if (newline < 0) return '';
      text = text.slice(newline + 1);
    }
    const start = text.indexOf('{');
    if (start < 0) return '';
    this.passthrough = true;
    return text.slice(start);
  }
}

export function cleanModelJson(text: string): string {
  const withoutThinking = text.replace(/<think>[\s\S]*?<\/think>/giu, '').replace(/^\s*<think>[\s\S]*$/iu, '');
  const start = withoutThinking.indexOf('{');
  const end = withoutThinking.lastIndexOf('}');
  return start >= 0 && end > start ? withoutThinking.slice(start, end + 1) : withoutThinking.trim();
}

function chatUsage(usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } | null; completion_tokens_details?: { reasoning_tokens?: number } | null } | null | undefined): IntentAnnotationUsage {
  if (!usage) return zeroUsage();
  return { inputTokens: usage.prompt_tokens ?? 0, outputTokens: usage.completion_tokens ?? 0, reasoningTokens: usage.completion_tokens_details?.reasoning_tokens ?? 0, cachedInputTokens: usage.prompt_tokens_details?.cached_tokens ?? 0, totalTokens: usage.total_tokens ?? 0 };
}

function chatResponseFormat(mode: StructuredOutputMode, schema: Record<string, unknown>, name = 'intent_annotation') {
  if (mode === 'json_schema') return { type: 'json_schema' as const, json_schema: { name, strict: true, schema } };
  if (mode === 'json_object') return { type: 'json_object' as const };
  return undefined;
}

function chatInstructions(args: IntentAnnotationInput, mode: StructuredOutputMode, schema: Record<string, unknown>) {
  return withSchemaText(intentAnnotationPrompt(args.instruction, args.labelRules), mode, schema);
}

function withSchemaText(prompt: string, mode: StructuredOutputMode, schema: Record<string, unknown>) {
  if (mode === 'json_schema') return prompt;
  return `${prompt}\n\nOutput format: respond with exactly one JSON object that matches this JSON Schema, with no prose, no Markdown fences and no explanations before or after it:\n${JSON.stringify(schema)}`;
}

type ChatArgs = IntentAnnotationInput & { client: ProviderClient; deployment?: string; provider: ApiProviderId; profile: ProviderProfile };

/** Chat Completions path for providers without the Responses API. Streams provisional regions through the same scanner. */
export async function runIntentAnnotationWithChat(args: ChatArgs): Promise<IntentAnnotationResult> {
  validateInput(args);
  const model = args.deployment || args.model || DEFAULT_MODEL_ID;
  const schema = createIntentAnnotationOutputSchema(args.labelRules) as Record<string, unknown>;
  const onBlock = streamCallbacks(args);
  const scanner = new IntentBlockStream(args.pageNumber, onBlock, args.labelRules);
  const filter = new ModelTextFilter();
  const base = {
    model,
    ...(args.profile.temperature ? { temperature: 0 } : {}),
    ...(args.profile.maxTokens ? { max_tokens: 12000 } : {}),
    ...(chatResponseFormat(args.profile.structuredOutput, schema) ? { response_format: chatResponseFormat(args.profile.structuredOutput, schema) } : {}),
  };
  const messages = [
    { role: 'system' as const, content: chatInstructions(args, args.profile.structuredOutput, schema) },
    { role: 'user' as const, content: [{ type: 'image_url' as const, image_url: { url: args.imageDataUrl, detail: 'high' as const } }] },
  ];
  args.onActivity?.({ phase: 'analyzing', message: 'The model is reading the page and following your instruction.' });
  const stream = await args.client.chat.completions.create({ ...base, messages, stream: true, ...(args.profile.streamUsage ? { stream_options: { include_usage: true } } : {}) }, { signal: args.signal });
  let text = '';
  let usage = zeroUsage();
  let finishReason: string | null | undefined;
  for await (const chunk of stream) {
    args.signal?.throwIfAborted();
    const choice = chunk.choices?.[0];
    const delta = choice?.delta?.content;
    if (typeof delta === 'string' && delta) { text += delta; scanner.push(filter.push(delta)); }
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    if (chunk.usage) usage = chatUsage(chunk.usage);
  }
  if (finishReason === 'length') throw new Error('The model ran out of output tokens before finishing the page. Raise the model context size or ask for a narrower selection.');
  let result: ReturnType<typeof parseIntentAnnotationOutput>;
  try {
    result = scanner.finish(cleanModelJson(text));
  } catch (error) {
    // One repair round: local models sometimes return almost-valid JSON. The repaired answer is validated again.
    args.onActivity?.({ phase: 'analyzing', message: 'The model returned invalid JSON; asking it to repair the answer.' });
    const repair = await args.client.chat.completions.create({
      ...base,
      messages: [
        ...messages,
        { role: 'assistant' as const, content: text.slice(0, 60_000) },
        { role: 'user' as const, content: `That answer was not valid for the required schema (${error instanceof Error ? error.message.slice(0, 300) : 'invalid JSON'}). Return the corrected JSON object only, with the same findings, nothing else.` },
      ],
    }, { signal: args.signal });
    const repairedText = repair.choices?.[0]?.message?.content ?? '';
    if (repair.usage) { const extra = chatUsage(repair.usage); usage = { inputTokens: usage.inputTokens + extra.inputTokens, outputTokens: usage.outputTokens + extra.outputTokens, reasoningTokens: usage.reasoningTokens + extra.reasoningTokens, cachedInputTokens: usage.cachedInputTokens + extra.cachedInputTokens, totalTokens: usage.totalTokens + extra.totalTokens }; }
    result = scanner.finish(cleanModelJson(typeof repairedText === 'string' ? repairedText : ''));
  }
  args.onActivity?.({ phase: 'complete', message: 'Final annotations are ready.' });
  return { pageNumber: args.pageNumber, sourcePageNumber: args.sourcePageNumber ?? args.pageNumber, ...result, model: args.model || model, provider: args.provider, route: 'picture', generatedAt: new Date().toISOString(), usage };
}

export type AdapterArgs = IntentAnnotationInput & { client: ProviderClient; baseURL?: string; deployment?: string; provider: ApiProviderId; transport?: ProviderTransport };

/** Annotate a page with whichever request shape the provider accepts, remembering the working shape. */
export async function runIntentAnnotation(args: AdapterArgs): Promise<IntentAnnotationResult> {
  const transport = args.transport ?? 'auto';
  const model = args.deployment || args.model || DEFAULT_MODEL_ID;
  const key = profileCacheKey(args.baseURL, model);
  const { result } = await withProviderDegradation({
    key, transport, signal: args.signal, profile: defaultProfile(args.provider, transport),
    attempt: (profile) => profile.transport === 'responses'
      ? runIntentAnnotationWithOpenAI({ ...args, client: args.client as OpenAI, reasoning: profile.reasoning })
      : runIntentAnnotationWithChat({ ...args, profile }),
  });
  return result;
}

/** One text-only request with a JSON answer. The caller validates the returned text. OpenAI and Azure always use the Responses API. */
export async function runStructuredPrompt(args: { client: ProviderClient; baseURL?: string; model: string; provider: ApiProviderId; reasoningEffort?: string; name: string; instructions: string; message: string; schema: Record<string, unknown>; maxOutputTokens: number; signal?: AbortSignal }): Promise<{ text: string; usage: IntentAnnotationUsage }> {
  const { client, model, name, schema, signal } = args;
  const transport = args.provider === 'openai-compatible' ? 'auto' : 'responses';
  const truncated = () => Object.assign(new Error('The model ran out of output tokens before finishing its answer.'), { status: 502 });
  const { result } = await withProviderDegradation({
    key: profileCacheKey(args.baseURL, model), transport, signal, profile: defaultProfile(args.provider, transport),
    attempt: async (profile) => {
      if (profile.transport === 'responses') {
        const response = await client.responses.create({
          model, store: false, max_output_tokens: args.maxOutputTokens, instructions: args.instructions, input: args.message,
          ...(profile.reasoning ? { reasoning: { effort: (args.reasoningEffort || 'medium') as 'low' | 'medium' | 'high' } } : {}),
          text: { format: { type: 'json_schema', name, strict: true, schema } },
        }, { signal });
        if (response.status === 'incomplete') throw truncated();
        const usage = response.usage;
        return { text: cleanModelJson(response.output_text ?? ''), usage: usage ? { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, reasoningTokens: usage.output_tokens_details?.reasoning_tokens ?? 0, cachedInputTokens: usage.input_tokens_details?.cached_tokens ?? 0, totalTokens: usage.total_tokens } : zeroUsage() };
      }
      const format = chatResponseFormat(profile.structuredOutput, schema, name);
      const completion = await client.chat.completions.create({
        model, ...(profile.temperature ? { temperature: 0 } : {}), ...(profile.maxTokens ? { max_tokens: args.maxOutputTokens } : {}), ...(format ? { response_format: format } : {}),
        messages: [{ role: 'system', content: withSchemaText(args.instructions, profile.structuredOutput, schema) }, { role: 'user', content: args.message }],
      }, { signal });
      const choice = completion.choices?.[0];
      if (choice?.finish_reason === 'length') throw truncated();
      return { text: cleanModelJson(typeof choice?.message?.content === 'string' ? choice.message.content : ''), usage: chatUsage(completion.usage) };
    },
  });
  signal?.throwIfAborted();
  return result;
}

/** A 16×16 white PNG: enough to prove that a model accepts image input without spending real tokens. */
export const probeImageDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFElEQVR42mP4TyJgGNUwqmH4agAAr639H23ooMoAAAAASUVORK5CYII=';
const probeSchema = { type: 'object', properties: { ready: { type: 'boolean' } }, required: ['ready'], additionalProperties: false };
const probePrompt = 'Reply with the JSON object {"ready": true} and nothing else.';

async function probeOnce(client: ProviderClient, model: string, profile: ProviderProfile, withImage: boolean, signal?: AbortSignal): Promise<void> {
  let text: string;
  if (profile.transport === 'responses') {
    const response = await client.responses.create({
      model, store: false, max_output_tokens: 64,
      ...(profile.reasoning ? { reasoning: { effort: 'low' } } : {}),
      input: [{ role: 'user', content: [{ type: 'input_text', text: probePrompt }, ...(withImage ? [{ type: 'input_image' as const, image_url: probeImageDataUrl, detail: 'low' as const }] : [])] }],
      text: { format: { type: 'json_schema', name: 'ready', strict: true, schema: probeSchema } },
    }, { signal });
    text = response.output_text;
  } else {
    const format = chatResponseFormat(profile.structuredOutput, probeSchema);
    const completion = await client.chat.completions.create({
      model, ...(profile.temperature ? { temperature: 0 } : {}), ...(profile.maxTokens ? { max_tokens: 64 } : {}), ...(format ? { response_format: format } : {}),
      messages: [{ role: 'user', content: [{ type: 'text', text: profile.structuredOutput === 'json_schema' ? probePrompt : `${probePrompt} Use exactly this JSON schema: ${JSON.stringify(probeSchema)}` }, ...(withImage ? [{ type: 'image_url' as const, image_url: { url: probeImageDataUrl } }] : [])] }],
    }, { signal });
    const content = completion.choices?.[0]?.message?.content;
    text = typeof content === 'string' ? content : '';
  }
  let parsed: unknown;
  try { parsed = JSON.parse(cleanModelJson(text)); } catch { throw Object.assign(new Error('The model did not return JSON for a structured request (response_format).'), { status: 400 }); }
  if (!parsed || typeof parsed !== 'object' || typeof (parsed as { ready?: unknown }).ready !== 'boolean') throw Object.assign(new Error('The model ignored the JSON schema (response_format).'), { status: 400 });
}

export async function listModels(client: ProviderClient, signal?: AbortSignal): Promise<string[]> {
  const models = new Set<string>();
  for await (const item of await client.models.list({ signal, timeout: 20_000 })) { if (item?.id) models.add(item.id); if (models.size >= 500) break; }
  return [...models].sort();
}

/**
 * Learn what an endpoint + model can do with one to a few tiny requests, and remember the working request
 * shape for the session.
 */
export async function probeProviderCapabilities(args: { client: ProviderClient; baseURL?: string; model: string; provider: ApiProviderId; transport?: ProviderTransport; signal?: AbortSignal }): Promise<ProviderCapabilities> {
  const transport = args.transport ?? 'auto';
  const key = profileCacheKey(args.baseURL, args.model);
  let models: string[] = [];
  try {
    models = await listModels(args.client, args.signal);
  } catch (error) {
    // The model list is optional: some servers don't offer it, or don't allow it from a browser.
    if (args.signal?.aborted || error instanceof OpenAI.APIConnectionTimeoutError) throw error;
  }
  let vision = true;
  let profile: ProviderProfile;
  try {
    ({ profile } = await withProviderDegradation({ key, transport, signal: args.signal, profile: defaultProfile(args.provider, transport), attempt: (candidate) => probeOnce(args.client, args.model, candidate, true, args.signal) }));
  } catch (error) {
    if (!(error instanceof Error && /does not accept page images/.test(error.message))) throw error;
    vision = false;
    // Continue from the request shape that reached the model, so the text-only probe does not repeat earlier fallbacks.
    const reached = (error as { providerProfile?: ProviderProfile }).providerProfile ?? defaultProfile(args.provider, transport);
    ({ profile } = await withProviderDegradation({ key, transport, signal: args.signal, profile: reached, attempt: (candidate) => probeOnce(args.client, args.model, candidate, false, args.signal) }));
  }
  return { model: args.model, transport: profile.transport, structuredOutput: profile.structuredOutput, vision, reasoning: profile.reasoning, models };
}

export function describeCapabilities(capabilities: ProviderCapabilities, language: 'ja' | 'en' | 'zh-CN'): string {
  const transport = capabilities.transport === 'responses' ? 'Responses API' : 'Chat Completions';
  const output = { json_schema: { ja: 'JSONスキーマ強制', en: 'JSON schema enforced', 'zh-CN': '强制 JSON 架构' }, json_object: { ja: 'JSONモード（スキーマは検証で担保）', en: 'JSON mode (schema checked on receipt)', 'zh-CN': 'JSON 模式（接收时校验架构）' }, prompt: { ja: 'プロンプト指示のみ（検証で担保）', en: 'prompt-only JSON (checked on receipt)', 'zh-CN': '仅提示词 JSON（接收时校验）' } }[capabilities.structuredOutput][language];
  const vision = capabilities.vision ? { ja: '画像入力OK', en: 'image input OK', 'zh-CN': '支持图像输入' }[language] : { ja: '画像入力不可。ページ注釈には使えません', en: 'no image input; page annotation will not work', 'zh-CN': '不支持图像输入，无法进行页面注释' }[language];
  return `${capabilities.model} · ${transport} · ${output} · ${vision}`;
}
