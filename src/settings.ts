import { STATIC_BUILD, usesBrowserRuntime } from './runtime';
import { DEFAULT_MODEL_ID, effortForModel, isModelId, modelCapabilityTable } from './modelCapabilities';
import type { AppSettings, ModelId, ProviderId, ReasoningEffort, UsageTotals } from './types';

export const SETTINGS_STORAGE_KEY = 'annotation-studio:settings:v1';
export const API_KEY_STORAGE_KEY = 'annotation-studio:api-key:v1';
export const USAGE_STORAGE_KEY = 'annotation-studio:usage:v1';
export const LANGUAGE_STORAGE_KEY = 'annotation-studio:language:v1';
export type UiLanguage = 'ja' | 'en' | 'zh-CN';

export function loadLanguage(storage?: Pick<Storage, 'getItem'>): UiLanguage {
  try {
    const value = (storage ?? globalThis.localStorage).getItem(LANGUAGE_STORAGE_KEY);
    return value === 'ja' || value === 'en' || value === 'zh-CN' ? value : 'en';
  } catch { return 'en'; }
}

export function persistLanguage(language: UiLanguage, storage?: Pick<Storage, 'setItem'>) {
  try { (storage ?? globalThis.localStorage).setItem(LANGUAGE_STORAGE_KEY, language); } catch { /* Session language remains available when storage is disabled. */ }
}

export const modelCatalog: Array<{ id: ModelId; label: string }> = modelCapabilityTable.map(({ id, label }) => ({ id, label }));

export const defaultSettings: AppSettings = {
  apiServerUrl: import.meta.env?.VITE_API_BASE_URL?.trim() || '',
  provider: STATIC_BUILD ? 'openai-api' : 'codex-app-server',
  endpoint: 'https://api.openai.com/v1',
  azureDeployment: '',
  model: DEFAULT_MODEL_ID,
  reasoningEffort: 'medium',
};

/** Local OpenAI-compatible servers people commonly run; only the port differs. */
export const localProviderPresets = [
  { label: 'Ollama', endpoint: 'http://localhost:11434/v1' },
  { label: 'LM Studio', endpoint: 'http://localhost:1234/v1' },
  { label: 'vLLM', endpoint: 'http://localhost:8000/v1' },
  { label: 'llama.cpp', endpoint: 'http://localhost:8080/v1' },
] as const;
export const maxCustomModelLength = 200;

/** A free model name applies only when this browser calls the endpoint itself; a document server checks names against the catalog. */
export function usesCustomModel(settings: AppSettings) {
  return settings.provider === 'openai-compatible' && usesBrowserRuntime(settings.apiServerUrl);
}
export function requestModel(settings: AppSettings): string {
  return usesCustomModel(settings) && settings.customModel !== undefined ? settings.customModel.trim() : settings.model;
}
/** True when a browser run can't start without a key. OpenAI-compatible servers may need none. */
export function missingApiKey(settings: AppSettings, apiKey: string) {
  return usesBrowserRuntime(settings.apiServerUrl) && settings.provider !== 'openai-compatible' && !apiKey.trim();
}

export const emptyUsageTotals: UsageTotals = {
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  cachedInputTokens: 0,
  totalTokens: 0,
  byModel: {},
};

function safeRead(key: string, storage?: Pick<Storage, 'getItem'>): unknown {
  try {
    const value = (storage ?? globalThis.localStorage).getItem(key);
    return value ? JSON.parse(value) as unknown : null;
  } catch {
    return null;
  }
}

const providerIds: ProviderId[] = ['openai-api', 'azure-openai', 'openai-compatible', 'codex-app-server'];
const effortIds: ReasoningEffort[] = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

/**
 * Settings saved by earlier versions keep their model: a saved `gpt-6-astra`
 * stays `gpt-6-astra`, because stored settings cannot tell a deliberate choice
 * from the old default. Only new or unreadable settings get the new default.
 * A saved effort the model no longer accepts falls back to the model's default.
 */
export function loadSettings(storage?: Pick<Storage, 'getItem'>): AppSettings {
  const raw = safeRead(SETTINGS_STORAGE_KEY, storage);
  if (!raw || typeof raw !== 'object') return defaultSettings;
  const value = raw as Partial<AppSettings>;
  const provider = providerIds.includes(value.provider as ProviderId) ? value.provider as ProviderId : defaultSettings.provider;
  const model = isModelId(value.model) ? value.model : defaultSettings.model;
  const savedEffort = effortIds.includes(value.reasoningEffort as ReasoningEffort) ? value.reasoningEffort as ReasoningEffort : defaultSettings.reasoningEffort;
  return {
    // An empty desktop setting selects the bundled API. Saved explicit URLs,
    // including the older default port, remain intact for existing users.
    apiServerUrl: typeof value.apiServerUrl === 'string' ? value.apiServerUrl : defaultSettings.apiServerUrl,
    provider,
    endpoint: typeof value.endpoint === 'string' ? value.endpoint : defaultSettings.endpoint,
    azureDeployment: typeof value.azureDeployment === 'string' ? value.azureDeployment : '',
    model,
    ...(typeof value.customModel === 'string' ? { customModel: value.customModel.slice(0, maxCustomModelLength) } : {}),
    reasoningEffort: effortForModel(model, provider, savedEffort),
  };
}

/** Applies a Settings change and keeps the effort valid for the resulting model and provider. */
export function applySettingsPatch(current: AppSettings, patch: Partial<AppSettings>): AppSettings {
  const next = { ...current, ...patch };
  if (!patch.model && !patch.provider) return next;
  return { ...next, reasoningEffort: effortForModel(next.model, next.provider, next.reasoningEffort) };
}

type SettingsStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function loadApiKey(storage: SettingsStorage = window.localStorage): string {
  try { storage.removeItem(API_KEY_STORAGE_KEY); } catch { /* Clear legacy plaintext secrets when storage is available. */ }
  return '';
}

export function loadUsageTotals(): UsageTotals {
  const raw = safeRead(USAGE_STORAGE_KEY);
  if (!raw || typeof raw !== 'object') return emptyUsageTotals;
  const value = raw as Partial<UsageTotals>;
  return { ...emptyUsageTotals, ...value, byModel: value.byModel ?? {} };
}

export function persistSettings(settings: AppSettings, storage: SettingsStorage = window.localStorage) {
  try {
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    storage.removeItem(API_KEY_STORAGE_KEY);
  } catch {
    // Storage may be disabled; the in-memory settings still work for this session.
  }
}

export function persistUsageTotals(usage: UsageTotals) {
  try { localStorage.setItem(USAGE_STORAGE_KEY, JSON.stringify(usage)); } catch { /* Keep this session's counters in memory. */ }
}

export function serviceUrl(path: string, apiServerUrl: string): string {
  const base = apiServerUrl.trim().replace(/\/+$/, '');
  return base ? `${base}${path.startsWith('/') ? path : `/${path}`}` : path;
}

export function formatTokens(value: number): string {
  return new Intl.NumberFormat('ja-JP').format(value);
}
