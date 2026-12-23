import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { convertDocumentBuffer } from '../server/documentConversion';
import { humanReviewed, parseAnnotationFile, placeAnnotations, toRecord, toWebAnnotation } from './annotationContract';
import { recordEdit } from './editHistory';
import { elementName, flagUngrounded, groundBlock, readPageElements, type PageElements } from './pageElements';
import type { PaperBlock, PaperOcrDemo, PaperPageResult } from './paperOcrTypes';
import { markText } from './elementPicking';
import { reconcileIntentPage } from './documentWorkspaceState';
import { canRelate, settleRelations } from './relations';
import { parseShape, shapeBox, simplifyPath, withBox } from './shapes';

const block = (id: string, patch: Partial<PaperBlock> = {}): PaperBlock => ({ id, type: 'region', bbox: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 }, extractedText: '', latex: null, uncertain: false, uncertaintyReason: '', source: 'ai', ...patch });
const fresh = (pageNumber: number): PaperPageResult => ({ pageNumber, sourcePageNumber: pageNumber, blocks: [], warnings: [], model: '', provider: '', generatedAt: '', status: 'unprocessed' });
const session = (blocks: PaperBlock[], patch: Partial<PaperOcrDemo['document']> = {}): PaperOcrDemo => ({
  document: { documentId: 'doc-1', fileName: 'sheet.pdf', fileType: 'pdf', sourceHash: 'a'.repeat(64), pageCount: 2, elapsedMs: 0, needsReview: false, warnings: [], demo: false, pages: [1, 2].map((pageNumber) => ({ pageNumber, width: 612, height: 792, warnings: [], warningCount: 0, layoutHash: `layout-${pageNumber}` })), ...patch },
  paper: { title: 't', sourceUrl: '', pdfUrl: '', sourcePages: [1, 2] }, provenance: {},
  pages: blocks.length ? [{ ...fresh(1), status: 'complete', model: 'model-a', provider: 'openai-api', generatedAt: '2026-01-01T00:00:00Z', blocks }] : [],
});
const reasons = { moved: 'MOVED', unsure: 'UNSURE' };
const svg = (lines: Array<[string, string, number]>) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 612 792">${lines.map(([id, text, y]) => `<text id="${id}" x="60" y="${y}" font-size="12">${text}</text>`).join('')}</svg>`;
const every: PaperBlock[] = [
  block('manual', { source: 'manual', editedByHuman: true, label: 'Pump', note: 'check', bbox: { x: 1 / 3, y: 1 / 7, width: 2 / 3, height: 0.11 } }),
  block('auto', { label: 'Auto', extractedText: '12 °C' }), block('doubt', { uncertain: true, uncertaintyReason: 'blurred' }), block('fixed', { editedByHuman: true, latex: 'x^2', type: 'equation' }),
  block('rule', { source: 'recipe', recipe: { id: 'r', revision: 3 } }), block('agent', { agent: true }), block('open', { provisional: true }),
  block('pen', { source: 'manual', editedByHuman: true, shape: { kind: 'freehand', points: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.25 }, { x: 0.2, y: 0.3 }] } }), block('marked', { source: 'manual', editedByHuman: true, extractedText: 'two lines', shape: { kind: 'highlight', points: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.22 }, { x: 0.1, y: 0.25 }, { x: 0.3, y: 0.3 }] } }),
  block('area', { source: 'manual', editedByHuman: true, shape: { kind: 'polygon', points: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.2 }, { x: 0.25, y: 0.3 }] } }),
];

test('every kind of annotation survives the shared record', () => {
  const source = session(every); const page = source.pages[0]!; const records = page.blocks.map((item) => toRecord(source, page, item));
  const back = placeAnnotations(session([]), parseAnnotationFile(records.map((item) => JSON.stringify(item)).join('\n')), new Map(), reasons, fresh)!;
  assert.deepEqual([back.added, back.review, back.kept, back.missing], [10, 0, 0, 0]);
  back.session.pages[0]!.blocks.forEach((item, index) => {
    const before = every[index]!;
    for (const name of ['id', 'type', 'extractedText', 'latex', 'uncertain', 'uncertaintyReason', 'source', 'recipe'] as const) assert.deepEqual(item[name], before[name], `${before.id} ${name}`);
    for (const name of ['provisional', 'editedByHuman', 'agent'] as const) assert.equal(Boolean(item[name]), Boolean(before[name]), `${before.id} ${name}`);
    for (const side of ['x', 'y', 'width', 'height'] as const) assert.ok(Math.abs(item.bbox[side] - before.bbox[side]) < 1e-12);
    assert.equal(item.shape?.kind, before.shape?.kind); assert.equal(item.shape?.points.length, before.shape?.points.length);
    item.shape?.points.forEach((point, at) => assert.ok(Math.hypot(point.x - before.shape!.points[at]!.x, point.y - before.shape!.points[at]!.y) < 1e-12));
    assert.equal(humanReviewed(item), humanReviewed(before));
  });
  assert.deepEqual(back.session.pages[0]!.blocks.map((item, index) => toRecord(back.session, back.session.pages[0]!, item).review.status === records[index]!.review.status), every.map(() => true));
  assert.equal(toRecord(back.session, back.session.pages[0]!, back.session.pages[0]!.blocks[1]!).origin.model, 'model-a');
});

test('JSON exports written before the shared record still open', () => {
  const old = JSON.stringify(session([block('manual', { source: 'manual', editedByHuman: true, label: 'Pump' })]));
  assert.equal(placeAnnotations(session([]), parseAnnotationFile(old), new Map(), reasons, fresh)!.session.pages[0]!.blocks[0]!.label, 'Pump');
  const flat = JSON.stringify({ schemaVersion: 1, document: { fileName: 'sheet.pdf', sourceHash: 'a'.repeat(64), pages: [{ pageNumber: 1, layoutHash: 'layout-1' }] }, documentAnnotations: [
    { id: 'one', target: { kind: 'page', page: 1, boundingBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 } }, label: 'Term', evidence: 'text', explanation: 'why', status: 'approved', source: 'ai' },
    { id: 'gone', target: { kind: 'page', page: 1, boundingBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 } }, label: 'Term', evidence: '', explanation: '', status: 'rejected', source: 'ai' },
    { id: 'cell', target: { kind: 'sheet', sheet: 'S', cellRange: 'A1' }, label: 'Term', evidence: '', explanation: '', status: 'approved' }] });
  const saved = parseAnnotationFile(flat); assert.deepEqual(saved.map((item) => item.block.id), ['one']); assert.equal(humanReviewed(saved[0]!.block), true);
});

test('damaged, foreign and out-of-page annotations are refused as a whole', () => {
  const source = session(every); const good = toRecord(source, source.pages[0]!, every[0]!);
  const broken = (change: (value: any) => void) => { const value = structuredClone(good); change(value); return `${JSON.stringify(good)}\n${JSON.stringify(value)}`; };
  assert.throws(() => parseAnnotationFile(broken((value) => { value.target.selectors[0].x = 700; })), /Line 2.*bbox/u);
  assert.throws(() => parseAnnotationFile(broken((value) => { value.target.selectors[0].width = null; })), /Line 2/u);
  assert.throws(() => parseAnnotationFile(broken((value) => { value.schemaVersion = '9.0'; })), /9\.0/u);
  assert.throws(() => parseAnnotationFile(broken((value) => { value.target.selectors = []; })), /no position/u);
  assert.throws(() => parseAnnotationFile('hello'), /not an annotation file/u);
  assert.equal(placeAnnotations(session([], { sourceHash: 'b'.repeat(64), fileName: 'other.pdf' }), parseAnnotationFile(JSON.stringify(good)), new Map(), reasons, fresh), null);
});

test('on another rendering a quote finds its place again, and a person always checks it', () => {
  const quoted = block('quoted', { source: 'manual', editedByHuman: true, extractedText: 'Shaft length 120 mm', bbox: { x: 0.09, y: 0.11, width: 0.3, height: 0.03 } });
  const twice = block('twice', { source: 'manual', editedByHuman: true, extractedText: 'See note', bbox: { x: 0.5, y: 0.5, width: 0.1, height: 0.02 } });
  const source = session([quoted, twice]); const file = parseAnnotationFile(JSON.stringify(source));
  const elements = new Map<number, PageElements>([[1, readPageElements(svg([['a', 'See note', 60], ['b', 'See note', 200]]))], [2, readPageElements(svg([['c', 'Shaft length 120 mm', 400]]))]]);
  const placed = placeAnnotations(session([], { sourceHash: 'b'.repeat(64) }), file, elements, reasons, fresh)!;
  const [stay, moved] = [placed.session.pages[0]!.blocks[0]!, placed.session.pages[1]!.blocks[0]!];
  assert.equal(placed.session.pages[1]!.pageNumber, 2); assert.ok(Math.abs(moved.bbox.y - 388 / 792) < 0.02);
  assert.deepEqual([moved.uncertain, moved.uncertaintyReason, stay.uncertain, stay.uncertaintyReason], [true, 'MOVED', true, 'UNSURE']);
  assert.deepEqual(stay.bbox, twice.bbox); assert.equal(placed.review, 2);
});

test('annotations already in the document are never replaced', () => {
  const mine = session([block('one', { source: 'manual', editedByHuman: true, label: 'Mine' })]);
  const placed = placeAnnotations(mine, parseAnnotationFile(JSON.stringify(session([block('one', { label: 'Saved' }), block('two')]))), new Map(), reasons, fresh)!;
  assert.deepEqual([placed.kept, placed.added, placed.session.pages[0]!.blocks.map((item) => item.label)], [1, 1, ['Mine', undefined]]);
});

test('a model’s box is tied to elements, and a contradiction goes to review', () => {
  const page = readPageElements(svg([['t1', 'Outlet temperature 82 °C', 100], ['t2', 'Limit 80 °C', 130], ['t3', 'Limit 80 °C', 500]]));
  const at = (y: number) => ({ x: 0.08, y: (y - 14) / 792, width: 0.4, height: 20 / 792 });
  const state = (extractedText: string, y: number, type: PaperBlock['type'] = 'region') => groundBlock({ bbox: at(y), extractedText, type }, page).state;
  assert.deepEqual([state('Outlet temperature 82°C', 100), state('82 °C', 100), state('Limit 80 °C', 130), state('', 100)], ['element', 'element', 'element', 'element']);
  assert.deepEqual([state('Outlet temperature 82 °C', 130), state('Limit 80 °C', 300), state('Pressure 9 bar', 100), state('Pressure 9 bar', 100, 'figure'), state('Pressure 9 bar', 700)], ['elsewhere', 'ambiguous', 'not_printed', 'geometry', 'geometry']);
  const flagged = flagUngrounded([block('wrong', { bbox: at(130), extractedText: 'Outlet temperature 82 °C' }), block('mine', { source: 'manual', bbox: at(130), extractedText: 'Outlet temperature 82 °C' }), block('right', { bbox: at(100), extractedText: '82 °C' })], page, { elsewhere: 'E', ambiguous: 'A', not_printed: 'N' });
  assert.deepEqual(flagged.map((item) => [item.uncertain, item.uncertaintyReason]), [[true, 'E'], [false, ''], [false, '']]);
});

test('a real worksheet gives cell names, and reading it leaves the file as it was', async () => {
  const file = await readFile('public/demos/customer-feedback-demo.xlsx'); const before = createHash('sha256').update(file).digest('hex');
  const report = await convertDocumentBuffer('feedback.xlsx', file, 30); const page = readPageElements(report.pages[0]!.svg);
  const cell = page.find((item) => elementName(item) === 'Feedback!B2')!; assert.equal(cell.text, 'Email');
  const source = session([block('cell', { bbox: cell.boundingBox, extractedText: 'Email' })]);
  const record = toRecord(source, source.pages[0]!, source.pages[0]!.blocks[0]!, page);
  assert.deepEqual(record.target.selectors.filter((item) => item.type === 'ElementSelector'), [{ type: 'ElementSelector', id: 'cell-text-2-2', source: 'Feedback!B2' }]);
  assert.equal(createHash('sha256').update(file).digest('hex'), before);
});

test('shapes keep their box, move with it and refuse damaged points', () => {
  assert.deepEqual(shapeBox([{ x: 1, y: 0.5 }]), { x: 0.992, y: 0.496, width: 0.008, height: 0.008 });
  const moved = withBox({ bbox: { x: 0, y: 0, width: 0.5, height: 0.5 }, shape: { kind: 'arrow', points: [{ x: 0, y: 0 }, { x: 0.5, y: 0.25 }] } }, { x: 0.5, y: 0.5, width: 0.25, height: 0.5 });
  assert.deepEqual(moved.shape!.points, [{ x: 0.5, y: 0.5 }, { x: 0.75, y: 0.75 }]);
  for (const value of [{ kind: 'polygon', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }, { kind: 'point', points: [{ x: 2, y: 0 }] }, { kind: 'blob', points: [{ x: 0, y: 0 }] }, null]) assert.throws(() => parseShape(value), /Invalid shape/u);
});

test('the W3C form names the page, the place and the quote', () => {
  const source = session([every[1]!, every[9]!]); const [first, area] = source.pages[0]!.blocks.map((item) => toWebAnnotation(toRecord(source, source.pages[0]!, item)));
  assert.equal((first!.target as any).source, `urn:sha256:${'a'.repeat(64)}#page=1`);
  assert.deepEqual((first!.target as any).selector, [{ type: 'FragmentSelector', conformsTo: 'http://www.w3.org/TR/media-frags/', value: 'xywh=percent:10,20,30,10' }, { type: 'TextQuoteSelector', exact: '12 °C' }]);
  assert.match(JSON.stringify(area), /<polygon/u);
});

test('annotations in document-svg’s own schema keep their meaning through this app', async () => {
  const fixture = JSON.parse(await readFile('src/annotationContract.fixture.json', 'utf8')); const open = session([], { sourceHash: fixture.sourceSha256 });
  // The fixture names its parts by position, element ID and quote. The page below gives them somewhere to stand.
  const page = readPageElements(svg([['pdf-text-1-4', 'Pump P-101: worn', 200], ['q1', 'Site: North plant', 90], ['q2', 'Valve V-101: leaking', 240], ['q3', 'Total findings: 2', 400]]));
  const placed = placeAnnotations(open, parseAnnotationFile(JSON.stringify(fixture)), new Map([[1, page]]), reasons, fresh)!;
  assert.deepEqual([placed.added, placed.missing, placed.review], [5, 0, 1]); // Only the bare element ID waits for a person.
  const blocks = placed.session.pages[0]!.blocks; const records = blocks.map((item) => toRecord(placed.session, placed.session.pages[0]!, item, page));
  fixture.annotations.forEach((before: any, index: number) => {
    const after = records[index]!; const [selector] = before.target.selectors; const flat = after.target.selectors.flatMap((item): object[] => item.type === 'MultiRegionSelector' ? item.selectors : [item]);
    assert.deepEqual([after.id, after.body.label, after.origin.type, after.origin.model, after.target.pageId, after.target.sourceSha256], [before.id, before.body.label, before.origin.type, before.origin.model, before.target.pageId, before.target.sourceSha256]);
    assert.equal(after.review.status, before.id === 'pump' ? 'needs_review' : before.review.status === 'accepted' ? 'accepted' : before.review.status);
    for (const [name, value] of Object.entries(selector)) if (typeof value !== 'number') assert.ok(flat.some((item: any) => item.type === selector.type && item[name] === value), `${before.id} ${name}`);
    else assert.ok(flat.some((item: any) => item.type === selector.type && Math.abs(item[name] - value) < 1e-9), `${before.id} ${name}`);
  });
  const again = placeAnnotations(open, parseAnnotationFile(records.map((item) => JSON.stringify(item)).join('\n')), new Map([[1, page]]), reasons, fresh)!;
  assert.deepEqual(again.session.pages[0]!.blocks.map((item) => toRecord(again.session, again.session.pages[0]!, item, page).review), records.map((item) => item.review));
});

test('other spaces of that schema are converted, and one that can’t be is counted instead of guessed', () => {
  const entry = (id: string, selector: object, patch: object = {}) => ({ schemaVersion: '1.0', id, revision: 1, target: { documentId: 'd', pageId: 'page-0001', selectors: [selector] }, body: { label: id }, origin: { type: 'manual' }, review: { status: 'accepted' }, ...patch });
  const file = { schemaVersion: '1.0', documentId: 'd', sourceSha256: 'a'.repeat(64), annotations: [
    entry('share', { type: 'RectSelector', space: 'normalized', x: 0.5, y: 0.25, width: 0.1, height: 0.1 }), entry('tap', { type: 'PointSelector', space: 'pixel', viewport: { width: 612, height: 792, devicePixelRatio: 2 }, x: 612, y: 792 }),
    entry('area', { type: 'PolygonSelector', points: [[0, 0], [306, 0], [306, 396]] }), entry('source', { type: 'RectSelector', space: 'source', x: 1, y: 1, width: 1, height: 1 }), entry('outside', { type: 'RectSelector', x: 700, y: 1, width: 10, height: 10 }),
    entry('refused', { type: 'RectSelector', x: 1, y: 1, width: 10, height: 10 }, { review: { status: 'rejected' } }), entry('tool', { type: 'RectSelector', x: 61.2, y: 79.2, width: 61.2, height: 79.2 }, { origin: { type: 'imported' }, review: { status: 'proposed' } })] };
  const placed = placeAnnotations(session([]), parseAnnotationFile(JSON.stringify(file)), new Map(), reasons, fresh)!; const blocks = placed.session.pages[0]!.blocks;
  assert.deepEqual([placed.missing, blocks.map((item) => item.id)], [2, ['share', 'tap', 'area', 'tool']]);
  assert.deepEqual([blocks[0]!.bbox.x, blocks[1]!.shape!.points, blocks[2]!.shape!.points[2]], [0.5, [{ x: 0.5, y: 0.5 }], { x: 0.5, y: 0.5 }]);
  assert.deepEqual([humanReviewed(blocks[3]!), toRecord(placed.session, placed.session.pages[0]!, blocks[3]!).origin.type], [false, 'imported']);
});

test('each annotation says which run and which route it came from', () => {
  const source = session([block('new'), block('older', { editedByHuman: true, run: { provider: 'p', model: 'model-0', generatedAt: '2025-01-01T00:00:00Z', route: 'text' } }), block('check', { source: 'recipe', recipe: { id: 'r', revision: 1 } }), block('hand', { source: 'manual' }), block('agent', { agent: true })]);
  source.pages[0]!.route = 'picture'; const routes = (value: PaperOcrDemo) => value.pages[0]!.blocks.map((item) => { const { origin } = toRecord(value, value.pages[0]!, item); return [origin.route, origin.model]; });
  const expected = [['picture', 'model-a'], ['text', 'model-0'], ['rule', undefined], [undefined, undefined], [undefined, undefined]]; assert.deepEqual(routes(source), expected);
  for (const file of [JSON.stringify(source), source.pages[0]!.blocks.map((item) => JSON.stringify(toRecord(source, source.pages[0]!, item))).join('\n')]) assert.deepEqual(routes(placeAnnotations(session([]), parseAnnotationFile(file), new Map(), reasons, fresh)!.session), expected);
});

test('records written as version 1.0 still open', () => {
  const old = { schemaVersion: '1.0', id: 'old', target: { documentId: 'd', fileName: 'sheet.pdf', sourceSha256: 'a'.repeat(64), pageId: 'page-0001', pageNumber: 1, page: { width: 100, height: 100, layoutHash: 'layout-1' }, selectors: [{ type: 'RectSelector', space: 'page-pt', x: 10, y: 10, width: 20, height: 20 }, { type: 'ShapeSelector', space: 'page-pt', kind: 'arrow', points: [{ x: 10, y: 10 }, { x: 30, y: 30 }] }, { type: 'ElementSelector', source: 'S!A1' }] },
    body: { label: 'L', comment: '', category: 'region' }, origin: { type: 'agent' }, review: { status: 'proposed', requiresReview: true, human: false } };
  const [saved] = parseAnnotationFile(JSON.stringify(old)); assert.deepEqual([saved!.block.shape, saved!.block.agent, saved!.block.provisional], [{ kind: 'arrow', points: [{ x: 0.1, y: 0.1 }, { x: 0.3, y: 0.3 }] }, true, true]);
});

test('a record keeps every revision and tells agreeing from correcting', () => {
  const answer = block('a', { label: 'Pmup', uncertain: true, uncertaintyReason: 'blurred' });
  const agreed = recordEdit(answer, { ...answer, uncertain: false, uncertaintyReason: '', editedByHuman: true }, '2026-01-02T00:00:00.000Z'); const corrected = recordEdit(agreed, { ...agreed, label: 'Pump' }, '2026-01-03T00:00:00.000Z');
  const source = session([agreed, { ...corrected, id: 'b' }]); const records = source.pages[0]!.blocks.map((item) => toRecord(source, source.pages[0]!, item));
  assert.deepEqual(records.map((item) => [item.revision, item.created, item.modified, item.review.status, item.review.history]), [
    [2, '2026-01-01T00:00:00Z', '2026-01-02T00:00:00.000Z', 'accepted', [{ status: 'needs_review', by: 'ai', at: '2026-01-01T00:00:00Z' }, { status: 'accepted', by: 'person', at: '2026-01-02T00:00:00.000Z' }]],
    [3, '2026-01-01T00:00:00Z', '2026-01-03T00:00:00.000Z', 'corrected', [{ status: 'needs_review', by: 'ai', at: '2026-01-01T00:00:00Z' }, { status: 'accepted', by: 'person', at: '2026-01-02T00:00:00.000Z' }, { status: 'corrected', by: 'person', at: '2026-01-03T00:00:00.000Z' }]]]);
  const back = placeAnnotations(session([]), parseAnnotationFile(records.map((item) => JSON.stringify(item)).join('\n')), new Map(), reasons, fresh)!;
  assert.deepEqual(back.session.pages[0]!.blocks.map((item) => toRecord(back.session, back.session.pages[0]!, item)), records);
});

test('a hand-drawn line stays within the size that can be saved, and a highlight marks characters', () => {
  const spiral = Array.from({ length: 6000 }, (_, index) => ({ x: 0.5 + Math.cos(index / 9) * index / 14_000, y: 0.5 + Math.sin(index / 9) * index / 14_000 })); const path = simplifyPath(spiral);
  assert.ok(path.length > 100 && path.length <= 500); assert.deepEqual([path[0], path.at(-1)], [spiral[0], spiral.at(-1)]); assert.equal(simplifyPath([{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }]).length, 2);
  const page = readPageElements(svg([['a', 'Outlet temperature', 100], ['b', 'Limit 80', 130]])); const [first] = page; const half = first!.boundingBox;
  const marked = markText({ x: 0, y: half.y, width: half.x + half.width / 3, height: 0.05 }, page)!; assert.match(marked.text, /^Outle?t?\nLimit/u); assert.equal(marked.boxes.length, 2); assert.ok(marked.boxes[0]!.width < half.width / 2);
  assert.equal(markText({ x: 0.1, y: 0.8, width: 0.2, height: 0.1 }, page), null);
});

test('a relation follows its ends, survives a rerun and goes with a deleted end', () => {
  const [a, b] = [block('a', { bbox: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 } }), block('b', { source: 'manual', bbox: { x: 0.6, y: 0.1, width: 0.2, height: 0.1 } })]; const link = block('l', { source: 'manual', editedByHuman: true, link: { from: 'a', to: 'b' }, shape: { kind: 'arrow', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] } });
  const settled = settleRelations([a, b, link]); const near = (value: number) => Number(value.toFixed(6)); assert.deepEqual(settled[2]!.shape!.points.map((point) => [near(point.x), near(point.y)]), [[0.3, 0.15], [0.6, 0.15]]); assert.equal(settleRelations(settled), settled);
  assert.deepEqual([canRelate(settled, 'b', 'a'), canRelate(settled, 'a', 'a'), canRelate(settled, 'a', 'l'), canRelate([a, b], 'a', 'b')], [false, false, false, true]);
  assert.deepEqual(settleRelations([b, settled[2]!], new Set(['a'])).map((item) => item.id), ['b']); assert.deepEqual(settleRelations([b, settled[2]!], undefined, 'GONE')[1]!.uncertaintyReason, 'GONE');
  const before = { ...session(settled).pages[0]!, blocks: [...settled, block('stale')] }; const after = reconcileIntentPage(before, { ...before, blocks: [block('new')] }); assert.deepEqual(after.blocks.map((item) => item.id), ['a', 'b', 'l', 'new']);
  const source = session(settled); const record = toRecord(source, source.pages[0]!, settled[2]!); assert.deepEqual([record.body.kind, record.body.relation, record.target.selectors.map((item) => item.type)], ['relation', { from: 'a', to: 'b' }, ['PolylineSelector', 'RectSelector']]);
  assert.deepEqual(parseAnnotationFile(JSON.stringify(record))[0]!.block.link, { from: 'a', to: 'b' }); const web = toWebAnnotation(record); assert.deepEqual([web.motivation, web.target, (web.body[0] as any).id], ['linking', 'urn:astra:annotation:a', 'urn:astra:annotation:b']);
});
