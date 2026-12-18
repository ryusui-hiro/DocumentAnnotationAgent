import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser as XmlParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { importStaticDocument, staticRelationshipId } from './staticDocuments';

globalThis.DOMParser = XmlParser as unknown as typeof DOMParser;
const TRANSITIONAL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const STRICT = 'http://purl.oclc.org/ooxml/officeDocument/relationships';
const SPREADSHEET_STRICT = 'http://purl.oclc.org/ooxml/spreadsheetml/main';
const PRESENTATION_STRICT = 'http://purl.oclc.org/ooxml/presentationml/main';
const DRAWING_STRICT = 'http://purl.oclc.org/ooxml/drawingml/main';
const relationships = (body: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
const importZip = async (zip: JSZip, name: string) => importStaticDocument(new File([new Uint8Array(await zip.generateAsync({ type: 'uint8array' })).buffer], name));

/** `reference` is the attribute text inside <sheet>, e.g. `r:id="first"`. */
function workbook(namespaceDeclaration: string, references: [string, string]): JSZip {
  const zip = new JSZip();
  zip.file('xl/workbook.xml', `<workbook xmlns="${SPREADSHEET_STRICT}" ${namespaceDeclaration}><sheets><sheet name="Second" ${references[0]}/><sheet name="First" ${references[1]}/></sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', relationships('<Relationship Id="first" Target="worksheets/sheet1.xml"/><Relationship Id="second" Target="worksheets/sheet2.xml"/>'));
  zip.file('xl/worksheets/sheet1.xml', `<worksheet xmlns="${SPREADSHEET_STRICT}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>First sheet value</t></is></c></row></sheetData></worksheet>`);
  zip.file('xl/worksheets/sheet2.xml', `<worksheet xmlns="${SPREADSHEET_STRICT}"><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData></worksheet>`);
  return zip;
}

function presentation(namespaceDeclaration: string, references: [string, string]): JSZip {
  const zip = new JSZip();
  zip.file('ppt/presentation.xml', `<p:presentation xmlns:p="${PRESENTATION_STRICT}" ${namespaceDeclaration}><p:sldIdLst><p:sldId id="256" ${references[0]}/><p:sldId id="257" ${references[1]}/></p:sldIdLst></p:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels', relationships('<Relationship Id="first" Target="slides/slide1.xml"/><Relationship Id="second" Target="slides/slide2.xml"/>'));
  for (const [index, text] of ['First slide text', 'Second slide text'].entries()) {
    zip.file(`ppt/slides/slide${index + 1}.xml`, `<p:sld xmlns:p="${PRESENTATION_STRICT}" xmlns:a="${DRAWING_STRICT}"><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>`);
  }
  return zip;
}

const contentOf = async (zip: JSZip, name: string) => {
  const result = await importZip(zip, name);
  return { pageCount: result.document.pageCount, svgs: result.svgs, warnings: result.document.warnings };
};

test('relationship IDs are read by namespace URI, so the prefix does not change Strict or Transitional imports', async () => {
  for (const namespace of [STRICT, TRANSITIONAL]) {
    const control = await contentOf(workbook(`xmlns:r="${namespace}"`, ['r:id="second"', 'r:id="first"']), 'book.xlsx');
    assert.equal(control.pageCount, 2);
    assert.match(control.svgs[0], /Second/); assert.match(control.svgs[0], /A1: 42/);
    assert.match(control.svgs[1], /First/); assert.match(control.svgs[1], /A1: First sheet value/);
    for (const prefix of ['rel', 'R', 'ooxmlRelationships']) {
      const aliased = await contentOf(workbook(`xmlns:${prefix}="${namespace}"`, [`${prefix}:id="second"`, `${prefix}:id="first"`]), 'book.xlsx');
      assert.deepEqual(aliased, control, `${namespace} as ${prefix}`);
    }
    const slides = await contentOf(presentation(`xmlns:r="${namespace}"`, ['r:id="second"', 'r:id="first"']), 'deck.pptx');
    assert.equal(slides.pageCount, 2);
    assert.match(slides.svgs[0], /Second slide text/);
    assert.match(slides.svgs[1], /First slide text/);
    assert.deepEqual(await contentOf(presentation(`xmlns:rel="${namespace}"`, ['rel:id="second"', 'rel:id="first"']), 'deck.pptx'), slides);
  }
});

test('an unqualified id or an id in another namespace is never taken as a relationship ID', async () => {
  await assert.rejects(importZip(workbook('', ['id="second"', 'id="first"']), 'plain-id.xlsx'), /Worksheet Second does not have a supported internal source/);
  await assert.rejects(importZip(workbook('xmlns:r="urn:not-relationships"', ['r:id="second"', 'r:id="first"']), 'other.xlsx'), /Worksheet Second does not have a supported internal source/);
  await assert.rejects(importZip(presentation('xmlns:r="urn:not-relationships"', ['r:id="second"', 'r:id="first"']), 'other.pptx'), /Slide 1 does not have a supported internal source/);
  const parse = (xml: string) => new XmlParser().parseFromString(xml, 'application/xml').documentElement as unknown as Element;
  assert.equal(staticRelationshipId(parse(`<sheet xmlns:x="${STRICT}" id="plain" x:id="strict"/>`)), 'strict');
  assert.equal(staticRelationshipId(parse(`<sheet xmlns:x="${TRANSITIONAL}" x:id="transitional"/>`)), 'transitional');
  assert.equal(staticRelationshipId(parse('<sheet xmlns:r="urn:other" r:id="other" id="plain"/>')), '');
});

test('prefix changes keep the existing internal-only relationship checks', async () => {
  const zip = workbook(`xmlns:rel="${STRICT}"`, ['rel:id="second"', 'rel:id="first"']);
  zip.file('xl/_rels/workbook.xml.rels', relationships('<Relationship Id="first" Target="worksheets/sheet1.xml"/><Relationship Id="second" Target="https://example.invalid/sheet.xml" TargetMode="External"/>'));
  await assert.rejects(importZip(zip, 'external.xlsx'), /Worksheet Second does not have a supported internal source/);
  zip.file('xl/_rels/workbook.xml.rels', relationships('<Relationship Id="first" Target="worksheets/sheet1.xml"/><Relationship Id="second" Target="../../outside.xml"/>'));
  await assert.rejects(importZip(zip, 'outside.xlsx'), /Worksheet Second does not have a supported internal source/);
});
