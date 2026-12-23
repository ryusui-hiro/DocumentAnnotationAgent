import { useEffect, useRef, useState } from 'react';
import { Maximize2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { inlineStyles } from './liveStyles';
import { browserDom, describeAsset, drawn, extractAsset, paintedElements, readSvg, svgBox, type AssetContent, type Box } from './svgAsset';

export type Picked = { svg: string; name: string; box: Box; page: Box };
type Props = { svg: string; onReady: (removed: string[], content: AssetContent) => void; onPick: (picked: Picked | null) => void; onError: (cause: unknown) => void };
type Selection = { ids: string[]; box: Box; element?: Element; clip?: boolean };
/** Bookkeeping that never shows, so losing it is not worth a notice. */
const silent = new Set(['<metadata>', '<namedview>']);

/** Fits a drawing to its column with a rule beside it, so the drawing itself is not touched. */
export function fitDrawing(shadow: ShadowRoot, root: Element) {
  const rule = document.createElement('style'); rule.textContent = ':host > svg { display: block; width: 100%; height: auto; }';
  shadow.replaceChildren(rule, root);
}

/** Shows one page of an opened file. A click takes the group under the pointer, a drag takes a rectangle. */
export default function SourceView({ svg, onReady, onPick, onError }: Props) {
  const { tr } = useI18n();
  const host = useRef<HTMLDivElement>(null); const root = useRef<Element | null>(null);
  const [box, setBox] = useState<Box | null>(null); const [selection, setSelection] = useState<Selection | null>(null);
  const [drag, setDrag] = useState<{ from: { x: number; y: number }; box: Box } | null>(null);

  useEffect(() => {
    const shadow = host.current!.shadowRoot ?? host.current!.attachShadow({ mode: 'open' });
    setSelection(null); onPick(null);
    try {
      const prepared = readSvg(svg, browserDom()); const page = document.importNode(prepared.root, true); const whole = svgBox(page);
      page.setAttribute('viewBox', `${whole.x} ${whole.y} ${whole.width} ${whole.height}`);
      for (const name of ['width', 'height']) page.removeAttribute(name);
      fitDrawing(shadow, page);
      const issues = inlineStyles(page);
      root.current = page; setBox(whole); onReady([...prepared.removed.filter((item) => !silent.has(item)), ...issues], describeAsset(svg, browserDom()));
    } catch (cause) { shadow.replaceChildren(); root.current = null; setBox(null); onError(cause); }
    // The callbacks only set state; the page is rebuilt when its drawing changes.
  }, [svg]);

  const boxOf = (element: Element): Box => {
    const page = root.current!.getBoundingClientRect(); const rect = element.getBoundingClientRect(); const scale = box!.width / page.width;
    return { x: box!.x + (rect.x - page.x) * scale, y: box!.y + (rect.y - page.y) * scale, width: Math.max(rect.width * scale, 0.5), height: Math.max(rect.height * scale, 0.5) };
  };
  const select = (next: Selection | null) => {
    setSelection(next);
    if (!next || !root.current) { onPick(null); return; }
    try {
      const name = next.element?.getAttribute('aria-label') ?? next.element?.textContent?.trim().replace(/\s+/gu, ' ').slice(0, 40);
      const kind = !next.element ? tr({ ja: '範囲', en: 'Area', 'zh-CN': '区域' }) : next.element === root.current ? tr({ ja: 'ページ全体', en: 'Whole page', 'zh-CN': '整页' }) : next.element.localName === 'g' ? tr({ ja: 'グループ', en: 'Group', 'zh-CN': '分组' }) : next.element.localName === 'image' ? tr({ ja: '画像', en: 'Image', 'zh-CN': '图像' }) : tr({ ja: '図形', en: 'Shape', 'zh-CN': '图形' });
      const id = next.element?.id.replace(/^(part|picked)-\w+$/u, '');
      onPick({ svg: extractAsset(root.current, next.ids, next.box, browserDom(), next.clip), name: (next.element !== root.current && (next.element?.localName === 'g' ? id || name : name || id)) || kind, box: next.box, page: box! });
    } catch (cause) { onError(cause); }
  };
  const take = (element: Element) => {
    if (!element.id) element.id = `picked-${crypto.randomUUID().slice(0, 8)}`;
    select({ ids: [element.id], box: element === root.current ? box! : boxOf(element), element });
  };
  const parentGroup = (element: Element) => { let node = element.parentElement; while (node && node !== root.current && node.localName !== 'g') node = node.parentElement; return node ?? root.current!; };
  const point = (event: React.PointerEvent) => { const rect = root.current!.getBoundingClientRect(); const scale = box!.width / rect.width; return { x: box!.x + (event.clientX - rect.x) * scale, y: box!.y + (event.clientY - rect.y) * scale }; };
  const painted = () => [...drawn(root.current!)].filter((element) => paintedElements.has(element.localName));

  const release = (event: React.PointerEvent) => {
    const moved = drag?.box; setDrag(null);
    if (!drag || !moved || !box) return;
    if (moved.width > box.width * 0.01 && moved.height > box.height * 0.01) {
      const inside = painted().filter((element) => { const part = boxOf(element); return part.x < moved.x + moved.width && part.x + part.width > moved.x && part.y < moved.y + moved.height && part.y + part.height > moved.y; });
      inside.forEach((element) => { element.id ||= `picked-${crypto.randomUUID().slice(0, 8)}`; });
      select(inside.length ? { ids: inside.map((element) => element.id), box: moved, clip: true } : null);
      return;
    }
    const hit = host.current!.shadowRoot!.elementFromPoint(event.clientX, event.clientY); let part = hit?.closest('text') ?? hit ?? null;
    if (!part || part === root.current) { select(null); return; }
    const group = parentGroup(part); const area = boxOf(group);
    // A group that spans the page is only a wrapper; the part itself is what was meant.
    if (group !== root.current && area.width * area.height < box.width * box.height * 0.6) part = group;
    take(part);
  };
  const keys = (event: React.KeyboardEvent) => {
    if (!root.current || !['ArrowRight', 'ArrowLeft', 'ArrowUp', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Escape') { select(null); return; }
    if (event.key === 'ArrowUp') { if (selection?.element) take(parentGroup(selection.element)); return; }
    const parts = painted(); const at = parts.findIndex((element) => element === selection?.element);
    const next = parts[(at + (event.key === 'ArrowRight' ? 1 : -1) + parts.length) % parts.length]; if (next) take(next);
  };
  const frame = drag?.box.width ? drag.box : selection?.box;

  return <>
    <div className="ast-stage" tabIndex={0} role="group" aria-label={tr({ ja: '元の図', en: 'Source drawing', 'zh-CN': '原图' })} onKeyDown={keys}
      onPointerDown={(event) => { if (event.button || !box || !root.current) return; event.currentTarget.setPointerCapture(event.pointerId); setDrag({ from: point(event), box: { ...point(event), width: 0, height: 0 } }); }}
      onPointerMove={(event) => { if (!drag) return; const to = point(event); setDrag({ ...drag, box: { x: Math.min(drag.from.x, to.x), y: Math.min(drag.from.y, to.y), width: Math.abs(to.x - drag.from.x), height: Math.abs(to.y - drag.from.y) } }); }}
      onPointerUp={release} onPointerCancel={() => setDrag(null)}>
      <div ref={host} className="ast-drawing" data-testid="asset-source" />
      {frame && box && <span className="ast-frame" style={{ left: `${(frame.x - box.x) / box.width * 100}%`, top: `${(frame.y - box.y) / box.height * 100}%`, width: `${frame.width / box.width * 100}%`, height: `${frame.height / box.height * 100}%` }} />}
    </div>
    <div className="ast-tools">
      <button disabled={!selection?.element || selection.element === root.current} onClick={() => selection?.element && take(parentGroup(selection.element))}><Maximize2 size={14} />{tr({ ja: 'ひとつ外側の範囲', en: 'Enclosing group', 'zh-CN': '外层分组' })}</button>
      <button disabled={!box} onClick={() => root.current && take(root.current)}>{tr({ ja: 'ページ全体', en: 'Whole page', 'zh-CN': '整页' })}</button>
    </div>
  </>;
}
