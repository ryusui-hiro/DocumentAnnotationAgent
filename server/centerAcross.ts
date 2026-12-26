import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';

type XmlDocument = ReturnType<DOMParser['parseFromString']>;
type XmlElement = NonNullable<XmlDocument['documentElement']>;
type Range = { top: number; bottom: number; left: number; right: number };

/** Expanded XML read from one workbook, over all the parts this module opens. */
const maxExpandedBytes = 16 * 1024 * 1024;
/** Range comparisons in one sheet. */
const maxComparisons = 50_000_000;

/** Elements that the schema places between sheetData and mergeCells. */
const beforeMergeCells = new Set([
  'sheetCalcPr', 'sheetProtection', 'protectedRanges', 'scenarios',
  'autoFilter', 'sortState', 'dataConsolidate', 'customSheetViews',
]);

/** Inflates one part as a stream and stops when the shared budget runs out. */
function readPart(file: JSZip.JSZipObject, budget: { remaining: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const stream = file.nodeStream('nodebuffer');
    stream.on('data', (chunk: Buffer) => {
      budget.remaining -= chunk.length;
      if (budget.remaining < 0) {
        stream.pause();
        chunks.length = 0;
        reject(new Error('expanded workbook XML is too large'));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

function parseXml(content: Buffer): { document: XmlDocument; root: XmlElement } {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(content);
  if (/<!DOCTYPE/i.test(text)) throw new Error('unexpected DOCTYPE');
  const document = new DOMParser({
    onError: (_level: string, message: string) => { throw new Error(message); },
  }).parseFromString(text, 'text/xml');
  const root = document.documentElement;
  if (!root) throw new Error('empty XML part');
  return { document, root };
}

/** Child elements in the parent's namespace, optionally with one local name. */
function children(parent: XmlElement, name?: string): XmlElement[] {
  const result: XmlElement[] = [];
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (node.nodeType !== 1) continue;
    const element = node as XmlElement;
    if (element.namespaceURI === parent.namespaceURI && (!name || element.localName === name)) result.push(element);
  }
  return result;
}

function parseCell(reference: string) {
  const match = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/i.exec(reference);
  if (!match) throw new Error('invalid cell reference');
  let column = 0;
  for (const letter of match[1]!.toUpperCase()) column = column * 26 + letter.charCodeAt(0) - 64;
  return { column, row: Number(match[2]) };
}

function parseRange(reference: string): Range {
  const [first = '', last = first] = reference.split(':');
  const start = parseCell(first);
  const end = parseCell(last);
  return {
    top: Math.min(start.row, end.row),
    bottom: Math.max(start.row, end.row),
    left: Math.min(start.column, end.column),
    right: Math.max(start.column, end.column),
  };
}

function columnName(column: number) {
  let name = '';
  for (let rest = column; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  }
  return name;
}

/** Indexes of the cell formats that set horizontal="centerContinuous" themselves. */
function centerAcrossStyles(root: XmlElement): Set<number> {
  const styles = new Set<number>();
  const formats = children(root, 'cellXfs')[0];
  if (!formats) return styles;
  children(formats, 'xf').forEach((format, index) => {
    if (['0', 'false'].includes(format.getAttribute('applyAlignment') ?? '')) return;
    if (children(format, 'alignment')[0]?.getAttribute('horizontal') === 'centerContinuous') styles.add(index);
  });
  return styles;
}

/** A value to display: a literal, or the cached result of a formula. */
function isPopulated(cell: XmlElement) {
  return children(cell).some((child) =>
    (child.localName === 'v' || child.localName === 'is') && (child.textContent ?? '').trim() !== '');
}

function findRuns(sheetData: XmlElement, styles: Set<number>): Range[] {
  const runs: Range[] = [];
  let lastRow = 0;
  for (const row of children(sheetData, 'row')) {
    const rowNumber = Number(row.getAttribute('r') || lastRow + 1);
    if (!Number.isInteger(rowNumber) || rowNumber <= lastRow) throw new Error('unexpected row order');
    lastRow = rowNumber;

    let run: Range | null = null;
    let lastColumn = 0;
    for (const cell of children(row, 'c')) {
      const reference = cell.getAttribute('r');
      const column = reference ? parseCell(reference).column : lastColumn + 1;
      if (column <= lastColumn) throw new Error('unexpected cell order');
      lastColumn = column;

      const style = cell.getAttribute('s');
      const centered = Boolean(style) && styles.has(Number(style));
      // Any child element, such as a formula without a result, makes a cell non-blank.
      if (run && centered && column === run.right + 1 && children(cell).length === 0) {
        run.right = column;
      } else if (centered && isPopulated(cell)) {
        run = { top: rowNumber, bottom: rowNumber, left: column, right: column };
        runs.push(run);
      } else {
        run = null;
      }
    }
  }
  return runs.filter((candidate) => candidate.right > candidate.left);
}

/** Adds the merges to a parsed sheet and reports whether there were any. */
function addMerges(document: XmlDocument, root: XmlElement, styles: Set<number>): boolean {
  const sheetData = children(root, 'sheetData')[0];
  if (!sheetData) return false;
  const runs = findRuns(sheetData, styles);
  if (runs.length === 0) return false;

  let mergeCells = children(root, 'mergeCells')[0];
  const existing = mergeCells
    ? children(mergeCells, 'mergeCell').map((merge) => parseRange(merge.getAttribute('ref') ?? ''))
    : [];
  if (runs.length * existing.length > maxComparisons) throw new Error('too many merged ranges');

  // A run ends before the first existing merge, and is dropped if it starts inside one.
  for (const run of runs) {
    for (const merge of existing) {
      if (merge.top <= run.top && merge.bottom >= run.top && merge.left <= run.right && merge.right >= run.left) {
        run.right = merge.left - 1;
      }
    }
  }
  const added = runs.filter((run) => run.right > run.left);
  if (added.length === 0) return false;

  const prefix = root.prefix ? `${root.prefix}:` : '';
  if (!mergeCells) {
    const elements = children(root);
    const next = elements
      .slice(elements.indexOf(sheetData) + 1)
      .find((element) => !beforeMergeCells.has(element.localName ?? ''));
    mergeCells = document.createElementNS(root.namespaceURI, `${prefix}mergeCells`);
    root.insertBefore(mergeCells, next ?? null);
  }
  for (const run of added) {
    const merge = document.createElementNS(root.namespaceURI, `${prefix}mergeCell`);
    merge.setAttribute('ref', `${columnName(run.left)}${run.top}:${columnName(run.right)}${run.top}`);
    mergeCells.appendChild(merge);
  }
  mergeCells.setAttribute('count', String(existing.length + added.length));
  return true;
}

/**
 * Returns an XLSX copy, for preview only, in which "Center Across Selection" runs are merged cells.
 * The input is never modified. It is returned as is when nothing applies, or when it cannot be
 * adjusted safely. Call this only after the original has passed the preview limits.
 */
export async function centerAcrossPreview(content: Buffer): Promise<Buffer> {
  try {
    // Loading reads the ZIP directory; parts are inflated only by readPart.
    const zip = await JSZip.loadAsync(content);
    const budget = { remaining: maxExpandedBytes };
    const stylesFile = zip.file('xl/styles.xml');
    if (!stylesFile) return content;
    const xml = await readPart(stylesFile, budget);
    if (!xml.includes('centerContinuous')) return content;
    const styles = centerAcrossStyles(parseXml(xml).root);
    if (!styles.size) return content;
    let changed = false;
    for (const part of zip.file(/^xl\/worksheets\/[^/]+\.xml$/)) {
      const { document, root } = parseXml(await readPart(part, budget));
      if (addMerges(document, root, styles)) {
        zip.file(part.name, new XMLSerializer().serializeToString(document));
        changed = true;
      }
    }
    if (!changed) return content;
    return await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  } catch {
    return content;
  }
}

/** Rich text runs may use larger fonts than Excel's cell style. Fit only
 * centered, unpositioned, single-line runs with a rectangular text clip. */
export function fitCenteredHeadings(svg: string): string {
  if (!svg.includes('text-anchor="middle"')) return svg;
  const clips = new Map<string, number>();
  for (const match of svg.matchAll(/<clipPath id="(cell-clip-\d+-\d+)"><path d="M[\d.]+ [\d.]+h([\d.]+)v/g)) clips.set(match[1], Number(match[2]));
  return svg.replace(/<text [^<>]*text-anchor="middle" clip-path="url\(#(cell-clip-\d+-\d+)\)"[^<>]*>((?:<tspan [^<>]*>[^<>]*<\/tspan>)+)<\/text>/g, (whole: string, id: string, body: string) => {
    const available = (clips.get(id) ?? 0) - 6;
    if (available <= 0 || /\s[xy]=/.test(body)) return whole;
    let needed = 0;
    for (const [, attrs, text] of body.matchAll(/<tspan ([^<>]*)>([^<>]*)<\/tspan>/g)) {
      const size = Number(attrs.match(/font-size="([\d.]+)"/)?.[1]);
      if (!size) return whole;
      for (const ch of text.replace(/&(?:amp|quot|lt|gt|apos);/g, 'X')) needed += size * (ch.codePointAt(0)! > 127 ? 1 : 0.62);
    }
    if (needed <= available) return whole;
    return whole.replace(body, () => body.replace(/font-size="([\d.]+)"/g, (_, size) => `font-size="${(Number(size) * available / needed).toFixed(2)}"`));
  });
}
