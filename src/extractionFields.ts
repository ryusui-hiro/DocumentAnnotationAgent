// src/extractionFields.ts
import { parseDocument, stringify, visit } from 'yaml';
import { prepareHumanLabelRules, type HumanLabelRule } from './documentLabelRules';
import { needsReview, type PaperBlock, type PaperPageResult } from './paperOcrTypes';

const maxYamlBytes = 64 * 1024;
export class FieldYamlError extends Error {
  constructor(readonly issue: 'too_large' | 'not_utf8' | 'multiline_name', message: string) { super(message); }
}

/** Read a bounded file, rejecting undecodable bytes instead of changing the dictionary silently. */
export async function readFieldsFile(file: Blob): Promise<string> {
  if (file.size > maxYamlBytes) throw new FieldYamlError('too_large', 'Field definitions exceed 64 KB.');
  const bytes = await file.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new FieldYamlError('not_utf8', 'Field YAML must be saved as UTF-8.'); }
}

export type ExtractionPageStatus = 'complete' | 'manual' | 'running' | 'incomplete' | 'unprocessed' | 'failed' | 'missing' | 'unknown';
type ExtractionPage = Omit<PaperPageResult, 'sourcePageNumber'> & { sourcePageNumber: number | null };
export interface ExtractionDocument {
  id: string; fileName: string; sourceHash: string; pageCount: number; pages: ExtractionPage[]; sourcePages?: number[];
}
export interface ExtractionRow {
  /** value: a field occurrence; page: a page that is not complete; field: a field with no occurrence in the document. */
  record: 'value' | 'page' | 'field';
  documentId: string; fileName: string; sourceHash: string;
  pageNumber: number | null; sourcePageNumber: number | null; pageStatus: ExtractionPageStatus | null;
  field: string | null; fieldStatus: 'found' | 'missing' | 'unknown' | null;
  value: string | null; note: string | null; provider: string | null; model: string | null; blockId: string | null;
  /** Copied from PaperBlock.bbox, which is expected to be normalized with a top-left origin already. */
  x: number | null; y: number | null; width: number | null; height: number | null;
  reviewStatus: 'needs_review' | 'corrected' | 'approved' | 'auto' | null;
  error: string | null;
}

function checkSize(text: string) {
  if (text.length > maxYamlBytes || new TextEncoder().encode(text).length > maxYamlBytes) throw new FieldYamlError('too_large', 'Field definitions exceed 64 KB.');
}
function checkedRules(input: HumanLabelRule[], forEditor = false): HumanLabelRule[] {
  const { rules, issue } = prepareHumanLabelRules(input);
  if (issue) throw new Error(`Invalid field definitions: ${issue}.`);
  // An HTML text input would remove these characters without changing the underlying rule.
  if (forEditor && rules.some((rule) => /[\r\n\0]/u.test(rule.name))) throw new FieldYamlError('multiline_name', 'Use a single line for each field name.');
  return rules;
}
function hasExactly(value: unknown, keys: string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => actual.includes(key));
}

export function parseFields(text: string): HumanLabelRule[] {
  checkSize(text);
  const doc = parseDocument(text, { schema: 'core', strict: true, uniqueKeys: true });
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem) throw new Error(`Invalid field YAML: ${problem.message}`);
  visit(doc, {
    Node(_key, node) {
      if (node.tag || node.anchor) throw new Error('Field YAML must not use tags or anchors.');
    },
    Alias() { throw new Error('Field YAML must not use aliases.'); },
  });
  const root: unknown = doc.toJS();
  if (!hasExactly(root, ['version', 'fields']) || root.version !== 1 || !Array.isArray(root.fields)) {
    throw new Error('Field YAML must contain only version: 1 and a fields list.');
  }
  const rules = root.fields.map((field: unknown, index): HumanLabelRule => {
    if (!hasExactly(field, ['name', 'description']) || typeof field.name !== 'string' || typeof field.description !== 'string') {
      throw new Error(`Field ${index + 1} must contain only a string name and a string description.`);
    }
    if (!field.name.trim()) throw new Error(`Field ${index + 1} has no name.`);
    return { name: field.name, description: field.description };
  });
  return checkedRules(rules, true);
}

export function fieldsYaml(rules: HumanLabelRule[]): string {
  const text = stringify({ version: 1, fields: checkedRules(rules, true) }, { schema: 'core', lineWidth: 0, aliasDuplicateObjects: false });
  checkSize(text);
  return text;
}

/** Field order matters, key order and editor-only IDs do not. */
export function sameFields(a?: readonly HumanLabelRule[], b?: readonly HumanLabelRule[]): boolean {
  return !!a && !!b && a.length === b.length
    && a.every((rule, i) => rule.name === b[i].name && rule.description === b[i].description);
}

/** Preserve comments and quoting if switching through the form did not change any fields. */
export function yamlForFields(rules: HumanLabelRule[], source: string): string {
  if (source.trim() && sameFields(parseFields(source), checkedRules(rules))) return source;
  return fieldsYaml(rules);
}

/** Entries are created only after a source has been restored and its layout has been verified. */
export type PagePlan = Map<number, 'requested' | 'accepted' | 'reused' | 'failed' | 'cancelled'>;
export interface ExtractionScope {
  ids: string[];
  rules: HumanLabelRule[];
  /** Only explicit saved-result collections may combine instructions under matching field definitions. */
  run?: { instruction: string; documents: Map<string, PagePlan | 'failed'> };
}

export function planExtraction(
  pages: readonly PaperPageResult[], numbers: readonly number[], rules: HumanLabelRule[], instruction: string,
  resume: boolean, sourceNumber: (number: number) => number,
): PagePlan {
  const stored = new Map(pages.map(page => [page.pageNumber, page]));
  const plan: PagePlan = new Map();
  for (const number of numbers) {
    const page = stored.get(number);
    const reuse = resume && page?.status === 'complete' && !page.error && page.sourcePageNumber === sourceNumber(number)
      && page.extractionInstruction === instruction && sameFields(page.extractionFields, rules);
    plan.set(number, reuse ? 'reused' : 'requested');
  }
  return plan;
}

/** A canceled rerun must not export earlier values, even with identical instructions and fields. */
export function scopedDocument(doc: ExtractionDocument, scope: ExtractionScope): ExtractionDocument {
  if (!scope.run) return { ...doc, pages: doc.pages.filter(p => sameFields(p.extractionFields, scope.rules)) };
  const plan = scope.run.documents.get(doc.id);
  const stored = new Map(doc.pages.map(p => [p.pageNumber, p]));
  const { instruction } = scope.run;
  const pages = Array.from({ length: doc.pageCount }, (_, index): ExtractionPage => {
    const pageNumber = index + 1;
    const page = stored.get(pageNumber);
    const state = plan === 'failed' ? 'failed' : plan?.get(pageNumber);
    if ((state === 'accepted' || state === 'reused') && page?.status === 'complete' && !page.error
      && page.extractionInstruction === instruction && sameFields(page.extractionFields, scope.rules)) return page;
    // Avoid leaking either a previous page's contents or raw provider diagnostics.
    return {
      pageNumber, sourcePageNumber: doc.sourcePages?.[index] ?? page?.sourcePageNumber ?? null,
      blocks: [], warnings: [], model: '', provider: '', generatedAt: '',
      status: state === 'failed' || state === 'cancelled' ? 'incomplete' : 'unprocessed',
      ...(state === 'failed' ? { error: 'Extraction failed' } : {}),
    };
  });
  return { ...doc, pages };
}

/** Prefer a recorded recent result over the first page, which may have used an older schema. */
export function latestFields(pages: readonly PaperPageResult[]): HumanLabelRule[] | undefined {
  const time = (page: PaperPageResult) => Date.parse(page.generatedAt) || 0;
  let latest: PaperPageResult | undefined;
  for (const page of pages) {
    if (page.extractionFields?.length && (!latest || time(page) > time(latest))) latest = page;
  }
  return latest?.extractionFields;
}

/** Keep human edits but ask for review if a retained value is now attached to a different definition. */
export function reviewRedefinedFields(previous: PaperPageResult | undefined, merged: PaperPageResult, reason: string): PaperPageResult {
  if (!previous || !merged.extractionFields?.length) return merged;
  // A streaming block can share its ID with the new final result.
  const kept = new Set(previous.blocks.filter(block => !block.provisional).map(block => block.id));
  const changedInstruction = previous.extractionInstruction !== merged.extractionInstruction;
  const before = new Map(previous.extractionFields?.map(rule => [rule.name, rule.description]));
  const after = new Map(merged.extractionFields.map(rule => [rule.name, rule.description]));
  return {
    ...merged,
    blocks: merged.blocks.map(block => {
      if (!kept.has(block.id) || !block.label || !after.has(block.label)
        || (!changedInstruction && before.get(block.label) === after.get(block.label))) return block;
      const uncertaintyReason = block.uncertaintyReason.includes(reason)
        ? block.uncertaintyReason : [reason, block.uncertaintyReason].filter(Boolean).join(' ');
      return { ...block, uncertain: true, uncertaintyReason };
    }),
  };
}

function pageStatusOf(page: ExtractionPage): ExtractionPageStatus {
  // Results without a recorded status are never assumed to be complete.
  return page.error ? 'failed' : page.status ?? 'unknown';
}
function reviewStatusOf(block: PaperBlock, status: ExtractionPageStatus): ExtractionRow['reviewStatus'] {
  if (needsReview(block) || (status !== 'complete' && status !== 'manual')) return 'needs_review';
  if (block.editedByHuman) return 'corrected';
  return block.source === 'manual' && !block.agent && !block.imported ? 'approved' : 'auto';
}
function originOf(block: PaperBlock, page: ExtractionPage) {
  if (block.run) return block.run;
  // The page's model did not write manual, recipe, agent or imported annotations.
  const fromPage = (!block.source || block.source === 'ai') && !block.agent && !block.imported;
  return fromPage ? page : { provider: null, model: null };
}

/** "missing" requires a complete page set. Page gaps and failed runs leave absence unknown. */
export function extractionRows(docs: ExtractionDocument[], rules: HumanLabelRule[]): ExtractionRow[] {
  const names = checkedRules(rules).map((rule) => rule.name);
  return docs.flatMap((doc) => {
    const empty: Omit<ExtractionRow, 'record'> = {
      documentId: doc.id, fileName: doc.fileName, sourceHash: doc.sourceHash, pageNumber: null, sourcePageNumber: null, pageStatus: null,
      field: null, fieldStatus: null, value: null, note: null, provider: null, model: null, blockId: null,
      x: null, y: null, width: null, height: null, reviewStatus: null, error: null,
    };
    const rows: ExtractionRow[] = [];
    const found = new Set<string>();
    const seen = new Set<number>();
    let processed = Number.isSafeInteger(doc.pageCount) && doc.pageCount > 0;
    for (const page of [...doc.pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
      const pageStatus = pageStatusOf(page);
      const location = { ...empty, pageNumber: page.pageNumber, sourcePageNumber: page.sourcePageNumber, pageStatus, error: page.error || null };
      if (seen.has(page.pageNumber)) processed = false;
      seen.add(page.pageNumber);
      if (pageStatus !== 'complete') rows.push({ ...location, record: 'page', provider: page.provider || null, model: page.model || null });
      if (pageStatus !== 'complete' || !Number.isInteger(page.pageNumber) || page.pageNumber < 1 || page.pageNumber > doc.pageCount) processed = false;
      for (const block of page.blocks) {
        if (block.label === undefined || !names.includes(block.label)) continue;
        found.add(block.label);
        const { provider, model } = originOf(block, page);
        const { x, y, width, height } = block.bbox;
        rows.push({
          ...location, record: 'value', field: block.label, fieldStatus: 'found', value: block.extractedText, note: block.note ?? null,
          provider, model, blockId: block.id, x, y, width, height, reviewStatus: reviewStatusOf(block, pageStatus),
        });
      }
    }
    for (let pageNumber = 1; Number.isSafeInteger(doc.pageCount) && pageNumber <= doc.pageCount; pageNumber++) {
      if (seen.has(pageNumber)) continue;
      processed = false;
      rows.push({ ...empty, record: 'page', pageNumber, pageStatus: 'missing' });
    }
    for (const field of names) {
      if (!found.has(field)) rows.push({ ...empty, record: 'field', field, fieldStatus: processed ? 'missing' : 'unknown' });
    }
    return rows;
  });
}

const columns = [
  'record', 'documentId', 'fileName', 'sourceHash', 'pageNumber', 'sourcePageNumber', 'pageStatus', 'field', 'fieldStatus', 'value', 'note',
  'provider', 'model', 'blockId', 'x', 'y', 'width', 'height', 'reviewStatus', 'error',
] as const satisfies readonly (keyof ExtractionRow)[];

function csvCell(value: string | number | null): string {
  if (value === null) return '';
  if (typeof value === 'number') return String(value);
  // A leading apostrophe stops spreadsheets from running text as a formula; extractionRows keeps the exact text.
  const safe = /^(?:\s*[=+\-@＝＋－＠]|[\t\r\n])/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function extractionCsv(rows: ReturnType<typeof extractionRows>): string {
  return [columns.join(','), ...rows.map((row) => columns.map((column) => csvCell(row[column])).join(','))].join('\r\n') + '\r\n';
}
