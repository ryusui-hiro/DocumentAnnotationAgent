import { tr } from './i18n';
import { parseAnnotation } from './embed/session';
import { elementName, findQuote, groundBlock, sourceName, type PageElements } from './pageElements';
import { type PaperBlock, type PaperBlockType, type PaperOcrDemo, type PaperPageResult } from './paperOcrTypes';
import { parseShape, withBox, type AnnotationShape } from './shapes';
import type { NormalizedTextBox } from './types';

/**
 * One annotation as it is written to files (Issue #40). Manual work, rules, models and imports share this record.
 * Boxes are in the page's own units from the top-left corner. See docs/annotation-contract.md.
 */
export const RECORD_VERSION = '1.0';
export type Selector =
  | { type: 'RectSelector'; space: 'page-pt'; x: number; y: number; width: number; height: number }
  | { type: 'ShapeSelector'; space: 'page-pt'; kind: AnnotationShape['kind']; points: Array<{ x: number; y: number }> }
  | { type: 'ElementSelector'; id?: string; source?: string }
  | { type: 'TextQuoteSelector'; exact: string };
export type AnnotationRecord = {
  schemaVersion: typeof RECORD_VERSION; id: string;
  target: { documentId: string; fileName: string; sourceSha256?: string; pageId: string; pageNumber: number; page: { width: number; height: number; layoutHash?: string }; selectors: Selector[] };
  body: { label: string; comment: string; category: PaperBlockType; latex?: string };
  origin: { type: 'manual' | 'ai' | 'rule' | 'agent' | 'demo'; provider?: string; model?: string; generatedAt?: string; recipe?: { id: string; revision: number } };
  review: { status: 'proposed' | 'needs_review' | 'auto' | 'approved' | 'corrected'; requiresReview: boolean; human: boolean; reason?: string };
};
export const pageId = (pageNumber: number) => `page-${String(pageNumber).padStart(4, '0')}`;

export function toRecord(session: PaperOcrDemo, page: PaperPageResult, block: PaperBlock, elements: PageElements = []): AnnotationRecord {
  const { document } = session; const size = document.pages.find((item) => item.pageNumber === page.pageNumber) ?? { width: 1, height: 1 };
  const grounded = groundBlock(block, elements); const at = (x: number, y: number) => ({ x: x * size.width, y: y * size.height });
  const run = block.run ?? page; const machine = block.source !== 'manual' && block.source !== 'recipe' && !block.agent;
  return {
    schemaVersion: RECORD_VERSION, id: block.id,
    target: {
      documentId: document.documentId, fileName: document.fileName, ...(document.sourceHash ? { sourceSha256: document.sourceHash } : {}),
      pageId: pageId(page.pageNumber), pageNumber: page.pageNumber, page: { width: size.width, height: size.height, ...('layoutHash' in size && size.layoutHash ? { layoutHash: size.layoutHash } : {}) },
      selectors: [
        { type: 'RectSelector', space: 'page-pt', ...at(block.bbox.x, block.bbox.y), width: block.bbox.width * size.width, height: block.bbox.height * size.height },
        ...(block.shape ? [{ type: 'ShapeSelector' as const, space: 'page-pt' as const, kind: block.shape.kind, points: block.shape.points.map((point) => at(point.x, point.y)) }] : []),
        ...grounded.elements.filter(elementName).slice(0, 100).map((element) => ({ type: 'ElementSelector' as const, ...(element.elementId ? { id: element.elementId } : {}), ...(sourceName(element) ? { source: sourceName(element) } : {}) })),
        ...(block.extractedText ? [{ type: 'TextQuoteSelector' as const, exact: block.extractedText }] : []),
      ],
    },
    body: { label: block.label ?? '', comment: block.note ?? '', category: block.type, ...(block.latex ? { latex: block.latex } : {}) },
    origin: {
      type: block.source === 'manual' ? 'manual' : block.source === 'recipe' ? 'rule' : block.agent ? 'agent' : block.source === 'ai' && !document.demo ? 'ai' : 'demo',
      ...(machine ? Object.fromEntries((['provider', 'model', 'generatedAt'] as const).flatMap((name) => run[name] ? [[name, run[name]]] : [])) : {}), ...(block.recipe ? { recipe: block.recipe } : {}),
    },
    review: {
      status: block.provisional ? 'proposed' : block.uncertain ? 'needs_review' : block.source === 'manual' ? 'approved' : block.editedByHuman ? 'corrected' : 'auto',
      requiresReview: Boolean(block.uncertain || block.provisional), human: humanReviewed(block), ...(block.uncertaintyReason ? { reason: block.uncertaintyReason } : {}),
    },
  };
}
/** Only a person's own work or decision counts. A model that reports no doubt has not been reviewed. */
export const humanReviewed = (block: PaperBlock) => !block.uncertain && !block.provisional && Boolean(block.source === 'manual' || block.editedByHuman);

/** Names the app gives a new annotation until a person writes one. */
export const placeholderLabels = new Set(['新しい注釈', 'New annotation', '新注释', 'メモ', 'Note', '备注']);
export const fileLimits = { characters: 60_000_000, records: 20_000 } as const;
export type Saved = { block: PaperBlock; pageNumber: number; fileName: string; sourceSha256?: string; layoutHash?: string; run: NonNullable<PaperBlock['run']> };
const isObject = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const words = (value: unknown, limit = 300) => typeof value === 'string' ? value.slice(0, limit) : '';
const pageOf = (value: unknown) => { if (!Number.isInteger(value) || Number(value) < 1) throw new Error(tr({ ja: 'ページ番号が正しくありません。', en: 'Invalid page number.', 'zh-CN': '页码无效。' })); return Number(value); };

function fromRecord(value: Record<string, any>): Saved {
  const { target, body, origin, review } = value;
  if (value.schemaVersion !== RECORD_VERSION) throw new Error(tr({ ja: '注釈形式 {version} には対応していません。', en: 'Annotation format {version} is not supported.', 'zh-CN': '不支持注释格式 {version}。' }, { version: words(String(value.schemaVersion), 20) }));
  if (![target, body, origin, review, target?.page].every(isObject) || !Array.isArray(target.selectors)) throw new Error(tr({ ja: '注釈の形式が正しくありません。', en: 'Invalid annotation.', 'zh-CN': '注释格式无效。' }));
  const { width, height, layoutHash } = target.page; const pick = (type: string) => target.selectors.find((item: unknown) => isObject(item) && item.type === type && (item.space === undefined || item.space === 'page-pt'));
  const rect = pick('RectSelector'); const drawn = pick('ShapeSelector');
  if (!(width > 0 && height > 0) || !rect) throw new Error(tr({ ja: 'ページ上の位置がありません。', en: 'An annotation has no position on its page.', 'zh-CN': '注释缺少页面位置。' }));
  // Dividing by the page size can end a hair outside the page.
  const share = (part: number, whole: number) => { const result = part / whole; return result > 1 && result < 1.0001 ? 1 : result; };
  const shape = drawn && parseShape({ kind: drawn.kind, points: Array.isArray(drawn.points) ? drawn.points.map((point: any) => ({ x: share(point?.x, width), y: share(point?.y, height) })) : [] });
  const source = ({ manual: 'manual', rule: 'recipe', ai: 'ai', agent: 'ai', demo: 'ai' } as Record<string, PaperBlock['source']>)[origin.type];
  const block = parseAnnotation({
    id: value.id, type: body.category, bbox: { x: share(rect.x, width), y: share(rect.y, height), width: share(rect.width, width), height: share(rect.height, height) }, ...(shape ? { shape } : {}),
    label: body.label, note: body.comment, latex: body.latex, extractedText: pick('TextQuoteSelector')?.exact, source, agent: origin.type === 'agent', recipe: origin.recipe,
    uncertain: review.requiresReview === true && review.status !== 'proposed', provisional: review.status === 'proposed', uncertaintyReason: review.reason, editedByHuman: review.human === true || review.status === 'corrected',
  });
  return { block, pageNumber: pageOf(target.pageNumber), fileName: words(target.fileName), sourceSha256: words(target.sourceSha256) || undefined, layoutHash: words(layoutHash) || undefined, run: { provider: words(origin.provider), model: words(origin.model), generatedAt: words(origin.generatedAt) } };
}

/** The app's own JSON export, in every shape it has had: pages of blocks from this workspace, or flat records from the advanced one. */
function fromExport(value: Record<string, any>): Saved[] {
  const { document } = value; if (!isObject(document)) throw new Error(tr({ ja: '注釈ファイルではありません。', en: 'This is not an annotation file.', 'zh-CN': '这不是注释文件。' }));
  const layouts = new Map<unknown, unknown>((Array.isArray(document.pages) ? document.pages : []).map((page: any) => [page?.pageNumber, page?.layoutHash]));
  const common = (pageNumber: unknown) => ({ pageNumber: pageOf(pageNumber), fileName: words(document.fileName), sourceSha256: words(document.sourceHash) || undefined, layoutHash: words(layouts.get(pageNumber)) || undefined });
  if (Array.isArray(value.pages)) return value.pages.flatMap((page: any) => (Array.isArray(page?.blocks) ? page.blocks : []).map((block: unknown): Saved => ({ block: parseAnnotation(block), ...common(page.pageNumber), run: { provider: words(page.provider), model: words(page.model), generatedAt: words(page.generatedAt) } })));
  if (!Array.isArray(value.documentAnnotations)) throw new Error(tr({ ja: '注釈ファイルではありません。', en: 'This is not an annotation file.', 'zh-CN': '这不是注释文件。' }));
  return value.documentAnnotations.flatMap((item: any): Saved[] => {
    const place = item?.target; if (place?.kind !== 'page' && place?.kind !== 'slide' || item.status === 'rejected') return [];
    const human = item.reviewedByHuman === true || item.status === 'approved' || item.status === 'corrected';
    return [{ block: parseAnnotation({ id: item.id, type: 'region', bbox: place.boundingBox, label: item.label, note: item.note || item.explanation, extractedText: item.evidence || item.excerpt, source: item.source === 'manual' ? 'manual' : 'ai', uncertain: item.status === 'needs_review', uncertaintyReason: item.status === 'needs_review' ? item.reason : '', editedByHuman: human }), ...common(place.kind === 'page' ? place.page : place.slide), run: { provider: '', model: '', generatedAt: '' } }];
  });
}

/** Reads an annotation file: JSON Lines of records, or an earlier JSON export. Nothing is accepted when one line is wrong. */
export function parseAnnotationFile(text: string): Saved[] {
  if (text.length > fileLimits.characters) throw new Error(tr({ ja: '注釈ファイルが大きすぎます。', en: 'The annotation file is too large.', 'zh-CN': '注释文件过大。' }));
  let whole: unknown; try { whole = JSON.parse(text); } catch { whole = undefined; }
  let saved: Saved[];
  if (isObject(whole)) saved = whole.target ? [fromRecord(whole)] : fromExport(whole);
  else {
    const lines = text.split('\n').filter((line) => line.trim());
    saved = lines.map((line, index) => {
      let value: unknown; try { value = JSON.parse(line); } catch { throw new Error(tr({ ja: '注釈ファイルではありません。', en: 'This is not an annotation file.', 'zh-CN': '这不是注释文件。' })); }
      try { if (!isObject(value)) throw new Error(tr({ ja: '注釈の形式が正しくありません。', en: 'Invalid annotation.', 'zh-CN': '注释格式无效。' })); return fromRecord(value); } catch (cause) { throw new Error(tr({ ja: '{line}行目: {reason}', en: 'Line {line}: {reason}', 'zh-CN': '第 {line} 行：{reason}' }, { line: index + 1, reason: cause instanceof Error ? cause.message : String(cause) })); }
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
  for (const saved of own.length ? own : other) {
    if (known.has(saved.block.id)) { result.kept += 1; recognised = true; continue; }
    const page = document.pages.find((item) => item.pageNumber === saved.pageNumber);
    const settled = own.length > 0 && page && (!saved.layoutHash || !page.layoutHash || saved.layoutHash === page.layoutHash);
    let number = saved.pageNumber; let block: PaperBlock = saved.run.model ? { ...saved.block, run: saved.run } : saved.block;
    if (!settled) {
      const order = [saved.pageNumber, ...document.pages.map((item) => item.pageNumber).filter((item) => item !== saved.pageNumber)];
      const found = order.flatMap((item) => { const box = findQuote(saved.block.extractedText, elements.get(item) ?? []); return box ? [{ number: item, box }] : []; });
      const place = found.find((item) => item.number === saved.pageNumber) ?? (found.length === 1 ? found[0] : undefined);
      if (place) { recognised = true; number = place.number; block = near(place.box, block.bbox) ? block : withBox(block, place.box); }
      else if (!page) { result.missing += 1; continue; }
      block = { ...block, uncertain: true, uncertaintyReason: place ? reasons.moved : reasons.unsure }; result.review += 1;
    }
    const target = pages.get(number) ?? fresh(number);
    pages.set(number, { ...target, status: !target.status || target.status === 'unprocessed' ? saved.block.source === 'ai' ? 'complete' : 'manual' : target.status, blocks: [...target.blocks, block] });
    known.add(block.id); result.added += 1;
  }
  return recognised ? { ...result, session: { ...session, pages: [...pages.values()].sort((a, b) => a.pageNumber - b.pageNumber) } } : null;
}
/** The quote still stands inside the saved box, so the box a person drew is kept. */
const near = (quote: NormalizedTextBox, box: NormalizedTextBox) => { const x = quote.x + quote.width / 2; const y = quote.y + quote.height / 2; return x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height; };

const percent = (value: number, whole: number) => Number((value / whole * 100).toFixed(4));
/** The same record in the W3C Web Annotation model. Parts it has no word for stay out; the JSON Lines file keeps everything. */
export function toWebAnnotation(record: AnnotationRecord) {
  const { target, body } = record; const { width, height } = target.page;
  return {
    '@context': 'http://www.w3.org/ns/anno.jsonld', id: `urn:astra:annotation:${encodeURIComponent(record.id)}`, type: 'Annotation', motivation: 'tagging',
    body: [...(body.label ? [{ type: 'TextualBody', purpose: 'tagging', value: body.label }] : []), ...(body.comment ? [{ type: 'TextualBody', purpose: 'commenting', value: body.comment }] : [])],
    target: {
      source: `${target.sourceSha256 ? `urn:sha256:${target.sourceSha256}` : `urn:astra:document:${encodeURIComponent(target.documentId)}`}#page=${target.pageNumber}`,
      selector: target.selectors.flatMap((selector): object[] => selector.type === 'RectSelector' ? [{ type: 'FragmentSelector', conformsTo: 'http://www.w3.org/TR/media-frags/', value: `xywh=percent:${[percent(selector.x, width), percent(selector.y, height), percent(selector.width, width), percent(selector.height, height)].join(',')}` }]
        : selector.type === 'TextQuoteSelector' ? [selector]
          : selector.type === 'ShapeSelector' ? [{ type: 'SvgSelector', value: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><${selector.kind === 'polygon' ? 'polygon' : 'polyline'} fill="none" stroke="black" points="${selector.points.map((point) => `${point.x},${point.y}`).join(' ')}"/></svg>` }] : []),
    },
  };
}
