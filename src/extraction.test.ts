import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { createExtractionArchive, cropPixels, excerptsMarkdown, extractableAnnotations, safeExtractionName } from './extraction';
import type { Annotation, ConvertedDocument } from './types';

const mark = (patch: Partial<Annotation> = {}): Annotation => ({ id: 'a', pageNumber: 1, x: .1, y: .2, width: .3, height: .2, label: '仕様', note: '注釈', color: '#147f7c', source: 'manual', ...patch });

test('extractions omit pending items and retain approved AI evidence in page order', () => {
  const rows = extractableAnnotations([mark({ id: 'pending', requiresReview: true, source: 'ai' }), mark({ id: 'later', pageNumber: 2 }), mark({ id: 'approved', source: 'ai', requiresReview: true, reviewedByHuman: true })]);
  assert.deepEqual(rows.map((item) => item.id), ['approved', 'later']);
});

test('crop covers fractional edge pixels, clamps to page, and rejects empty or nonfinite regions', () => {
  assert.deepEqual(cropPixels({ x: -.01, y: .101, width: .512, height: .91 }, 1000, 1000), { left: 0, top: 101, width: 502, height: 899 });
  for (const box of [{ x: 1.1, y: 0, width: .2, height: .2 }, { x: 0, y: 0, width: NaN, height: .2 }, { x: 0, y: 0, width: 0, height: .2 }]) assert.throws(() => cropPixels(box, 100, 100));
});

test('archive labels cannot create paths and excerpt Markdown cannot inject HTML or remote images', () => {
  assert.equal(safeExtractionName('../../重要:表?'), '-..-重要-表-');
  const note = excerptsMarkdown('元文書.pdf', [mark({ excerpt: '<img src=x>\n![tracking](https://example.test)', note: '確認済み' }), mark({ requiresReview: true, source: 'ai', note: 'pending secret' })]);
  assert.match(note, /1 件の書き出し対象注釈/);
  assert.match(note, /&lt;img src=x&gt;/);
  assert.ok(note.includes('\\!\\[tracking\\]'));
  assert.ok(!note.includes('pending secret'));
  assert.match(note, /確認済み/);
});

test('Markdown distinguishes automatic AI and human review and identifies same-name document revisions', () => {
  const marks = [
    mark({ source: 'ai', label: '点検記録', excerpt: 'Axis B inspection log' }),
    mark({ source: 'ai', reviewedByHuman: true, pageNumber: 2, label: '検査票' }),
    mark({ source: 'manual', reviewOutcome: 'corrected', pageNumber: 3 }),
    mark({ source: 'demo', pageNumber: 4 }),
    mark({ source: 'ai', requiresReview: true, label: '未確定' }),
  ];
  const note = excerptsMarkdown('inspection.pdf', marks, 'a'.repeat(64));
  assert.match(note, /Source hash: a{64}/);
  assert.ok(note.includes('点検記録 · P.1\n\nAnnotation source: ai · Review status: auto'));
  assert.ok(note.includes('検査票 · P.2\n\nAnnotation source: ai · Review status: approved'));
  assert.match(note, /Annotation source: manual · Review status: corrected/);
  assert.match(note, /Annotation source: demo · Review status: auto/);
  assert.doesNotMatch(note, /未確定/);
  assert.match(excerptsMarkdown('inspection.pdf', marks, 'b'.repeat(64)), /Source hash: b{64}/);
  assert.match(excerptsMarkdown('inspection.pdf', marks), /Source hash: unknown/);
});

test('ZIP notes identify the same document revision as the archive manifest', async (t) => {
  // The fake canvas isolates note/ZIP serialization; the crop itself is tested above.
  class TestImage {
    naturalWidth = 100;
    naturalHeight = 100;
    onload?: () => void;
    set src(_url: string) { this.onload?.(); }
  }
  const previousImage = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (previousImage) Object.defineProperty(globalThis, 'Image', previousImage);
    else Reflect.deleteProperty(globalThis, 'Image');
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: TestImage });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: () => ({
        getContext: () => ({ fillRect() {}, drawImage() {} }),
        toBlob: (callback: (blob: Blob) => void) => callback(new Blob(['synthetic region'])),
      }),
    },
  });
  const source = { fileName: 'maintenance.pdf', sourceHash: 'c'.repeat(64), pageCount: 1 } as ConvertedDocument;
  const annotations = [mark({ source: 'ai' })];
  const blob = await createExtractionArchive({ document: source, annotations, loadPage: async () => 'fixture', onProgress() {} });
  const archive = await JSZip.loadAsync(await blob.arrayBuffer());
  const note = await archive.file('notes.md')!.async('string');
  const manifest = JSON.parse(await archive.file('manifest.json')!.async('string'));
  assert.equal(note, excerptsMarkdown(source.fileName, annotations, source.sourceHash));
  assert.ok(note.includes(`Source hash: ${manifest.document.sourceHash}`));
  assert.match(note, /Review status: auto/);
});
