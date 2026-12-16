import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_MODEL_ID, effortForModel, isModelId, isReasoningEffortAllowed, modelAcceptsVideo, modelCapabilities,
  modelCapabilityTable, modelIds, supportedReasoningEfforts, videoCapableModelLabels, videoInputMode, videoUnavailableReason,
} from './modelCapabilities';
import { defaultSettings, modelCatalog } from './settings';

test('GPT-6.3 Astra is selectable, listed first and the default for new settings', () => {
  assert.equal(DEFAULT_MODEL_ID, 'gpt-6.3-astra');
  assert.equal(defaultSettings.model, 'gpt-6.3-astra');
  assert.deepEqual(modelIds, ['gpt-6.3-astra', 'gpt-6-astra', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna']);
  assert.deepEqual(modelCatalog, modelCapabilityTable.map(({ id, label }) => ({ id, label })), 'Settings reads its menu from the capability table.');
  assert.equal(new Set(modelIds).size, modelIds.length);
  assert.equal(modelCapabilities('gpt-6.3-astra').label, 'GPT-6.3 Astra');
  assert.ok(isModelId('gpt-6.3-astra'));
  assert.ok(!isModelId('gpt-6.3'));
  assert.ok(!isModelId(undefined));
  assert.equal(modelCapabilities('gpt-4o'), undefined);
});

test('GPT-6.3 Astra uses its documented limits and fixed reasoning efforts', () => {
  const astra = modelCapabilities('gpt-6.3-astra');
  assert.equal(astra.source, 'documented');
  assert.equal(astra.contextWindow, 1_050_000);
  assert.equal(astra.maxInputTokens, 922_000);
  assert.equal(astra.maxOutputTokens, 128_000);
  assert.ok(astra.imageInput && astra.audioInput);
  assert.deepEqual(supportedReasoningEfforts('gpt-6.3-astra', 'openai-api'), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(supportedReasoningEfforts('gpt-6.3-astra', 'codex-app-server'), ['low', 'medium', 'high', 'xhigh', 'max']);
  // Rows for earlier models keep the menus this app already showed.
  assert.deepEqual(supportedReasoningEfforts('gpt-6-astra', 'azure-openai'), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(supportedReasoningEfforts('gpt-5.6-sol', 'openai-api'), ['none', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(supportedReasoningEfforts('gpt-5.6-luna', 'codex-app-server'), ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
  for (const model of modelIds) assert.equal(modelCapabilities(model).imageInput, true, `${model} must accept page images.`);
});

test('server effort validation follows the capability table and leaves Codex catalog decisions to Codex', () => {
  for (const provider of ['openai-api', 'azure-openai', 'openai-compatible', 'codex-app-server'] as const) {
    assert.equal(isReasoningEffortAllowed('gpt-6.3-astra', provider, 'none'), false, provider);
    assert.equal(isReasoningEffortAllowed('gpt-6-astra', provider, 'none'), false, provider);
    assert.equal(isReasoningEffortAllowed('gpt-6.3-astra', provider, 'max'), true, provider);
    assert.equal(isReasoningEffortAllowed('gpt-5.6-terra', provider, 'none'), true, provider);
  }
  assert.equal(isReasoningEffortAllowed('gpt-6.3-astra', 'openai-api', 'ultra'), false);
  assert.equal(isReasoningEffortAllowed('gpt-6.3-astra', undefined, 'ultra'), false);
  assert.equal(isReasoningEffortAllowed('gpt-6.3-astra', 'codex-app-server', 'ultra'), true);
});

test('an effort the selected model rejects falls back to that model default', () => {
  assert.equal(effortForModel('gpt-6.3-astra', 'openai-api', 'none'), 'medium');
  assert.equal(effortForModel('gpt-6.3-astra', 'openai-api', 'ultra'), 'medium');
  assert.equal(effortForModel('gpt-6.3-astra', 'openai-api', 'xhigh'), 'xhigh');
  assert.equal(effortForModel('gpt-5.6-sol', 'openai-api', 'none'), 'none');
  assert.equal(effortForModel('gpt-5.6-sol', 'codex-app-server', 'ultra'), 'ultra');
});

test('video input is a capability of the model and the provider, not a model-name check', () => {
  assert.equal(videoInputMode('gpt-6.3-astra'), 'video-read-tool');
  assert.equal(modelAcceptsVideo('gpt-6.3-astra'), true);
  assert.equal(modelAcceptsVideo('gpt-6.3-astra', 'openai-api'), true);
  assert.equal(modelAcceptsVideo('gpt-6.3-astra', 'openai-compatible'), true);
  assert.equal(modelAcceptsVideo('gpt-6.3-astra', 'azure-openai'), false, 'Azure does not document video_read; use frames.');
  assert.equal(modelAcceptsVideo('gpt-6.3-astra', 'codex-app-server'), false, 'The Codex protocol has no video item; use frames.');
  for (const model of ['gpt-6-astra', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'unknown-model']) {
    assert.equal(modelAcceptsVideo(model, 'openai-api'), false, model);
  }
});

test('the reason a clip cannot be sent separates the model from the provider', () => {
  assert.equal(videoUnavailableReason('gpt-6.3-astra'), null);
  assert.equal(videoUnavailableReason('gpt-6.3-astra', 'openai-api'), null);
  assert.equal(videoUnavailableReason('gpt-6.3-astra', 'azure-openai'), 'provider');
  assert.equal(videoUnavailableReason('gpt-6.3-astra', 'codex-app-server'), 'provider');
  assert.equal(videoUnavailableReason('gpt-6.3-astra', 'local-measurement'), 'provider');
  assert.equal(videoUnavailableReason('gpt-6-astra', 'openai-api'), 'model');
  assert.equal(videoUnavailableReason('gpt-6-astra', 'azure-openai'), 'model', 'the model reason wins: changing provider alone would not help');
  assert.deepEqual(videoCapableModelLabels(), ['GPT-6.3 Astra']);
});
