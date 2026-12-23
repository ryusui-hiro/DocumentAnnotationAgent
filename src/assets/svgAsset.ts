import { prepareSvg } from '../widgets/svgDocument';
import { inheritedProperties } from './liveStyles';

const svgNamespace = 'http://www.w3.org/2000/svg';
export type Box = { x: number; y: number; width: number; height: number };
/** The parser and serializer are passed in so the same code runs in tests. */
export type Dom = { parser: Pick<DOMParser, 'parseFromString'>; serializer: Pick<XMLSerializer, 'serializeToString'> };
export const assetLimits = { sourceBytes: 30 * 1024 * 1024, svgCharacters: 40_000_000, layers: 200, projectCharacters: 100_000_000, textCharacters: 2_000 } as const;
export class AssetError extends Error {}

export const browserDom = (): Dom => ({ parser: new DOMParser(), serializer: new XMLSerializer() });
export const readSvg = (svg: string, dom: Dom, prefix = '') => prepareSvg(svg, dom.parser, prefix, assetLimits.svgCharacters);
export const childElements = (node: Node) => { const found: Element[] = []; for (let child = node.firstChild; child; child = child.nextSibling) if (child.nodeType === 1) found.push(child as Element); return found; };
export function* elementsIn(root: Element): Generator<Element> { yield root; for (const child of childElements(root)) yield* elementsIn(child); }
export const paintedElements = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'image', 'use']);
const definitions = new Set(['defs', 'symbol', 'clipPath', 'mask', 'pattern', 'marker', 'linearGradient', 'radialGradient', 'filter', 'style', 'title', 'desc']);
/** Everything drawn where it stands; content of defs, masks and the like is left out. */
export function* drawn(root: Element): Generator<Element> { yield root; for (const child of childElements(root)) if (!definitions.has(child.localName)) yield* drawn(child); }

export function readStyle(element: Element): Map<string, string> {
  const values = new Map<string, string>();
  for (const item of (element.getAttribute('style') ?? '').split(';')) { const at = item.indexOf(':'); if (at > 0) values.set(item.slice(0, at).trim(), item.slice(at + 1).trim()); }
  return values;
}
export const writeStyle = (element: Element, values: ReadonlyMap<string, string>) => { if (values.size) element.setAttribute('style', [...values].map(([name, value]) => `${name}: ${value}`).join('; ')); else element.removeAttribute('style'); };

const units: Record<string, number> = { '': 1, px: 1, pt: 96 / 72, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4 };
const length = (value: string | null) => { const match = /^\s*(\d*\.?\d+(?:e[+-]?\d+)?)\s*([a-z%]*)\s*$/iu.exec(value ?? ''); const unit = units[match?.[2]?.toLowerCase() ?? '']; return match && unit ? Number(match[1]) * unit : 0; };
/** The drawing's own coordinate box: its viewBox, or its size when there is none. */
export function svgBox(root: Element): Box {
  const [x, y, width, height] = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/u).map(Number);
  if ([x, y, width, height].every(Number.isFinite) && width! > 0 && height! > 0) return { x: x!, y: y!, width: width!, height: height! };
  return { x: 0, y: 0, width: length(root.getAttribute('width')) || 300, height: length(root.getAttribute('height')) || 150 };
}

export const references = (element: Element) => Array.from(element.attributes).flatMap(({ name, value }) => [
  ...[...value.matchAll(/url\(\s*['"]?#(.*?)['"]?\s*\)/gu)].map((match) => match[1]!), ...(/(^|:)href$/u.test(name) && value.trim().startsWith('#') ? [value.trim().slice(1)] : []),
]);

/**
 * Copies the chosen parts into an SVG of their own. The groups around them stay, so transforms, clips and inherited
 * styles still apply, and whatever they refer to is copied until nothing is missing. `clip` cuts at the box.
 */
export function extractAsset(root: Element, ids: readonly string[], box: Box, dom: Dom, clip = false): string {
  if (!(box.width > 0 && box.height > 0)) throw new AssetError('Choose an area that contains something.');
  const document = dom.parser.parseFromString(`<svg xmlns="${svgNamespace}"/>`, 'image/svg+xml');
  const byId = new Map([...elementsIn(root)].flatMap((element) => element.getAttribute('id') ? [[element.getAttribute('id')!, element] as const] : []).reverse());
  const chosen = new Set<Node>(ids.flatMap((id) => byId.get(id) ?? []));
  if (!chosen.size) throw new AssetError('The chosen part is no longer in the source.');
  const around = new Set<Node>();
  for (const element of chosen) for (let node = element.parentNode; node; node = node.parentNode) around.add(node);
  const copy = (element: Element): Element => {
    if (chosen.has(element)) return document.importNode(element, true);
    const shell = document.importNode(element, false); shell.removeAttribute('id');
    for (const child of childElements(element)) if (chosen.has(child) || around.has(child)) shell.appendChild(copy(child));
    return shell;
  };
  const page = copy(root); const whole = svgBox(root);
  const set = (element: Element, values: Record<string, string | number>) => { for (const [name, value] of Object.entries(values)) element.setAttribute(name, String(value)); };
  // The original size stays on an inner frame, because percentages are measured against it.
  set(page, { ...whole, viewBox: `${whole.x} ${whole.y} ${whole.width} ${whole.height}`, overflow: 'visible' });
  const defs = document.createElementNS(svgNamespace, 'defs');
  const present = new Set([...elementsIn(page)].map((element) => element.getAttribute('id')).filter(Boolean));
  const queue = [...elementsIn(page)].flatMap(references);
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    const target = byId.get(id);
    if (present.has(id) || !target) continue;
    const part = document.importNode(target, true);
    for (const element of elementsIn(part)) { if (element.getAttribute('id')) present.add(element.getAttribute('id')); queue.push(...references(element)); }
    const styles = new Map<string, string>();
    for (let node = target.parentNode; node?.nodeType === 1; node = node.parentNode) {
      const parent = node as Element; const own = readStyle(parent);
      for (const name of inheritedProperties) { const value = own.get(name) ?? parent.getAttribute(name); if (value && !styles.has(name)) styles.set(name, value); }
    }
    const holder = styles.size ? document.createElementNS(svgNamespace, 'g') : defs;
    if (holder !== defs) { writeStyle(holder, styles); defs.appendChild(holder); }
    holder.appendChild(part);
  }
  if (defs.firstChild) page.insertBefore(defs, page.firstChild);
  const outer = document.documentElement!;
  set(outer, { width: box.width, height: box.height, viewBox: `${box.x} ${box.y} ${box.width} ${box.height}`, overflow: clip ? 'hidden' : 'visible' });
  outer.appendChild(page);
  return dom.serializer.serializeToString(outer);
}

/** Text nodes a person can rewrite one by one, so line positions and fonts stay. */
function textNodes(root: Element): Text[] {
  const found: Text[] = [];
  const visit = (node: Node) => { for (let child = node.firstChild; child; child = child.nextSibling) { if (child.nodeType === 3 && child.nodeValue?.trim()) found.push(child as Text); else if (child.nodeType === 1) visit(child); } };
  for (const element of drawn(root)) if (element.localName === 'text') visit(element);
  return found;
}

type Paint = { hex: string; alpha: string };
function paintOf(value: string): Paint | null {
  const short = /^#([\da-f])([\da-f])([\da-f])$/iu.exec(value.trim());
  if (short) return { hex: `#${short.slice(1).map((digit) => digit + digit).join('')}`.toLowerCase(), alpha: '' };
  if (/^#[\da-f]{6}$/iu.test(value.trim())) return { hex: value.trim().toLowerCase(), alpha: '' };
  const parts = /^rgba?\(([^)]+)\)$/iu.exec(value.trim())?.[1]!.split(/[\s,/]+/u);
  if (!parts || parts.length < 3 || parts.slice(0, 3).some((part) => !/^\d+(\.\d+)?$/u.test(part))) return null;
  return { hex: `#${parts.slice(0, 3).map((part) => Math.min(255, Math.round(Number(part))).toString(16).padStart(2, '0')).join('')}`, alpha: parts[3] ?? '' };
}
const colourProperties = ['fill', 'stroke', 'stop-color', 'flood-color', 'lighting-color', 'color'];
const usesDefaultBlack = (root: Element) => {
  const visit = (element: Element, filled: boolean): boolean => {
    const has = filled || readStyle(element).has('fill') || Boolean(element.getAttribute('fill'));
    if (!has && paintedElements.has(element.localName) && !['image', 'line', 'use'].includes(element.localName)) return true;
    return childElements(element).some((child) => !definitions.has(child.localName) && visit(child, has));
  };
  return visit(root, false);
};

export type AssetContent = { texts: string[]; colours: string[]; hasImage: boolean; hasVector: boolean };
export function describeAsset(svg: string, dom: Dom): AssetContent {
  const { root } = readSvg(svg, dom);
  const colours = new Set<string>(usesDefaultBlack(root) ? ['#000000'] : []);
  const current = /currentcolor/iu.test(svg);
  for (const element of elementsIn(root)) {
    const style = readStyle(element);
    for (const name of colourProperties) { const paint = paintOf(style.get(name) ?? element.getAttribute(name) ?? ''); if (paint && paint.alpha !== '0' && (name !== 'color' || current)) colours.add(paint.hex); }
  }
  const kinds = new Set([...elementsIn(root)].map((element) => element.localName));
  return { texts: textNodes(root).map((node) => node.nodeValue!.trim()), colours: [...colours], hasImage: kinds.has('image'), hasVector: [...drawn(root)].some((element) => paintedElements.has(element.localName) && !['text', 'image'].includes(element.localName)) };
}

export function replaceText(svg: string, index: number, value: string, dom: Dom): string {
  const { root } = readSvg(svg, dom);
  const node = textNodes(root)[index];
  if (!node) throw new AssetError('This text is no longer in the layer.');
  // Spaces at the ends separate this run from its neighbours.
  node.nodeValue = node.nodeValue!.replace(/^(\s*)[\s\S]*?(\s*)$/u, (_whole, before: string, after: string) => `${before}${value.trim().slice(0, assetLimits.textCharacters)}${after}`);
  // Positions given letter by letter belong to the old wording.
  for (let element = node.parentNode as Element; ; element = element.parentNode as Element) {
    for (const name of ['x', 'y', 'dx', 'dy', 'rotate']) { const list = element.getAttribute(name)?.trim().split(/[\s,]+/u); if (list && list.length > 1) element.setAttribute(name, list[0]!); }
    element.removeAttribute('textLength');
    if (element.localName === 'text') break;
  }
  return dom.serializer.serializeToString(root);
}

export const isHex = (value: string) => /^#[\da-f]{6}$/iu.test(value);
export function recolour(svg: string, from: string, to: string, dom: Dom): string {
  if (!isHex(from) || !isHex(to)) throw new AssetError('Colours must be written as #rrggbb.');
  const { root } = readSvg(svg, dom);
  const black = from.toLowerCase() === '#000000' && usesDefaultBlack(root);
  for (const element of elementsIn(root)) {
    const style = readStyle(element); let changed = false;
    for (const name of colourProperties) {
      const paint = paintOf(style.get(name) ?? element.getAttribute(name) ?? '');
      if (paint?.hex !== from.toLowerCase()) continue;
      style.set(name, paint.alpha ? `rgba(${[1, 3, 5].map((at) => Number.parseInt(to.slice(at, at + 2), 16)).join(', ')}, ${paint.alpha})` : to.toLowerCase()); changed = true;
    }
    if (changed) writeStyle(element, style);
  }
  if (black) writeStyle(root, new Map([...readStyle(root), ['fill', to.toLowerCase()]]));
  return dom.serializer.serializeToString(root);
}
