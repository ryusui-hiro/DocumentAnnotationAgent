import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAnnotationFile } from './annotationContract';
import { datasetFiles, planDataset, splitDocuments, splits, type DatasetOptions, type PageImage } from './datasetExport';
import type { PaperBlock, PaperOcrDemo } from './paperOcrTypes';

const block = (id: string, patch: Partial<PaperBlock> = {}): PaperBlock => ({ id, type: 'region', bbox: { x: 0.25, y: 0.5, width: 0.5, height: 0.25 }, extractedText: '', latex: null, uncertain: false, uncertaintyReason: '', source: 'ai', label: 'Pump', ...patch });
const session = (name: string, pages: PaperBlock[][], hash = name.padEnd(64, '0')): PaperOcrDemo => ({
  document: { documentId: `id-${name}`, fileName: `${name}.pdf`, fileType: 'pdf', sourceHash: hash, pageCount: pages.length, elapsedMs: 0, needsReview: false, warnings: [], demo: false, pages: pages.map((_, index) => ({ pageNumber: index + 1, width: 100, height: 200, warnings: [], warningCount: 0 })) },
  paper: { title: name, sourceUrl: '', pdfUrl: '', sourcePages: pages.map((_, index) => index + 1) }, provenance: {},
  pages: pages.map((blocks, index) => ({ pageNumber: index + 1, sourcePageNumber: index + 1, blocks, warnings: [], model: 'model-a', provider: 'openai-api', generatedAt: '2026-01-01', status: 'complete' })),
});
const human = { editedByHuman: true } as const;
const options = (patch: Partial<DatasetOptions> = {}): DatasetOptions => ({ scope: 'reviewed', labels: null, formats: ['jsonl', 'coco', 'yolo', 'w3c'], ratio: { train: 80, validation: 10, test: 10 }, ...patch });
const drawn = (plan: ReturnType<typeof planDataset>) => new Map<string, PageImage>(plan.items.map((item) => [item.image, { width: 1000, height: 2000 }]));
const read = (files: Array<{ path: string; text: string }>, path: string) => files.find((file) => file.path === path)!.text;

test('pages of one document never reach two splits, for any ratio and any order', () => {
  for (let count = 1; count <= 40; count += 1) for (const ratio of [{ train: 80, validation: 10, test: 10 }, { train: 1, validation: 1, test: 1 }, { train: 0, validation: 0, test: 0 }]) {
    const keys = Array.from({ length: count }, (_, index) => `doc-${index}`); const result = splitDocuments([...keys, ...keys], ratio);
    assert.deepEqual(splits.flatMap((split) => result[split]).sort(), [...keys].sort());
    assert.deepEqual(splitDocuments([...keys].reverse(), ratio), result);
  }
  assert.deepEqual(splits.map((split) => splitDocuments(Array.from({ length: 10 }, (_, index) => `d${index}`), { train: 80, validation: 10, test: 10 })[split].length), [8, 1, 1]);
  // The same file opened twice, under two names, is one document.
  const plan = planDataset([session('a', [[block('1', human)], [block('2', human)]], 'same'), session('copy', [[block('1', human)]], 'same'), session('b', [[block('3', human)]])], options({ ratio: { train: 1, validation: 1, test: 0 } }));
  assert.equal(new Set(plan.items.filter((item) => item.documentKey === 'same').map((item) => item.split)).size, 1);
  assert.equal(new Set(plan.items.map((item) => item.record.id)).size, 4);
  assert.equal(new Set(plan.items.map((item) => item.image)).size, 4);
});

test('reviewed means a person decided, not that a model had no doubt', () => {
  const source = session('a', [[block('auto'), block('confirmed', human), block('manual', { source: 'manual' }), block('doubt', { uncertain: true, ...human }), block('other', { ...human, label: 'Valve' })]]);
  const ids = (patch: Partial<DatasetOptions>) => planDataset([source], options(patch)).items.map((item) => item.block.id);
  assert.deepEqual(ids({}), ['confirmed', 'manual', 'other']);
  assert.deepEqual(ids({ scope: 'all' }), ['auto', 'confirmed', 'manual', 'doubt', 'other']);
  assert.deepEqual(ids({ labels: ['Valve'] }), ['other']);
  assert.deepEqual(planDataset([source], options()).warnings.map((item) => item.code), ['unreviewed_on_page', 'single_document']);
});

test('COCO and YOLO boxes match the picture, and lost shapes are reported', () => {
  const polygon = { kind: 'polygon' as const, points: [{ x: 0.25, y: 0.5 }, { x: 0.75, y: 0.5 }, { x: 0.25, y: 0.75 }] };
  const source = session('a', [[block('box', human), block('area', { ...human, label: 'A: "x"', shape: polygon }), block('arrow', { ...human, shape: { kind: 'arrow', points: polygon.points.slice(0, 2) } })]]);
  const plan = planDataset([source], options({ ratio: { train: 1, validation: 0, test: 0 } })); const files = datasetFiles(plan, options(), drawn(plan));
  const coco = JSON.parse(read(files, 'coco/train.json'));
  assert.deepEqual(coco.annotations.map((item: any) => [item.bbox, item.area, item.segmentation]), [[[250, 1000, 500, 500], 250_000, []], [[250, 1000, 500, 500], 125_000, [[250, 1000, 750, 1000, 250, 1500]]]]);
  assert.deepEqual(coco.images[0], { id: 1, file_name: 'images/train/d001-p0001.png', width: 1000, height: 2000, document: 'a.pdf', page: 1, source_sha256: 'a'.padEnd(64, '0') });
  assert.deepEqual(coco.annotations[0].attributes, { annotation: 'box', origin: 'ai', human_reviewed: true, model: 'model-a' });
  assert.equal(coco.categories.find((item: any) => item.id === coco.annotations[1].category_id).name, 'A: "x"');
  assert.equal(read(files, 'labels/train/d001-p0001.txt'), '1 0.5 0.625 0.5 0.25\n0 0.5 0.625 0.5 0.25\n');
  assert.match(read(files, 'data.yaml'), /names:\n {2}0: "A: \\"x\\""\n {2}1: "Pump"/u);
  assert.deepEqual(plan.warnings, [{ code: 'shape_left_out', format: 'coco', count: 1 }, { code: 'shape_left_out', format: 'yolo', count: 1 }, { code: 'shape_as_box', format: 'yolo', count: 1 }]);
  assert.equal(parseAnnotationFile(read(files, 'annotations.jsonl')).length, 3);
  assert.equal(read(files, 'annotations.w3c.jsonl').trim().split('\n').length, 3);
});

test('highlights become areas, relations stay with both ends, and what is left out is said', () => {
  const highlight = { kind: 'highlight' as const, points: [{ x: 0.25, y: 0.5 }, { x: 0.75, y: 0.55 }, { x: 0.25, y: 0.6 }, { x: 0.5, y: 0.75 }] }; const line = { kind: 'arrow' as const, points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }] };
  const joins = (id: string, from: string, to: string) => block(id, { ...human, source: 'manual', label: '', shape: line, link: { from, to } });
  const blocks = [block('a', human), block('b', { ...human, shape: highlight }), block('auto'), block('pen', { ...human, shape: { kind: 'freehand', points: line.points } }), joins('ab', 'a', 'b'), joins('a-auto', 'a', 'auto')];
  const all = options({ ratio: { train: 1, validation: 0, test: 0 } }); const plan = planDataset([session('a', [blocks]), session('copy', [blocks], 'a'.padEnd(64, '0'))], all); const files = datasetFiles(plan, all, drawn(plan));
  assert.deepEqual(plan.labels, ['Pump']); assert.deepEqual(plan.warnings.filter((item) => item.format !== 'coco').map((item) => [item.code, item.count]), [['shape_left_out', 2], ['shape_as_box', 2], ['relation_left_out', 2], ['relation_without_end', 2], ['unreviewed_on_page', 2]]);
  const coco = JSON.parse(read(files, 'coco/train.json')); assert.equal(coco.annotations.length, 4); assert.deepEqual([coco.annotations[1].area, coco.annotations[1].segmentation], [125_000, [[250, 1000, 750, 1000, 750, 1100, 250, 1100], [250, 1200, 500, 1200, 500, 1500, 250, 1500]]]);
  // The second copy renames repeated ids, and its relation follows.
  assert.deepEqual(parseAnnotationFile(read(files, 'annotations.jsonl')).flatMap((item) => item.block.link ? [[item.block.id, item.block.link]] : []), [['ab', { from: 'a', to: 'b' }], ['ab#2', { from: 'a#2', to: 'b#2' }]]);
});
