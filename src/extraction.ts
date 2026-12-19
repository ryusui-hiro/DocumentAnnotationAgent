import type { Annotation, ConvertedDocument, NormalizedTextBox } from './types';
import { annotationReviewStatus } from './annotationStatus';

export function extractableAnnotations(annotations: Annotation[]) {
  return annotations.filter((item) => !['needs_review', 'rejected'].includes(annotationReviewStatus(item)))
    .sort((a, b) => a.pageNumber - b.pageNumber || a.y - b.y || a.x - b.x);
}

export function safeExtractionName(label: string) {
  return label.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 64) || 'annotation';
}

// Decimal page coordinates (e.g. .1 + .2) can drift just across a pixel edge.
function snapFragmentEdge(value: number) {
  const nearest = Math.round(value);
  return Math.abs(value - nearest) <= 4 * Number.EPSILON * Math.max(1, Math.abs(value)) ? nearest : value;
}

export function cropPixels(box: NormalizedTextBox, imageWidth: number, imageHeight: number) {
  return boxPixels(box, imageWidth, imageHeight, (edge) => edge);
}

function boxPixels(box: NormalizedTextBox, imageWidth: number, imageHeight: number, pixelEdge: (edge: number) => number) {
  if (![box.x, box.y, box.width, box.height, imageWidth, imageHeight].every(Number.isFinite)
    || box.width <= 0 || box.height <= 0 || imageWidth < 1 || imageHeight < 1) {
    throw new Error('抽出範囲の座標が正しくありません。');
  }
  const left = Math.max(0, Math.floor(pixelEdge(box.x * imageWidth)));
  const top = Math.max(0, Math.floor(pixelEdge(box.y * imageHeight)));
  const right = Math.min(imageWidth, Math.ceil(pixelEdge((box.x + box.width) * imageWidth)));
  const bottom = Math.min(imageHeight, Math.ceil(pixelEdge((box.y + box.height) * imageHeight)));
  if (right <= left || bottom <= top) throw new Error('抽出範囲がページの外にあります。');
  return { left, top, width: right - left, height: bottom - top };
}

function literal(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/([\\`*_{}\[\]()#+.!|~-])/g, '\\$1');
}

export function excerptsMarkdown(fileName: string, annotations: Annotation[], sourceHash?: string) {
  const rows = extractableAnnotations(annotations);
  return [`# ${literal(fileName)} — 抽出ノート`, '', `${rows.length} 件の書き出し対象注釈。\`auto\` は人が確認していません。抜粋は記録された内容で、照合は元文書を参照してください。`, '',
    `Source hash: ${sourceHash ? literal(sourceHash.replace(/[\r\n]+/g, ' ')) : 'unknown'}`, '',
    ...rows.flatMap((item, i) => [
      `## ${i + 1}. ${literal(item.label || 'ラベルなし')} · P.${item.pageNumber}`, '',
      `Annotation source: ${item.source} · Review status: ${annotationReviewStatus(item)}`, '',
      ...(item.excerpt ? item.excerpt.split(/\r?\n/).map((line) => `> ${literal(line)}`) : ['原文テキストの記録なし']), '',
      ...(item.note ? [literal(item.note), ''] : []),
      ...(item.reason ? [`判断理由: ${literal(item.reason)}`, ''] : []),
    ]), ''].join('\n');
}

export async function loadExtractionImage(url: string) {
  const image = new Image();
  const loaded = new Promise<HTMLImageElement>((resolve, reject) => {
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('抽出用のページ画像を読み込めませんでした。'));
  });
  image.src = url;
  return loaded;
}

type ExtractionRegion = NormalizedTextBox & Pick<Annotation, 'fragments'>;
export type ExtractionMode = 'selection' | 'context';

/** Coordinates are in the already displayed raster, including page rotation. */
export function planExtraction(region: ExtractionRegion, rasterWidth: number, rasterHeight: number, mode: ExtractionMode = 'selection') {
  const { fragments } = region;
  if (fragments !== undefined && (!Array.isArray(fragments) || fragments.length > 32)) {
    throw new Error('抽出範囲の断片が正しくありません。');
  }
  const clips = Array.from(fragments ?? [], (fragment) => {
    if (!fragment) throw new Error('抽出範囲の断片が正しくありません。');
    return boxPixels(fragment, rasterWidth, rasterHeight, snapFragmentEdge);
  });
  if (!clips.length || mode === 'context') {
    const frame = cropPixels(region, rasterWidth, rasterHeight);
    return { crop: { mode: clips.length ? 'context' : 'rectangle', rasterWidth, rasterHeight, ...frame }, clips: [] };
  }
  const left = Math.min(...clips.map((box) => box.left));
  const top = Math.min(...clips.map((box) => box.top));
  const width = Math.max(...clips.map((box) => box.left + box.width)) - left;
  const height = Math.max(...clips.map((box) => box.top + box.height)) - top;
  return { crop: { mode: 'fragments', rasterWidth, rasterHeight, left, top, width, height }, clips };
}

async function renderExtraction(image: HTMLImageElement, annotation: ExtractionRegion, mode?: ExtractionMode) {
  const { crop, clips } = planExtraction(annotation, image.naturalWidth, image.naturalHeight, mode);
  const { left, top, width, height } = crop;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('画像の抽出を開始できませんでした。');
  if (clips.length) {
    // Clip once to the union: overlaps must not composite translucent pixels twice.
    context.beginPath();
    for (const box of clips) context.rect(box.left - left, box.top - top, box.width, box.height);
    context.clip();
  } else {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
  }
  context.drawImage(image, left, top, width, height, 0, 0, width, height);
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((png) => png ? resolve(png) : reject(new Error('PNGを作成できませんでした。')), 'image/png'));
  return { blob, crop };
}

export async function cropAnnotationImage(image: HTMLImageElement, annotation: ExtractionRegion, mode?: ExtractionMode) {
  return (await renderExtraction(image, annotation, mode)).blob;
}

export async function createExtractionArchive(args: {
  document: ConvertedDocument;
  mode?: ExtractionMode;
  annotations: Annotation[];
  loadPage: (pageNumber: number) => Promise<string>;
  onProgress: (done: number, total: number) => void;
}) {
  const annotations = extractableAnnotations(args.annotations);
  if (!annotations.length) throw new Error('抽出できる確定注釈がありません。');
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const manifest = [];
  let currentPage = 0;
  let image: HTMLImageElement | null = null;
  for (const [index, annotation] of annotations.entries()) {
    if (annotation.pageNumber !== currentPage) {
      image = await loadExtractionImage(await args.loadPage(annotation.pageNumber));
      currentPage = annotation.pageNumber;
    }
    const path = `regions/${String(index + 1).padStart(3, '0')}-p${currentPage}-${safeExtractionName(annotation.label)}.png`;
    const { blob, crop } = await renderExtraction(image!, annotation, args.mode);
    zip.file(path, await blob.arrayBuffer());
    manifest.push({ ...annotation, image: path, crop });
    args.onProgress(index + 1, annotations.length);
  }
  zip.file('notes.md', excerptsMarkdown(args.document.fileName, annotations, args.document.sourceHash));
  zip.file('manifest.json', JSON.stringify({ schemaVersion: 1, document: { fileName: args.document.fileName, sourceHash: args.document.sourceHash, pageCount: args.document.pageCount }, annotations: manifest }, null, 2));
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 3 } });
}
