/** Presentation properties a picture needs, with the value they have when nothing sets them. */
const inherited: Record<string, string> = {
  color: 'rgb(0, 0, 0)', fill: 'rgb(0, 0, 0)', 'fill-opacity': '1', 'fill-rule': 'nonzero', stroke: 'none', 'stroke-width': '1px', 'stroke-opacity': '1',
  'stroke-linecap': 'butt', 'stroke-linejoin': 'miter', 'stroke-miterlimit': '4', 'stroke-dasharray': 'none', 'stroke-dashoffset': '0px', 'clip-rule': 'nonzero',
  'marker-start': 'none', 'marker-mid': 'none', 'marker-end': 'none', 'paint-order': 'normal', visibility: 'visible',
  'font-family': '', 'font-size': '16px', 'font-style': 'normal', 'font-weight': '400', 'font-stretch': '100%', 'letter-spacing': 'normal', 'word-spacing': '0px',
  'text-anchor': 'start', 'writing-mode': 'horizontal-tb', direction: 'ltr', 'white-space': 'normal', 'color-interpolation-filters': 'linearrgb', 'image-rendering': 'auto', 'shape-rendering': 'auto',
};
const own: Record<string, string> = {
  opacity: '1', display: 'inline', 'clip-path': 'none', filter: 'none', 'mix-blend-mode': 'normal', isolation: 'auto', 'stop-color': 'rgb(0, 0, 0)', 'stop-opacity': '1',
  'flood-color': 'rgb(0, 0, 0)', 'flood-opacity': '1', 'lighting-color': 'rgb(255, 255, 255)', 'vector-effect': 'none', 'text-decoration-line': 'none', 'mask-type': 'luminance',
  'dominant-baseline': 'auto', 'alignment-baseline': 'auto', 'baseline-shift': '0px',
};
export const inheritedProperties = Object.keys(inherited);
const properties = [...inheritedProperties, ...Object.keys(own)];
const geometry: Record<string, string[]> = { rect: ['x', 'y', 'width', 'height', 'rx', 'ry'], circle: ['cx', 'cy', 'r'], ellipse: ['cx', 'cy', 'rx', 'ry'], image: ['x', 'y', 'width', 'height'], path: ['d'] };
const isElement = (node: Node): node is Element => node.nodeType === 1;

/** What an element hands down to its children, as an inline style. */
export const inheritedStyle = (element: Element) => { const style = getComputedStyle(element); return inheritedProperties.filter((name) => style.getPropertyValue(name) !== inherited[name]).map((name) => `${name}: ${style.getPropertyValue(name)}`).join('; '); };

type Declared = (element: Element, name: string) => string;
/** Values set by an attribute, inline style or readable rule. Only needed inside defs, where `use` decides what is inherited. */
function declarations(root: Element): Declared {
  const rules: Array<{ selector: string; style: CSSStyleDeclaration }> = [];
  const collect = (list: CSSRuleList) => {
    for (const rule of list) {
      if ('selectorText' in rule) rules.push({ selector: (rule as CSSStyleRule).selectorText, style: (rule as CSSStyleRule).style });
      else if ('cssRules' in rule && rules.length < 5000) collect((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of (root.getRootNode() as Document | ShadowRoot).styleSheets) { try { collect(sheet.cssRules); } catch { /* A cross-origin sheet stays unread; computed values still apply. */ } }
  const matched = new Map<Element, CSSStyleDeclaration[]>();
  return (element, name) => {
    const inline = (element as SVGElement).style?.getPropertyValue(name) || element.getAttribute(name);
    if (inline || !element.closest('defs, symbol')) return inline ?? '';
    if (!matched.has(element)) matched.set(element, rules.slice(0, 5000).filter((rule) => { try { return element.matches(rule.selector); } catch { return false; } }).map((rule) => rule.style));
    return matched.get(element)!.map((style) => style.getPropertyValue(name)).filter(Boolean).at(-1) ?? '';
  };
}

/** A CSS transform as a plain matrix around its own origin. Null when there is none or the attribute already says the same. */
function cssTransform(element: Element, style: CSSStyleDeclaration): string | null {
  const graphic = element as SVGGraphicsElement;
  if (!graphic.transform?.baseVal || !style.transform || style.transform === 'none') return null;
  const css = new DOMMatrix(style.transform);
  const attribute = graphic.transform.baseVal.numberOfItems ? DOMMatrix.fromMatrix([...graphic.transform.baseVal].reduce((matrix, item) => matrix.multiply(DOMMatrix.fromMatrix(item.matrix)), new DOMMatrix())) : new DOMMatrix();
  const [originX = 0, originY = 0] = style.transformOrigin.split(' ').map(Number.parseFloat);
  const box = /fill|content|border|stroke/u.test(style.getPropertyValue('transform-box')) ? graphic.getBBox() : { x: 0, y: 0 };
  const matrix = new DOMMatrix().translate(originX + box.x, originY + box.y).multiply(css).translate(-originX - box.x, -originY - box.y);
  const values = (['a', 'b', 'c', 'd', 'e', 'f'] as const).map((key) => [matrix[key], attribute[key]] as const);
  return values.every(([left, right]) => Math.abs(left - right) < 1e-4) ? null : `matrix(${values.map(([value]) => Number(value.toFixed(6))).join(' ')})`;
}

/**
 * Writes what the browser computed for `live` onto `target`, a copy with the same structure (or the same element),
 * so the picture no longer needs a style sheet. Returns the CSS it could not carry over. With `parent`, values that only
 * come from there are left to the new surroundings.
 */
export function inlineStyles(live: Element, target: Element = live, parent: CSSStyleDeclaration | null = null): string[] {
  const declared = declarations(live);
  const issues = new Set<string>();
  const page = live.ownerDocument.baseURI.split('#')[0]!;
  const local = (value: string) => value.replaceAll(`url("${page}#`, 'url("#');
  const writes: Array<() => void> = [];
  const visit = (source: Element, copy: Element, parent: CSSStyleDeclaration | null) => {
    if (source.localName === 'style' || source.localName === 'title' || source.localName === 'desc') return;
    const style = getComputedStyle(source);
    const lines: string[] = [];
    for (const name of properties) {
      const value = local(style.getPropertyValue(name));
      const raw = declared(source, name);
      const base = name in inherited && parent ? parent.getPropertyValue(name) : inherited[name] ?? own[name];
      if (!value || (value === base && !raw) || (name === 'display' && (!parent || value !== 'none'))) continue;
      lines.push(`${name}: ${/^currentcolor$/iu.test(raw) && value === style.color ? 'currentColor' : value}`);
    }
    const masked = local(style.getPropertyValue('mask-image') || style.getPropertyValue('mask'));
    const mask = /^url\("?#[^)]*\)/u.exec(masked)?.[0];
    if (mask) lines.push(`mask: ${mask}`); else if (masked && !masked.startsWith('none')) issues.add('mask-image');
    for (const name of ['translate', 'rotate', 'scale', 'offset-path']) if (!['', 'none'].includes(style.getPropertyValue(name))) issues.add(name);
    const transform = !parent ? null : cssTransform(source, style);
    const sizes = (geometry[source.localName] ?? []).flatMap((name) => {
      const value = name === 'd' ? /^path\("(.*)"\)$/u.exec(style.getPropertyValue('d'))?.[1] ?? '' : style.getPropertyValue(name).replace(/px$/u, '');
      const attribute = source.getAttribute(name);
      if (!value || value === 'auto' || value === 'none' || (name === 'd' && attribute) || (attribute === null ? value === '0' : Math.abs(Number(attribute) - Number(value)) < 0.01)) return [];
      return [[name, value] as const];
    });
    const children = [...source.childNodes].filter(isElement); const copies = [...copy.childNodes].filter(isElement);
    children.forEach((child, index) => { if (copies[index]) visit(child, copies[index], style); });
    writes.push(() => {
      for (const name of [...properties, 'class', ...(mask ? ['mask'] : [])]) copy.removeAttribute(name);
      if (lines.length) copy.setAttribute('style', lines.join('; ')); else copy.removeAttribute('style');
      if (transform) copy.setAttribute('transform', transform);
      for (const [name, value] of sizes) copy.setAttribute(name, value);
    });
  };
  visit(live, target, parent);
  for (const write of writes) write();
  for (const sheet of [...target.getElementsByTagName('style')]) sheet.remove();
  return [...issues].sort();
}
