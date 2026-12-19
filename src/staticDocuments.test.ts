import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser as XmlParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { importStaticDocument, staticPackagePath, staticTextPages, staticImageMime, staticImageIsAnimated, STATIC_MAX_FILE_BYTES } from './staticDocuments';

globalThis.DOMParser = XmlParser as unknown as typeof DOMParser;
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relationships = (body: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
const importZip = async (zip: JSZip, name: string) => importStaticDocument(new File([new Uint8Array(await zip.generateAsync({ type: 'uint8array' })).buffer], name));

test('browser Word import preserves text, tabs and breaks while escaping source markup', async () => {
  const zip = new JSZip();
  zip.file('word/document.xml', `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>日本語 &amp; &lt;script&gt;alert(1)&lt;/script&gt;</w:t><w:tab/><w:t>After tab</w:t><w:br/><w:t>Next line</w:t></w:r><w:del><w:r><w:delText>Deleted text</w:delText></w:r></w:del></w:p></w:body></w:document>`);
  zip.file('word/_rels/document.xml.rels', relationships('<Relationship Id="evil" Target="https://example.invalid/private" TargetMode="External"/>'));
  const originalFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = (() => { fetches++; throw new Error('Network use is forbidden during import'); }) as typeof fetch;
  try {
    const result = await importZip(zip, 'body.docx');
    assert.equal(result.document.fileType, 'docx');
    assert.equal(result.document.demo, false);
    assert.equal(result.document.needsReview, true);
    assert.match(result.document.sourceHash!, /^[a-f\d]{64}$/);
    assert.equal(result.document.pageCount, result.svgs.length);
    assert.match(result.svgs[0], /日本語 &amp; &lt;script&gt;alert\(1\)&lt;\/script&gt;    After tab/);
    assert.match(result.svgs[0], />Next line<\/text>/);
    assert.doesNotMatch(result.svgs[0], /<script\b|Deleted text|example\.invalid/i);
    assert.match(result.document.warnings.join(' '), /Original pagination/);
    assert.ok(result.sourceBuffer.byteLength);
    assert.equal(fetches, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test('Word reflow omits tracked move sources but keeps destination and paragraph-mark text', async () => {
  for (const ns of [W, 'http://purl.oclc.org/ooxml/wordprocessingml/main']) {
    const zip = new JSZip();
    zip.file('word/document.xml', `<w:document xmlns:w="${ns}" xmlns:other="urn:other"><w:body>
      <w:moveFrom><w:p><w:r><w:t>stale block</w:t></w:r></w:p></w:moveFrom>
      <w:p><w:pPr><w:rPr><w:moveFrom/></w:rPr></w:pPr><w:r><w:t>ordinary text</w:t></w:r>
        <w:moveFrom><w:r><w:t>stale inline</w:t></w:r></w:moveFrom>
        <w:moveTo><w:r><w:t>current text</w:t></w:r><w:ins><w:r><w:t> edited</w:t></w:r></w:ins></w:moveTo>
        <other:moveFrom><w:r><w:t> foreign wrapper</w:t></w:r></other:moveFrom></w:p>
    </w:body></w:document>`);
    const { svgs } = await importZip(zip, 'tracked.docx');
    const content = svgs.join('');
    assert.doesNotMatch(content, /stale block|stale inline/);
    assert.match(content, /ordinary textcurrent text edited foreign wrapper/);
  }
});

test('PowerPoint follows presentation relationship order and never follows external slide sources', async () => {
  const zip = new JSZip();
  zip.file('ppt/presentation.xml', `<p:presentation xmlns:p="urn:p" xmlns:r="${R}"><p:sldIdLst><p:sldId r:id="second"/><p:sldId r:id="first"/></p:sldIdLst></p:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels', relationships('<Relationship Id="first" Target="slides/slide1.xml"/><Relationship Id="second" Target="slides/slide2.xml"/>'));
  zip.file('ppt/slides/slide1.xml', '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:p><a:r><a:t>First source slide</a:t></a:r></a:p></p:sld>');
  zip.file('ppt/slides/slide2.xml', '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:p><a:r><a:t>Second source slide</a:t></a:r></a:p></p:sld>');
  const result = await importZip(zip, 'slides.pptx');
  assert.equal(result.document.pageCount, 2);
  assert.match(result.svgs[0], /Second source slide/);
  assert.match(result.svgs[1], /First source slide/);
  zip.file('ppt/_rels/presentation.xml.rels', relationships('<Relationship Id="first" Target="slides/slide1.xml"/><Relationship Id="second" Target="https://example.invalid/slide.xml" TargetMode="External"/>'));
  await assert.rejects(importZip(zip, 'external.pptx'), /supported internal source/);
});

test('Office relationship IDs use the namespace, not the attribute prefix or unqualified ID', async () => {
  const strict = 'http://purl.oclc.org/ooxml/officeDocument/relationships';
  const variants = [`alt:id="first" xmlns:alt="${strict}"`, `alt:id="first" xmlns:alt="${R}"`];
  const invalid = ['xmlns:r="urn:foreign" r:id="first"', ''];
  for (const ext of ['xlsx', 'pptx'] as const) {
    const workbook = ext === 'xlsx';
    const part = workbook ? 'xl/workbook.xml' : 'ppt/presentation.xml';
    const rels = workbook ? 'xl/_rels/workbook.xml.rels' : 'ppt/_rels/presentation.xml.rels';
    const zip = new JSZip();
    const folder = workbook ? 'worksheets' : 'slides';
    zip.file(rels, relationships(`<Relationship Id="first" Target="${folder}/a.xml"/><Relationship Id="second" Target="${folder}/b.xml"/>`));
    for (const marker of ['a', 'b']) {
      const body = workbook ? `<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>marker-${marker}</t></is></c></row></sheetData></worksheet>`
        : `<sld><p><r><t>marker-${marker}</t></r></p></sld>`;
      zip.file(`${workbook ? 'xl' : 'ppt'}/${folder}/${marker}.xml`, body);
    }
    const root = workbook ? 'workbook' : 'presentation';
    const list = workbook ? 'sheets' : 'sldIdLst';
    const item = workbook ? 'sheet' : 'sldId';
    const setXml = (first: string) => zip.file(part, `<${root} xmlns:kept="${strict}"><${list}><${item} name="Alpha" id="first" ${first}/><${item} name="Beta" id="second" kept:id="second"/></${list}></${root}>`);
    for (const good of variants) {
      setXml(good);
      const { svgs } = await importZip(zip, `alias.${ext}`);
      assert.equal(svgs.length, 2);
      assert.match(svgs[0], /marker-a/);
      assert.match(svgs[1], /marker-b/);
    }
    for (const bad of invalid) {
      setXml(bad);
      await assert.rejects(importZip(zip, `invalid.${ext}`), /supported internal source/);
    }
  }
});

function workbookFixture(): JSZip {
  const zip = new JSZip();
  zip.file('xl/workbook.xml', `<workbook xmlns="urn:x" xmlns:r="${R}"><sheets><sheet name="入力シート" r:id="sheet1"/></sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', relationships('<Relationship Id="sheet1" Target="worksheets/sheet1.xml"/>'));
  zip.file('xl/sharedStrings.xml', '<sst xmlns="urn:x"><si><r><t>Customer </t></r><r><t>name</t></r></si></sst>');
  zip.file('xl/worksheets/sheet1.xml', '<worksheet xmlns="urn:x"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Named value</t></is></c><c r="C1" t="b"><v>1</v></c><c r="D1"><f>SUM(1,2)</f><v>3</v></c><c r="E1"><f>NOW()</f></c></row></sheetData></worksheet>');
  return zip;
}

test('Excel browser import retains cell addresses, rich/shared strings and formula cache distinctions', async () => {
  const result = await importZip(workbookFixture(), 'cells.xlsx');
  const content = result.svgs.join('');
  for (const expected of ['A1: Customer name', 'B1: Named value', 'C1: TRUE', 'D1: 3', 'E1: [Formula without a cached result: =NOW()]']) assert.ok(content.includes(expected), expected);
  assert.match(result.document.warnings.join(' '), /not recalculated/);
  assert.match(result.document.warnings.join(' '), /no cached result/);
  assert.match(content, /入力シート/);
});

function importRows(rows: string, tail = '') {
  const zip = workbookFixture();
  zip.file('xl/worksheets/sheet1.xml', '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<sheetData>' + rows + '</sheetData>' + tail + '</worksheet>');
  return importZip(zip, 'rows.xlsx');
}

test('Excel formula caches distinguish explicit empty strings from absent and empty numeric values', async () => {
  const result = await importRows(
    '<row r="1"><c r="A1" t="str"><f>IF(1=1,"","no")</f><v></v></c>'
    + '<c r="B1"><f>SUM(1,2)</f></c><c r="C1"><f>SUM(1,2)</f><v>3</v></c>'
    + '<c r="D1" t="n"><f>1+2</f><v/></c><c r="E1"><f>0</f><v>0</v></c>'
    + '<c r="F1" t="b"><f>FALSE()</f><v>0</v></c><c r="G1" t="str"><f>"00007"</f><v>00007</v></c></row>',
  );
  const values = Array.from(result.svgs[0].matchAll(/>([A-Z]+[0-9]+: [^<]+)<\/text>/g), match => match[1]);
  assert.deepEqual(values, [
    'B1: [Formula without a cached result: =SUM(1,2)]', 'C1: 3',
    'D1: [Formula without a cached result: =1+2]', 'E1: 0', 'F1: FALSE', 'G1: 00007',
  ]);
  assert.equal(result.document.warnings.filter(warning => warning.includes('no cached result')).length, 1);
});

test('Excel shared formula followers need a cache even without their own formula text', async () => {
  const sheet = (value: string) => importRows(
    '<row r="1"><c r="A1" t="str"><f t="shared" ref="A1:B1" si="0">""</f><v/></c>'
    + '<c r="B1" t="str"><f t="shared" si="0"/>' + value + '</c></row>',
  );
  const empty = await sheet('<v></v>');
  assert.match(empty.svgs[0], /No body text/);
  assert.doesNotMatch(empty.document.warnings.join(' '), /no cached result/);
  const missing = await sheet('');
  assert.match(missing.svgs[0], /B1: \[Formula without a cached result\]/);
  assert.doesNotMatch(missing.svgs[0], /A1:/);
  assert.match(missing.document.warnings.join(' '), /no cached result/);
});

test('omitted row and cell references give the same browser preview as explicit addresses', async () => {
  const explicit = '<row r="1"><c r="A1"><v>42</v></c><c r="B1"><v>84</v></c></row>'
    + '<row r="2"><c r="A2"><v>126</v></c><c r="B2"><v>168</v></c></row>';
  const control = await importRows(explicit);
  for (const omitted of [/ r="\d+"/g, / r="[AB]\d+"/g, / r="[^"]+"/g]) {
    const inferred = await importRows(explicit.replace(omitted, ''));
    assert.deepEqual(inferred.svgs, control.svgs);
    assert.deepEqual(inferred.document.warnings, control.document.warnings);
    assert.notEqual(inferred.document.sourceHash, control.document.sourceHash);
  }
  for (const cell of ['A1: 42', 'B1: 84', 'A2: 126', 'B2: 168']) assert.ok(control.svgs[0].includes(cell));
});

test('mixed Excel references advance over blank cells and rows, not over gaps or extension metadata', async () => {
  const result = await importRows(
    '<row r="4" spans="3:27"><c r="C4" t="s"><v>0</v></c><c/><c t="inlineStr"><is><t>Next</t></is></c></row>'
    + '<row/><row><c t="b"><v>1</v></c><c r="Z6"/><c><f>2+3</f><v>5</v></c></row>'
    + '<row r="6"><c r="AZ6"><v>8</v></c><c><v>9</v></c></row>',
    '<mergeCells count="1"><mergeCell ref="C4:D4"/></mergeCells>'
    + '<extLst><ext uri="test"><foreign:row xmlns:foreign="urn:foreign"><foreign:c><foreign:v>Ignored</foreign:v></foreign:c></foreign:row></ext></extLst>',
  );
  const values = Array.from(result.svgs[0].matchAll(/>([A-Z]+\d+: [^<]+)<\/text>/g), match => match[1]);
  assert.deepEqual(values, ['C4: Customer name', 'E4: Next', 'A6: TRUE', 'AA6: 5', 'AZ6: 8', 'BA6: 9']);
  assert.doesNotMatch(result.svgs[0], /Ignored/);
});

test('inference resets for each sheet and stays sparse at the last Excel row and column', async () => {
  const zip = workbookFixture();
  zip.file('xl/workbook.xml', '<workbook xmlns="urn:x" xmlns:r="' + R + '"><sheets><sheet name="End" r:id="first"/><sheet name="Start" r:id="second"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', relationships('<Relationship Id="first" Target="worksheets/sheet1.xml"/><Relationship Id="second" Target="worksheets/sheet2.xml"/>'));
  zip.file('xl/worksheets/sheet1.xml', '<worksheet xmlns="urn:x"><dimension ref="A1:XFD1048576"/><sheetData><row r="1048575"/><row><c r="XFC1048576"/><c><v>42</v></c></row></sheetData></worksheet>');
  zip.file('xl/worksheets/sheet2.xml', '<x:worksheet xmlns:x="urn:x"><x:sheetData><x:row><x:c><x:v>84</x:v></x:c></x:row></x:sheetData></x:worksheet>');
  const result = await importZip(zip, 'two.xlsx');
  assert.equal(result.svgs.length, 2);
  assert.match(result.svgs[0], /XFD1048576: 42/);
  assert.match(result.svgs[1], /A1: 84/);
});

test('malformed, conflicting and out-of-grid references fail rather than being silently reassigned', async () => {
  for (const rows of ['<row r=""/>', '<row r="0"/>', '<row r="1.5"/>', '<row r="1e2"/>', '<row r="1048577"/>',
    '<row r="1048576"/><row/>', '<row r="3"/><row r="2"/>']) {
    await assert.rejects(importRows(rows), /invalid row index/, rows);
  }
  for (const cells of ['<c r=""/>', '<c r="$A$1"/>', '<c r="A0"/>', '<c r="A2"/>', '<c r="XFE1"/>',
    '<c r="XFD1"/><c/>', '<c/><c r="A1"/>', '<c r="D1"/><c r="B1"/>', '<c/></row><row r="1"><c/>']) {
    await assert.rejects(importRows('<row>' + cells + '</row>'), /invalid cell address/, cells);
  }
  await assert.rejects(importRows('<row r="4"><c r="C5"><v>8</v></c></row>'), /invalid cell address/);
  await assert.rejects(importRows('<row>' + '<c/>'.repeat(15_000) + '</row><row>' + '<c/>'.repeat(15_001) + '</row>'), /too many populated cells/);
});

test('chart sheets stay empty and malformed worksheet tables are not silently combined', async () => {
  const zip = workbookFixture();
  zip.file('xl/worksheets/sheet1.xml', '<chartsheet xmlns="urn:x"><sheetViews/></chartsheet>');
  const chart = await importZip(zip, 'chart.xlsx');
  assert.match(chart.svgs[0], /No body text/);
  for (const children of ['<c r="A1"><v>12</v></c>', '<sheetData/><sheetData/>']) {
    zip.file('xl/worksheets/sheet1.xml', '<worksheet xmlns="urn:x">' + children + '</worksheet>');
    await assert.rejects(importZip(zip, 'malformed.xlsx'), /invalid worksheet cell table/);
  }
});

test('Office imports reject malformed references, XML entities and oversized XML parts', async () => {
  const workbook = workbookFixture();
  workbook.file('xl/worksheets/sheet1.xml', '<worksheet xmlns="urn:x"><sheetData><row r="1"><c r="A1" t="s"><v>99</v></c></row></sheetData></worksheet>');
  await assert.rejects(importZip(workbook, 'bad.xlsx'), /shared-string reference/);
  const word = new JSZip();
  word.file('word/document.xml', '<!DOCTYPE test [<!ENTITY e SYSTEM "https://example.invalid/secret">]><document>&e;</document>');
  await assert.rejects(importZip(word, 'entities.docx'), /entity declarations/);
  word.file('word/document.xml', ' '.repeat(8 * 1024 * 1024 + 1));
  await assert.rejects(importZip(word, 'large.docx'), /size limit/);
});

test('text previews preserve all Unicode content across bounded pages without source markup', () => {
  const words = Array.from({ length: 100 }, (_, index) => `Line ${index} 日本語😀 & <unsafe>`);
  const pages = staticTextPages('long document', words);
  assert.ok(pages.length > 1);
  const combined = pages.map((page) => page.svg).join('');
  for (const word of words) assert.ok(combined.includes(word.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')));
  assert.doesNotMatch(combined, /<unsafe>/);
  assert.throws(() => staticTextPages('huge', Array(5000).fill('text')), /exceeds 120 pages/);
});

test('package targets stay inside their archive and image signatures are verified', () => {
  assert.equal(staticPackagePath('ppt/presentation.xml', 'slides/slide1.xml'), 'ppt/slides/slide1.xml');
  assert.equal(staticPackagePath('xl/workbook.xml', '/xl/worksheets/sheet1.xml'), 'xl/worksheets/sheet1.xml');
  for (const target of ['../../secret', 'https://example.invalid/a', '//example.invalid/a', 'file:///secret', '..\\secret', 'slides/slide1.xml?secret']) assert.equal(staticPackagePath('ppt/presentation.xml', target), null);
  assert.equal(staticImageMime(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])), 'image/png');
  assert.equal(staticImageMime(new Uint8Array([255, 216, 255, 0])), 'image/jpeg');
  assert.equal(staticImageMime(new TextEncoder().encode('<svg/>')), null);
});

test('empty, unsupported and oversized browser imports fail before decoding', async () => {
  await assert.rejects(importStaticDocument(new File([], 'empty.pdf')), /empty/);
  await assert.rejects(importStaticDocument(new File(['<svg/>'], 'image.svg')), /Choose a PDF/);
  await assert.rejects(importStaticDocument(new File([new Uint8Array(STATIC_MAX_FILE_BYTES + 1)], 'large.pdf')), /30 MB/);
});

test('animation detection checks container metadata rather than compressed image contents', () => {
  const webp = new Uint8Array(24);
  webp.set(new TextEncoder().encode('VP8 '), 12); webp[20] = 2;
  assert.equal(staticImageIsAnimated(webp, 'image/webp'), false);
  webp.set(new TextEncoder().encode('VP8X'), 12);
  assert.equal(staticImageIsAnimated(webp, 'image/webp'), true);
  const png = new Uint8Array(32);
  new DataView(png.buffer).setUint32(8, 12);
  png.set(new TextEncoder().encode('IDAT'), 12); png.set(new TextEncoder().encode('acTL'), 16);
  assert.equal(staticImageIsAnimated(png, 'image/png'), false);
  png.set(new TextEncoder().encode('acTL'), 12);
  assert.equal(staticImageIsAnimated(png, 'image/png'), true);
});

test('Excel browser import separates phonetic guides from shared and inline cell values', async () => {
  const build = (phonetics: boolean) => {
    const zip = workbookFixture();
    const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const guide = (reading: string) => phonetics
      ? '<rPh sb="0" eb="2"><t>' + reading + '</t></rPh><phoneticPr fontId="1"/>' : '';
    zip.file('xl/sharedStrings.xml', '<sst xmlns="' + ns + '">'
      + '<si><t>東京</t>' + guide('トウキョウ') + '</si>'
      + '<si><r><t>京都</t></r><r><t xml:space="preserve"> Station</t></r>' + guide('キョウト') + '</si></sst>');
    zip.file('xl/worksheets/sheet1.xml', '<worksheet xmlns="' + ns + '"><sheetData><row r="1">'
      + '<c r="A1" t="s"><v>0</v></c>'
      + '<c r="B1" t="inlineStr"><is><t>大阪</t>' + guide('オオサカ') + '</is></c>'
      + '<c r="C1" t="s"><v>1</v></c>'
      + '<c r="D1" t="inlineStr"><is><r><t>神戸</t></r><r><t>港</t></r>' + guide('コウベ') + '</is></c>'
      + '<c r="E1" t="inlineStr"><is><r><t>ABC</t></r><r><t>123</t></r></is></c>'
      + '</row></sheetData></worksheet>');
    return importZip(zip, 'readings.xlsx');
  };
  const original = await build(true);
  const control = await build(false);
  const svg = original.svgs.join('');
  for (const text of ['A1: 東京', 'B1: 大阪', 'C1: 京都 Station', 'D1: 神戸港', 'E1: ABC123']) {
    assert.ok(svg.includes('>' + text + '</text>'), text);
  }
  assert.deepEqual(original.svgs, control.svgs);
  assert.notEqual(original.document.sourceHash, control.document.sourceHash);
});
