import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileIntentPage } from './documentWorkspaceState';
import { createRecipe, parseRecipe } from './inspectionRecipe';
import type { PaperBlock, PaperPageResult } from './paperOcrTypes';
import { applyPlanned, canApply, convertUnit, dryRun, parseDate, parseQuantity, plannedAnnotations, stepFromAnnotation, type CheckPage, type RecipeChecks, type RecipeStep } from './recipeChecks';
import { latestRecipes, readRecipes, saveRecipe } from './recipeLibrary';
import { extractPositionedTextBlocks } from './textTarget';

type Line = [x: number, y: number, text: string];
const page = (lines: Line[], pageNumber = 1): CheckPage => ({
  pageNumber, layoutHash: `layout-${pageNumber}`,
  blocks: extractPositionedTextBlocks(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 800">${lines.map(([x, y, text]) => `<text x="${x}" y="${y}" font-size="10">${text}</text>`).join('')}</svg>`),
});
/** The same inspection form, moved and filled in differently each time. */
const form = (values: { length?: string; torque?: string; limit?: string; date?: string; title?: string; spec?: string; extra?: Line[] }, dx = 0, dy = 0) => page([
  [40 + dx, 40 + dy, values.title ?? '点検報告書'], [300 + dx, 40 + dy, values.spec ?? 'Spec Rev. 04'],
  ...(values.length === undefined ? [] : [[40 + dx, 100 + dy, '全長'], [160 + dx, 100 + dy, values.length]] as Line[]),
  [40 + dx, 140 + dy, 'TORQUE'], [40 + dx, 156 + dy, values.torque ?? '10 N m'],
  [240 + dx, 140 + dy, 'TORQUE LIMIT'], [240 + dx, 156 + dy, values.limit ?? '12 N·m'],
  [40 + dx, 200 + dy, `点検日：${values.date ?? '2026年12月1日'}`], ...(values.extra ?? []),
]);
const step = (id: string, patch: Partial<RecipeStep>): RecipeStep => ({ id, label: id, note: '', anchor: '', relation: 'right', valueType: 'number', unit: '', required: true, ...patch });
const checks: RecipeChecks = { id: 'recipe-1', revision: 1, requires: ['点検報告書', 'Spec Rev. 04'], steps: [
  step('length', { anchor: '全長', unit: 'mm', check: { op: 'between', value: '119', max: '121' } }),
  step('limit', { anchor: 'Torque limit', relation: 'below', unit: 'N m' }),
  step('torque', { anchor: 'Torque', relation: 'below', unit: 'N m', check: { op: 'lte', value: '', step: 'limit' } }),
  step('date', { anchor: '点検日', relation: 'same', valueType: 'date', check: { op: 'gte', value: '2026-01-01' } }),
] };
const statuses = (target: CheckPage, recipe = checks) => Object.fromEntries(dryRun(recipe, 'doc', [target]).results.map((item) => [item.step.id, item.status]));
const describe = () => ({ note: 'note', reason: 'reason' });
const blank = (pageNumber: number): PaperPageResult => ({ pageNumber, sourcePageNumber: pageNumber, blocks: [], warnings: [], model: '', provider: '', generatedAt: '' });

test('the same steps find the moved values in other documents of the form', () => {
  assert.deepEqual(statuses(form({ length: '120 mm' })), { length: 'pass', limit: 'found', torque: 'pass', date: 'pass' });
  assert.deepEqual(statuses(form({ length: '12.1 cm', torque: '13 N·m', date: '2025/12/31' }, 25, 60)), { length: 'pass', limit: 'found', torque: 'fail', date: 'fail' });
});

test('a missing item, a repeated heading, another unit and an unclear value are reported, not applied', () => {
  assert.equal(statuses(form({})).length, 'missing');
  assert.equal(statuses(form({}), { ...checks, steps: [{ ...checks.steps[0]!, required: false }] }).length, 'skipped');
  assert.equal(statuses(form({ length: '120 mm', extra: [[40, 300, '全長'], [160, 300, '80 mm']] })).length, 'ambiguous');
  assert.equal(statuses(form({ length: '120 kg' })).length, 'unit_mismatch');
  assert.equal(statuses(form({ length: '120' })).length, 'unit_mismatch');
  assert.equal(statuses(form({ length: '118 mm to 120 mm' })).length, 'type_mismatch');
  assert.equal(statuses(form({ length: '120 mm', limit: 'see table' })).torque, 'reference_unresolved');
  const run = dryRun(checks, 'doc', [form({ length: '120 kg' })]);
  assert.equal(plannedAnnotations(run, describe).some((item) => item.block.label === 'length'), false);
});

test('a different form or an older specification blocks the whole recipe', () => {
  const old = dryRun(checks, 'doc', [form({ length: '120 mm', spec: 'Spec Rev. 03' })]);
  assert.deepEqual(old.missingRequirements, ['Spec Rev. 04']);
  assert.equal(canApply(old), false);
  assert.deepEqual(plannedAnnotations(old, describe), []);
  assert.deepEqual(dryRun(checks, 'doc', [form({ length: '120 mm', title: 'Invoice' })]).missingRequirements, ['点検報告書']);
  assert.equal(canApply(dryRun(checks, 'doc', [{ pageNumber: 1, blocks: [] }])), false);
});

test('numbers, units and dates are read without guessing', () => {
  assert.deepEqual(parseQuantity('１，２００ｍｍ'), { value: 1200, unit: 'mm' });
  assert.deepEqual(parseQuantity('−3.5 V'), { value: -3.5, unit: 'V' });
  assert.equal(parseQuantity('12,5 mm'), null);
  assert.equal(parseQuantity('-20 C to 120 C'), null);
  assert.equal(parseQuantity('about 12 mm'), null);
  assert.equal(convertUnit(1, 'MPa', 'kPa'), 1000);
  assert.equal(convertUnit(1, 'mPa', 'MPa'), null);
  assert.equal(parseDate('2026年2月3日'), '2026-02-03');
  assert.equal(parseDate('2026-02-30'), null);
  assert.equal(parseDate('03/04/2026'), null);
});

test('annotations become steps that name the label, not the position or the value', () => {
  const source = form({ length: '120 mm' });
  const at = (text: string): PaperBlock => ({ id: text, type: 'region', bbox: source.blocks.find((block) => block.text.includes(text))!.boundingBox, extractedText: '', latex: null, uncertain: false, uncertaintyReason: '', label: 'L', note: 'n' });
  const proposed = ['120 mm', '10 N m', '点検日'].map((text, index) => stepFromAnnotation(at(text), 1, [source], `s${index}`)!);
  assert.deepEqual(proposed.map(({ anchor, relation, valueType, unit }) => [anchor, relation, valueType, unit]), [['全長', 'right', 'number', 'mm'], ['TORQUE', 'below', 'number', 'N m'], ['点検日', 'same', 'date', '']]);
  assert.doesNotMatch(JSON.stringify(proposed), /120|2026/);
  const other = dryRun({ ...checks, steps: proposed }, 'other', [form({ length: '95 mm', torque: '7 N m' }, 10, 30)]);
  assert.deepEqual(other.results.map((item) => item.text), ['95 mm', '7 N m', '2026年12月1日']);
  assert.equal(stepFromAnnotation({ ...at('120 mm'), bbox: { x: 0.8, y: 0.8, width: 0.1, height: 0.1 } }, 1, [source], 'x'), null);
});

test('applying again never duplicates an annotation or replaces one a person changed', () => {
  const planned = plannedAnnotations(dryRun(checks, 'doc', [form({ length: '120 mm' })]), describe);
  const once = applyPlanned<PaperPageResult>([], planned, blank);
  assert.equal(once.added, 4);
  const edited = once.pages.map((item) => ({ ...item, blocks: item.blocks.map((block) => block.label === 'torque' ? { ...block, note: 'mine', editedByHuman: true } : block) }));
  const twice = applyPlanned(edited, planned, blank);
  assert.equal(twice.pages[0]!.blocks.length, 4);
  assert.equal(twice.kept, 1);
  assert.equal(twice.pages[0]!.blocks.find((block) => block.label === 'torque')!.note, 'mine');
  assert.equal(reconcileIntentPage(twice.pages[0], blank(1)).blocks.length, 4);
});

test('a recipe file keeps its steps, and broken steps are refused', () => {
  const recipe = createRecipe({ name: 'Check', instruction: '', labels: [], checks });
  assert.equal(recipe.version, 1);
  assert.deepEqual(parseRecipe(JSON.stringify(recipe)), recipe);
  const broken = (patch: object) => JSON.stringify({ ...recipe, checks: { ...checks, ...patch } });
  assert.throws(() => parseRecipe(broken({ steps: [{ ...checks.steps[0], relation: 'near' }] })), /invalid step/);
  assert.throws(() => parseRecipe(broken({ steps: [checks.steps[2]] })), /does not exist/);
  assert.throws(() => parseRecipe(broken({ steps: [checks.steps[0], checks.steps[0]] })), /same id/);
});

test('the library keeps every saved version and adds one only when the recipe changed', () => {
  let data: string | null = null;
  const store = { getItem: () => data, setItem: (_key: string, value: string) => { data = value; } };
  const first = saveRecipe(store, createRecipe({ name: 'Check', instruction: '', labels: [], checks }));
  assert.equal(saveRecipe(store, { ...first, createdAt: 'later' }).checks!.revision, 1);
  const second = saveRecipe(store, { ...first, checks: { ...checks, requires: ['点検報告書'] } });
  assert.equal(second.checks!.revision, 2);
  assert.deepEqual(readRecipes(store).map((item) => item.checks!.requires.length), [2, 1]);
  assert.deepEqual(latestRecipes(readRecipes(store)).map((item) => item.checks!.revision), [2]);
  data = 'broken';
  assert.throws(() => saveRecipe(store, first), /nothing was overwritten/);
});
