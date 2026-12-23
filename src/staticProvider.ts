import OpenAI, { type ClientOptions } from 'openai';
import { runIntentAnnotationWithOpenAI, type IntentAnnotationInput } from './intentAnnotation';
import { describeCapabilities, listModels, probeProviderCapabilities, runIntentAnnotation, runStructuredPrompt } from './providerAdapter';
import { loadLanguage } from './settings';
import { parseStepProposalInput, parseStepProposals, proposalLimits, stepProposalInstructions, stepProposalJsonSchema, stepProposalMessage, type StepProposal } from './stepProposals';
import type { PaperBlock, PaperPageResult } from './paperOcrTypes';
import type { AppSettings, ProviderId, TokenUsage } from './types';
import { createLocalMeasurementAdapter, createOpenAIVideoAdapter, parseVideoAnalysisRequest, runVideoAnalysis, type VideoAnalysisResult } from './videoAnalysis';

/** Supplied by the user for this session; this module never persists credentials. */
export type StaticProviderSettings = AppSettings & { apiKey: string };
export type StaticProviderTransport = { fetch?: typeof globalThis.fetch };
export type StaticIntentInput = Omit<IntentAnnotationInput, 'onBlock'> & {
  settings: StaticProviderSettings;
  onBlock?: (block: PaperBlock) => void;
};

export function normalizeStaticEndpoint(endpoint: string, provider: ProviderId): string {
  let url: URL;
  try { url = new URL(endpoint.trim()); } catch { throw new Error('Enter a valid HTTPS API endpoint in Settings.'); }
  // A model server on this computer (Ollama, LM Studio) is the one plain-HTTP case.
  const local = provider === 'openai-compatible' && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) throw new Error('Browser API endpoints must use HTTPS. Plain HTTP works only for an OpenAI-compatible server on localhost.');
  if (url.username || url.password || url.search || url.hash) throw new Error('The API endpoint must not contain credentials, query parameters, or a fragment.');
  // Accept the full request URL too, as other browser clients ask for it.
  let pathname = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses)$/, '');
  if (provider === 'azure-openai' && !pathname.endsWith('/openai/v1')) {
    pathname = pathname.endsWith('/openai') ? `${pathname}/v1` : `${pathname}/openai/v1`;
  }
  if (provider === 'openai-api' && !pathname.endsWith('/v1')) pathname += '/v1';
  url.pathname = `${pathname}/`;
  return url.toString();
}

/** Sends only standard headers, because compatible servers rarely allow the SDK's own ones in CORS, and no key when none was entered. */
function plainFetch(send: typeof globalThis.fetch, keepKey: boolean): typeof globalThis.fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    for (const name of [...headers.keys()]) if (name.startsWith('x-stainless-') || name === 'user-agent' || (name === 'authorization' && !keepKey)) headers.delete(name);
    return send(input, { ...init, headers });
  };
}

/** Explicit values prevent the SDK from falling back to environment credentials. */
export function staticClientOptions(settings: StaticProviderSettings, transport: StaticProviderTransport = {}): ClientOptions {
  if (settings.provider === 'codex-app-server') throw new Error('Codex requires an external document API server. Set its URL in Settings, or choose an API provider to run directly in this browser.');
  if (!['openai-api', 'azure-openai', 'openai-compatible'].includes(settings.provider)) throw new Error('Choose a supported API provider in Settings.');
  const apiKey = settings.apiKey?.trim();
  const compatible = settings.provider === 'openai-compatible';
  const send = transport.fetch ?? globalThis.fetch.bind(globalThis);
  if (!apiKey && !compatible) throw new Error('Enter your API key in Settings for this browser session.');
  if (settings.provider === 'azure-openai' && !settings.azureDeployment.trim()) throw new Error('Enter your Azure model deployment name in Settings.');
  return {
    // The SDK requires a value; plainFetch keeps the placeholder from being sent.
    apiKey: apiKey || 'not-set',
    baseURL: normalizeStaticEndpoint(settings.endpoint, settings.provider),
    dangerouslyAllowBrowser: true,
    organization: null,
    project: null,
    adminAPIKey: null,
    webhookSecret: null,
    maxRetries: 0,
    timeout: 240_000,
    // A provider redirect must never forward the user's key to another origin.
    fetch: compatible ? plainFetch(send, Boolean(apiKey)) : send,
    fetchOptions: { credentials: 'omit', redirect: 'error' },
  };
}

function staticModel(settings: StaticProviderSettings, model?: string): string {
  const chosen = model?.trim() || (settings.provider === 'openai-compatible' ? settings.customModel?.trim() ?? settings.model : settings.model);
  if (!chosen) throw new Error('Enter a model name in Settings.');
  return chosen;
}

function publicProviderError(error: unknown, apiKey: string): Error {
  if (error instanceof OpenAI.APIConnectionError || (error instanceof TypeError && /fetch|network|load/i.test(error.message))) {
    return new Error('The browser could not reach the API endpoint. Check the endpoint and network connection, and confirm the provider allows this site through CORS (for Ollama, set OLLAMA_ORIGINS). You can also configure an external document API server in Settings.');
  }
  if (error instanceof OpenAI.APIError) {
    if (error.status === 401 || error.status === 403) return new Error('The provider rejected the API key or this model is not permitted. Check your key and access in Settings.');
    if (error.status === 429) return new Error('The provider rate limit or quota was reached. Check your account quota, then retry.');
    if (error.status === 404 || error.status === 405) return new Error('The endpoint or model was not found. Check that the endpoint ends in /v1 and that the server has this model; for Azure, check the deployment name.');
    return new Error(`The provider rejected the request${error.status ? ` (HTTP ${error.status})` : ''}. Check that the model supports image input and structured JSON output.`);
  }
  const message = error instanceof Error ? error.message : 'The annotation request failed. Retry this page.';
  return new Error(apiKey.trim() ? message.replaceAll(apiKey.trim(), '[redacted]') : message);
}

/** Uses the same prompt, tokenizer, label constraints, and final validation as the server. */
export async function runStaticIntent(args: StaticIntentInput, transport: StaticProviderTransport = {}): Promise<PaperPageResult> {
  args.signal?.throwIfAborted();
  const settings = { ...args.settings };
  const labelRules = args.labelRules?.map(rule => ({ ...rule }));
  const options = staticClientOptions(settings, transport);
  const client = new OpenAI(options);
  const model = staticModel(settings, args.model);
  // OpenAI and Azure always have the Responses API; other servers may only speak Chat Completions.
  const annotate = settings.provider === 'openai-compatible'
    ? (input: Parameters<typeof runIntentAnnotationWithOpenAI>[0]) => runIntentAnnotation({ ...input, provider: 'openai-compatible', baseURL: options.baseURL ?? undefined })
    : runIntentAnnotationWithOpenAI;
  try {
    const result = await annotate({
      ...args,
      labelRules,
      client,
      model,
      reasoningEffort: args.reasoningEffort || settings.reasoningEffort,
      provider: settings.provider as 'openai-api' | 'azure-openai' | 'openai-compatible',
      deployment: settings.provider === 'azure-openai' ? settings.azureDeployment.trim() : undefined,
      onBlock: block => args.onBlock?.({ ...block, source: 'ai', provisional: true }),
    });
    return { ...result, status: 'complete', blocks: result.blocks.map(block => ({ ...block, source: 'ai', provisional: false })) };
  } catch (error) {
    args.signal?.throwIfAborted();
    throw publicProviderError(error, settings.apiKey);
  }
}

/** Check-step candidates in the browser: the same prompt, schema and validation as the server. */
export async function runStaticStepProposals(args: { input: unknown; settings: StaticProviderSettings; model?: string; signal?: AbortSignal }, transport: StaticProviderTransport = {}): Promise<{ steps: StepProposal[]; provider: ProviderId; model: string; usage: TokenUsage }> {
  args.signal?.throwIfAborted();
  const input = parseStepProposalInput(args.input);
  const settings = { ...args.settings };
  const options = staticClientOptions(settings, transport);
  const model = staticModel(settings, args.model);
  try {
    const { text, usage } = await runStructuredPrompt({
      client: new OpenAI(options), baseURL: options.baseURL ?? undefined, model: settings.provider === 'azure-openai' ? settings.azureDeployment.trim() : model,
      provider: settings.provider as 'openai-api' | 'azure-openai' | 'openai-compatible', reasoningEffort: settings.reasoningEffort, name: 'check_step_proposals',
      instructions: stepProposalInstructions, message: stepProposalMessage(input), schema: stepProposalJsonSchema, maxOutputTokens: proposalLimits.maxOutputTokens, signal: args.signal,
    });
    return { steps: parseStepProposals(text, input), provider: settings.provider, model, usage };
  } catch (error) {
    args.signal?.throwIfAborted();
    throw publicProviderError(error, settings.apiKey);
  }
}

/** Video analysis in the browser: the same validation, prompt and grounding as the server. */
export async function runStaticVideoAnalysis(body: Record<string, unknown>, signal?: AbortSignal, transport: StaticProviderTransport = {}): Promise<VideoAnalysisResult> {
  signal?.throwIfAborted();
  const { videoId, settings: rawSettings, model: rawModel, measureOnly, ...payload } = body;
  if (typeof videoId !== 'string' || !videoId) throw Object.assign(new Error('A video identifier is required.'), { status: 400 });
  const request = parseVideoAnalysisRequest(payload);
  const settings = { ...(rawSettings as StaticProviderSettings) };
  const model = measureOnly === true ? settings.model : staticModel(settings, typeof rawModel === 'string' ? rawModel : undefined);
  const idPrefix = `${videoId.slice(0, 40)}-${Date.now().toString(36)}`;
  if (measureOnly === true) return runVideoAnalysis(request, createLocalMeasurementAdapter({ actionLabels: request.actionLabels }), { model, signal, idPrefix });
  const client = new OpenAI(staticClientOptions(settings, transport));
  try {
    return await runVideoAnalysis(request, createOpenAIVideoAdapter({
      client, provider: settings.provider as 'openai-api' | 'azure-openai' | 'openai-compatible',
      deployment: settings.provider === 'azure-openai' ? settings.azureDeployment.trim() : undefined,
    }), { model, reasoningEffort: settings.reasoningEffort, signal, idPrefix });
  } catch (error) {
    signal?.throwIfAborted();
    throw publicProviderError(error, settings.apiKey);
  }
}

/**
 * Connection check. OpenAI and Azure only read the model list, so nothing is charged. A compatible server
 * also gets a few tiny requests, because what it accepts (image input, JSON schema) can't be looked up.
 */
export async function staticTestConnection(settings: StaticProviderSettings, model = settings.model as string, signal?: AbortSignal, transport: StaticProviderTransport = {}): Promise<{ ok: boolean; provider: ProviderId; model: string; message: string; models?: string[] }> {
  signal?.throwIfAborted();
  const snapshot = { ...settings };
  const options = staticClientOptions(snapshot, transport);
  const client = new OpenAI(options);
  try {
    if (snapshot.provider === 'openai-compatible') {
      const chosen = staticModel(snapshot, model);
      try {
        const capabilities = await probeProviderCapabilities({ client, baseURL: options.baseURL ?? undefined, model: chosen, provider: 'openai-compatible', signal });
        return { ok: capabilities.vision, provider: snapshot.provider, model: chosen, models: capabilities.models, message: describeCapabilities(capabilities, loadLanguage()) };
      } catch (error) {
        signal?.throwIfAborted();
        // A wrong model name is the usual mistake, so hand over the names the server does have.
        const models = await listModels(client, signal).catch((): string[] => []);
        if (!models.length || models.includes(chosen)) throw error;
        return { ok: false, provider: snapshot.provider, model: chosen, models, message: publicProviderError(error, snapshot.apiKey).message };
      }
    }
    await client.models.list({ signal, timeout: 20_000 });
    signal?.throwIfAborted();
    return {
      ok: true,
      provider: snapshot.provider,
      model: snapshot.provider === 'azure-openai' ? snapshot.azureDeployment.trim() : model,
      message: 'Connected to the provider. API access was verified; image annotation and the selected model are checked when you run a page.',
    };
  } catch (error) {
    signal?.throwIfAborted();
    throw publicProviderError(error, snapshot.apiKey);
  }
}
