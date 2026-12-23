/**
 * Measures the check-step engine on generated forms (Issue #44): one form builds the recipe,
 * the others are held out. The forms are synthetic, so the numbers say nothing about real documents.
 * No model is called. Usage: npm run measure:recipes [-- seed]
 */
import assert from 'node:assert/strict';
import { canApply, dryRun, plannedAnnotations, stepFromAnnotation, suggestRequirement, type CheckPage, type RecipeChecks, type StepCheck } from '../src/recipeChecks';
import type { PaperBlock } from '../src/paperOcrTypes';
import { extractPositionedTextBlocks } from '../src/textTarget';

type Field = { key: string; label: string; text: string; /** Whether the value meets the person's condition; undefined when there is none. */ ok?: boolean };
type Form = { title: string; spec: string; fields: Field[]; extra?: Array<[string, string]>; order?: boolean; grid?: boolean; dx?: number; dy?: number };
const FORMS = 40;

const start = Number(process.argv[2] ?? 44);
let seed = start;
const random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const between = (low: number, high: number) => low + Math.floor(random() * (high - low + 1));
const pick = <T,>(items: T[], count: number) => shuffled(items).slice(0, count);
function shuffled<T>(items: T[]): T[] { const copy = [...items]; for (let i = copy.length - 1; i > 0; i -= 1) { const j = between(0, i); [copy[i], copy[j]] = [copy[j]!, copy[i]!]; } return copy; }

function values(): Field[] {
  const length = between(117, 123); const width = between(76, 84); const limit = between(10, 14); const torque = between(8, 15); const voltage = between(195, 205); const month = between(1, 12);
  const year = between(2025, 2026); const material = random() < 0.8 ? 'SUS304' : 'SUS316';
  return [
    { key: 'length', label: '全長', text: `${length} mm`, ok: length >= 119 && length <= 121 },
    { key: 'width', label: '幅', text: `${width} mm`, ok: width <= 80 },
    { key: 'limit', label: '許容トルク', text: `${limit} N·m` },
    { key: 'torque', label: '締付トルク', text: `${torque} N·m`, ok: torque <= limit },
    { key: 'voltage', label: '電源電圧', text: `${voltage} V`, ok: voltage >= 200 },
    { key: 'date', label: '点検日', text: `${year}年${month}月${between(1, 28)}日`, ok: year === 2026 },
    { key: 'material', label: '材質', text: material, ok: material === 'SUS304' },
    { key: 'serial', label: '製造番号', text: `SN-${between(1000, 9999)}` },
  ];
}
const checks: Record<string, Omit<StepCheck, 'step'> & { with?: string }> = {
  length: { op: 'between', value: '119', max: '121' }, width: { op: 'lte', value: '80' }, torque: { op: 'lte', value: '', with: 'limit' },
  voltage: { op: 'gte', value: '200' }, date: { op: 'gte', value: '2026-01-01' }, material: { op: 'eq', value: 'SUS304' },
};

/** Draws the form as page SVG and reads it back the way the app does. */
function draw(form: Form): { page: CheckPage; boxes: Map<string, PaperBlock['bbox']> } {
  const dx = form.dx ?? 0; const dy = form.dy ?? 0;
  const lines: Array<[number, number, number, string]> = [[40 + dx, 40 + dy, 18, form.title], [360 + dx, 40 + dy, 10, form.spec]];
  const at = new Map<string, number>();
  (form.order ? shuffled(form.fields) : form.fields).forEach((field, index) => {
    // Rows with the value beside the label, or a grid with the value under it.
    const [x, y] = form.grid ? [40 + (index % 4) * 125 + dx, 100 + Math.floor(index / 4) * 60 + dy] : [40 + dx, 100 + index * 30 + dy];
    lines.push([x, y, 10, field.label]); at.set(field.key, lines.length); lines.push(form.grid ? [x, y + 16, 10, field.text] : [x + 130, y, 10, field.text]);
  });
  (form.extra ?? []).forEach(([label, text], index) => { const y = 420 + index * 30 + dy; lines.push([40 + dx, y, 10, label], [170 + dx, y, 10, text]); });
  const blocks = extractPositionedTextBlocks(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 800">${lines.map(([x, y, size, text]) => `<text x="${x}" y="${y}" font-size="${size}">${text}</text>`).join('')}</svg>`);
  const boxes = new Map([...at].map(([key, line]) => {
    const [x, y, , text] = lines[line]!;
    const block = blocks.find((item) => item.text === text && Math.abs(item.boundingBox.x - x / 600) < 0.01 && item.boundingBox.y < y / 800 && item.boundingBox.y + item.boundingBox.height > (y - 5) / 800);
    assert.ok(block, `the generated value ${text} is not readable`);
    return [key, block.boundingBox] as const;
  }));
  return { page: { pageNumber: 1, blocks }, boxes };
}

const base = (): Form => ({ title: '点検報告書', spec: '仕様書 Rev. 04', fields: values() });
const relabel: Record<string, string> = { length: '長さ', width: '横幅', limit: 'トルク上限', torque: 'トルク', voltage: '入力電圧', date: '検査日', material: '素材', serial: 'シリアル番号' };

/** The recipe a person makes from one form: annotate each value, add the conditions, name the form and its specification. */
function build(): { form: Form; recipe: RecipeChecks } {
  const form = base(); const { page, boxes } = draw(form);
  const steps = form.fields.map((field) => {
    const block: PaperBlock = { id: field.key, type: 'region', bbox: boxes.get(field.key)!, extractedText: field.text, latex: null, uncertain: false, uncertaintyReason: '', label: field.label, source: 'manual' };
    const step = stepFromAnnotation(block, 1, [page], field.key);
    assert.ok(step, `no step for ${field.label}`);
    const check = checks[field.key]; if (!check) return step;
    const { with: other, ...rest } = check;
    return { ...step, check: { ...rest, ...(other ? { step: other } : {}) } };
  });
  return { form, recipe: { id: 'measure', revision: 1, requires: [suggestRequirement([page]), form.spec], steps } };
}

const kinds: Array<{ name: string; outOfScope?: boolean; make: () => Form }> = [
  { name: 'Same layout, new values', make: base },
  { name: 'Moved: other order and margins', make: () => ({ ...base(), order: true, dx: between(-20, 40), dy: between(-10, 60) }) },
  { name: 'Moved: values under the labels', make: () => ({ ...base(), grid: true }) },
  { name: 'Changed wording (2 labels)', make: () => { const form = base(); const changed = pick(form.fields.map((field) => field.key), 2); return { ...form, fields: form.fields.map((field) => changed.includes(field.key) ? { ...field, label: relabel[field.key]! } : field) }; } },
  { name: 'Missing item (1–2)', make: () => { const form = base(); const gone = pick(form.fields.map((field) => field.key), between(1, 2)); return { ...form, fields: form.fields.filter((field) => !gone.includes(field.key)) }; } },
  { name: 'Repeated heading (1 label)', make: () => { const form = base(); const [again] = pick(form.fields, 1); return { ...form, extra: [[again!.label, values().find((field) => field.key === again!.key)!.text]] }; } },
  { name: 'Other unit: cm for mm', make: () => { const form = base(); return { ...form, fields: form.fields.map((field) => field.text.endsWith(' mm') ? { ...field, text: `${Number.parseInt(field.text, 10) / 10} cm` } : field) }; } },
  { name: 'Other unit: kgf·cm for N·m', make: () => { const form = base(); return { ...form, fields: form.fields.map((field) => field.key === 'torque' ? { ...field, text: `${Math.round(Number.parseInt(field.text, 10) * 10.2)} kgf·cm` } : field) }; } },
  { name: 'Other form', outOfScope: true, make: () => ({ ...base(), title: '出荷検査成績書' }) },
  { name: 'Old specification', outOfScope: true, make: () => ({ ...base(), spec: '仕様書 Rev. 03' }) },
];

const same = (a: PaperBlock['bbox'], b: PaperBlock['bbox']) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
function measure(recipe: RecipeChecks, forms: Form[]) {
  const total = { items: 0, right: 0, written: 0, wrongTarget: 0, wrongVerdict: 0, fixes: 0, blocked: 0, times: [] as number[] };
  for (const form of forms) {
    const { page, boxes } = draw(form);
    const started = performance.now();
    const run = dryRun(recipe, 'form', [page]);
    const written = plannedAnnotations(run, () => ({ note: '', reason: '' }));
    total.times.push(performance.now() - started);
    if (!canApply(run)) total.blocked += 1;
    total.items += form.fields.length; total.written += written.length;
    for (const step of recipe.steps) {
      const annotation = written.find((item) => item.block.id.endsWith(`:${step.id}`)); const box = boxes.get(step.id);
      const onTarget = Boolean(annotation && box && same(annotation.block.bbox, box));
      if (annotation && !onTarget) total.wrongTarget += 1;
      const ok = form.fields.find((field) => field.key === step.id)?.ok;
      const verdict = run.results.find((result) => result.step.id === step.id)!.status;
      const rightVerdict = ok === undefined ? verdict === 'found' : verdict === (ok ? 'pass' : 'fail');
      if (onTarget && !rightVerdict) total.wrongVerdict += 1;
      if (onTarget && rightVerdict) total.right += 1;
      else if (box || annotation) total.fixes += 1;
    }
  }
  return total;
}

const { form, recipe } = build();
const percent = (part: number, whole: number) => whole ? `${(part / whole * 100).toFixed(1)}%` : '–';
const row = (name: string, forms: Form[], outOfScope = false) => {
  measure(recipe, forms); // Warm up, so the time is not the compiler's.
  const total = measure(recipe, forms); const times = total.times.sort((a, b) => a - b);
  console.log(`| ${name} | ${forms.length} | ${outOfScope ? '–' : percent(total.right, total.items)} | ${percent(total.wrongTarget, total.written)} (${total.wrongTarget}/${total.written}) | ${total.wrongVerdict} | ${outOfScope ? '–' : (total.fixes / forms.length).toFixed(2)} | ${total.blocked}/${forms.length} | ${times[Math.floor(times.length / 2)]!.toFixed(2)} ms |`);
};
console.log(`${new Date().toISOString().slice(0, 10)} · ${recipe.steps.length} steps · seed ${start} · synthetic forms, not real ones\n`);
console.log('| Forms | Count | Completed | Wrong target | Wrong verdict | Steps to fix per form | Refused | Median time |\n|---|---|---|---|---|---|---|---|');
row('Used to build the recipe', [form]);
for (const kind of kinds) row(kind.name, Array.from({ length: FORMS }, kind.make), kind.outOfScope);
