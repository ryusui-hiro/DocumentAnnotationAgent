import type { AssetSource } from './project';
import { AssetError, readSvg, type Dom } from './svgAsset';

/** Something the drawing used that is not in the package. A dashed box stands in for images and embedded HTML. */
export type MissingAsset = { kind: 'image' | 'font' | 'reference' | 'html' | 'style'; name: string; reason: 'blocked' | 'too-large' | 'unsupported' | 'not-copied' | 'not-found' };
/** One SVG as it looked on a page at one moment. It does not follow later changes to the page. */
export interface SvgPackage {
  kind: 'astra-svg-package'; version: 1; name: string; svg: string;
  source: { url: string; capturedAt: string; width: number; height: number; viewBox: string | null; units: [string, string] };
  /** Whether every part of the original SVG came along as SVG. */
  structure: 'complete' | 'partial';
  missing: MissingAsset[]; removed: string[];
}
export const packageLimits = { svgCharacters: 20_000_000, elements: 20_000, images: 50, imageBytes: 5_000_000, totalImageBytes: 12_000_000, list: 200 } as const;
export const receiverMessage = 'astra-asset-receiver';
export const receivedMessage = 'astra-asset-received';

const invalid = (): never => { throw new AssetError('This is not a valid SVG package.'); };
const kinds: Array<MissingAsset['kind']> = ['image', 'font', 'reference', 'html', 'style'];
const reasons: Array<MissingAsset['reason']> = ['blocked', 'too-large', 'unsupported', 'not-copied', 'not-found'];

/** Checks shape and size first, then cleans the drawing again: the sender is never trusted to have done it. */
export function parsePackage(input: unknown, dom: Dom): SvgPackage {
  const value = input as SvgPackage; const text = (item: unknown, limit: number) => typeof item === 'string' && item.length <= limit ? item : invalid();
  if (!value || typeof value !== 'object' || value.kind !== 'astra-svg-package') return invalid();
  if (value.version !== 1) throw new AssetError(`Package version ${String(value.version)} is not supported.`);
  if (typeof value.svg === 'string' && value.svg.length > packageLimits.svgCharacters) throw new AssetError('The SVG is too large.');
  const { source } = value; if (!source || typeof source !== 'object' || !Array.isArray(source.units) || source.units.length !== 2) return invalid();
  if (!['complete', 'partial'].includes(value.structure)) return invalid();
  const size = (item: unknown) => typeof item === 'number' && item > 0 && item <= 100_000 ? item : invalid();
  const list = <T,>(items: unknown, read: (item: T) => T) => Array.isArray(items) && items.length <= packageLimits.list ? (items as T[]).map(read) : invalid();
  const url = text(source.url, 4000); if (!/^(https?|file):\/\//u.test(url) || Number.isNaN(Date.parse(text(source.capturedAt, 40)))) return invalid();
  const { root, removed } = readSvg(text(value.svg, packageLimits.svgCharacters), dom);
  return {
    kind: 'astra-svg-package', version: 1, name: text(value.name, 200), svg: dom.serializer.serializeToString(root),
    source: { url, capturedAt: source.capturedAt, width: size(source.width), height: size(source.height), viewBox: source.viewBox === null ? null : text(source.viewBox, 200), units: [text(source.units[0], 40), text(source.units[1], 40)] },
    structure: value.structure,
    missing: list<MissingAsset>(value.missing, (item) => item && kinds.includes(item.kind) && reasons.includes(item.reason) ? { kind: item.kind, name: text(item.name, 500), reason: item.reason } : invalid()),
    removed: [...new Set([...list<string>(value.removed, (item) => text(item, 200)), ...removed])].slice(0, packageLimits.list),
  };
}

export const packageSource = (value: SvgPackage): Pick<AssetSource, 'url' | 'capturedAt' | 'missing'> => ({ url: value.source.url, capturedAt: value.source.capturedAt, missing: [...value.missing.map((item) => `${item.kind}: ${item.name}`.slice(0, 500)), ...value.removed].slice(0, packageLimits.list) });

/** Only the window that opened the studio, and only when it is a browser extension, may hand over a drawing. */
export const isTrustedSender = (event: Pick<MessageEvent, 'origin' | 'source'>, opener: unknown) => Boolean(opener) && event.source === opener && /^chrome-extension:\/\/[a-p]{32}$/u.test(event.origin);

/** The studio address a person typed. Plain HTTP is accepted on this computer only. */
export function studioAddress(input: string): URL | null {
  let url: URL; try { url = new URL(input.trim()); } catch { return null; }
  if (url.username || url.password || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) return null;
  url.hash = ''; url.search = '?view=assets&receive=1';
  return url;
}
