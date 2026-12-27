import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { convertDocumentBuffer } from './documentConversion';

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

async function heading(content: Buffer) {
  const report = await convertDocumentBuffer('heading.xlsx', content, 10);
  const page = new DOMParser().parseFromString(report.pages[0].svg, 'image/svg+xml');
  const title = page.getElementById('cell-text-1-1');
  assert.ok(title);
  const clip = page.getElementById('cell-clip-1-1')?.getElementsByTagName('path').item(0);
  assert.ok(clip);
  const path = clip.getAttribute('d') ?? '';
  const span = /^M\s*(-?[\d.]+)[\s,]+-?[\d.]+\s*h\s*([\d.]+)/i.exec(path);
  assert.ok(span, `Unexpected cell clip: ${path}`);
  const left = Number(span[1]);
  return { title, center: Number(title.getAttribute('x')), left, right: left + Number(span[2]) };
}

test('centers across styled blank cells up to a formula without modifying the workbook', async () => {
  const first = '<c r="A1" s="1" t="inlineStr"><is><t>Heading</t></is></c>';
  const cells = '<c r="B1" s="1"/><c r="C1" s="1"/>';
  const original = await workbook(first + cells + '<c r="D1" s="1"><f>1+1</f></c><c r="E1" s="1"/>');
  const before = Buffer.from(original);
  const { title, center } = await heading(original);
  const one = await heading(await workbook(first));
  assert.equal(title.getAttribute('text-anchor'), 'middle');
  assert.equal(title.textContent, 'Heading');
  assert.ok(Math.abs(center - 3 * one.center) < 0.1);
  assert.ok(original.equals(before));
  assert.deepEqual(await mergeRefs(original), []);
});

test('preserves and scales oversized rich text inside a centered span', async () => {
  const prefix = '都道府県別人口';
  const suffix = 'と全国の人口推計結果';
  const first = `<c r="A1" s="1" t="s"><v>0</v></c><c r="B1" s="1"/>`;
  const zip = await JSZip.loadAsync(await workbook(first));
  zip.file('xl/sharedStrings.xml', `<sst xmlns="${main}"><si><r><rPr><sz val="36"/></rPr><t>${prefix}</t></r><r><rPr><sz val="24"/></rPr><t>${suffix}</t></r></si></sst>`);
  const { title, center, left, right } = await heading(await zip.generateAsync({type:'nodebuffer'}));
  assert.equal(title.textContent, prefix + suffix);
  const runs = Array.from(title.getElementsByTagName('tspan'));
  assert.equal(runs.length, 2);
  const sizes = runs.map(run => Number(run.getAttribute('font-size') || title.getAttribute('font-size')));
  assert.ok(sizes[0] > sizes[1] && sizes[1] > 0);
  // Each Japanese character in this fixture has a full em advance.
  const half = (prefix.length * sizes[0] + suffix.length * sizes[1]) / 2;
  assert.ok(center - half >= left && center + half <= right, 'the entire heading must fit inside the cell clip');
});
