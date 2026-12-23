import { useEffect, useId, useImperativeHandle, useMemo, useRef, type ReactNode, type Ref } from 'react';
import { prepareSvg } from '../widgets/svgDocument';

export type Box = { x: number; y: number; width: number; height: number };
export type StageHandle = {
  boxOf: (elementId: string) => Box | null;
  /** Points along a line or shape, in drawing units. Null when the part has no outline. */
  pathOf: (elementId: string) => Array<{ x: number; y: number }> | null;
};

/** Shows a cleaned SVG with selectable parts, and draws `children` over it in the drawing's own coordinates. */
export default function SvgStage({ svg, label, selected, onSelect, onPoint, children, ref }: {
  svg: string; label: string; selected?: string; onSelect?: (elementId: string) => void;
  /** Position of a click in drawing units. */
  onPoint?: (point: { x: number; y: number }) => void;
  children?: ReactNode; ref?: Ref<StageHandle>;
}) {
  const prefix = `stage${useId().replace(/[^\w]/gu, '')}-`;
  const host = useRef<HTMLDivElement>(null);
  const prepared = useMemo(() => {
    try {
      const { root, elements } = prepareSvg(svg, new DOMParser(), prefix);
      const size = (name: string) => Number.parseFloat(root.getAttribute(name) ?? '') || 0;
      const viewBox = root.getAttribute('viewBox')?.trim().split(/[\s,]+/u).map(Number) ?? [0, 0, size('width') || 300, size('height') || 150];
      root.setAttribute('viewBox', viewBox.join(' ')); root.removeAttribute('width'); root.removeAttribute('height'); root.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      return { root, elements, viewBox, error: '' };
    } catch (cause) { return { root: null, elements: new Map<string, Element>(), viewBox: [0, 0, 300, 150], error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [svg, prefix]);

  useEffect(() => { host.current?.replaceChildren(...(prepared.root ? [document.importNode(prepared.root, true)] : [])); }, [prepared]);
  const find = (elementId: string) => host.current?.querySelector<SVGGraphicsElement>(`#${CSS.escape(prefix + elementId)}`) ?? null;
  const toDrawing = (part: SVGGraphicsElement) => { const own = part.getScreenCTM(); return own ? host.current?.querySelector('svg')?.getScreenCTM()?.inverse().multiply(own) ?? null : null; };
  useImperativeHandle(ref, () => ({ pathOf: (elementId) => {
    const part = find(elementId); const matrix = part && toDrawing(part);
    if (!(part instanceof SVGGeometryElement) || !matrix) return null;
    const total = part.getTotalLength(); const steps = Math.min(4000, Math.max(1, Math.ceil(total)));
    return Array.from({ length: steps + 1 }, (_, index) => { const { x, y } = part.getPointAtLength(total * index / steps).matrixTransform(matrix); return { x, y }; });
  }, boxOf: (elementId) => {
    const part = find(elementId); const matrix = part && toDrawing(part);
    if (!part || !matrix) return null;
    const box = part.getBBox();
    const corners = [[box.x, box.y], [box.x + box.width, box.y], [box.x, box.y + box.height], [box.x + box.width, box.y + box.height]].map(([x, y]) => new DOMPoint(x, y).matrixTransform(matrix));
    const xs = corners.map((point) => point.x); const ys = corners.map((point) => point.y);
    return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  } }));
  useEffect(() => {
    const part = selected ? find(selected) : null;
    part?.style.setProperty('outline', '2px solid #1f6f66');
    return () => { part?.style.removeProperty('outline'); };
  }, [selected, prepared]);

  if (prepared.error) return <p className="wst-error" role="alert">{prepared.error}</p>;
  return <div className="run-stage" role="group" aria-label={label} style={{ aspectRatio: `${prepared.viewBox[2]} / ${prepared.viewBox[3]}` }} onClick={(event) => {
    if (onPoint) {
      const matrix = host.current?.querySelector('svg')?.getScreenCTM()?.inverse();
      if (matrix) { const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix); onPoint({ x: point.x, y: point.y }); }
    }
    for (let part = event.target as Element | null; onSelect && part && host.current?.contains(part); part = part.parentElement) if (part.id.startsWith(prefix) && prepared.elements.has(part.id.slice(prefix.length))) { onSelect(part.id.slice(prefix.length)); return; }
  }}>
    <div ref={host} />
    <svg className="run-overlay" viewBox={prepared.viewBox.join(' ')} preserveAspectRatio="xMidYMid meet" aria-hidden="true">{children}</svg>
  </div>;
}
