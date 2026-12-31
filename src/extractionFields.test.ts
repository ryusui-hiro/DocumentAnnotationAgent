// src/extractionFields.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractionCsv, extractionRows, fieldsYaml, parseFields, readFieldsFile, sameFields, yamlForFields } from './extractionFields';
import type { PaperBlock, PaperPageResult } from './paperOcrTypes';

const rules = [{ name: 'Total', description: 'Amount: due\n"incl. tax"' }, { name: '日付', description: '' }];
const block = (extra: Partial<PaperBlock> = {}): PaperBlock => ({
  id: 'b1', type: 'text', bbox: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 }, extractedText: ' 42 ', latex: null,
  uncertain: false, uncertaintyReason: '', label: 'Total', source: 'ai', ...extra,
});
const page = (pageNumber: number, extra: Partial<PaperPageResult> = {}): PaperPageResult => ({
  pageNumber, sourcePageNumber: pageNumber + 10, blocks: [], warnings: [], model: 'm', provider: 'p', generatedAt: '', status: 'complete', ...extra,
});
const rowsFor = (pages: PaperPageResult[], pageCount = pages.length) =>
  extractionRows([{ id: 'd', fileName: 'a.pdf', sourceHash: 'h', pageCount, pages }], rules);

test('field YAML round-trips', () => {
  assert.deepEqual(parseFields(fieldsYaml(rules)), rules);
  assert.deepEqual(parseFields(fieldsYaml([])), []);
});

test('field YAML rejects unsafe or invalid input', () => {
  const field = (body: string) => `version: 1\nfields:\n  - ${body}\n`;
  for (const text of [
    '', 'version: 2\nfields: []', 'version: 1\nfields: []\nextra: 1', 'version: 1\nversion: 1\nfields: []',
    'version: 1\nfields: []\n---\nversion: 1\nfields: []', field('{name: A}'), field('{name: 1, description: x}'),
    field('{name: "", description: ""}'), field('{name: !custom A, description: x}'), field('{name: !!str A, description: x}'),
    field('{name: &a A, description: *a}'), field('{name: A, description: x}\n  - {name: A, description: y}'),
    `version: 1\nfields: []\n#${'あ'.repeat(22000)}`,
  ]) assert.throws(() => parseFields(text), text.slice(0, 80));
  const large = Array.from({ length: 24 }, (_, i) => ({ name: `f${i}`, description: 'あ'.repeat(1000) }));
  assert.throws(() => fieldsYaml(large), /64 KB/);
});

test('repeated values keep exact text and location', () => {
  const rows = rowsFor([page(1, { blocks: [block(), block({ id: 'b2', note: 'n' }), block({ label: 'Other' })] })]);
  const values = rows.filter((row) => row.record === 'value');
  assert.deepEqual(values.map((row) => [row.blockId, row.value]), [['b1', ' 42 '], ['b2', ' 42 ']]);
  const { x, y, width, height, sourcePageNumber, provider, model, reviewStatus } = values[0]!;
  assert.deepEqual([x, y, width, height, sourcePageNumber, provider, model, reviewStatus], [0.1, 0.2, 0.3, 0.4, 11, 'p', 'm', 'auto']);
  assert.deepEqual(rows.filter((row) => row.record === 'field').map((row) => [row.field, row.fieldStatus]), [['日付', 'missing']]);
});

test('page gaps are explicit and make absent fields unknown', () => {
  const rows = rowsFor([page(1), page(2, { status: 'unprocessed' }), page(3, { status: 'incomplete', error: 'timeout' })], 4);
  assert.deepEqual(rows.filter((row) => row.record === 'page').map((row) => [row.pageNumber, row.pageStatus, row.error]),
    [[2, 'unprocessed', null], [3, 'failed', 'timeout'], [4, 'missing', null]]);
  assert.ok(rows.filter((row) => row.record === 'field').every((row) => row.fieldStatus === 'unknown'));
  assert.equal(rowsFor([page(1, { status: undefined })]).at(-1)?.fieldStatus, 'unknown');
});

test('unsettled results are never certified', () => {
  const review = (extra: Partial<PaperBlock>, status: PaperPageResult['status'] = 'complete') =>
    rowsFor([page(1, { status, blocks: [block(extra)] })]).find((row) => row.record === 'value')?.reviewStatus;
  assert.equal(review({ uncertain: true, editedByHuman: true }), 'needs_review');
  assert.equal(review({ provisional: true, source: 'manual' }), 'needs_review');
  assert.equal(review({ source: 'manual' }, 'incomplete'), 'needs_review');
  assert.equal(review({ source: 'manual' }, 'manual'), 'approved');
  assert.equal(review({ source: 'manual', agent: true }), 'auto');
  assert.equal(review({ editedByHuman: true }), 'corrected');
});

test('provenance follows the block rather than the page', () => {
  const run = { provider: 'p2', model: 'm2', generatedAt: '' };
  const values = rowsFor([page(1, { blocks: [block({ run }), block({ source: 'manual' })] })]).filter((row) => row.record === 'value');
  assert.deepEqual(values.map((row) => [row.provider, row.model]), [['p2', 'm2'], [null, null]]);
});

test('CSV escapes delimiters, quotes, line breaks and formulas', () => {
  const csv = (extractedText: string) => extractionCsv(rowsFor([page(1, { blocks: [block({ extractedText })] })]));
  assert.ok(csv('a,"b"\nc').includes('"a,""b""\nc"'));
  for (const text of ['=1+1', '+1', '-1', '@x', '  =1', '\tx', '＝1']) assert.ok(csv(text).includes(`"'${text}"`), text);
  assert.ok(extractionCsv([]).startsWith('record,documentId,'));
});

test('preserve YAML comments and quoting until the user edits fields', () => {
  const source = '# invoices\nversion: 1\nfields:\n  - name: "請求 #1" # invoice\n    description: |-\n      one\n      two\n';
  const fields = parseFields(source);
  assert.equal(yamlForFields(fields, source), source);
  const changed = [{ name: fields[0].name, description: 'revised' }];
  assert.deepEqual(parseFields(yamlForFields(changed, source)), changed);
  assert.deepEqual(parseFields(yamlForFields([], '')), []);
  assert.ok(sameFields([{ description: 'revised', name: '請求 #1' }], changed));
  assert.ok(!sameFields(changed, fields));
});

test('reject unsupported single-line names and invalid encodings without losing the current draft', async () => {
  assert.throws(() => parseFields('version: 1\nfields:\n  - name: "A\\nB"\n    description: ""\n'), /single line/);
  const src = fieldsYaml(rules);
  assert.equal(await readFieldsFile(new Blob(['\uFEFF' + src])), src);
  await assert.rejects(readFieldsFile(new Blob([Uint8Array.of(0xff, 0xfe)])), /UTF-8/);
  const large = new Blob(['x'.repeat(64 * 1024 + 1)]);
  large.arrayBuffer = async () => { throw new Error('should not read the oversized file'); };
  await assert.rejects(readFieldsFile(large), /64 KB/);
});
