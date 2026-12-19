import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser as XmlParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { importStaticDocument } from './staticDocuments';

globalThis.DOMParser = XmlParser as unknown as typeof DOMParser;
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relationships = (body: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;

async function importWorkbook(sheets: Array<{ name: string; value: number; state?: string }>, worksheets?: 'all' | 'visible') {
  const zip = new JSZip();
  zip.file('xl/workbook.xml', `<workbook xmlns="urn:x" xmlns:r="${R}"><sheets>${sheets.map((sheet, index) => `<sheet name="${sheet.name}" sheetId="${index + 1}"${sheet.state ? ` state="${sheet.state}"` : ''} r:id="s${index + 1}"/>`).join('')}</sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', relationships(sheets.map((_, index) => `<Relationship Id="s${index + 1}" Target="worksheets/sheet${index + 1}.xml"/>`).join('')));
  sheets.forEach((sheet, index) => zip.file(`xl/worksheets/sheet${index + 1}.xml`, `<worksheet xmlns="urn:x"><sheetData><row r="1"><c r="A1"><v>${sheet.value}</v></c></row></sheetData></worksheet>`));
  return importStaticDocument(new File([new Uint8Array(await zip.generateAsync({ type: 'uint8array' })).buffer], 'states.xlsx'), worksheets ? { worksheets } : {});
}

test('hidden and veryHidden sheets stay in the preview but are labelled and counted', async () => {
  const result = await importWorkbook([{ name: 'Visible', value: 11 }, { name: 'Archive', value: 22, state: 'hidden' }, { name: 'Lookup', value: 33, state: 'veryHidden' }]);
  assert.equal(result.svgs.length, 3);
  assert.match(result.svgs[0], /states\.xlsx · Visible</);
  assert.doesNotMatch(result.svgs[0], /\[(Very )?Hidden\]/);
  assert.match(result.svgs[1], />\[Hidden\] states\.xlsx · Archive</);
  assert.match(result.svgs[1], /A1: 22/);
  assert.match(result.svgs[2], />\[Very hidden\] states\.xlsx · Lookup</);
  assert.match(result.svgs[2], /A1: 33/);
  const [visible, hidden, veryHidden] = result.document.pages;
  assert.ok(!visible.warnings.some((warning) => /hidden/.test(warning)));
  assert.ok(hidden.warnings.some((warning) => warning.includes('"Archive" is hidden') && warning.includes('state="hidden"')));
  assert.ok(veryHidden.warnings.some((warning) => warning.includes('"Lookup" is very hidden') && warning.includes('state="veryHidden"')));
  const summary = result.document.warnings.filter((warning) => warning.startsWith('2 of 3 worksheets are hidden'));
  assert.equal(summary.length, 1);
  assert.match(summary[0], /1 hidden, 1 very hidden/);
  assert.deepEqual(result.document.worksheets, { total: 3, hidden: 1, veryHidden: 1, included: 'all' });
});

test('a workbook whose sheets are all visible gets no hidden-sheet labels or warnings', async () => {
  const result = await importWorkbook([{ name: 'One', value: 1 }, { name: 'Two', value: 2, state: 'visible' }]);
  assert.equal(result.svgs.length, 2);
  assert.ok(result.svgs.every((svg) => !/\[(Very )?Hidden\]/.test(svg)));
  assert.ok(!result.document.warnings.some((warning) => /hidden/i.test(warning)));
  assert.deepEqual(result.document.worksheets, { total: 2, hidden: 0, veryHidden: 0, included: 'all' });
});

test('visible-only imports leave hidden sheets out and say how many were left out', async () => {
  const result = await importWorkbook([{ name: 'Archive', value: 22, state: 'hidden' }, { name: 'Visible', value: 11 }, { name: 'Lookup', value: 33, state: 'veryHidden' }], 'visible');
  assert.equal(result.svgs.length, 1);
  assert.match(result.svgs[0], />states\.xlsx · Visible</);
  assert.ok(result.svgs.every((svg) => !/A1: (22|33)/.test(svg)));
  assert.deepEqual(result.document.worksheets, { total: 3, hidden: 1, veryHidden: 1, included: 'visible' });
  assert.ok(result.document.warnings.some((warning) => warning.startsWith('2 of 3 worksheets are hidden') && warning.includes('left out')));
  assert.ok(result.document.pages[0].warnings.some((warning) => warning.includes('left out')));
});

test('non-Excel imports carry no worksheet metadata', async () => {
  const zip = new JSZip();
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hi</w:t></w:r></w:p></w:body></w:document>');
  const result = await importStaticDocument(new File([new Uint8Array(await zip.generateAsync({ type: 'uint8array' })).buffer], 'a.docx'), { worksheets: 'visible' });
  assert.equal(result.document.worksheets, undefined);
});

test('browser imports name their converter and hash each page layout', async () => {
  const result = await importWorkbook([{ name: 'One', value: 1 }]);
  assert.deepEqual(result.document.converter, { name: 'astra-browser-preview', version: '1' });
  assert.match(result.document.pages[0]!.layoutHash ?? '', /^[0-9a-f]{32}$/);
});
