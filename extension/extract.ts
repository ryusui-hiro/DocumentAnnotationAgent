import { inheritedStyle, inlineStyles } from '../src/assets/liveStyles';
import { browserDom, childElements, drawn, elementsIn, readStyle, references, writeStyle } from '../src/assets/svgAsset';
import { packageLimits, parsePackage, type MissingAsset, type SvgPackage } from '../src/assets/svgPackage';

const svgNamespace = 'http://www.w3.org/2000/svg';
export class PickError extends Error { constructor(readonly reason: 'too-large' | 'not-shown') { super(reason); } }

type Budget = { images: number; bytes: number };
/** Reads an image the way the page itself may. A refused or oversized one is reported, never fetched another way. */
async function embed(address: string, budget: Budget): Promise<string | MissingAsset['reason']> {
  if (/^data:image\/(png|jpeg|webp|gif);base64,/iu.test(address)) return address;
  let url: URL; try { url = new URL(address, document.baseURI); } catch { return 'not-found'; }
  if (!['http:', 'https:', 'blob:'].includes(url.protocol)) return 'unsupported';
  if (budget.images >= packageLimits.images || budget.bytes >= packageLimits.totalImageBytes) return 'too-large';
  budget.images += 1;
  const abort = new AbortController(); const timer = setTimeout(() => abort.abort(), 10_000);
  try {
    const response = await fetch(url, { signal: abort.signal, cache: 'force-cache' });
    if (!response.ok || !response.body) return 'not-found';
    const type = response.headers.get('content-type')?.split(';')[0]!.trim() ?? '';
    if (!/^image\/(png|jpeg|webp|gif)$/u.test(type)) return 'unsupported';
    const limit = Math.min(packageLimits.imageBytes, packageLimits.totalImageBytes - budget.bytes); const chunks: Uint8Array<ArrayBuffer>[] = []; let size = 0;
    for (const reader = response.body.getReader(); ;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength; if (size > limit) { await reader.cancel(); return 'too-large'; }
      chunks.push(value);
    }
    budget.bytes += size;
    return await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(new Blob(chunks, { type })); });
  } catch { return 'blocked'; } finally { clearTimeout(timer); }
}

/** Keeps the place of something that could not be copied. */
function standIn(element: Element) {
  const box = document.createElementNS(svgNamespace, 'rect');
  for (const name of ['id', 'x', 'y', 'width', 'height', 'transform', 'clip-path', 'mask']) if (element.hasAttribute(name)) box.setAttribute(name, element.getAttribute(name)!);
  box.setAttribute('style', 'fill: none; stroke: #d9822b; stroke-width: 1px; stroke-dasharray: 4 3');
  element.replaceWith(box);
}

const shortUrl = (value: string) => value.startsWith('data:') ? value.slice(0, 30) : value.slice(0, 400);

/** Packs one SVG of the page: the drawing, the values its styles resolve to, and only what it refers to. */
export async function packSvg(live: SVGSVGElement): Promise<SvgPackage> {
  const count = live.getElementsByTagName('*').length;
  if (count > packageLimits.elements) throw new PickError('too-large');
  const rect = live.getBoundingClientRect(); const width = live.clientWidth || rect.width; const height = live.clientHeight || rect.height;
  if (!width || !height) throw new PickError('not-shown');
  const missing = new Map<string, MissingAsset>();
  const miss = (kind: MissingAsset['kind'], name: string, reason: MissingAsset['reason']) => { if (missing.size < packageLimits.list) missing.set(`${kind} ${name}`, { kind, name, reason }); };

  const root = live.cloneNode(true) as SVGSVGElement;
  for (const issue of inlineStyles(live, root)) miss('style', issue, 'unsupported');

  // Shared symbols, gradients and the like may live elsewhere on the page. Only the ones used are copied.
  const scope = live.getRootNode() as Document | ShadowRoot; const defs = document.createElementNS(svgNamespace, 'defs');
  const present = new Set<string>(); let copied = count;
  const queue = [...elementsIn(root)].flatMap(references);
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    if (present.has(id)) continue;
    present.add(id);
    const target = scope.getElementById(id);
    if (!target) { miss('reference', `#${id}`, 'not-found'); continue; }
    if (live.contains(target)) continue;
    copied += target.getElementsByTagName('*').length + 1;
    if (target.namespaceURI !== svgNamespace || target.contains(live) || copied > packageLimits.elements) { miss('reference', `#${id}`, target.contains(live) ? 'unsupported' : 'too-large'); continue; }
    // When ids repeat, the page uses the first one, so the copy inside the drawing must not win.
    for (const element of elementsIn(root)) if (element.id === id) element.removeAttribute('id');
    const part = target.cloneNode(true) as Element; const parent = target.parentElement;
    for (const issue of inlineStyles(target, part, parent && getComputedStyle(parent))) miss('style', issue, 'unsupported');
    const holder = document.createElementNS(svgNamespace, 'g'); if (parent) holder.setAttribute('style', inheritedStyle(parent));
    holder.append(part); defs.append(holder);
    for (const element of elementsIn(part)) { if (element.id && element !== part) present.add(element.id); queue.push(...references(element)); }
  }
  if (defs.firstChild) root.prepend(defs);

  const used = new Set([...elementsIn(root)].flatMap(references));
  for (const element of [...drawn(root)]) if (element !== root && readStyle(element).get('display') === 'none' && ![...elementsIn(element)].some((item) => used.has(item.id))) element.remove();
  for (const link of [...root.getElementsByTagName('a')]) { const group = document.createElementNS(svgNamespace, 'g'); for (const name of ['id', 'style', 'transform']) if (link.hasAttribute(name)) group.setAttribute(name, link.getAttribute(name)!); group.append(...link.childNodes); link.replaceWith(group); }
  for (const html of [...root.getElementsByTagName('foreignObject')]) { miss('html', html.textContent?.trim().replace(/\s+/gu, ' ').slice(0, 60) || 'foreignObject', 'unsupported'); standIn(html); }
  for (const element of elementsIn(root)) {
    if (element.localName !== 'image') for (const name of ['href', 'xlink:href']) { const value = element.getAttribute(name); if (value && !value.startsWith('#') && element.localName !== 'script') miss('reference', shortUrl(value), 'not-copied'); }
    const style = readStyle(element); let changed = false;
    for (const [name, value] of style) {
      const [paint, address] = /url\(\s*["']?([^#"')][^"')]*)["']?\s*\)/u.exec(value) ?? []; if (!paint || !address) continue;
      // The colour a drawing names after url() is what SVG shows when the reference fails.
      miss('reference', shortUrl(address), 'not-copied'); style.delete(name); changed = true; if (name === 'fill' || name === 'stroke') style.set(name, value.replace(paint, '').trim() || 'none');
    }
    if (changed) writeStyle(element, style);
  }
  // Notes and data a page keeps on its elements are not part of the picture.
  const comments = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT); const notes: Node[] = []; while (comments.nextNode()) notes.push(comments.currentNode);
  for (const note of notes) note.parentNode!.removeChild(note);
  for (const element of elementsIn(root)) for (const { name } of Array.from(element.attributes)) if (name.startsWith('data-')) element.removeAttribute(name);
  const budget: Budget = { images: 0, bytes: 0 };
  for (const image of [...root.getElementsByTagName('image')]) {
    const address = image.getAttribute('href') ?? image.getAttribute('xlink:href') ?? ''; const result = await embed(address, budget);
    image.removeAttribute('xlink:href');
    if (result.startsWith('data:')) image.setAttribute('href', result); else { miss('image', shortUrl(address), result as MissingAsset['reason']); standIn(image); }
  }
  // Fonts loaded by the page are named, not copied: the package cannot know whether they may be passed on.
  const families = new Set([...elementsIn(root)].flatMap((element) => (readStyle(element).get('font-family') ?? '').split(',').map((name) => name.trim().replace(/^["']|["']$/gu, ''))));
  if (root.getElementsByTagName('text').length) for (const font of document.fonts) { const family = font.family.replace(/^["']|["']$/gu, ''); if (families.has(family)) miss('font', family, 'not-copied'); }

  const viewBox = live.getAttribute('viewBox'); const units: [string, string] = [live.getAttribute('width') ?? '', live.getAttribute('height') ?? ''];
  if (!viewBox) root.setAttribute('viewBox', `0 0 ${width} ${height}`);
  for (const [name, value] of [['width', width], ['height', height]] as const) root.setAttribute(name, String(value));
  // Generic fonts such as sans-serif differ by language, which a drawing usually gets from its page.
  const language = live.closest('[lang]')?.getAttribute('lang'); if (language) root.setAttribute('lang', language.slice(0, 40));
  let picture: Element = root;
  if (viewBox && /none|slice/u.test(live.getAttribute('preserveAspectRatio') ?? '')) {
    picture = document.createElementNS(svgNamespace, 'svg'); picture.setAttribute('viewBox', `0 0 ${width} ${height}`); picture.append(root);
    for (const [name, value] of [['width', width], ['height', height]] as const) picture.setAttribute(name, String(value));
  }
  const page = new URL(document.location.href); page.hash = ''; page.search = ''; page.username = ''; page.password = '';
  const title = childElements(live).find((element) => element.localName === 'title')?.textContent?.trim();
  return parsePackage({
    kind: 'astra-svg-package', version: 1, name: (live.getAttribute('aria-label') || title || live.id || 'svg').slice(0, 200), svg: new XMLSerializer().serializeToString(picture),
    source: { url: page.href.slice(0, 4000), capturedAt: new Date().toISOString(), width, height, viewBox: viewBox?.slice(0, 200) ?? null, units: [units[0].slice(0, 40), units[1].slice(0, 40)] },
    structure: [...missing.values()].some((item) => item.kind !== 'font' && item.kind !== 'image') ? 'partial' : 'complete', missing: [...missing.values()], removed: [],
  } satisfies SvgPackage, browserDom());
}
