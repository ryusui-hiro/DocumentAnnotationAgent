import { humanReviewed, originName, toRecord, toWebAnnotation, type AnnotationRecord, placeholderLabels } from './annotationContract';
import type { PageElements } from './pageElements';
import type { PaperBlock, PaperOcrDemo } from './paperOcrTypes';
import { highlightBoxes, polygonArea } from './shapes';

/** Turns annotations into training files (Issue #40, M4). Pure: pictures are drawn by the caller, nothing is sent. See docs/dataset-export.md. */
export const splits = ['train', 'validation', 'test'] as const;
export type Split = (typeof splits)[number];
export const datasetFormats = ['jsonl', 'coco', 'yolo', 'w3c'] as const;
export type DatasetFormat = (typeof datasetFormats)[number];
export type DatasetOptions = { scope: 'reviewed' | 'all'; /** Null means every label. */ labels: string[] | null; formats: DatasetFormat[]; ratio: Record<Split, number> };
/** Pixel size of a drawn page. Boxes in pixels are page shares multiplied by it; no crop is involved. */
export type PageImage = { width: number; height: number };
export type DatasetWarning = { code: 'shape_left_out' | 'shape_as_box' | 'relation_left_out' | 'relation_without_end' | 'unreviewed_on_page' | 'page_warning' | 'single_document' | 'demo_data'; format?: DatasetFormat; count: number };
export type DatasetItem = { documentKey: string; split: Split; session: PaperOcrDemo; pageNumber: number; image: string; label: string; block: PaperBlock; record: AnnotationRecord };
export type DatasetPlan = { items: DatasetItem[]; documents: Record<Split, string[]>; labels: string[]; warnings: DatasetWarning[] };

/** A label nobody has written yet is not a class of its own, least of all one per interface language. */
export const labelOf = (block: PaperBlock) => { const label = block.label?.trim() ?? ''; return label && !placeholderLabels.has(label) ? label : block.link ? 'relation' : block.type; };
/** Two copies of one file are one document, whatever they are called. */
export const documentKey = (session: PaperOcrDemo) => session.document.sourceHash || session.document.documentId;
const kept = (block: PaperBlock, options: Pick<DatasetOptions, 'scope' | 'labels'>) => (options.scope === 'all' || humanReviewed(block)) && (!options.labels || options.labels.includes(labelOf(block)));

/** A stable order that doesn't depend on names or on the order files were opened. */
const scramble = (value: string) => { let hash = 0x811c9dc5; for (const character of value) hash = Math.imul(hash ^ character.codePointAt(0)!, 0x01000193) >>> 0; hash = Math.imul(hash ^ hash >>> 15, 0x85ebca6b) >>> 0; return (hash ^ hash >>> 13) >>> 0; };

/** Whole documents go to one split, so pages of one file never stand on both sides. Largest remainders decide the counts. */
export function splitDocuments(keys: readonly string[], ratio: Record<Split, number>): Record<Split, string[]> {
  const order = [...new Set(keys)].sort((a, b) => scramble(a) - scramble(b) || (a < b ? -1 : 1));
  const weights = splits.map((split) => Number.isFinite(ratio[split]) ? Math.max(0, ratio[split]) : 0); const total = weights.reduce((sum, value) => sum + value, 0);
  if (!total) weights[0] = 1;
  const exact = weights.map((weight) => order.length * weight / (total || 1)); const counts = exact.map(Math.floor);
  for (const index of exact.map((value, at) => ({ rest: value - Math.floor(value), at })).sort((a, b) => b.rest - a.rest || a.at - b.at).slice(0, order.length - counts.reduce((sum, value) => sum + value, 0)).map((item) => item.at)) counts[index]! += 1;
  let at = 0;
  return Object.fromEntries(splits.map((split, index) => [split, order.slice(at, at += counts[index]!)])) as Record<Split, string[]>;
}

/** COCO and YOLO know areas only. */
const boxed = ({ block }: DatasetItem) => !block.link && (!block.shape || block.shape.kind === 'polygon' || block.shape.kind === 'highlight');

/** What an export would hold, before any picture is drawn. */
export function planDataset(sessions: readonly PaperOcrDemo[], options: DatasetOptions, elements: (documentId: string, pageNumber: number) => PageElements = () => []): DatasetPlan {
  const used = sessions.filter((session) => session.pages.some((page) => page.blocks.some((block) => kept(block, options))));
  const documents = splitDocuments(used.map(documentKey), options.ratio); const names = new Map([...new Set(used.map(documentKey))].map((key, index) => [key, `d${String(index + 1).padStart(3, '0')}`]));
  const items: DatasetItem[] = []; const seen = new Set<string>(); let unreviewed = 0; let flawed = 0; let loose = 0;
  for (const session of used) {
    const key = documentKey(session); const split = splits.find((name) => documents[name].includes(key))!;
    // A second copy of the same file keeps its own pictures, in the same split.
    const copy = used.filter((item) => documentKey(item) === key).indexOf(session);
    for (const page of session.pages) {
      const marks = page.blocks.filter((block) => !block.link && kept(block, options)); const held = new Set(marks.map((block) => block.id));
      const relations = page.blocks.filter((block) => block.link && kept(block, options)); const joined = relations.filter(({ link }) => held.has(link!.from) && held.has(link!.to)); loose += relations.length - joined.length;
      const chosen = [...marks, ...joined]; const ids = new Map<string, string>(); if (!marks.length) continue;
      const image = `images/${split}/${names.get(key)}${copy ? `-${copy + 1}` : ''}-p${String(page.pageNumber).padStart(4, '0')}.png`;
      if (options.scope === 'reviewed' && page.blocks.some((block) => !humanReviewed(block) && (!options.labels || options.labels.includes(labelOf(block))))) unreviewed += 1;
      if (session.document.pages.find((item) => item.pageNumber === page.pageNumber)?.warningCount) flawed += 1;
      for (const block of chosen) {
        let id = block.id; for (let number = 2; seen.has(id); number += 1) id = `${block.id}#${number}`; seen.add(id); ids.set(block.id, id);
        const record = toRecord(session, page, block, elements(session.document.documentId, page.pageNumber)); if (block.link) record.body.relation = { from: ids.get(block.link.from)!, to: ids.get(block.link.to)! };
        items.push({ documentKey: key, split, session, pageNumber: page.pageNumber, image, label: labelOf(block), block, record: { ...record, id } });
      }
    }
  }
  const count = (test: (item: DatasetItem) => boolean) => items.filter(test).length; const flat = (item: DatasetItem) => !item.block.link && !boxed(item);
  const all: DatasetWarning[] = [
    ...(['coco', 'yolo'] as const).filter((format) => options.formats.includes(format)).map((format) => ({ code: 'shape_left_out' as const, format, count: count(flat) })),
    ...(options.formats.includes('yolo') ? [{ code: 'shape_as_box' as const, format: 'yolo' as const, count: count(({ block }) => block.shape?.kind === 'polygon' || block.shape?.kind === 'highlight' && block.shape.points.length > 2) }] : []),
    ...(['coco', 'yolo'] as const).filter((format) => options.formats.includes(format)).map((format) => ({ code: 'relation_left_out' as const, format, count: count((item) => Boolean(item.block.link)) })),
    { code: 'relation_without_end', count: loose },
    { code: 'unreviewed_on_page', count: unreviewed }, { code: 'page_warning', count: flawed },
    { code: 'single_document', count: names.size === 1 && splits.filter((split) => options.ratio[split] > 0).length > 1 ? 1 : 0 },
    { code: 'demo_data', count: new Set(items.filter((item) => item.session.document.demo).map((item) => item.documentKey)).size },
  ];
  return { items, documents, labels: [...new Set(items.filter((item) => !item.block.link).map((item) => item.label))].sort(), warnings: all.filter((warning) => warning.count > 0) };
}

const round = (value: number, digits = 3) => Number(value.toFixed(digits));
export type DatasetFile = { path: string; text: string };

/** The text files of a dataset. `images` holds the size of every picture named in the plan. */
export function datasetFiles(plan: DatasetPlan, options: DatasetOptions, images: ReadonlyMap<string, PageImage>): DatasetFile[] {
  const files: DatasetFile[] = []; const category = new Map(plan.labels.map((name, index) => [name, index] as const));
  const size = (item: DatasetItem) => { const image = images.get(item.image); if (!image) throw new Error(`No picture for ${item.image}.`); return image; };
  const boxes = plan.items.filter(boxed);
  const pictures = (split: Split) => [...new Map(plan.items.filter((item) => item.split === split).map((item) => [item.image, item] as const)).values()];
  const present = splits.filter((split) => plan.documents[split].length);
  if (options.formats.includes('jsonl')) files.push({ path: 'annotations.jsonl', text: plan.items.map((item) => `${JSON.stringify({ ...item.record, dataset: { split: item.split, image: item.image, imageWidth: size(item).width, imageHeight: size(item).height } })}\n`).join('') });
  if (options.formats.includes('w3c')) files.push({ path: 'annotations.w3c.jsonl', text: plan.items.map((item) => `${JSON.stringify(toWebAnnotation(item.record))}\n`).join('') });
  if (options.formats.includes('coco')) for (const split of present) {
    const shown = pictures(split); const ids = new Map(shown.map((item, index) => [item.image, index + 1]));
    const annotations = boxes.filter((item) => item.split === split).map((item, index) => {
      const { width, height } = size(item); const { x, y, width: w, height: h } = item.block.bbox; const { shape } = item.block;
      const areas = !shape ? [] : shape.kind === 'polygon' ? [shape.points] : highlightBoxes(shape.points).map((box) => [{ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y }, { x: box.x + box.width, y: box.y + box.height }, { x: box.x, y: box.y + box.height }]);
      return {
        id: index + 1, image_id: ids.get(item.image), category_id: category.get(item.label)! + 1, iscrowd: 0, bbox: [round(x * width), round(y * height), round(w * width), round(h * height)],
        area: round((areas.length ? areas.reduce((sum, points) => sum + polygonArea(points), 0) : w * h) * width * height), segmentation: areas.map((points) => points.flatMap((point) => [round(point.x * width), round(point.y * height)])),
        attributes: { annotation: item.record.id, origin: originName(item.record), human_reviewed: item.record.review.human, ...(item.record.origin.model ? { model: item.record.origin.model } : {}) },
      };
    });
    files.push({ path: `coco/${split}.json`, text: JSON.stringify({
      info: { description: 'Astra Annotator', version: '1.0' },
      images: shown.map((item) => ({ id: ids.get(item.image), file_name: item.image, ...size(item), document: item.record.target.fileName, page: item.pageNumber, ...(item.record.target.sourceSha256 ? { source_sha256: item.record.target.sourceSha256 } : {}) })),
      categories: plan.labels.map((name, index) => ({ id: index + 1, name, supercategory: '' })), annotations,
    }, null, 1) });
  }
  if (options.formats.includes('yolo')) {
    // YOLO finds a label file by swapping `images` for `labels` in the path of the picture.
    for (const split of present) for (const page of pictures(split)) files.push({ path: page.image.replace(/^images\//u, 'labels/').replace(/\.png$/u, '.txt'), text: boxes.filter((item) => item.image === page.image).map(({ label, block: { bbox } }) => `${[category.get(label)!, ...[bbox.x + bbox.width / 2, bbox.y + bbox.height / 2, bbox.width, bbox.height].map((value) => round(Math.min(1, value), 6))].join(' ')}\n`).join('') });
    files.push({ path: 'data.yaml', text: [`path: .`, ...present.map((split) => `${split === 'validation' ? 'val' : split}: images/${split}`), 'names:', ...plan.labels.map((name, index) => `  ${index}: ${JSON.stringify(name)}`), ''].join('\n') });
  }
  files.push({ path: 'dataset.json', text: JSON.stringify({
    schemaVersion: '1.0', scope: options.scope, labels: plan.labels, formats: options.formats,
    documents: splits.flatMap((split) => plan.documents[split].map((key) => { const item = plan.items.find((entry) => entry.documentKey === key)!; return { split, fileName: item.record.target.fileName, sourceSha256: item.record.target.sourceSha256 ?? null, converter: item.session.document.converter ?? null }; })),
    images: [...new Map(plan.items.map((item) => [item.image, item] as const)).values()].map((item) => ({ file: item.image, split: item.split, page: item.pageNumber, ...size(item), pageWidth: item.record.target.page.width, pageHeight: item.record.target.page.height, crop: null })),
    counts: { annotations: plan.items.length, humanReviewed: plan.items.filter((item) => item.record.review.human).length, byOrigin: Object.fromEntries([...new Set(plan.items.map((item) => originName(item.record)))].map((type) => [type, plan.items.filter((item) => originName(item.record) === type).length])) },
    warnings: plan.warnings,
  }, null, 2) });
  return files;
}
