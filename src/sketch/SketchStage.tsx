import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useI18n } from '../i18n';
import { roleNames } from './labels';
import { centreOf, toImage, toScreen, viewMatrix, type Matrix, type Observation, type Pair, type Primitive, type Rect, type Relation, type Role } from './sketch';
import { imageBlob } from './sketchFile';

export type StageTool = 'select' | 'box' | 'point' | 'arrow';
export type StageLayer = { key: string; primitives: Primitive[]; relations: Relation[]; look: 'plan' | 'other-image' | 'proposal'; /** When set, only these shapes are drawn. */ only?: ReadonlySet<string> };
export type StageAction =
  | { type: 'box'; xyxy: Rect } | { type: 'point'; xy: Pair } | { type: 'arrow'; from: string; to: string | Pair }
  | { type: 'change'; primitive: Primitive } | { type: 'remove'; id: string } | { type: 'pick'; at: Pair };
type Drag = { start: Pair; now: Pair } & ({ type: 'box' } | { type: 'move'; item: Primitive } | { type: 'corner'; item: Primitive; anchor: Pair } | { type: 'arrow'; from: string });

/** A URL for the picture, released when the picture changes or the stage goes away. */
function useImageUrl(image: Observation['image']) {
  const [held, setHeld] = useState<{ image: Observation['image']; url: string } | null>(null);
  useEffect(() => { if (!image) return undefined; const url = URL.createObjectURL(imageBlob(image)); setHeld({ image, url }); return () => URL.revokeObjectURL(url); }, [image]);
  return held && held.image === image ? held.url : null;
}
const round = (value: number) => Math.round(value * 10) / 10;
const rectOf = ([ax, ay]: Pair, [bx, by]: Pair): Rect => [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
const outline = (matrix: Matrix, [x0, y0, x1, y1]: Rect): Pair[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((point) => toScreen(matrix, point as Pair));

/** The image with the plan on it. Picture and shapes go through one matrix, and pointers come back through its inverse. */
export default function SketchStage({ observation, crop, view, layers, trails, tool, selected, readOnly, marks, onSelect, onAction, children }: {
  observation: Observation | null; crop: Rect | null; view: { zoom: number; mirror: boolean; turns: number };
  layers: StageLayer[]; trails: Array<{ key: string; points: Pair[]; current: boolean }>; tool: StageTool; selected: string; readOnly: boolean;
  /** Places already marked in the recording that can be picked with the select tool. */
  marks: Observation['regions']; onSelect: (id: string) => void; onAction: (action: StageAction) => void; children?: ReactNode;
}) {
  const { tr } = useI18n(); const clip = `skt${useId().replace(/[^\w]/gu, '')}`;
  const frame = useRef<HTMLDivElement>(null); const surface = useRef<SVGSVGElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 }); const [drag, setDrag] = useState<Drag | null>(null); const [arrowFrom, setArrowFrom] = useState('');
  const url = useImageUrl(observation?.image ?? null);
  useLayoutEffect(() => {
    const element = frame.current!; const measure = () => setBox({ width: element.offsetWidth, height: element.offsetHeight }); measure();
    const observer = new ResizeObserver(measure); observer.observe(element); return () => observer.disconnect();
  }, []);
  // Zoom keeps the middle of what is shown in the middle.
  const lastZoom = useRef(view.zoom);
  useLayoutEffect(() => { const element = frame.current!; const ratio = view.zoom / lastZoom.current; lastZoom.current = view.zoom; element.scrollLeft = (element.scrollLeft + element.clientWidth / 2) * ratio - element.clientWidth / 2; element.scrollTop = (element.scrollTop + element.clientHeight / 2) * ratio - element.clientHeight / 2; }, [view.zoom]);
  useEffect(() => { setDrag(null); setArrowFrom(''); }, [tool, observation, readOnly]);

  const width = Math.max(1, box.width * view.zoom); const height = Math.max(1, box.height * view.zoom);
  const size: Rect = [0, 0, observation?.width ?? 640, observation?.height ?? 480]; const area = crop ?? size;
  const matrix = viewMatrix(area, { width, height, mirror: view.mirror, turns: view.turns });
  const at = (event: { clientX: number; clientY: number }): Pair => {
    const bounds = surface.current!.getBoundingClientRect(); const [x, y] = toImage(matrix, [event.clientX - bounds.left, event.clientY - bounds.top]);
    return [round(Math.min(size[2], Math.max(0, x))), round(Math.min(size[3], Math.max(0, y)))];
  };
  const plan = layers.find((item) => item.look === 'plan'); const editable = !readOnly && Boolean(plan);
  const moved = (item: Primitive, by: Pair): Primitive => {
    if (item.kind === 'unknown') return item;
    const [x0, y0, x1, y1] = item.kind === 'box' ? item.xyxy : [...item.xy, ...item.xy];
    const dx = Math.min(size[2] - x1!, Math.max(-x0!, by[0])); const dy = Math.min(size[3] - y1!, Math.max(-y0!, by[1]));
    return item.kind === 'box' ? { ...item, xyxy: [round(x0! + dx), round(y0! + dy), round(x1! + dx), round(y1! + dy)] } : { ...item, xy: [round(x0! + dx), round(y0! + dy)] };
  };
  const dragged = (value: Drag): Primitive | null => value.type === 'move' ? moved(value.item, [value.now[0] - value.start[0], value.now[1] - value.start[1]]) : value.type === 'corner' ? { ...value.item, kind: 'box', xyxy: rectOf(value.anchor, value.now) } as Primitive : null;
  const far = (value: Drag) => { const a = toScreen(matrix, value.start); const b = toScreen(matrix, value.now); return Math.hypot(a[0] - b[0], a[1] - b[1]) > 4; };
  const under = (event: { clientX: number; clientY: number }) => document.elementsFromPoint(event.clientX, event.clientY).map((element) => element.closest('[data-shape]')).find((element) => element && surface.current?.contains(element))?.getAttribute('data-shape') ?? '';

  const down = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || !observation) return;
    const start = at(event); const id = under(event); const item = plan?.primitives.find((other) => other.id === id); const corner = (event.target as Element).getAttribute('data-corner');
    if (tool === 'select' || !editable) {
      if (!item) { onSelect(''); if (editable) onAction({ type: 'pick', at: start }); return; }
      onSelect(item.id); if (!editable) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      setDrag(corner && item.kind === 'box' ? { type: 'corner', item, start, now: start, anchor: [item.xyxy[corner === '1' || corner === '2' ? 0 : 2], item.xyxy[Number(corner) >= 2 ? 1 : 3]] } : { type: 'move', item, start, now: start });
    } else if (tool === 'point') onAction({ type: 'point', xy: start });
    else if (tool === 'box') { event.currentTarget.setPointerCapture(event.pointerId); setDrag({ type: 'box', start, now: start }); }
    else if (arrowFrom && id !== arrowFrom) { onAction({ type: 'arrow', from: arrowFrom, to: item ? item.id : start }); setArrowFrom(''); }
    else if (item) { event.currentTarget.setPointerCapture(event.pointerId); setArrowFrom(item.id); setDrag({ type: 'arrow', from: item.id, start, now: start }); }
  };
  const up = (event: PointerEvent<SVGSVGElement>) => {
    if (!drag) return;
    const value = { ...drag, now: at(event) }; setDrag(null);
    if (!far(value)) return;
    if (value.type === 'box') { const xyxy = rectOf(value.start, value.now); if (xyxy[2] - xyxy[0] >= 1 && xyxy[3] - xyxy[1] >= 1) onAction({ type: 'box', xyxy }); }
    else if (value.type === 'arrow') { const id = under(event); if (id !== value.from) onAction({ type: 'arrow', from: value.from, to: id || value.now }); setArrowFrom(''); }
    else { const primitive = dragged(value)!; if (primitive.kind !== 'box' || (primitive.xyxy[2] > primitive.xyxy[0] && primitive.xyxy[3] > primitive.xyxy[1])) onAction({ type: 'change', primitive }); }
  };
  const key = (event: KeyboardEvent<SVGSVGElement>) => {
    if (!editable || !plan) return;
    const item = plan.primitives.find((other) => other.id === ((event.target as Element).getAttribute('data-shape') ?? ''));
    const step = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, Pair>)[event.key];
    if (event.key === 'Escape') { setDrag(null); setArrowFrom(''); }
    else if (item && step) { event.preventDefault(); const origin = toImage(matrix, [0, 0]); const next = toImage(matrix, step); const by = event.shiftKey ? 10 : 1; onAction({ type: 'change', primitive: moved(item, [Math.sign(Math.round((next[0] - origin[0]) * 1e6)) * by, Math.sign(Math.round((next[1] - origin[1]) * 1e6)) * by]) }); }
    else if (item && (event.key === 'Delete' || event.key === 'Backspace')) { event.preventDefault(); onAction({ type: 'remove', id: item.id }); }
    else if (item && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); if (tool !== 'arrow') onSelect(item.id); else if (!arrowFrom) setArrowFrom(item.id); else if (arrowFrom !== item.id) { onAction({ type: 'arrow', from: arrowFrom, to: item.id }); setArrowFrom(''); } }
    else if (event.key === 'Enter' && event.target === surface.current) { const middle: Pair = [round((area[0] + area[2]) / 2), round((area[1] + area[3]) / 2)]; if (tool === 'point') onAction({ type: 'point', xy: middle }); else if (tool === 'box') onAction({ type: 'box', xyxy: [middle[0] - 40, middle[1] - 40, middle[0] + 40, middle[1] + 40] }); }
  };

  const name = (role: Role | undefined, id: string) => role ? tr(roleNames[role]) : id;
  const points = (list: Pair[]) => list.map((point) => point.join(',')).join(' ');
  const text = (value: string, x: number, y: number) => <text x={Math.min(width - 8 - value.length * 13, Math.max(4, x))} y={Math.max(15, y)}>{value}</text>;
  const draw = (layer: StageLayer) => {
    const primitives = layer.primitives.map((item) => drag && layer.look === 'plan' && (drag.type === 'move' || drag.type === 'corner') && drag.item.id === item.id ? dragged(drag)! : item);
    const centre = (id: string) => { const item = primitives.find((other) => other.id === id); const found = item && centreOf(item); return found ? toScreen(matrix, found) : null; };
    const active = layer.look === 'plan';
    return <g key={layer.key} className="skt-layer" data-look={layer.look}>
      {layer.relations.map((item) => { const a = centre(item.from); const b = centre(item.to); return a && b && <line key={item.id} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} markerEnd={`url(#${clip}-${layer.look})`} />; })}
      {primitives.map((item) => {
        if (item.kind === 'unknown' || (layer.only && !layer.only.has(item.id))) return null;
        const label = name(item.role, item.id); const common = active ? { 'data-shape': item.id, tabIndex: 0, role: 'button', 'aria-label': label, 'aria-pressed': item.id === selected } : {};
        const picked = active && (item.id === selected || item.id === arrowFrom);
        if (item.kind === 'point') { const [x, y] = toScreen(matrix, item.xy); return <g key={item.id} {...common} data-picked={picked || undefined}><circle className="skt-hit" cx={x} cy={y} r={16} /><circle cx={x} cy={y} r={6} /><circle className="skt-dot" cx={x} cy={y} r={2} />{text(label, x + 12, y + 5)}</g>; }
        const corners = outline(matrix, item.xyxy); const [left, top] = [Math.min(...corners.map(([x]) => x)), Math.min(...corners.map(([, y]) => y))];
        return <g key={item.id} {...common} data-picked={picked || undefined}><polygon points={points(corners)} />{text(label, left, top - 6)}{picked && editable && tool === 'select' && corners.map(([x, y], index) => <g key={index}><rect className="skt-corner" x={x - 5} y={y - 5} width={10} height={10} /><rect className="skt-hit" data-corner={index} x={x - 12} y={y - 12} width={24} height={24} /></g>)}</g>;
      })}
    </g>;
  };
  return <div className="skt-frame">
    <div className="skt-scroll" ref={frame}>
      <svg ref={surface} className="skt-surface" data-tool={editable ? tool : 'none'} data-testid="sketch-stage" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="group" tabIndex={0} aria-label={tr({ ja: '計画の画像', en: 'Plan image', 'zh-CN': '计划图像' })}
        onPointerDown={down} onPointerMove={(event) => { if (drag) setDrag({ ...drag, now: at(event) }); }} onPointerUp={up} onPointerCancel={() => setDrag(null)} onKeyDown={key}>
        <defs><clipPath id={clip}><rect x={area[0]} y={area[1]} width={area[2] - area[0]} height={area[3] - area[1]} /></clipPath>
          {(['plan', 'other-image', 'proposal'] as const).map((look) => <marker key={look} id={`${clip}-${look}`} className="skt-head" data-look={look} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L10 5L0 10z" /></marker>)}</defs>
        {url && <image href={url} width={size[2]} height={size[3]} transform={`matrix(${matrix.join(' ')})`} clipPath={`url(#${clip})`} />}
        {marks.map((item) => { const corners = outline(matrix, item.xyxy); return <g key={item.id} className="skt-mark"><polygon points={points(corners)} />{text(item.name, Math.min(...corners.map(([x]) => x)), Math.max(...corners.map(([, y]) => y)) + 16)}</g>; })}
        {trails.map((item) => <polyline key={item.key} className="skt-trail" data-current={item.current} points={points(item.points.map((point) => toScreen(matrix, point)))} />)}
        {layers.map(draw)}
        {drag?.type === 'box' && <polygon className="skt-draft" points={points(outline(matrix, rectOf(drag.start, drag.now)))} />}
        {drag?.type === 'arrow' && (() => { const a = toScreen(matrix, drag.start); const b = toScreen(matrix, drag.now); return <line className="skt-draft" x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />; })()}
      </svg>
    </div>
    {observation && !observation.image && <p className="skt-missing" role="status">{tr({ ja: '{id} の画像がありません', en: 'The image {id} is missing', 'zh-CN': '缺少图像 {id}' }, { id: observation.id })}</p>}
    {children}
  </div>;
}
