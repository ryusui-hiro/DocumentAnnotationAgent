import type { ModelId, ProviderId, ReasoningEffort } from './types';

/**
 * The single source of truth for what each selectable model accepts.
 * UI menus, request validation, settings loading and feature gates (such as
 * video) read this table instead of comparing model names.
 *
 * `source` records where each row's facts come from. Rows marked `assumed`
 * keep the behaviour this app already had; they were not re-checked against a
 * published model page.
 */

/**
 * How a model can be given a video clip.
 * - `video-read-tool`: the Responses API `video_read` tool. The clip is sent as
 *   `{ type: 'input_video_reference', file_id | video_id, execution }`, never as an
 *   inline `input_video` data URL (OpenAI documents no such content part).
 * - `none`: the model gets sampled frames as images only.
 */
export type VideoInputMode = 'none' | 'video-read-tool';

export interface ModelCapabilities {
  id: ModelId;
  label: string;
  /** Fixed `reasoning.effort` values accepted by the Responses API. */
  reasoningEfforts: readonly ReasoningEffort[];
  /** Efforts the Codex App Server accepts when its live catalog is not loaded yet. The live catalog wins when present. */
  codexReasoningEfforts: readonly ReasoningEffort[];
  defaultReasoningEffort: ReasoningEffort;
  /** `input_image` content parts (page renders). Every selectable model needs this. */
  imageInput: true;
  /** `input_audio` content parts. */
  audioInput: boolean;
  videoInput: VideoInputMode;
  /** Token limits, when documented. Undefined means unknown, not unlimited. */
  contextWindow?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  source: 'documented' | 'assumed';
}

const fixedEfforts = ['low', 'medium', 'high', 'xhigh', 'max'] as const satisfies readonly ReasoningEffort[];
const fixedEffortsWithNone = ['none', ...fixedEfforts] as const satisfies readonly ReasoningEffort[];
const codexEffortsWithUltra = [...fixedEfforts, 'ultra'] as const satisfies readonly ReasoningEffort[];

/** Ordered as the Settings menu shows them. The first entry is the default for new settings. */
export const modelCapabilityTable: readonly ModelCapabilities[] = [
  {
    // https://developers.openai.com/api/docs/models/gpt-6.3-astra (read 2026-12-14):
    // efforts low–max, no `none`; 1,050,000 context, 922,000 input, 128,000 output;
    // input text, image, audio; video only through the `video_read` tool.
    id: 'gpt-6.3-astra',
    label: 'GPT-6.3 Astra',
    reasoningEfforts: fixedEfforts,
    codexReasoningEfforts: fixedEfforts,
    defaultReasoningEffort: 'medium',
    imageInput: true,
    audioInput: true,
    videoInput: 'video-read-tool',
    contextWindow: 1_050_000,
    maxInputTokens: 922_000,
    maxOutputTokens: 128_000,
    source: 'documented',
  },
  {
    id: 'gpt-6-astra', label: 'GPT-6 Astra', reasoningEfforts: fixedEfforts, codexReasoningEfforts: fixedEfforts,
    defaultReasoningEffort: 'medium', imageInput: true, audioInput: false, videoInput: 'none', source: 'assumed',
  },
  ...([['gpt-5.6-sol', 'GPT-5.6 Sol'], ['gpt-5.6-terra', 'GPT-5.6 Terra'], ['gpt-5.6-luna', 'GPT-5.6 Luna']] as const).map(([id, label]): ModelCapabilities => ({
    id, label, reasoningEfforts: fixedEffortsWithNone, codexReasoningEfforts: codexEffortsWithUltra,
    defaultReasoningEffort: 'medium', imageInput: true, audioInput: false, videoInput: 'none', source: 'assumed',
  })),
];

export const DEFAULT_MODEL_ID: ModelId = modelCapabilityTable[0].id;
export const modelIds: readonly ModelId[] = modelCapabilityTable.map((entry) => entry.id);

export function isModelId(value: unknown): value is ModelId {
  return typeof value === 'string' && (modelIds as readonly string[]).includes(value);
}

export function modelCapabilities(model: ModelId): ModelCapabilities;
export function modelCapabilities(model: string): ModelCapabilities | undefined;
export function modelCapabilities(model: string): ModelCapabilities | undefined {
  return modelCapabilityTable.find((entry) => entry.id === model);
}

/**
 * Efforts to offer in Settings when no live Codex catalog is available.
 * `ultra` exists only on the Codex App Server.
 */
export function supportedReasoningEfforts(model: ModelId, provider: ProviderId): readonly ReasoningEffort[] {
  const capabilities = modelCapabilities(model);
  return provider === 'codex-app-server' ? capabilities.codexReasoningEfforts : capabilities.reasoningEfforts;
}

/**
 * Server-side check of a request. For Codex the live catalog decides which
 * documented efforts are valid, so `ultra` is let through there; efforts the
 * model never accepts (such as `none` on Astra models) are still refused.
 */
export function isReasoningEffortAllowed(model: ModelId, provider: ProviderId | undefined, effort: ReasoningEffort): boolean {
  const { reasoningEfforts } = modelCapabilities(model);
  if (reasoningEfforts.includes(effort)) return true;
  return provider === 'codex-app-server' && effort === 'ultra';
}

/** The saved effort when the model accepts it, otherwise the model's default. */
export function effortForModel(model: ModelId, provider: ProviderId, effort: ReasoningEffort): ReasoningEffort {
  const efforts = supportedReasoningEfforts(model, provider);
  return efforts.includes(effort) ? effort : modelCapabilities(model).defaultReasoningEffort;
}

/** Providers whose transport can carry the `video_read` tool and an uploaded clip. */
const videoProviders: ReadonlySet<string> = new Set<ProviderId>(['openai-api', 'openai-compatible']);

/**
 * Why a clip cannot be sent, or null when it can.
 * - `model`: the selected model has no video input.
 * - `provider`: the model does, but this provider does not document `video_read`
 *   (Azure OpenAI), its protocol has no video item (Codex App Server), or no
 *   model runs at all (`local-measurement`).
 * Either way the analysis still runs on sampled frames and the motion summary.
 */
export type VideoUnavailableReason = 'model' | 'provider';
export function videoUnavailableReason(model: string, provider?: string): VideoUnavailableReason | null {
  if ((modelCapabilities(model)?.videoInput ?? 'none') === 'none') return 'model';
  if (provider !== undefined && !videoProviders.has(provider)) return 'provider';
  return null;
}

/** How a video clip can reach this model through this provider. */
export function videoInputMode(model: string, provider?: string): VideoInputMode {
  return videoUnavailableReason(model, provider) ? 'none' : modelCapabilities(model)!.videoInput;
}

/** Yes/no gate for video features. Read this instead of comparing model names. */
export function modelAcceptsVideo(model: string, provider?: string): boolean {
  return videoUnavailableReason(model, provider) === null;
}

/** Models that accept video, for messages that suggest one. */
export function videoCapableModelLabels(): string[] {
  return modelCapabilityTable.filter((entry) => entry.videoInput !== 'none').map((entry) => entry.label);
}
