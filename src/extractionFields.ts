// src/extractionFields.ts
import { parseDocument, stringify, visit } from 'yaml';
import { prepareHumanLabelRules, type HumanLabelRule } from './documentLabelRules';
import { needsReview, type PaperBlock, type PaperPageResult } from './paperOcrTypes';

const maxYamlBytes = 64 * 1024;
export type ExtractionPageStatus = 'complete' | 'manual' | 'running' | 'incomplete' | 'unprocessed' | 'failed' | 'missing' | 'unknown';
export interface ExtractionDocument { id: string; fileName: string; sourceHash: string; pageCount: number; pages: PaperPageResult[] }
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
  if (text.length > maxYamlBytes || new TextEncoder().encode(text).length > maxYamlBytes) throw new Error('Field definitions exceed 64 KB.');
}
function checkedRules(input: HumanLabelRule[]): HumanLabelRule[] {
  const { rules, issue } = prepareHumanLabelRules(input);
  if (issue) throw new Error(`Invalid field definitions: ${issue}.`);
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
  return checkedRules(rules);
}

export function fieldsYaml(rules: HumanLabelRule[]): string {
  const text = stringify({ version: 1, fields: checkedRules(rules) }, { schema: 'core', lineWidth: 0, aliasDuplicateObjects: false });
  checkSize(text);
  return text;
}

function pageStatusOf(page: PaperPageResult): ExtractionPageStatus {
  // Results without a recorded status are never assumed to be complete.
  return page.error ? 'failed' : page.status ?? 'unknown';
}
function reviewStatusOf(block: PaperBlock, status: ExtractionPageStatus): ExtractionRow['reviewStatus'] {
  if (needsReview(block) || (status !== 'complete' && status !== 'manual')) return 'needs_review';
  if (block.editedByHuman) return 'corrected';
  return block.source === 'manual' && !block.agent && !block.imported ? 'approved' : 'auto';
}
function originOf(block: PaperBlock, page: PaperPageResult) {
  if (block.run) return block.run;
  // The page's model did not write manual, recipe, agent or imported annotations.
  const fromPage = (!block.source || block.source === 'ai') && !block.agent && !block.imported;
  return fromPage ? page : { provider: null, model: null };
}

/** "missing" means no match on fully processed pages; stored results do not record which field definitions a run used. */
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
