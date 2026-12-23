import { tr } from '../i18n';
import type { PaperBlock } from '../paperOcrTypes';
import type { ProposalInput } from './proposals';
import { AssetError, assetLimits, childElements, drawn, elementsIn, isHex, paintedElements, readStyle, readSvg, writeStyle, type Box, type Dom } from './svgAsset';

/**
 * Changes a few chosen elements of an SVG and nothing else (Issue #40, M4). A change names its element, and the patch names the
 * version it was made for. The result is compared with the drawing it started from, so the check does not rely on the patch being honest.
 */
export type PatchOp = { id: string } & ({ op: 'fill' | 'stroke'; value: string } | { op: 'text'; value: string } | { op: 'move'; dx: number; dy: number } | { op: 'remove' });
export type SvgPatch = { expectedRevision: string; ops: PatchOp[] };
export type Refusal = { op: PatchOp; reason: 'outside_scope' | 'unknown_element' | 'invalid' };
export const patchLimits = { ops: 200, scope: 60 } as const;

export const staleEdit = () => new AssetError(tr({ ja: 'この変更案のあとに図が変わっています。', en: 'The drawing has changed since this edit was proposed.', 'zh-CN': '提出此更改后，图已发生变化。' }));
/** Names one exact version of a drawing. */
export const revisionOf = async (svg: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(svg)))].map((value) => value.toString(16).padStart(2, '0')).join('');

/** The chosen elements themselves: an id names its first element only, so a copy that borrows a chosen id is not chosen. */
const chosenIn = (root: Element, scope: ReadonlySet<string>) => { const seen = new Set<string>(); return new Set([...elementsIn(root)].filter((element) => { const id = element.getAttribute('id') ?? ''; if (element === root || !scope.has(id) || seen.has(id)) return false; seen.add(id); return true; })); };
const within = (element: Element | undefined, chosen: ReadonlySet<Element>) => { for (let node: Node | null = element ?? null; node?.nodeType === 1; node = node.parentNode) if (chosen.has(node as Element)) return true; return false; };
const paint = (element: Element, name: 'fill' | 'stroke') => readStyle(element).get(name) ?? element.getAttribute(name) ?? '';

function applyOp(target: Element, op: PatchOp): boolean {
  switch (op.op) {
    case 'fill': case 'stroke': {
      if (!isHex(op.value)) return false;
      const parts = [...drawn(target)].filter((element) => paintedElements.has(element.localName) && element.localName !== 'image');
      // A part that has no fill or outline on purpose keeps having none.
      const painted = parts.filter((element) => op.op === 'fill' ? !/^none$/iu.test(paint(element, 'fill')) : /^(?!none$)./iu.test(paint(element, 'stroke')));
      for (const element of painted) for (const part of element.localName === 'text' ? elementsIn(element) : [element]) if (part === element || paint(part, op.op)) writeStyle(part, new Map([...readStyle(part), [op.op, op.value.toLowerCase()]]));
      return painted.length > 0;
    }
    case 'text': {
      if (target.localName !== 'text' && target.localName !== 'tspan') return false;
      const value = op.value.trim().slice(0, assetLimits.textCharacters); if (!value) return false;
      const runs = childElements(target).filter((element) => element.localName === 'tspan'); const kept = runs[0] ?? target;
      for (const run of runs.slice(1)) target.removeChild(run);
      kept.textContent = value;
      // Places given letter by letter belong to the old wording, and so does a spoken copy of it.
      for (const element of new Set([target, kept])) { for (const name of ['x', 'y', 'dx', 'dy', 'rotate']) { const list = element.getAttribute(name)?.trim().split(/[\s,]+/u); if (list && list.length > 1) element.setAttribute(name, list[0]!); } element.removeAttribute('textLength'); if (element.hasAttribute('aria-label')) element.setAttribute('aria-label', value); }
      return true;
    }
    case 'move': {
      if (![op.dx, op.dy].every((value) => Number.isFinite(value) && Math.abs(value) < 1e5) || !op.dx && !op.dy || readStyle(target).has('transform')) return false;
      target.setAttribute('transform', `translate(${op.dx} ${op.dy}) ${target.getAttribute('transform') ?? ''}`.trim()); return true;
    }
    case 'remove': target.parentNode?.removeChild(target); return true;
  }
}

/** Applies what is allowed to a copy. A patch made for another version is refused whole; the source string is never changed. */
export function applyPatch(svg: string, revision: string, patch: SvgPatch, scope: ReadonlySet<string>, dom: Dom): { svg: string; applied: PatchOp[]; refused: Refusal[] } {
  if (patch.expectedRevision !== revision) throw staleEdit();
  if (patch.ops.length > patchLimits.ops) throw new AssetError(tr({ ja: '変更の数が多すぎます。', en: 'The edit has too many steps.', 'zh-CN': '更改数量过多。' }));
  const { root } = readSvg(svg, dom); const chosen = chosenIn(root, scope); const applied: PatchOp[] = []; const refused: Refusal[] = [];
  for (const op of patch.ops) {
    const target = [...elementsIn(root)].find((element) => element !== root && element.getAttribute('id') === op.id);
    const reason = !target ? 'unknown_element' : !within(target, chosen) ? 'outside_scope' : applyOp(target, op) ? null : 'invalid';
    if (reason) refused.push({ op, reason }); else applied.push(op);
  }
  return { svg: dom.serializer.serializeToString(root), applied, refused };
}

export type ElementChange = { id: string; name: string; kind: 'changed' | 'added' | 'removed'; details: Array<{ what: string; before: string; after: string }>; inside: boolean };
const direct = (element: Element) => { let text = ''; for (let node = element.firstChild; node; node = node.nextSibling) if (node.nodeType === 3) text += node.nodeValue ?? ''; return text.trim() ? text : ''; };
const facts = (element: Element, key: ReadonlyMap<Element, string>) => {
  const values = new Map<string, string>();
  for (const { name, value } of Array.from(element.attributes)) if (name !== 'style' && !name.startsWith('xmlns')) values.set(name, value);
  for (const [name, value] of readStyle(element)) values.set(name, value);
  const words = direct(element); if (words) values.set('text', words);
  // The order children are drawn in decides what covers what.
  const parent = element.parentNode as Element | null; if (parent?.nodeType === 1) values.set('parent', key.get(parent) ?? '');
  return values;
};
/** Elements are matched by id; the few without one, such as gradient stops, by their place under the nearest id. */
function keyed(root: Element) {
  const keys = new Map<Element, string>(); const elements = new Map<string, Element>();
  const visit = (element: Element, key: string) => { const free = elements.has(key) ? `${key}~` : key; keys.set(element, free); elements.set(free, element); const count = new Map<string, number>(); for (const child of childElements(element)) { const at = (count.get(child.localName) ?? 0) + 1; count.set(child.localName, at); visit(child, child.getAttribute('id') || `${free}/${child.localName}[${at}]`); } };
  visit(root, 'svg'); return { root, keys, elements };
}

/** Every element that differs between two drawings, and whether it lies inside the chosen parts. */
export function diffSvg(before: string, after: string, scope: ReadonlySet<string>, dom: Dom): ElementChange[] {
  const [old, next] = [before, after].map((svg) => keyed(readSvg(svg, dom).root)) as [ReturnType<typeof keyed>, ReturnType<typeof keyed>];
  const [chosenBefore, chosenAfter] = [chosenIn(old.root, scope), chosenIn(next.root, scope)];
  const changes: ElementChange[] = []; const name = (element: Element) => (element.getAttribute('aria-label') || element.textContent?.trim() || [element.localName, element.getAttribute('id')].filter(Boolean).join(' ')).replace(/\s+/gu, ' ').slice(0, 40);
  for (const id of new Set([...old.elements.keys(), ...next.elements.keys()])) {
    const from = old.elements.get(id); const to = next.elements.get(id); const inside = (!from || within(from, chosenBefore)) && (!to || within(to, chosenAfter));
    if (!from || !to) { changes.push({ id, name: name((from ?? to)!), kind: from ? 'removed' : 'added', details: [], inside }); continue; }
    const [a, b] = [facts(from, old.keys), facts(to, next.keys)];
    const details = [...new Set([...a.keys(), ...b.keys()])].filter((what) => a.get(what) !== b.get(what)).map((what) => ({ what, before: a.get(what) ?? '', after: b.get(what) ?? '' }));
    if (from.localName !== to.localName) details.push({ what: 'element', before: from.localName, after: to.localName });
    if (details.length) changes.push({ id, name: name(to), kind: 'changed', details, inside });
  }
  // Same parts in another order: report the parent, since no single element changed.
  for (const [id, element] of old.elements) {
    const other = next.elements.get(id); if (!other) continue; const [a, b] = [childElements(element).map((child) => old.keys.get(child)!), childElements(other).map((child) => next.keys.get(child)!)];
    const [left, right] = [a.filter((key) => b.includes(key)), b.filter((key) => a.includes(key))];
    if (left.join('\n') !== right.join('\n')) changes.push({ id, name: name(other), kind: 'changed', details: [{ what: 'order', before: left.join(', ').slice(0, 200), after: right.join(', ').slice(0, 200) }], inside: within(element, chosenBefore) && within(other, chosenAfter) });
  }
  return changes;
}

/** Pixels that differ outside the allowed boxes, as a share of the picture, with the box around them. `scale` turns drawing units into pixels. */
export function pixelsOutside(before: Uint8ClampedArray, after: Uint8ClampedArray, width: number, allowed: readonly Box[], origin: { x: number; y: number }, scale: number): { count: number; box: Box | null } {
  let count = 0; let left = Infinity; let top = Infinity; let right = -1; let bottom = -1; const slack = 2;
  const areas = allowed.map((box) => ({ left: (box.x - origin.x) * scale - slack, top: (box.y - origin.y) * scale - slack, right: (box.x - origin.x + box.width) * scale + slack, bottom: (box.y - origin.y + box.height) * scale + slack }));
  for (let at = 0; at < before.length; at += 4) {
    // Anti-aliasing can shift a shade; a real change is larger.
    if (Math.abs(before[at]! - after[at]!) + Math.abs(before[at + 1]! - after[at + 1]!) + Math.abs(before[at + 2]! - after[at + 2]!) + Math.abs(before[at + 3]! - after[at + 3]!) <= 24) continue;
    const x = at / 4 % width; const y = Math.floor(at / 4 / width);
    if (areas.some((area) => x >= area.left && x <= area.right && y >= area.top && y <= area.bottom)) continue;
    count += 1; left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
  }
  return { count, box: count ? { x: origin.x + left / scale, y: origin.y + top / scale, width: (right - left) / scale, height: (bottom - top) / scale } : null };
}

const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
export type LayoutProblem = { kind: 'off_page' | 'overlap'; id: string; other?: string };
/** Problems the edit introduced: a changed part that now leaves the page or covers something it did not cover before. Older ones are not repeated. */
export function newProblems(before: ReadonlyMap<string, Box>, after: ReadonlyMap<string, Box>, scoped: ReadonlySet<string>, page: Box): LayoutProblem[] {
  const problems: LayoutProblem[] = []; const area = (box: Box) => box.width * box.height; const outside = (box: Box) => area(box) - overlap(box, page);
  for (const id of scoped) {
    const now = after.get(id); const then = before.get(id); if (!now) continue;
    if (outside(now) > area(now) * 0.02 && (!then || outside(now) > outside(then) + area(now) * 0.02)) problems.push({ kind: 'off_page', id });
    for (const [other, box] of after) {
      if (scoped.has(other) || area(box) > area(page) * 0.5) continue;
      const smaller = Math.min(area(now), area(box)) || 1; const was = then && before.get(other) ? overlap(then, before.get(other)!) : 0;
      // A label already on its box may grow a little; a new collision covers a real part of one of the two.
      if (overlap(now, box) > smaller * 0.1 && overlap(now, box) > was + smaller * 0.1) problems.push({ kind: 'overlap', id, other });
    }
  }
  return problems;
}

const labels = { fill: 'Fill colour', stroke: 'Line colour', text: 'Text', move: 'Move', remove: 'Remove' } as const;
/** Only numbers, kinds and places are listed. Text in the drawing is untrusted, so a model sees it in the picture and never as an instruction. */
export function patchRequest(scope: ReadonlyArray<{ id: string; kind: string; box: Box }>, page: Box, instruction: string): Pick<ProposalInput, 'instruction' | 'labelRules'> {
  const rows = scope.slice(0, patchLimits.scope).map(({ kind, box }, index) => `E${index + 1} ${kind} ${[(box.x - page.x) / page.width, (box.y - page.y) / page.height, box.width / page.width, box.height / page.height].map((value) => value.toFixed(3)).join(',')}`);
  return {
    instruction: `The page is a drawing. Propose changes to the listed elements only, one block each; do not transcribe it. Elements (kind x,y,width,height):\n${rows.join('\n')}`.slice(0, 2950) + `\nGoal: ${instruction.trim().slice(0, 1000)}`,
    labelRules: [
      { name: labels.fill, description: 'New fill colour. note: "<element>: #rrggbb".' }, { name: labels.stroke, description: 'New line colour. note: "<element>: #rrggbb".' },
      { name: labels.text, description: 'New wording of a text element. note: "<element>: <new text>".' },
      { name: labels.move, description: 'Move an element. bbox: its new place, keeping its size. note: "<element>:".' }, { name: labels.remove, description: 'Remove an element. note: "<element>:".' },
    ],
  };
}

/** Reads a model's answer as a patch. Elements it was not given are kept as refusals to show, not dropped in silence. */
export function readPatch(blocks: readonly PaperBlock[], scope: ReadonlyArray<{ id: string; box: Box }>, page: Box, expectedRevision: string): { patch: SvgPatch; unusable: number } {
  const ops: PatchOp[] = []; let unusable = 0;
  for (const block of blocks) {
    const [, name = '', value = ''] = /^(\w+)\s*:?\s*([\s\S]*)$/u.exec((block.note ?? '').trim()) ?? []; const part = scope[Number(/^E(\d+)$/u.exec(name)?.[1]) - 1]; const id = part?.id ?? name;
    const kind = (Object.keys(labels) as Array<keyof typeof labels>).find((key) => labels[key] === block.label);
    if (!kind || !id) { unusable += 1; continue; }
    if (kind === 'move') { const box = part?.box ?? { x: 0, y: 0 }; ops.push({ id, op: 'move', dx: Math.round((page.x + block.bbox.x * page.width - box.x) * 100) / 100, dy: Math.round((page.y + block.bbox.y * page.height - box.y) * 100) / 100 }); }
    else if (kind === 'remove') ops.push({ id, op: 'remove' });
    else ops.push({ id, op: kind, value: value.trim() });
  }
  return { patch: { expectedRevision, ops }, unusable };
}
