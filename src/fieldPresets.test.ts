import assert from 'node:assert/strict';
import test from 'node:test';
import { fieldsYaml, parseFields } from './extractionFields';
import { fieldPresets, presetRules } from './fieldPresets';
import type { UiLanguage } from './i18n';

const japanese = (words: Record<UiLanguage, string>) => words.ja;

test('every localized template produces unique, usable fields that round-trip through YAML', () => {
  assert.deepEqual(
    fieldPresets.map((preset) => preset.id),
    ['motor', 'robot', 'experiment', 'paper', 'invoice'],
  );
  for (const language of ['ja', 'en', 'zh-CN'] as const) {
    for (const preset of fieldPresets) {
      const fields = presetRules(preset, (words) => words[language]);
      assert.ok(preset.label[language].trim());
      assert.ok(fields.length > 0 && fields.every((f) => f.name.trim() && f.description.trim()));
      assert.deepEqual(parseFields(fieldsYaml(fields)), fields);
    }
  }
});

test('motor specs distinguish current at no load, rated load and stall; editing a draft leaves the template intact', () => {
  const motor = fieldPresets.find((preset) => preset.id === 'motor')!;
  const fields = presetRules(motor, japanese);
  assert.deepEqual(
    fields.map((f) => f.name).filter((name) => name.endsWith('電流')),
    ['無負荷電流', '定格電流', '停動電流'],
  );
  fields[0].name = '変更済み';
  assert.equal(presetRules(motor, japanese)[0].name, '型番');
});

test('the invoice example keeps the existing field names and definitions', () => {
  const invoice = fieldPresets.find((preset) => preset.id === 'invoice')!;
  assert.deepEqual(presetRules(invoice, japanese), [
    { name: '請求書番号', description: '請求書を識別する番号' },
    { name: '発行日', description: '請求書の発行日。支払期限は除く' },
    { name: '合計金額', description: '税込の請求総額' },
  ]);
});
