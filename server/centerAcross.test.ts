import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { centerAcrossPreview, fitCenteredHeadings } from './centerAcross.ts';

const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006';
const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const sheetPath = 'xl/worksheets/sheet1.xml';

function workbook(cells: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<Types xmlns="${pkg}/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/>
    <Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>
    <Override PartName="/${sheetPath}" ContentType="${type}.worksheet+xml"/></Types>`);
  zip.file('_rels/.rels', `<Relationships xmlns="${pkg}/relationships">
    <Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file('xl/workbook.xml', `<workbook xmlns="${main}" xmlns:r="${rel}">
    <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<Relationships xmlns="${pkg}/relationships">
    <Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/>
    <Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`);
  zip.file('xl/styles.xml', `<styleSheet xmlns="${main}">
    <fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders>
    <cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf/>
    <xf applyAlignment="1"><alignment horizontal="centerContinuous"/></xf></cellXfs></styleSheet>`);
  zip.file(sheetPath, `<worksheet xmlns="${main}"><sheetData><row r="1">${cells}</row></sheetData></worksheet>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function mergeRefs(content: Buffer): Promise<string[]> {
  const xml = await (await JSZip.loadAsync(content)).file(sheetPath)!.async('string');
  return [...xml.matchAll(/<mergeCell\b[^>]*\bref="([^"]+)"/g)].map((match) => match[1]!);
}

test('merges a centered run up to a formula and leaves the original unchanged', async () => {
  // D1 has no cached result, but its formula must still end the run.
  const original = await workbook(
    '<c r="A1" s="1" t="inlineStr"><is><t>Long heading</t></is></c>' +
    '<c r="B1" s="1"/><c r="C1" s="1"/><c r="D1" s="1"><f>1+1</f></c><c r="E1" s="1"/>');
  const before = Buffer.from(original);

  const preview = await centerAcrossPreview(original);

  assert.deepEqual(await mergeRefs(preview), ['A1:C1']);
  assert.ok(original.equals(before));
  assert.deepEqual(await mergeRefs(original), []);
});

test('fits a large centered heading while preserving text and other cells', () => {
  const svg = '<clipPath id="cell-clip-1-1"><path d="M0 0h100v20H0Z"/></clipPath><text x="50" text-anchor="middle" clip-path="url(#cell-clip-1-1)"><tspan font-size="16">都道府県別人口</tspan></text>';
  assert.equal(fitCenteredHeadings(svg), svg.replace('size="16"', 'size="13.43"'));
  assert.equal(fitCenteredHeadings(svg.replace('middle', 'end')), svg.replace('middle', 'end'));
});
