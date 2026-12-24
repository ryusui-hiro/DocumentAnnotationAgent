import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import test from 'node:test';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, StandardFonts, decodePDFRawStream, degrees } from 'pdf-lib';
import { preview, type PreviewReport } from 'document-svg';
import { PagedDocumentAdapter, searchDocumentAdapters, type DocumentAdapter } from './documentAdapter';

async function decodedPageContentStreams(pdf: PDFDocument, pageIndex: number) {
  const page = pdf.getPage(pageIndex);
  const contents = page.node.Contents();
  const entries = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
  return entries.map((entry) => {
    const stream = pdf.context.lookup(entry);
    assert.ok(stream instanceof PDFRawStream, 'page content entry resolves to a PDF stream');
    return new TextDecoder().decode(decodePDFRawStream(stream).decode());
  });
}

function readSimpleWinAnsiText(content: string) {
  return [...content.matchAll(/<([0-9a-f]+)>\s*Tj/giu)]
    .map((match) => Buffer.from(match[1]!, 'hex').toString('latin1'))
    .join('');
}

test('paged adapter exposes structure, inspects page SVG, and searches text across pages', () => {
  const report = {
    sourceFormat: 'PDF', pageCount: 2,
    pages: [
      { number: 1, widthPoints: 612, heightPoints: 792, warningCount: 0, warnings: [], svg: '<svg><text x="40" y="80">Termination for convenience</text></svg>' },
      { number: 2, widthPoints: 612, heightPoints: 792, warningCount: 1, warnings: ['low resolution'], svg: '<svg><text x="24" y="50">Termination &#x2014; review</text></svg>' },
    ],
  } as unknown as PreviewReport;
  const adapter = new PagedDocumentAdapter('contract.pdf', report);

  assert.equal(adapter.open().fileName, 'contract.pdf');
  assert.equal(adapter.getStructure().kind, 'paged');
  assert.equal(adapter.getStructure().pages?.length, 2);
  assert.equal(adapter.inspect({ kind: 'page', pageNumber: 2 }).kind, 'page');
  assert.deepEqual(adapter.search('termination').map((item) => item.location), [
    { kind: 'page', pageNumber: 1 },
    { kind: 'page', pageNumber: 2 },
  ]);
  assert.match(adapter.search('termination')[1]?.excerpt ?? '', /Termination — review/);
});

test('PDF search reads only converter-marked text outlines in page order, not arbitrary labels or targets', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">
    <text x="0" y="10" aria-label="Not another match">Reference: first</text>
    <g>
      <path aria-label="Reference: Cafe&#x301;  &amp; tea" data-semantic-role="text" data-content-kind="text-outline" d="M1 1L2 2"/>
      <path data-content-kind='text-outline' data-semantic-role='text' aria-label='Отметка: краи&#774;'/>
    </g>
    <path aria-label="Shape" data-semantic-role="text"/>
    <path aria-label="Different role" data-content-kind="text-outline" data-semantic-role="shape"/>
    <image aria-label="Photo" data-content-kind="text-outline" data-semantic-role="text"/>
    <path data-content-kind="text-outline" data-semantic-role="text" aria-label="  "/>
    <path data-content-kind="text-outline" data-semantic-role="text"/>
    <text x="0" y="50">Reference: Cafe</text>
  </svg>`;
  const report = {
    sourceFormat: 'pdf', pageCount: 1,
    pages: [{ number: 1, widthPoints: 200, heightPoints: 100, warningCount: 0, warnings: [], svg }],
  } as unknown as PreviewReport;
  const adapter = new PagedDocumentAdapter('labels.pdf', report);
  const original = 'Reference: Cafe\u0301  & tea';
  assert.deepEqual(adapter.getPageText(1), ['Reference: first', original, 'Отметка: краи\u0306', 'Reference: Cafe']);
  assert.deepEqual(adapter.search('reference', 2).map((match) => match.excerpt), ['Reference: first', original]);
  assert.deepEqual(adapter.search('CAFÉ'), [{ location: { kind: 'page', pageNumber: 1 }, excerpt: original, matchType: 'text' }]);
  assert.equal(adapter.search('Café & tea')[0]?.excerpt, original);
  assert.deepEqual(adapter.search('Cafe'), [{ location: { kind: 'page', pageNumber: 1 }, excerpt: 'Reference: Cafe', matchType: 'text' }]);
  assert.deepEqual(adapter.search('край').map((match) => match.excerpt), ['Отметка: краи\u0306']);
  assert.equal(adapter.getPositionedPageTextBlocks(1).some((block) => block.text.includes('Отметка')), false);
  const slides = new PagedDocumentAdapter('slides.pptx', { ...report, sourceFormat: 'pptx' });
  assert.deepEqual(slides.getPageText(1), adapter.getPageText(1));
});

test('a search reads Japanese words across runs, spacing, ways of writing and wrapped lines', () => {
  const line = (y: number, content: string, x = 10) => `<text x="${x}" y="${y}" font-size="10">${content}</text>`;
  const adapter = new PagedDocumentAdapter('contract.docx', {
    sourceFormat: 'docx', pageCount: 1,
    pages: [{ number: 1, widthPoints: 200, heightPoints: 200, warningCount: 0, warnings: [],
      svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">${[
        line(20, '<tspan>第1条 </tspan><tspan font-weight="700">契約</tspan><tspan>期間</tspan>'),
        line(40, '注　意　事　項'),
        line(60, 'ｶﾞｲﾄﾞﾗｲﾝ ＡＢＣ ㍻'),
        line(80, '⻑野県 葛\u{e0100}城市'),
        line(100, 'この文書は、個人情報の保'),
        line(112, '護に関する規程を定める。'),
        line(150, '品名'), line(150, '数量', 120),
      ].join('')}</svg>` }],
  } as unknown as PreviewReport);
  const found = (query: string) => adapter.search(query).map((match) => match.excerpt);
  assert.deepEqual(found('契約期間'), ['第1条 契約期間']);
  assert.deepEqual(found('注意事項'), ['注 意 事 項']);
  assert.deepEqual(found('ガイドライン'), ['ｶﾞｲﾄﾞﾗｲﾝ ＡＢＣ ㍻']);
  assert.deepEqual(found('abc'), ['ｶﾞｲﾄﾞﾗｲﾝ ＡＢＣ ㍻']);
  assert.deepEqual(found('平成'), ['ｶﾞｲﾄﾞﾗｲﾝ ＡＢＣ ㍻']);
  assert.deepEqual(found('長野県'), ['⻑野県 葛\u{e0100}城市']);
  assert.deepEqual(found('葛城市'), ['⻑野県 葛\u{e0100}城市']);
  // Cut by the end of a line.
  assert.deepEqual(found('個人情報の保護'), ['個人情報の保護']);
  // Side by side in a table is not one word.
  assert.deepEqual(found('品名数量'), []);
});

test('a search finds a word however its letters are written, but not one with other accents', () => {
  const adapter = new PagedDocumentAdapter('ordinary.pdf', {
    sourceFormat: 'PDF', pageCount: 1,
    pages: [{ number: 1, widthPoints: 200, heightPoints: 100, warningCount: 0, warnings: [],
      svg: '<svg><text>Café</text><text>Ｃａｆé</text></svg>' }],
  } as unknown as PreviewReport);
  assert.deepEqual(adapter.search(' Cafe\u0301 ').map((match) => match.excerpt), ['Café', 'Ｃａｆé']);
  assert.deepEqual(adapter.search('Cafe'), []);
});

test('PDF search reads words across per-glyph tspans in the document-svg preview', async () => {
  const report = await preview(resolve('public/demo-specification.pdf'));
  const adapter = new PagedDocumentAdapter('demo-specification.pdf', report);
  assert.deepEqual(adapter.search('FIELDNOTES').map((result) => result.location), [
    { kind: 'page', pageNumber: 1 }, { kind: 'page', pageNumber: 2 }, { kind: 'page', pageNumber: 3 },
  ]);
  assert.equal(adapter.search('MAX FASTENING TORQUE')[0]?.excerpt, 'MAX FASTENING TORQUE');
});

test('PDF structure exposes cautious heading candidates and aligned table row evidence', () => {
  const report = {
    sourceFormat: 'PDF', pageCount: 1,
    pages: [{
      number: 1, widthPoints: 120, heightPoints: 160, warningCount: 0, warnings: [],
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="160" viewBox="0 0 120 160"><text x="8" y="26" font-size="20" font-weight="700">Contract Review</text><text x="10" y="65" font-size="10" font-weight="700">Party</text><text x="70" y="65" font-size="10" font-weight="700">Right</text><text x="10" y="85" font-size="10">Buyer</text><text x="70" y="85" font-size="10">May terminate on notice</text><text x="8" y="110" font-size="20" font-weight="700">55 dBA maximum</text><text x="8" y="132" font-size="20" font-weight="700">WARNING Isolate the power supply.</text></svg>',
    }],
  } as unknown as PreviewReport;
  const adapter = new PagedDocumentAdapter('contract.pdf', report);

  const outlinePage = adapter.getStructure().pages?.[0];
  assert.equal(outlinePage?.headingCandidates?.length, 1);
  assert.deepEqual(outlinePage?.headingCandidates?.[0]?.text, 'Contract Review');
  assert.equal(outlinePage?.headingCandidates?.[0]?.fontSize, 20);
  assert.equal(outlinePage?.headingCandidates?.[0]?.bold, true);
  assert.ok(outlinePage?.headingCandidates?.[0]?.boundingBox.x! > 0.06);

  const rowHints = adapter.getPageTextRowHints(1);
  assert.deepEqual(rowHints.map((row) => row.cells.map((cell) => cell.text)), [
    ['Party', 'Right'],
    ['Buyer', 'May terminate on notice'],
  ]);
  assert.ok(rowHints[0]!.cells[0]!.boundingBox.x < rowHints[0]!.cells[1]!.boundingBox.x);
  assert.equal(rowHints[0]!.cells[0]!.bold, true);
});

test('paged adapter keeps canonical review records and exports approved annotations through one format adapter', async () => {
  const report = {
    sourceFormat: 'PDF', pageCount: 1,
    pages: [{ number: 1, widthPoints: 120, heightPoints: 160, warningCount: 0, warnings: [], svg: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="160"><text x="4" y="20">Clause</text></svg>' }],
  } as unknown as PreviewReport;
  const adapter = new PagedDocumentAdapter('contract.pdf', report, 'doc-1');
  const record = {
    id: 'confirmed-1', documentId: 'doc-1', target: { kind: 'page' as const, page: 1, boundingBox: { x: 0.1, y: 0.2, width: 0.4, height: 0.1 } },
    label: 'TERMINATION', evidence: 'Either party may terminate.', explanation: 'The clause allows termination.', reviewPriority: 'medium' as const, status: 'auto' as const,
  };
  const review = { ...record, id: 'review-1', status: 'needs_review' as const, reviewPriority: 'high' as const };
  adapter.replaceAnnotations([record, review]);
  assert.deepEqual(adapter.listAnnotations().map((annotation) => annotation.status), ['auto', 'needs_review']);
  assert.throws(() => adapter.annotate({ ...record, documentId: 'another-document' }), /different document/);
  assert.throws(() => adapter.annotate({ ...record, target: { ...record.target, boundingBox: { x: 0.9, y: 0.2, width: 0.4, height: 0.1 } } }), /fit inside/);
  assert.throws(() => adapter.replaceAnnotations([record, { ...review, target: { ...review.target, page: 99 } }]), /target does not exist/);
  assert.deepEqual(adapter.listAnnotations().map((annotation) => annotation.id), ['confirmed-1', 'review-1'], 'a rejected replacement leaves the prior adapter state intact');

  const json = await adapter.export({ format: 'annotations-json' });
  const jsonBody = JSON.parse(json.buffer.toString()) as { documentAnnotations: Array<{ id: string }> };
  assert.deepEqual(jsonBody.documentAnnotations.map((annotation) => annotation.id), ['confirmed-1', 'review-1']);

  const csv = await adapter.export({ format: 'annotations-csv' });
  const csvBody = csv.buffer.toString('utf8');
  assert.equal(csv.fileName, 'contract-annotations.csv');
  assert.ok(csvBody.startsWith('\uFEFF'));
  assert.match(csvBody, /"review-1"/);
  assert.match(csvBody, /"needs_review"/);

  const native = await adapter.export({ format: 'native-annotated' });
  assert.match(native.buffer.toString('latin1', 0, 8), /^%PDF-/);
  assert.equal(native.annotationsExported, 1, 'review-only records remain in JSON but are not applied to native exports');
});

test('PDF native export preserves searchable source content and adds vector annotations without changing the source', async () => {
  const sourcePdf = await PDFDocument.create();
  const sourcePage = sourcePdf.addPage([612, 792]);
  const sourceFont = await sourcePdf.embedFont(StandardFonts.Helvetica);
  sourcePage.drawText('Clause remains text-searchable in the exported PDF.', { x: 48, y: 700, size: 14, font: sourceFont });
  const sourceBuffer = Buffer.from(await sourcePdf.save());
  const originalBytes = Buffer.from(sourceBuffer);
  const originalHash = createHash('sha256').update(sourceBuffer).digest('hex');
  const sourceContentStreams = await decodedPageContentStreams(await PDFDocument.load(sourceBuffer), 0);
  const report = {
    sourceFormat: 'PDF', pageCount: 1,
    pages: [{
      number: 1, widthPoints: 612, heightPoints: 792, warningCount: 0, warnings: [],
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="612" height="792"><text x="48" y="92">Clause remains text-searchable in the exported PDF.</text></svg>',
    }],
  } as unknown as PreviewReport;
  const adapter = new PagedDocumentAdapter('searchable.pdf', report, 'searchable-pdf', sourceBuffer);
  adapter.replaceAnnotations([{
    id: 'source-pdf-annotation', documentId: 'searchable-pdf',
    target: { kind: 'page', page: 1, boundingBox: { x: 0.1, y: 0.2, width: 0.4, height: 0.1 } },
    label: 'TERMINATION', evidence: 'Clause remains text-searchable.', explanation: 'This clause is in scope.',
    reviewPriority: 'low', status: 'auto', color: '#278779',
  }]);

  const result = await adapter.export({ format: 'native-annotated' });
  const exportedPdf = await PDFDocument.load(result.buffer);
  const exportedContentStreams = await decodedPageContentStreams(exportedPdf, 0);
  const extractedText = readSimpleWinAnsiText(exportedContentStreams.join('\n'));

  assert.equal(result.fileName, 'searchable-annotated.pdf');
  assert.equal(result.annotationsExported, 1);
  assert.equal(exportedPdf.getPageCount(), 1, 'export keeps the original page structure');
  assert.match(extractedText, /Clause remains text-searchable in the exported PDF\./);
  assert.ok(sourceContentStreams.some((stream) => exportedContentStreams.includes(stream)), 'the original page content stream remains in the output');
  const overlayStreams = exportedContentStreams.filter((stream) => !sourceContentStreams.includes(stream)).join('\n');
  assert.match(overlayStreams, /244\.8/, 'the annotation rectangle width was added as PDF vector content');
  assert.match(overlayStreams, /79\.2/, 'the annotation rectangle height was added as PDF vector content');
  assert.deepEqual(sourceBuffer, originalBytes, 'export does not mutate the supplied source bytes');
  assert.equal(createHash('sha256').update(sourceBuffer).digest('hex'), originalHash, 'the original source hash is unchanged');
});

test('PDF export attaches Unicode notes to their rotated source pages while preserving existing annotations', async () => {
  const sourcePdf = await PDFDocument.create();
  const rotations = [0, 90, 180, 270];
  const pages = rotations.map((rotation) => {
    const page = sourcePdf.addPage([612, 792]);
    page.setCropBox(10, 20, 500, 700);
    page.setRotation(degrees(rotation));
    return page;
  });
  const existingNote = sourcePdf.context.obj({
    Type: PDFName.of('Annot'), Subtype: PDFName.of('Text'), Rect: [30, 40, 48, 58],
    NM: PDFHexString.fromText('original-reviewer-note'), Contents: PDFHexString.fromText('既存レビューコメント'), P: pages[1]!.ref,
  });
  pages[1]!.node.addAnnot(sourcePdf.context.register(existingNote));
  const source = Buffer.from(await sourcePdf.save());
  const original = Buffer.from(source);
  const report = {
    sourceFormat: 'PDF', pageCount: pages.length,
    pages: rotations.map((rotation, index) => ({
      number: index + 1,
      widthPoints: rotation % 180 ? 700 : 500,
      heightPoints: rotation % 180 ? 500 : 700,
      warningCount: 0, warnings: [], svg: '<svg/>',
    })),
  } as unknown as PreviewReport;
  const adapter = new PagedDocumentAdapter('日本語レビュー.pdf', report, 'notes-doc', source);
  const records = rotations.map((_, index) => ({
    id: `note-${index + 1}`, documentId: 'notes-doc',
    target: { kind: 'page' as const, page: index + 1, boundingBox: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 } },
    label: `条項 ${index + 1}`, note: '通知期限を確認してください 📝',
    evidence: '契約終了の30日前までに通知する。', explanation: '解約に必要な事前通知の期限です。',
    reviewPriority: 'medium' as const, status: index === 0 ? 'auto' as const : 'corrected' as const,
  }));
  adapter.replaceAnnotations([...records, { ...records[0]!, id: 'unconfirmed', status: 'needs_review' }]);

  const result = await adapter.export({ format: 'native-annotated' });
  assert.equal(result.annotationsExported, 4);
  assert.equal(result.metadata?.commentsAdded, 4);
  assert.deepEqual(source, original, 'source bytes remain unchanged');
  const exported = await PDFDocument.load(result.buffer);
  const expectedRectangles = [
    [60, 510, 210, 580],
    [110, 90, 160, 300],
    [310, 160, 460, 230],
    [360, 440, 410, 650],
  ];
  const badgeBaselines: number[][] = [];
  for (let index = 0; index < rotations.length; index += 1) {
    const page = exported.getPage(index);
    const streams = (await decodedPageContentStreams(exported, index)).join('\n');
    const matrix = streams.match(/^(.+) Tm\n<31> Tj$/m);
    assert.ok(matrix, 'badge 1 has a text matrix in the exported page content');
    const [a, b] = matrix[1]!.trim().split(/\s+/).map(Number);
    // The first matrix column maps the text's rightward baseline to PDF
    // coordinates. Apply the page's clockwise viewing rotation to it.
    const angle = rotations[index]! * Math.PI / 180;
    badgeBaselines.push([
      Math.round(a! * Math.cos(angle) + b! * Math.sin(angle)),
      Math.round(-a! * Math.sin(angle) + b! * Math.cos(angle)) || 0,
    ]);
    assert.equal(page.getRotation().angle, rotations[index]);
    assert.deepEqual(page.getCropBox(), { x: 10, y: 20, width: 500, height: 700 });
    const notes = page.node.Annots()!.asArray().map((entry) => exported.context.lookup(entry, PDFDict));
    assert.equal(notes.length, index === 1 ? 2 : 1, 'the original note remains alongside the added comment');
    const newNote = notes.find((note) => note.lookup(PDFName.of('NM'), PDFHexString).decodeText() === `annotation-studio:note-${index + 1}`);
    assert.ok(newNote, 'each comment retains its stable application annotation id');
    assert.equal(newNote.lookup(PDFName.of('Subtype'), PDFName).asString(), '/Text');
    assert.equal(newNote.get(PDFName.of('P'))?.toString(), page.ref.toString(), 'the note references the correct PDF page');
    assert.equal(newNote.lookup(PDFName.of('Subj'), PDFHexString).decodeText(), `条項 ${index + 1}`);
    const contents = newNote.lookup(PDFName.of('Contents'), PDFHexString).decodeText();
    assert.match(contents, /通知期限を確認してください 📝/u);
    assert.match(contents, /契約終了の30日前までに通知する。/u);
    assert.match(contents, /解約に必要な事前通知の期限です。/u);
    assert.ok(contents.includes(`Review status: ${index === 0 ? 'auto' : 'corrected'}`));
    const rect = newNote.lookup(PDFName.of('Rect'), PDFArray);
    expectedRectangles[index]!.forEach((expected, coordinate) => {
      assert.ok(Math.abs(rect.lookup(coordinate, PDFNumber).asNumber() - expected) < 0.00001, 'comment geometry follows page crop and rotation');
    });
    if (index === 1) {
      const preservedNote = notes.find((note) => note.lookup(PDFName.of('NM'), PDFHexString).decodeText() === 'original-reviewer-note');
      assert.equal(preservedNote?.lookup(PDFName.of('Contents'), PDFHexString).decodeText(), '既存レビューコメント');
    }
  }
  assert.deepEqual(badgeBaselines, [[1, 0], [1, 0], [1, 0], [1, 0]],
    'badge numbers read left to right in the viewer at every page rotation');
});

test('search combines matches from paged and spreadsheet adapters without changing target types', () => {
  const pages = new PagedDocumentAdapter('contract.pdf', {
    sourceFormat: 'PDF', pageCount: 1,
    pages: [{ number: 1, widthPoints: 612, heightPoints: 792, warningCount: 0, warnings: [], svg: '<svg><text>Churn risk appears in this appendix.</text></svg>' }],
  } as unknown as PreviewReport);
  const spreadsheet: DocumentAdapter = {
    open: () => ({ fileName: 'customers.xlsx', fileType: 'XLSX', kind: 'spreadsheet' }),
    getStructure: () => ({ fileName: 'customers.xlsx', fileType: 'XLSX', kind: 'spreadsheet' }),
    inspect: () => { throw new Error('not used in search test'); },
    search: (query: string) => query === 'churn' ? [{ location: { kind: 'sheet', sheetName: 'Customers', range: 'E2' }, excerpt: 'HIGH', matchType: 'cell' as const }] : [],
    annotate: (annotation) => annotation,
    replaceAnnotations: () => undefined,
    listAnnotations: () => [],
    removeAnnotation: () => false,
    export: async (request) => ({ format: request.format, fileName: 'customers.json', contentType: 'application/json', buffer: Buffer.from('{}'), annotationsExported: 0, skipped: [] }),
  };
  const matches = searchDocumentAdapters([pages, spreadsheet], 'churn');

  assert.deepEqual(matches.map((item) => item.location), [
    { kind: 'page', pageNumber: 1 },
    { kind: 'sheet', sheetName: 'Customers', range: 'E2' },
  ]);
});
