import { tr } from './i18n';
import { parseAnnotation } from './embed/session';
import { changedContent, recordEdit, versions, type Revision } from './editHistory';
import { elementName, findQuote, groundBlock, sourceName, type PageElements } from './pageElements';
import { annotationRoutes, paperBlockColors, type AnnotationRoute, type PaperBlock, type PaperBlockType, type PaperOcrDemo, type PaperPageResult } from './paperOcrTypes';
import { settleRelations } from './relations';
import { highlightBoxes, highlightShape, parseShape, shapeBox, unionBox, withBox, type AnnotationShape } from './shapes';
import type { NormalizedTextBox } from './types';

/**
 * One annotation as it is written to files (Issue #40). Manual work, rules, models and imports share this record.
 * It uses the words of document-svg's annotation schema 1.0 and adds fields that its readers ignore. See docs/annotation-contract.md.
 */
export const RECORD_VERSION = '1.1';
type Space = { space: 'page-pt' };
type RegionSelector =
  | ({ type: 'RectSelector'; x: number; y: number; width: number; height: number } & Space)
  | ({ type: 'PolygonSelector' | 'PolylineSelector'; points: Array<[number, number]>; kind: AnnotationShape['kind'] } & Space)
  | ({ type: 'PointSelector'; x: number; y: number } & Space)
  | { type: 'ElementSelector'; id: string; source?: string }
  | { type: 'SourceSelector'; sourceId: string };
export type Selector = RegionSelector | { type: 'MultiRegionSelector'; kind?: 'highlight'; selectors: RegionSelector[] } | { type: 'TextQuoteSelector'; exact: string };
type ReviewStatus = 'proposed' | 'needs_review' | 'accepted' | 'corrected';
export type AnnotationRecord = {
  schemaVersion: typeof RECORD_VERSION; id: string; revision: number; created?: string; modified?: string;
  /** What each change replaced, in the app's own terms with positions as shares of the page. */
  revisions?: Revision[];
  target: { documentId: string; fileName: string; sourceSha256?: string; pageId: string; pageNumber: number; page: { width: number; height: number; layoutHash?: string }; selectors: Selector[] };
  body: { kind: 'label' | 'comment' | 'relation'; /** IDs of the two annotations a relation joins. */ relation?: { from: string; to: string }; label: string; comment: string; category: PaperBlockType; latex?: string };
  origin: { type: 'manual' | 'ai' | 'rule' | 'imported'; agent?: true; demo?: true; route?: AnnotationRoute; provider?: string; model?: string; recipe?: { id: string; revision: number } };
  /** `partial` marks what a run had written when it stopped. */
  review: { status: ReviewStatus; requiresReview: boolean; human: boolean; partial?: true; reason?: string; history?: Array<{ status: ReviewStatus; by: string; at?: string }> };
};
export const pageId = (pageNumber: number) => `page-${String(pageNumber).padStart(4, '0')}`;

function elementSelectors(elements: PageElements): Selector[] {
  const named = elements.filter(elementName).slice(0, 100).map((element): RegionSelector => element.elementId ? { type: 'ElementSelector', id: element.elementId, ...(sourceName(element) ? { source: sourceName(element) } : {}) } : { type: 'SourceSelector', sourceId: sourceName(element) });
  return named.length > 1 ? [{ type: 'MultiRegionSelector', selectors: named }] : named;
}

/** `corrected` when a person changed what was suggested, `accepted` when they agreed. Files from before revisions don't tell the two apart. */
const reviewStatus = (block: PaperBlock, first: PaperBlock | null): ReviewStatus => block.provisional ? 'proposed' : block.uncertain ? 'needs_review' : block.source === 'manual' ? 'accepted' : !block.editedByHuman ? 'proposed' : first && !changedContent(first, block).length ? 'accepted' : 'corrected';

/** Selectors are alternatives for one place, the most exact first. */
export function toRecord(session: PaperOcrDemo, page: PaperPageResult, block: PaperBlock, elements: PageElements = []): AnnotationRecord {
  const { document } = session; const size = document.pages.find((item) => item.pageNumber === page.pageNumber) ?? { width: 1, height: 1 };
  const grounded = groundBlock(block, block.link ? [] : elements); const { shape, bbox } = block; const space = 'page-pt' as const;
  const run = block.run ?? page; const machine = block.source !== 'manual' && block.source !== 'recipe' && !block.agent && !block.imported;
  const points = shape?.points.map((point): [number, number] => [point.x * size.width, point.y * size.height]) ?? [];
  const all = versions(block, page); const first = all[0]!.block; const states = all.map((version) => ({ status: reviewStatus(version.block, all.length > 1 ? first : null), by: version.by, ...(version.at ? { at: version.at } : {}) }));
  return {
    schemaVersion: RECORD_VERSION, id: block.id, revision: all.length, ...(all[0]!.at ? { created: all[0]!.at } : {}), ...(block.revisions?.length ? { modified: block.revisions.at(-1)!.at, revisions: block.revisions } : {}),
    target: {
      documentId: document.documentId, fileName: document.fileName, ...(document.sourceHash ? { sourceSha256: document.sourceHash } : {}),
      pageId: pageId(page.pageNumber), pageNumber: page.pageNumber, page: { width: size.width, height: size.height, ...('layoutHash' in size && size.layoutHash ? { layoutHash: size.layoutHash } : {}) },
      selectors: [
        ...(!shape ? [] : shape.kind === 'highlight' ? [{ type: 'MultiRegionSelector' as const, kind: shape.kind, selectors: highlightBoxes(shape.points).map((box): RegionSelector => ({ type: 'RectSelector', space, x: box.x * size.width, y: box.y * size.height, width: box.width * size.width, height: box.height * size.height })) }] : shape.kind === 'point' ? [{ type: 'PointSelector' as const, space, x: points[0]![0], y: points[0]![1] }] : [{ type: shape.kind === 'polygon' ? 'PolygonSelector' as const : 'PolylineSelector' as const, space, kind: shape.kind, points }]),
        { type: 'RectSelector', space, x: bbox.x * size.width, y: bbox.y * size.height, width: bbox.width * size.width, height: bbox.height * size.height },
        ...elementSelectors(grounded.elements),
        ...(block.extractedText ? [{ type: 'TextQuoteSelector' as const, exact: block.extractedText }] : []),
      ],
    },
    body: { kind: block.link ? 'relation' : block.label ? 'label' : 'comment', ...(block.link ? { relation: block.link } : {}), label: block.label ?? '', comment: block.note ?? '', category: block.type, ...(block.latex ? { latex: block.latex } : {}) },
    origin: {
      type: block.imported ? 'imported' : block.source === 'manual' ? 'manual' : block.source === 'recipe' ? 'rule' : 'ai', ...(block.agent ? { agent: true as const } : {}), ...(machine && (block.source !== 'ai' || document.demo) ? { demo: true as const } : {}),
      ...(machine ? Object.fromEntries((['route', 'provider', 'model'] as const).flatMap((name) => run[name] ? [[name, run[name]]] : [])) : block.source === 'recipe' ? { route: 'rule' as const } : {}), ...(block.recipe ? { recipe: block.recipe } : {}),
    },
    review: {
      status: states.at(-1)!.status,
      requiresReview: Boolean(block.uncertain || block.provisional), human: humanReviewed(block), ...(block.provisional ? { partial: true as const } : {}), ...(block.uncertaintyReason ? { reason: block.uncertaintyReason } : {}),
      ...(states.length > 1 ? { history: states.filter((state, index) => state.status !== states[index - 1]?.status) } : {}),
    },
  };
}
/** Who made it, in one word. */
export const originName = ({ origin }: AnnotationRecord) => origin.agent ? 'agent' : origin.demo ? 'demo' : origin.type;
/** Only a person's own work or decision counts. A model that reports no doubt has not been reviewed. */
export const humanReviewed = (block: PaperBlock) => !block.uncertain && !block.provisional && Boolean(block.source === 'manual' || block.editedByHuman);

/** Names the app gives a new annotation until a person writes one. */
export const placeholderLabels = new Set(['新しい注釈', 'New annotation', '新注释', 'メモ', 'Note', '备注']);
export const fileLimits = { characters: 60_000_000, records: 20_000 } as const;
/** `selectors` is set when the place can only be worked out on the open document: the file gives no page size, or no position at all. */
export type Saved = { block: PaperBlock; pageNumber: number; fileName: string; sourceSha256?: string; layoutHash?: string; run: NonNullable<PaperBlock['run']>; selectors?: unknown[] };
const isObject = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const words = (value: unknown, limit = 300) => typeof value === 'string' ? value.slice(0, limit) : '';
const runOf = (value: Record<string, any>): Saved['run'] => { const route = annotationRoutes.find((item) => item === value.route); return { provider: words(value.provider), model: words(value.model), generatedAt: words(value.generatedAt), ...(route ? { route } : {}) }; };
const pageOf = (value: unknown) => { if (!Number.isInteger(value) || Number(value) < 1) throw new Error(tr({ ja: 'ページ番号が正しくありません。', en: 'Invalid page number.', 'zh-CN': '页码无效。' })); return Number(value); };
type Place = { bbox: NormalizedTextBox; shape?: AnnotationShape };

/** Shares of the page from the first selector of each sort that states them. Coordinates of the original file, whose matrix isn't in the record, are left alone. */
function readPlace(selectors: unknown[], size: { width: number; height: number } | null): Place | null {
  const scale = (item: Record<string, any>) => {
    if (item.space === 'normalized') return { width: 1, height: 1 };
    if (item.space === 'pixel') { const { width, height, devicePixelRatio = 1 } = isObject(item.viewport) ? item.viewport : {} as Record<string, any>; return width > 0 && height > 0 && devicePixelRatio > 0 ? { width: width * devicePixelRatio, height: height * devicePixelRatio } : null; }
    return item.space === undefined || item.space === 'page-pt' ? size : null;
  };
  // Dividing by the page size can end a hair outside the page.
  const share = (part: number, whole: number) => { const result = part / whole; return result > 1 && result < 1.0001 ? 1 : result; };
  let bbox: NormalizedTextBox | undefined; let shape: AnnotationShape | undefined;
  for (const item of selectors) {
    if (!isObject(item)) continue;
    if (item.type === 'MultiRegionSelector' && Array.isArray(item.selectors) && item.selectors.length && item.selectors.every((part: unknown) => isObject(part) && part.type === 'RectSelector')) {
      const parts = item.selectors.map((part: unknown) => readPlace([part], size)?.bbox); if (parts.every((part) => part !== undefined)) shape ??= parseShape(highlightShape(parts));
      continue;
    }
    const whole = scale(item); if (!whole) continue;
    if (item.type === 'RectSelector') bbox ??= { x: share(item.x, whole.width), y: share(item.y, whole.height), width: share(item.width, whole.width), height: share(item.height, whole.height) };
    const closed = item.type === 'PolygonSelector' || item.type === 'QuadSelector';
    if (closed || item.type === 'PolylineSelector' || item.type === 'PointSelector' || item.type === 'ShapeSelector') {
      const points = item.type === 'PointSelector' ? [item] : Array.isArray(item.points) ? item.points : [];
      shape ??= parseShape({ kind: item.kind ?? (closed ? 'polygon' : item.type === 'PointSelector' ? 'point' : 'polyline'), points: points.map((point: any) => { const [x, y] = Array.isArray(point) ? point : [point?.x, point?.y]; return { x: share(x, whole.width), y: share(y, whole.height) }; }) });
    }
  }
  return bbox || shape ? { bbox: bbox ?? shapeBox(shape!.points), ...(shape ? { shape } : {}) } : null;
}

/** A record of this app (1.0 and 1.1) or an annotation in document-svg's schema. Null for one that a person rejected. */
function fromRecord(value: Record<string, any>, common: Record<string, any> = {}): Saved | null {
  const { target, origin, review } = value; const body = isObject(value.body) ? value.body : {};
  if (!/^1\.\d+$/u.test(String(value.schemaVersion))) throw new Error(tr({ ja: '注釈形式 {version} には対応していません。', en: 'Annotation format {version} is not supported.', 'zh-CN': '不支持注释格式 {version}。' }, { version: words(String(value.schemaVersion), 20) }));
  if (![target, origin, review].every(isObject) || !Array.isArray(target.selectors)) throw new Error(tr({ ja: '注釈の形式が正しくありません。', en: 'Invalid annotation.', 'zh-CN': '注释格式无效。' }));
  if (review.status === 'rejected') return null;
  const own = isObject(target.page); const size = own && target.page.width > 0 && target.page.height > 0 ? { width: target.page.width, height: target.page.height } : null;
  const place = readPlace(target.selectors, size); const loose = !place && !own;
  if (!place && !loose) throw new Error(tr({ ja: 'ページ上の位置がありません。', en: 'An annotation has no position on its page.', 'zh-CN': '注释缺少页面位置。' }));
  const source = ({ manual: 'manual', rule: 'recipe', ai: 'ai', agent: 'ai', demo: 'ai', imported: 'ai' } as Record<string, PaperBlock['source']>)[origin.type];
  const human = typeof review.human === 'boolean' ? review.human : review.status === 'accepted' || review.status === 'corrected';
  // 1.0 of this app called an unfinished answer `proposed`; in the shared schema that is any suggestion nobody has decided on.
  const partial = value.schemaVersion === '1.0' && own ? review.status === 'proposed' : review.partial === true;
  const block = parseAnnotation({
    id: value.id, type: Object.hasOwn(paperBlockColors, String(body.category)) || own ? body.category : 'region', bbox: place?.bbox ?? { x: 0, y: 0, width: 1, height: 1 }, ...(place?.shape ? { shape: place.shape } : {}),
    label: body.label, note: body.comment, latex: body.latex, extractedText: target.selectors.find((item: unknown) => isObject(item) && item.type === 'TextQuoteSelector')?.exact, source, agent: origin.type === 'agent' || origin.agent === true, imported: origin.type === 'imported', recipe: origin.recipe, link: body.relation,
    uncertain: !partial && (review.requiresReview === true || review.status === 'needs_review' || !own && source === 'manual' && !human), provisional: partial, uncertaintyReason: review.reason, editedByHuman: human || review.status === 'corrected', revisions: value.revisions, ...(origin.type === 'manual' && value.created !== undefined ? { createdAt: words(value.created, 40) } : {}),
  });
  return { block, pageNumber: pageOf(target.pageNumber ?? Number(/^page-(\d{1,6})$/u.exec(String(target.pageId))?.[1])), fileName: words(target.fileName), sourceSha256: words(target.sourceSha256 ?? common.sourceSha256) || undefined, layoutHash: words(target.page?.layoutHash) || undefined, run: runOf({ ...origin, generatedAt: value.created ?? origin.generatedAt }), ...(loose ? { selectors: target.selectors } : {}) };
}

/** The app's own JSON export, in every shape it has had: pages of blocks from this workspace, or flat records from the advanced one. */
function fromExport(value: Record<string, any>): Saved[] {
  const { document } = value; if (!isObject(document)) throw new Error(tr({ ja: '注釈ファイルではありません。', en: 'This is not an annotation file.', 'zh-CN': '这不是注释文件。' }));
  const layouts = new Map<unknown, unknown>((Array.isArray(document.pages) ? document.pages : []).map((page: any) => [page?.pageNumber, page?.layoutHash]));
  const common = (pageNumber: unknown) => ({ pageNumber: pageOf(pageNumber), fileName: words(document.fileName), sourceSha256: words(document.sourceHash) || undefined, layoutHash: words(layouts.get(pageNumber)) || undefined });
  if (Array.isArray(value.pages)) return value.pages.flatMap((page: any) => (Array.isArray(page?.blocks) ? page.blocks : []).map((block: unknown): Saved => ({ block: parseAnnotation(block), ...common(page.pageNumber), run: runOf(isObject(block) && isObject(block.run) ? block.run : page) })));
  if (!Array.isArray(value.documentAnnotations)) throw new Error(tr({ ja: '注釈ファイルではありません。', en: 'This is not an annotation file.', 'zh-CN': '这不是注释文件。' }));
  return value.documentAnnotations.flatMap((item: any): Saved[] => {
    const place = item?.target; if (place?.kind !== 'page' && place?.kind !== 'slide' || item.status === 'rejected') return [];
    const human = item.reviewedByHuman === true || item.status === 'approved' || item.status === 'corrected';
    return [{ block: parseAnnotation({ id: item.id, type: 'region', bbox: place.boundingBox, label: item.label, note: item.note || item.explanation, extractedText: item.evidence || item.excerpt, source: item.source === 'manual' ? 'manual' : 'ai', uncertain: item.status === 'needs_review', uncertaintyReason: item.status === 'needs_review' ? item.reason : '', editedByHuman: human }), ...common(place.kind === 'page' ? place.page : place.slide), run: runOf({}) }];
  });
}

/** Reads an annotation file: JSON Lines of records, a document-svg sidecar, or an earlier JSON export. Nothing is accepted when one entry is wrong. */
export function parseAnnotationFile(text: string): Saved[] {
  if (text.length > fileLimits.characters) throw new Error(tr({ ja: '注釈ファイルが大きすぎます。', en: 'The annotation file is too large.', 'zh-CN': '注释文件过大。' }));
  let whole: unknown; try { whole = JSON.parse(text); } catch { whole = undefined; }
  let saved: Saved[];
  const read = (value: unknown, index: number, common?: Record<string, any>) => {
    try { if (!isObject(value)) throw new Error(tr({ ja: '注釈の形式が正しくありません。', en: 'Invalid annotation.', 'zh-CN': '注释格式无效。' })); return fromRecord(value, common) ?? []; }
    catch (cause) { throw new Error(tr(common ? { ja: '{line}件目: {reason}', en: 'Annotation {line}: {reason}', 'zh-CN': '第 {line} 条：{reason}' } : { ja: '{line}行目: {reason}', en: 'Line {line}: {reason}', 'zh-CN': '第 {line} 行：{reason}' }, { line: index + 1, reason: cause instanceof Error ? cause.message : String(cause) })); }
  };
  if (isObject(whole)) { const file = whole; saved = file.target ? [fromRecord(file) ?? []].flat() : typeof file.documentId === 'string' && Array.isArray(file.annotations) ? file.annotations.flatMap((item: unknown, index: number) => read(item, index, file)) : fromExport(file); }
  else {
    const lines = text.split('\n').filter((line) => line.trim());
    saved = lines.flatMap((line, index) => {
      let value: unknown; try { value = JSON.parse(line); } catch { throw new Error(tr({ ja: '注釈ファイルではありません。', en: 'This is not an annotation file.', 'zh-CN': '这不是注释文件。' })); }
      return read(value, index);
    });
  }
  if (!saved.length || saved.length > fileLimits.records) throw new Error(tr({ ja: '配置できる注釈がありません。', en: 'The annotation file holds no annotations that can be placed.', 'zh-CN': '文件中没有可放置的注释。' }));
  return saved;
}

export type PlacementReasons = { moved: string; unsure: string };
export type Placement = { session: PaperOcrDemo; added: number; kept: number; review: number; missing: number };

/**
 * Puts saved annotations on an open document. On the same rendering they return to where they were. Otherwise the quoted text is
 * looked up again, and the result always waits for a person: a place that can't be confirmed is shown as such, never moved silently.
 * Annotations already in the document win over saved ones with the same id. Null means the file belongs to another document.
 */
export function placeAnnotations(session: PaperOcrDemo, file: Saved[], elements: ReadonlyMap<number, PageElements>, reasons: PlacementReasons, fresh: (pageNumber: number) => PaperPageResult): Placement | null {
  const { document } = session; const result = { added: 0, kept: 0, review: 0, missing: 0 };
  const hash = document.sourceHash; const own = file.filter((item) => item.sourceSha256 && item.sourceSha256 === hash);
  const other = own.length ? [] : file.filter((item) => item.fileName === document.fileName || !item.sourceSha256 || file.every((entry) => entry.sourceSha256 === file[0]!.sourceSha256));
  const known = new Set(session.pages.flatMap((page) => page.blocks.map((block) => block.id))); const pages = new Map(session.pages.map((page) => [page.pageNumber, page]));
  let recognised = own.length > 0;
  for (const entry of own.length ? own : other) {
    if (known.has(entry.block.id)) { result.kept += 1; recognised = true; continue; }
    const saved = entry.selectors ? resolveSaved(entry, entry.selectors, document.pages.find((item) => item.pageNumber === entry.pageNumber), elements.get(entry.pageNumber) ?? []) : entry;
    if (!saved) { result.missing += 1; continue; }
    const page = document.pages.find((item) => item.pageNumber === saved.pageNumber);
    const settled = own.length > 0 && page && !saved.selectors && (!saved.layoutHash || !page.layoutHash || saved.layoutHash === page.layoutHash);
    let number = saved.pageNumber; let block: PaperBlock = saved.run.model ? { ...saved.block, run: saved.run } : saved.block;
    if (!settled) {
      const order = [saved.pageNumber, ...document.pages.map((item) => item.pageNumber).filter((item) => item !== saved.pageNumber)];
      const found = order.flatMap((item) => { const box = findQuote(saved.block.extractedText, elements.get(item) ?? []); return box ? [{ number: item, box }] : []; });
      const place = found.find((item) => item.number === saved.pageNumber) ?? (found.length === 1 ? found[0] : undefined);
      if (place) { recognised = true; number = place.number; block = near(place.box, block.bbox) ? block : withBox(block, place.box); }
      else if (!page) { result.missing += 1; continue; }
      block = { ...block, uncertain: true, uncertaintyReason: place ? reasons.moved : reasons.unsure }; block = recordEdit(saved.block, block, new Date().toISOString(), 'import'); result.review += 1;
    }
    const target = pages.get(number) ?? fresh(number);
    pages.set(number, { ...target, status: !target.status || target.status === 'unprocessed' ? saved.block.source === 'ai' ? 'complete' : 'manual' : target.status, blocks: [...target.blocks, block] });
    known.add(block.id); result.added += 1;
  }
  return recognised ? { ...result, session: { ...session, pages: [...pages.values()].map((page) => ({ ...page, blocks: settleRelations(page.blocks, undefined, reasons.unsure) })).sort((a, b) => a.pageNumber - b.pageNumber) } } : null;
}
/**
 * Places an annotation that names an element or a quote instead of a position, or gives points without a page size. A stated position and
 * a quote printed once are certain. An element ID alone is not, because another release of the converter may number elements differently.
 */
function resolveSaved(saved: Saved, selectors: unknown[], page: { width: number; height: number } | undefined, elements: PageElements): Saved | null {
  if (!page) return null;
  const settle = (place: Place): Saved => { const { selectors: _done, ...rest } = saved; return { ...rest, block: { ...saved.block, ...place } }; };
  try { const place = readPlace(selectors, page); if (place) { parseAnnotation({ ...saved.block, ...place }); return settle(place); } } catch { return null; }
  const quoted = findQuote(saved.block.extractedText, elements); if (quoted) return settle({ bbox: quoted });
  const wanted = selectors.flatMap((item) => isObject(item) && item.type === 'MultiRegionSelector' && Array.isArray(item.selectors) ? item.selectors : [item]).filter(isObject);
  const found = elements.filter((element) => wanted.some((item) => item.type === 'ElementSelector' && element.elementId === item.id || item.type === 'SourceSelector' && Boolean(element.sourceId) && element.sourceId === item.sourceId));
  return found.length ? { ...saved, block: { ...saved.block, bbox: unionBox(found.map((element) => element.boundingBox)) } } : null;
}
/** The quote still stands inside the saved box, so the box a person drew is kept. */
const near = (quote: NormalizedTextBox, box: NormalizedTextBox) => { const x = quote.x + quote.width / 2; const y = quote.y + quote.height / 2; return x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height; };

const percent = (value: number, whole: number) => Number((value / whole * 100).toFixed(4));
/** The same record in the W3C Web Annotation model. Parts it has no word for stay out; the JSON Lines file keeps everything. */
export function toWebAnnotation(record: AnnotationRecord) {
  const { target, body } = record; const { width, height } = target.page; const name = (id: string) => `urn:astra:annotation:${encodeURIComponent(id)}`;
  const svg = (inside: string) => ({ type: 'SvgSelector', value: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${inside}</svg>` });
  return {
    '@context': 'http://www.w3.org/ns/anno.jsonld', id: name(record.id), type: 'Annotation', motivation: body.relation ? 'linking' : 'tagging',
    body: [...(body.relation ? [{ id: name(body.relation.to) }] : []), ...(body.label ? [{ type: 'TextualBody', purpose: 'tagging', value: body.label }] : []), ...(body.comment ? [{ type: 'TextualBody', purpose: 'commenting', value: body.comment }] : [])],
    target: body.relation ? name(body.relation.from) : {
      source: `${target.sourceSha256 ? `urn:sha256:${target.sourceSha256}` : `urn:astra:document:${encodeURIComponent(target.documentId)}`}#page=${target.pageNumber}`,
      selector: target.selectors.flatMap((selector): object[] => selector.type === 'RectSelector' ? [{ type: 'FragmentSelector', conformsTo: 'http://www.w3.org/TR/media-frags/', value: `xywh=percent:${[percent(selector.x, width), percent(selector.y, height), percent(selector.width, width), percent(selector.height, height)].join(',')}` }]
        : selector.type === 'TextQuoteSelector' ? [selector]
          : selector.type === 'PointSelector' ? [svg(`<circle cx="${selector.x}" cy="${selector.y}" r="1"/>`)]
            : selector.type === 'PolygonSelector' || selector.type === 'PolylineSelector' ? [svg(`<${selector.type === 'PolygonSelector' ? 'polygon' : 'polyline'} fill="none" stroke="black" points="${selector.points.map((point) => point.join(',')).join(' ')}"/>`)]
              : selector.type === 'MultiRegionSelector' && selector.kind ? [svg(selector.selectors.map((part) => part.type === 'RectSelector' ? `<rect x="${part.x}" y="${part.y}" width="${part.width}" height="${part.height}"/>` : '').join(''))] : []),
    },
  };
}
