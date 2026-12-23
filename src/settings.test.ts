import assert from 'node:assert/strict';
import test from 'node:test';
import type { AppSettings } from './types';
import { API_KEY_STORAGE_KEY, SETTINGS_STORAGE_KEY, LANGUAGE_STORAGE_KEY, applySettingsPatch, defaultSettings, loadApiKey, loadLanguage, loadSettings, persistLanguage, persistSettings, requestModel } from './settings';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, String(value)); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

test('API keys remain memory-only and legacy plaintext keys are cleared', () => {
  const storage = memoryStorage();
  storage.setItem(API_KEY_STORAGE_KEY, 'sk-legacy-secret');
  assert.equal(loadApiKey(storage), '');
  assert.equal(storage.getItem(API_KEY_STORAGE_KEY), null);

  const settings: AppSettings = {
    apiServerUrl: '', provider: 'openai-api', endpoint: 'https://api.openai.com/v1',
    azureDeployment: '', model: 'gpt-6-astra', reasoningEffort: 'medium',
  };
  persistSettings(settings, storage);
  assert.equal(storage.getItem(API_KEY_STORAGE_KEY), null);
  assert.deepEqual(JSON.parse(storage.getItem(SETTINGS_STORAGE_KEY) ?? '{}'), settings);
});

test('UI language persists independently of provider settings and defaults safely to English', () => {
  const storage = memoryStorage();
  assert.equal(loadLanguage(storage), 'en');
  for (const language of ['en', 'zh-CN', 'ja'] as const) {
    persistLanguage(language, storage);
    assert.equal(loadLanguage(storage), language);
  }
  assert.equal(storage.getItem(SETTINGS_STORAGE_KEY), null);
  storage.setItem(LANGUAGE_STORAGE_KEY, 'unsupported');
  assert.equal(loadLanguage(storage), 'en');
  const unavailableStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(loadLanguage(unavailableStorage), 'en');
  assert.doesNotThrow(() => persistLanguage('en', unavailableStorage));
});

test('new settings default to GPT-6.3 Astra while saved model choices are kept', () => {
  const storage = memoryStorage();
  assert.equal(loadSettings(storage).model, 'gpt-6.3-astra', 'No saved settings: use the new default.');

  // The default saved by earlier versions is indistinguishable from a deliberate choice, so it stays.
  const saved: AppSettings = {
    apiServerUrl: '', provider: 'openai-api', endpoint: 'https://api.openai.com/v1',
    azureDeployment: '', model: 'gpt-6-astra', reasoningEffort: 'high',
  };
  storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(saved));
  assert.deepEqual(loadSettings(storage), saved);

  storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ ...saved, model: 'gpt-5.6-sol', reasoningEffort: 'none' }));
  assert.deepEqual(loadSettings(storage), { ...saved, model: 'gpt-5.6-sol', reasoningEffort: 'none' });

  // Missing or retired models get the new default; the rest of the saved connection is kept.
  storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ ...saved, model: 'gpt-4o' }));
  assert.deepEqual(loadSettings(storage), { ...saved, model: 'gpt-6.3-astra' });
  const { model: _omitted, ...withoutModel } = saved;
  storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(withoutModel));
  assert.equal(loadSettings(storage).model, 'gpt-6.3-astra');

  // A saved effort the model does not accept falls back to the model default instead of failing at run time.
  storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ ...saved, model: 'gpt-6.3-astra', reasoningEffort: 'none' }));
  assert.equal(loadSettings(storage).reasoningEffort, 'medium');

  storage.setItem(SETTINGS_STORAGE_KEY, '{not json');
  assert.deepEqual(loadSettings(storage), defaultSettings);
});

test('changing model or provider keeps the reasoning effort valid for the new selection', () => {
  const current: AppSettings = { ...defaultSettings, provider: 'openai-api', model: 'gpt-5.6-sol', reasoningEffort: 'none' };
  assert.equal(applySettingsPatch(current, { model: 'gpt-6.3-astra' }).reasoningEffort, 'medium');
  assert.equal(applySettingsPatch({ ...current, reasoningEffort: 'xhigh' }, { model: 'gpt-6.3-astra' }).reasoningEffort, 'xhigh');
  assert.equal(applySettingsPatch({ ...current, provider: 'codex-app-server', reasoningEffort: 'ultra' }, { provider: 'openai-api' }).reasoningEffort, 'medium');
  // Unrelated edits never touch the effort.
  assert.equal(applySettingsPatch(current, { endpoint: 'https://example.test/v1' }).reasoningEffort, 'none');
});

test('a custom model name is kept, but a document server still gets a catalog model', () => {
  const storage = memoryStorage();
  persistSettings({ ...defaultSettings, provider: 'openai-compatible', customModel: 'qwen2.5vl:7b' }, storage);
  const saved = loadSettings(storage);
  assert.equal(saved.customModel, 'qwen2.5vl:7b');
  assert.equal(saved.model, defaultSettings.model);
  // Tests run as the server build, where the free name must not be sent.
  assert.equal(requestModel(saved), defaultSettings.model);
});
