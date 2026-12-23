import { isEmbeddedRaster, WidgetSceneError, widgetLimits } from './scene';

const svgNamespace = 'http://www.w3.org/2000/svg';
const allowedElements = new Set(('svg g defs symbol use title desc path rect circle ellipse line polyline polygon text tspan textPath image linearGradient radialGradient stop '
  + 'clipPath mask pattern marker filter style feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight '
  + 'feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence').split(' '));
/** Elements a person can usefully bind; they get an id when the source has none. */
const bindable = new Set(['g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'image', 'use']);

export type PreparedSvg = { root: Element; elements: Map<string, Element>; removed: string[] };
type Parser = Pick<DOMParser, 'parseFromString'>;

/** CSS lets any letter of `url` be written as an escape, and image-set() loads without the word at all. */
const externalUrl = (value: string) => {
  const css = value.replace(/\\([\da-f]{1,6})\s?/giu, (_match, code: string) => String.fromCodePoint(Math.min(Number.parseInt(code, 16), 0x10ffff))).replace(/\\(.)/gu, '$1');
  return /(image-set|(^|[^\w-])src)\(/iu.test(css) || [...css.matchAll(/url\(\s*(['"]?)(.*?)\1\s*(\)|$)/gisu)].some((match) => !match[2]!.trim().startsWith('#'));
};

/** Direct element children first, so callers can remove while walking. */
function* walk(element: Element): Generator<Element> {
  yield element;
  for (let child = element.firstChild; child;) {
    const next = child.nextSibling;
    if (child.nodeType === 1) yield* walk(child as Element);
    child = next;
  }
}

/**
 * Parses an SVG into the parts a widget may show. Scripts, event handlers, animation, embedded HTML and anything
 * that would load from the network are dropped and listed. With a prefix every id is made unique to one instance.
 */
export function prepareSvg(source: string, parser: Parser, prefix = '', maxCharacters: number = widgetLimits.svgCharacters): PreparedSvg {
  if (source.length > maxCharacters) throw new WidgetSceneError('The SVG is too large.');
  if (/<!(DOCTYPE|ENTITY)/iu.test(source)) source = source.replace(/<!DOCTYPE[^[>]*(\[[\s\S]*?\])?\s*>/iu, '');
  let root: Element | null;
  try { root = parser.parseFromString(source, 'image/svg+xml').documentElement; } catch { root = null; }
  if (!root || root.localName !== 'svg' || root.namespaceURI !== svgNamespace || root.getElementsByTagName('parsererror').length) throw new WidgetSceneError('The file is not a valid SVG.');

  const removed = new Set<string>();
  const kept: Element[] = [];
  const discarded = new Set<Node>();
  for (const element of walk(root)) {
    if (element.parentNode && discarded.has(element.parentNode)) { discarded.add(element); continue; }
    const css = element.localName === 'style' ? element.textContent ?? '' : '';
    if (element.namespaceURI !== svgNamespace || !allowedElements.has(element.localName) || /@import/iu.test(css) || externalUrl(css)) {
      removed.add(`<${element.localName}>`); discarded.add(element); element.parentNode?.removeChild(element); continue;
    }
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.localName ?? attribute.name; const value = attribute.value;
      const unsafeLink = name === 'href' && !value.trim().startsWith('#') && !(element.localName === 'image' && isEmbeddedRaster(value));
      if (/^on/iu.test(name) || name === 'base' || unsafeLink || externalUrl(value)) { removed.add(`${element.localName}[${name}]`); element.removeAttributeNode(attribute); }
    }
    kept.push(element);
    if (kept.length > widgetLimits.elements) throw new WidgetSceneError(`The SVG has more than ${widgetLimits.elements.toLocaleString('en-US')} elements.`);
  }

  const elements = new Map<string, Element>();
  const seen = new Set(kept.map((element) => element.getAttribute('id')).filter(Boolean));
  let next = 1;
  for (const element of kept) {
    let id = element.getAttribute('id');
    if (!id && element !== root && bindable.has(element.localName)) {
      while (seen.has(`part-${next}`)) next += 1;
      id = `part-${next}`; seen.add(id); element.setAttribute('id', id);
    }
    if (id && !elements.has(id)) elements.set(id, element);
  }
  if (prefix) for (const element of kept) rename(element, elements, prefix);
  return { root, elements, removed: [...removed].sort() };
}

function rename(element: Element, ids: ReadonlyMap<string, Element>, prefix: string) {
  const urls = (value: string) => value.replace(/url\(\s*(['"]?)#(.*?)\1\s*\)/giu, (match, _quote, id: string) => ids.has(id) ? `url(#${prefix}${id})` : match);
  for (const attribute of Array.from(element.attributes)) {
    const name = attribute.localName ?? attribute.name;
    if (name === 'id') { attribute.value = `${prefix}${attribute.value}`; continue; }
    if (name === 'href' && attribute.value.trim().startsWith('#')) { const id = attribute.value.trim().slice(1); if (ids.has(id)) attribute.value = `#${prefix}${id}`; continue; }
    if (name === 'aria-labelledby' || name === 'aria-describedby') { attribute.value = attribute.value.split(/\s+/u).map((id) => ids.has(id) ? `${prefix}${id}` : id).join(' '); continue; }
    if (attribute.value.includes('url(')) attribute.value = urls(attribute.value);
  }
  if (element.localName === 'style') element.textContent = urls(element.textContent ?? '').replace(/#([\w-]+)(?=[^{}]*\{)/gu, (match, id: string) => ids.has(id) ? `#${prefix}${id}` : match);
}
