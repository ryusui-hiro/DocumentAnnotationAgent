import type { PaperBlock } from './paperOcrTypes';
import type { NormalizedTextBox } from './types';

/**
 * Deterministic check steps of an inspection recipe (Issue #44). A step names the
 * printed text next to a value instead of coordinates, so it can be tried on
 * another document of the same form. Nothing here calls a model, and a step that
 * can't be resolved to exactly one value is reported, never guessed.
 */
export const stepRelations = ['right', 'below', 'same'] as const;
export const stepValueTypes = ['number', 'date', 'text'] as const;
export const checkOps = ['lte', 'gte', 'between', 'eq'] as const;
export const checkLimits = { steps: 50, requires: 10, text: 200, note: 1000 } as const;

export type StepCheck = {
  op: (typeof checkOps)[number];
  /** A fixed value, or the lower bound of `between`. Ignored when `step` is set. */
  value: string;
  max?: string;
  /** Compare with the value another step found in the same document. */
  step?: string;
};
export type RecipeStep = {
  id: string;
  label: string;
  note: string;
  anchor: string;
  relation: (typeof stepRelations)[number];
  valueType: (typeof stepValueTypes)[number];
  unit: string;
  required: boolean;
  check?: StepCheck;
};
export type RecipeChecks = {
  id: string;
  revision: number;
  /** Text every matching document contains, such as the form title and the revision of the specification. */
  requires: string[];
  steps: RecipeStep[];
};

export type TextBlock = { text: string; boundingBox: NormalizedTextBox; fontSize?: number };
export type CheckPage = { pageNumber: number; layoutHash?: string; blocks: TextBlock[] };

export const stepStatuses = ['pass', 'fail', 'found', 'skipped', 'missing', 'ambiguous', 'type_mismatch', 'unit_mismatch', 'reference_unresolved', 'invalid_check'] as const;
export type StepStatus = (typeof stepStatuses)[number];
export type StepResult = {
  step: RecipeStep;
  status: StepStatus;
  /** Printed text of the value, exactly as found. */
  text?: string;
  pageNumber?: number;
  bbox?: NormalizedTextBox;
  /** Pages where the anchor appears, when there is more than one candidate. */
  candidatePages?: number[];
};
export type DryRun = {
  documentId: string;
  recipeId: string;
  revision: number;
  layout: string;
  /** Required texts the document doesn't contain. When any is missing nothing can be applied. */
  missingRequirements: string[];
  hasText: boolean;
  results: StepResult[];
};

export const plain = (value: string) => value.normalize('NFKC').replace(/[−‐‑–]/gu, '-').replace(/\s+/gu, ' ').trim();
export const searchable = (value: string) => plain(value).toLocaleLowerCase();
const withoutColon = (value: string) => value.replace(/\s*:$/u, '');

/** Factors to the base unit of each dimension. Units outside the table must match exactly. */
const dimensions: Array<Record<string, number>> = [
  { 'µm': 1e-6, um: 1e-6, mm: 1e-3, cm: 1e-2, m: 1, km: 1e3, in: 0.0254 },
  { mg: 1e-6, g: 1e-3, kg: 1, t: 1e3 },
  { Pa: 1, kPa: 1e3, MPa: 1e6, bar: 1e5 },
  { mV: 1e-3, V: 1, kV: 1e3 },
  { mA: 1e-3, A: 1 },
  { W: 1, kW: 1e3 },
  { ms: 1e-3, s: 1, min: 60, h: 3600 },
  { 'mN·m': 1e-3, 'cN·m': 1e-2, 'N·m': 1, 'kN·m': 1e3 },
];
const unitKey = (value: string) => plain(value).replace(/[\s·⋅・*]/gu, '').replace(/μ/gu, 'µ');
const unitFactors = new Map(dimensions.flatMap((units, dimension) => Object.entries(units).map(([unit, factor]) => [unitKey(unit), { dimension, factor }] as const)));

/** Null means the units measure different things, or can't be compared safely. */
export function convertUnit(value: number, from: string, to: string): number | null {
  const source = unitKey(from); const target = unitKey(to);
  if (source === target) return value;
  const a = unitFactors.get(source); const b = unitFactors.get(target);
  return a && b && a.dimension === b.dimension ? value * a.factor / b.factor : null;
}

const numberPattern = /[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/gu;
export type Parsed = { value: number; unit: string } | null;

/** Reads one number with its unit. Ranges, decimal commas and surrounding words return null. */
export function parseQuantity(text: string): Parsed {
  const source = plain(text);
  const matches = [...source.matchAll(numberPattern)];
  if (matches.length !== 1) return null;
  const match = matches[0]!;
  const before = source.slice(0, match.index).trim();
  const after = source.slice(match.index + match[0].length).trim();
  if (/^[,.]/u.test(after) || (before && !/^[¥$€£]$/u.test(before)) || (before && after)) return null;
  return { value: Number(match[0].replaceAll(',', '')), unit: before || after };
}

/** Accepts only year-first dates; 03/04/2026 has two readings and is refused. */
export function parseDate(text: string): string | null {
  const match = plain(text).match(/^(\d{4})(?:-|\/|\.|年\s*)(\d{1,2})(?:-|\/|\.|月\s*)(\d{1,2})日?$/u);
  if (!match) return null;
  const iso = `${match[1]}-${match[2]!.padStart(2, '0')}-${match[3]!.padStart(2, '0')}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso ? null : iso;
}

const right = (box: NormalizedTextBox) => box.x + box.width;
const bottom = (box: NormalizedTextBox) => box.y + box.height;
export const sameRow = (a: NormalizedTextBox, b: NormalizedTextBox) => Math.abs(a.y + a.height / 2 - b.y - b.height / 2) < Math.max(a.height, b.height) * 0.6;
function union(a: NormalizedTextBox, b: NormalizedTextBox): NormalizedTextBox {
  const x = Math.min(a.x, b.x); const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(right(a), right(b)) - x, height: Math.max(bottom(a), bottom(b)) - y };
}

type Found = { pageNumber: number; text: string; bbox: NormalizedTextBox; anchorText: string };

/** Continues a value that the page stores as several pieces of text, such as "12" and "N m". */
function joinRow(first: TextBlock, blocks: TextBlock[]): { text: string; bbox: NormalizedTextBox } {
  let text = first.text; let bbox = first.boundingBox;
  for (;;) {
    const next = blocks.find((item) => sameRow(bbox, item.boundingBox) && item.boundingBox.x >= right(bbox) - 0.001 && item.boundingBox.x - right(bbox) < 0.008 && item !== first);
    if (!next) return { text, bbox };
    text = `${text} ${next.text}`; bbox = union(bbox, next.boundingBox);
  }
}

function valueNear(anchor: TextBlock, page: CheckPage, relation: RecipeStep['relation']): Found | null {
  const box = anchor.boundingBox;
  const others = page.blocks.filter((item) => item !== anchor && plain(item.text));
  const candidates = relation === 'right'
    ? others.filter((item) => sameRow(box, item.boundingBox) && item.boundingBox.x >= right(box) - 0.002).sort((a, b) => a.boundingBox.x - b.boundingBox.x)
    : others.filter((item) => item.boundingBox.y >= bottom(box) - box.height * 0.3 && item.boundingBox.y - bottom(box) < Math.max(box.height * 3, 0.02)
      && item.boundingBox.x < right(box) && right(item.boundingBox) > box.x).sort((a, b) => a.boundingBox.y - b.boundingBox.y || a.boundingBox.x - b.boundingBox.x);
  if (!candidates[0]) return null;
  const joined = joinRow(candidates[0], others);
  return { pageNumber: page.pageNumber, text: joined.text, bbox: joined.bbox, anchorText: anchor.text };
}

function locate(step: RecipeStep, pages: CheckPage[]): { found: Found | null; anchors: number[] } {
  const wanted = withoutColon(searchable(step.anchor));
  if (!wanted) return { found: null, anchors: [] };
  const anchors: Array<{ page: CheckPage; block: TextBlock; rest: string }> = [];
  for (const page of pages) {
    for (const block of page.blocks) {
      const text = searchable(block.text);
      if (step.relation === 'same') {
        if (!text.startsWith(wanted)) continue;
        // Slice the case-preserving text: units such as MPa and mPa differ only by case.
        const rest = plain(block.text).slice(wanted.length);
        if (!/^[\s:]/u.test(rest) || !rest.replace(/^[\s:]+/u, '')) continue;
        anchors.push({ page, block, rest: rest.replace(/^[\s:]+/u, '') });
      } else if (withoutColon(text) === wanted) anchors.push({ page, block, rest: '' });
    }
  }
  const numbers = [...new Set(anchors.map((item) => item.page.pageNumber))];
  if (anchors.length !== 1) return { found: null, anchors: anchors.length ? numbers : [] };
  const { page, block, rest } = anchors[0]!;
  return { anchors: numbers, found: step.relation === 'same' ? { pageNumber: page.pageNumber, text: rest, bbox: block.boundingBox, anchorText: step.anchor } : valueNear(block, page, step.relation) };
}

type Value = { kind: 'number'; value: number; unit: string } | { kind: 'date' | 'text'; value: string };

function readValue(step: RecipeStep, found: Found): Value | 'type_mismatch' | 'unit_mismatch' {
  if (step.valueType === 'text') return { kind: 'text', value: searchable(found.text) };
  if (step.valueType === 'date') { const value = parseDate(found.text); return value ? { kind: 'date', value } : 'type_mismatch'; }
  const parsed = parseQuantity(found.text);
  if (!parsed) return 'type_mismatch';
  // A unit printed in the label, as in "Length (mm)", applies to the bare number beside it.
  const unit = parsed.unit || found.anchorText.match(/[([（]([^)\]）]+)[)\]）]\s*[:：]?$/u)?.[1] || '';
  // A step without a unit still can't hide one: 12 cm must not pass a check written for a bare 12.
  if (!step.unit) return unit ? 'unit_mismatch' : { kind: 'number', value: parsed.value, unit: '' };
  const value = convertUnit(parsed.value, unit, step.unit);
  return value === null ? 'unit_mismatch' : { kind: 'number', value, unit: step.unit };
}

function fixedValue(step: RecipeStep, text: string): number | string | null {
  if (step.valueType === 'text') return searchable(text) || null;
  if (step.valueType === 'date') return parseDate(text);
  const parsed = parseQuantity(text);
  if (!parsed) return null;
  return parsed.unit ? convertUnit(parsed.value, parsed.unit, step.unit) : parsed.value;
}

function compare(op: StepCheck['op'], value: number | string, first: number | string, second: number | string | null): boolean {
  const order = typeof value === 'number' && typeof first === 'number'
    // Conversions such as 1.2 cm → mm leave a rounding error that must not fail an exact limit.
    ? (Math.abs(value - first) <= 1e-9 * Math.max(1, Math.abs(value), Math.abs(first)) ? 0 : value - first)
    : value === first ? 0 : value < first ? -1 : 1;
  if (op === 'eq') return order === 0;
  if (op === 'lte') return order <= 0;
  if (op === 'gte') return order >= 0;
  return order >= 0 && second !== null && compare('lte', value, second, null);
}

export const layoutKey = (pages: Array<{ pageNumber: number; layoutHash?: string }>) => pages.map((page) => `${page.pageNumber}:${page.layoutHash ?? ''}`).join('|');

export function dryRun(checks: RecipeChecks, documentId: string, pages: CheckPage[]): DryRun {
  const pageText = pages.map((page) => page.blocks.map((block) => searchable(block.text)).join(' '));
  const missingRequirements = checks.requires.filter((text) => searchable(text) && !pageText.some((page) => page.includes(searchable(text))));
  const values = new Map<string, Value>();
  const labels = checks.steps.map((step) => withoutColon(searchable(step.anchor)));
  const located = checks.steps.map((step): StepResult => {
    const { found: nearest, anchors } = locate(step, pages);
    // A label is never a value: on a form that prints values elsewhere, the neighbour can be the next item's label.
    const near = searchable(nearest?.text ?? '');
    const isLabel = step.relation !== 'same' && (near.endsWith(':') || labels.some((label) => label && (near === label || (near.startsWith(label) && /^\s*:/u.test(near.slice(label.length))))));
    const found = isLabel ? null : nearest;
    if (anchors.length && !found && anchorsAreRepeated(step, pages)) return { step, status: 'ambiguous', candidatePages: anchors };
    if (!found) return { step, status: step.required ? 'missing' : 'skipped' };
    const place = { text: found.text, pageNumber: found.pageNumber, bbox: found.bbox };
    const value = readValue(step, found);
    if (typeof value === 'string') return { step, status: value, ...place };
    values.set(step.id, value);
    return { step, status: 'found', ...place };
  });
  const results = located.map((result): StepResult => {
    const { step } = result; const value = values.get(step.id);
    if (!step.check || !value) return result;
    let first: number | string | null; let second: number | string | null = null;
    if (step.check.step) {
      const other = values.get(step.check.step);
      if (!other || step.check.step === step.id || other.kind !== value.kind) return { ...result, status: 'reference_unresolved' };
      first = other.kind === 'number' && value.kind === 'number' ? convertUnit(other.value, other.unit, value.unit) : other.value;
      if (first === null) return { ...result, status: 'unit_mismatch' };
    } else {
      first = fixedValue(step, step.check.value);
      if (step.check.op === 'between') second = fixedValue(step, step.check.max ?? '');
    }
    const needsOrder = step.check.op !== 'eq';
    if (first === null || (needsOrder && step.valueType === 'text') || (step.check.op === 'between' && (second === null || Boolean(step.check.step)))) return { ...result, status: 'invalid_check' };
    return { ...result, status: compare(step.check.op, value.value, first, second) ? 'pass' : 'fail' };
  });
  return { documentId, recipeId: checks.id, revision: checks.revision, layout: layoutKey(pages), missingRequirements, hasText: pages.some((page) => page.blocks.length > 0), results };
}

function anchorsAreRepeated(step: RecipeStep, pages: CheckPage[]): boolean {
  const wanted = withoutColon(searchable(step.anchor));
  return pages.flatMap((page) => page.blocks).filter((block) => step.relation === 'same' ? searchable(block.text).startsWith(wanted) : withoutColon(searchable(block.text)) === wanted).length > 1;
}

const resolved = (result: StepResult) => result.status === 'pass' || result.status === 'fail' || result.status === 'found';
export const canApply = (run: DryRun) => run.hasText && !run.missingRequirements.length && run.results.some(resolved);

/** One annotation per recipe step and document: running again replaces it rather than adding a second one. */
export const checkBlockId = (recipeId: string, stepId: string) => `recipe:${recipeId}:${stepId}`;

export type PlannedAnnotation = { pageNumber: number; block: PaperBlock };

/** `describe` writes the note in the person's language. Steps that weren't resolved plan nothing. */
export function plannedAnnotations(run: DryRun, describe: (result: StepResult) => { note: string; reason: string }): PlannedAnnotation[] {
  if (!canApply(run)) return [];
  return run.results.flatMap((result) => {
    if (!resolved(result) || !result.bbox || !result.pageNumber) return [];
    const text = describe(result);
    return [{ pageNumber: result.pageNumber, block: {
      id: checkBlockId(run.recipeId, result.step.id), type: 'text' as const, bbox: result.bbox, extractedText: result.text ?? '', latex: null,
      uncertain: result.status === 'fail', uncertaintyReason: result.status === 'fail' ? text.reason : '',
      label: result.step.label || result.step.anchor, note: text.note, provisional: false, source: 'recipe' as const, recipe: { id: run.recipeId, revision: run.revision },
    } }];
  });
}

type PageBlocks = { pageNumber: number; blocks: PaperBlock[] };

/** Adds planned annotations, leaving everything a person wrote, edited or confirmed as it is. */
export function applyPlanned<T extends PageBlocks>(pages: T[], planned: PlannedAnnotation[], fresh: (pageNumber: number) => T): { pages: T[]; added: number; kept: number } {
  const existing = new Map(pages.flatMap((page) => page.blocks.map((block) => [block.id, block] as const)));
  const writes = planned.filter(({ block }) => !existing.get(block.id)?.editedByHuman);
  const ids = new Set(writes.map(({ block }) => block.id));
  const next = new Map(pages.map((page) => [page.pageNumber, { ...page, blocks: page.blocks.filter((block) => !ids.has(block.id)) }]));
  for (const { pageNumber, block } of writes) {
    const page = next.get(pageNumber) ?? fresh(pageNumber);
    next.set(pageNumber, { ...page, blocks: [...page.blocks, block] });
  }
  return { pages: [...next.values()].sort((a, b) => a.pageNumber - b.pageNumber), added: writes.length, kept: planned.length - writes.length };
}

/** Applies a preview, or returns null when the pages were laid out again after it: its boxes only fit the layout it was made from. */
export function applyPreview<T extends PageBlocks>(target: { document: { pages: Array<{ pageNumber: number; layoutHash?: string }> }; pages: T[] }, layout: string, planned: PlannedAnnotation[], fresh: (pageNumber: number) => T) {
  return layoutKey(target.document.pages) === layout ? applyPlanned(target.pages, planned, fresh) : null;
}

/** Proposes a step from one annotation. The value itself is never stored; it changes with each document. */
export function stepFromAnnotation(annotation: PaperBlock, pageNumber: number, pages: CheckPage[], id: string): RecipeStep | null {
  const page = pages.find((item) => item.pageNumber === pageNumber);
  if (!page) return null;
  const area = annotation.bbox;
  const inside = page.blocks.filter((block) => {
    const x = block.boundingBox.x + block.boundingBox.width / 2; const y = block.boundingBox.y + block.boundingBox.height / 2;
    return x >= area.x && x <= right(area) && y >= area.y && y <= bottom(area);
  });
  if (!inside.length) return null;
  const base = { id, label: (annotation.label ?? '').trim().slice(0, checkLimits.text), note: (annotation.note ?? '').trim().slice(0, checkLimits.note), unit: '', required: true, valueType: 'text' as const };
  const complete = (anchor: string, relation: RecipeStep['relation'], target?: TextBlock): RecipeStep | null => {
    const step: RecipeStep = { ...base, anchor: withoutColon(plain(anchor)).slice(0, checkLimits.text), relation };
    const { found } = locate(step, pages);
    if (!found || found.pageNumber !== pageNumber || (target && !searchable(found.text).includes(searchable(target.text)))) return null;
    const quantity = parseQuantity(found.text);
    if (quantity) return { ...step, valueType: 'number', unit: quantity.unit || found.anchorText.match(/[([（]([^)\]）]+)[)\]）]\s*[:：]?$/u)?.[1] || '' };
    return parseDate(found.text) ? { ...step, valueType: 'date' } : step;
  };
  for (const block of inside) {
    const labelled = plain(block.text).match(/^([^:]{1,120}?)\s*:\s*\S/u);
    const step = labelled && complete(labelled[1]!, 'same');
    if (step) return step;
  }
  // The label may be inside the drawn area together with the value, or just outside it.
  const targets = [...inside].sort((a, b) => Number(/\d/u.test(b.text)) - Number(/\d/u.test(a.text)));
  for (const target of targets) {
    const box = target.boundingBox;
    const left = page.blocks.filter((item) => item !== target && sameRow(box, item.boundingBox) && right(item.boundingBox) <= box.x + 0.002).sort((a, b) => right(b.boundingBox) - right(a.boundingBox));
    const above = page.blocks.filter((item) => item !== target && bottom(item.boundingBox) <= box.y + item.boundingBox.height * 0.3 && item.boundingBox.x < right(box) && right(item.boundingBox) > box.x).sort((a, b) => bottom(b.boundingBox) - bottom(a.boundingBox));
    for (const [candidates, relation] of [[left, 'right'], [above, 'below']] as const) {
      const anchor = candidates.find((item) => !parseQuantity(item.text) && !parseDate(item.text));
      const step = anchor && complete(anchor.text, relation, target);
      if (step) return step;
    }
  }
  return null;
}

/** The largest text on the first page is usually the form's title. The person can change it. */
export function suggestRequirement(pages: CheckPage[]): string {
  const blocks = pages[0]?.blocks ?? [];
  return plain([...blocks].sort((a, b) => (b.fontSize ?? 0) - (a.fontSize ?? 0))[0]?.text ?? '').slice(0, checkLimits.text);
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
function field(record: Record<string, unknown>, name: string, limit: number): string {
  const value = record[name] ?? '';
  if (typeof value !== 'string' || value.length > limit) throw new Error(`The recipe has an invalid "${name}".`);
  return value;
}

/** Validates checks read from a file. */
export function parseChecks(value: unknown): RecipeChecks {
  if (!isRecord(value)) throw new Error('The recipe has no check steps.');
  const id = field(value, 'id', 100);
  if (!/^[\w-]+$/u.test(id)) throw new Error('The recipe has an invalid "id".');
  if (!Number.isSafeInteger(value.revision) || Number(value.revision) < 1) throw new Error('The recipe has an invalid "revision".');
  if (!Array.isArray(value.requires) || value.requires.length > checkLimits.requires || value.requires.some((item) => typeof item !== 'string' || item.length > checkLimits.text)) throw new Error('The recipe has an invalid "requires".');
  if (!Array.isArray(value.steps) || value.steps.length > checkLimits.steps) throw new Error(`A recipe can have up to ${checkLimits.steps} steps.`);
  const steps = value.steps.map((item): RecipeStep => {
    if (!isRecord(item)) throw new Error('The recipe has an invalid step.');
    const step = {
      id: field(item, 'id', 100), label: field(item, 'label', checkLimits.text), note: field(item, 'note', checkLimits.note), anchor: field(item, 'anchor', checkLimits.text),
      relation: item.relation as RecipeStep['relation'], valueType: item.valueType as RecipeStep['valueType'], unit: field(item, 'unit', 40), required: item.required !== false,
    };
    if (!/^[\w-]+$/u.test(step.id) || !stepRelations.includes(step.relation) || !stepValueTypes.includes(step.valueType)) throw new Error('The recipe has an invalid step.');
    if (item.check === undefined) return step;
    if (!isRecord(item.check) || !checkOps.includes(item.check.op as StepCheck['op'])) throw new Error('The recipe has an invalid check.');
    const check: StepCheck = { op: item.check.op as StepCheck['op'], value: field(item.check, 'value', checkLimits.text) };
    if (item.check.max !== undefined) check.max = field(item.check, 'max', checkLimits.text);
    if (item.check.step !== undefined) check.step = field(item.check, 'step', 100);
    return { ...step, check };
  });
  const ids = new Set(steps.map((step) => step.id));
  if (ids.size !== steps.length) throw new Error('The recipe has two steps with the same id.');
  if (steps.some((step) => step.check?.step && !ids.has(step.check.step))) throw new Error('A recipe step refers to a step that does not exist.');
  return { id, revision: Number(value.revision), requires: value.requires as string[], steps };
}
