import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { moveBox, resizeBox, type ResizeHandle } from '../annotationEditing';
import { markText, type PageElements } from '../pageElements';
import { kindNames, needsReview, paperBlockColors, type PaperBlock } from '../paperOcrTypes';
import { linePoints, relationName } from '../relations';
import { canFinish, highlightBoxes, highlightShape, shapeBox, shapeKinds, simplifyPath, withBox, type AnnotationShape, type ShapeKind, type ShapePoint } from '../shapes';
import type { NormalizedTextBox } from '../types';
import './page-surface.css';

export type SurfaceTool = 'select' | 'rectangle' | 'note' | 'element' | 'relation' | ShapeKind;
const resizeHandles: ResizeHandle[] = ['nw', 'ne', 'sw', 'se'];
const minimumDraw = 0.008;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const finishText = { ja: '完了', en: 'Done', 'zh-CN': '完成' };
const shapeTool = (tool: SurfaceTool) => shapeKinds.find((kind) => kind === tool);
const editHint = { ja: 'ドラッグで移動、角でサイズ変更（Shift+矢印で微調整）', en: 'Drag to move, drag a corner to resize (Shift+arrows to nudge)', 'zh-CN': '拖动以移动，拖动角以调整大小（Shift+方向键微调）' };

type SurfaceProps = {
  image: string; alt: string; width: number; height: number;
  blocks: PaperBlock[]; showBoxes?: boolean; selectedId: string | null; hoveredId?: string | null;
  tool: SurfaceTool; editable: boolean; zoom: number; fit: 'width' | 'page'; language: 'ja' | 'en' | 'zh-CN';
  onSelect: (block: PaperBlock) => void;
  onHover?: (id: string | null) => void;
  onDrawStart?: () => void;
  onCreate: (bbox: NormalizedTextBox, shape?: AnnotationShape, text?: string) => void;
  /** The `relation` tool chose two annotations. */
  onRelate?: (from: string, to: string) => void;
  onMove: (id: string, bbox: NormalizedTextBox) => void;
  /** What the `element` tool can pick. */
  elements?: PageElements;
  onPick?: (element: PageElements[number]) => void;
  /** A place to point out without making an annotation, such as a search result. */
  spot?: NormalizedTextBox | null;
};

/**
 * Shows one page and its boxes, and turns pointer input into normalized page
 * coordinates. It holds only the gesture in progress; whoever renders it owns the
 * annotations. The app and the embedded editor both use this component.
 */
export default function PageSurface({ image, alt, width, height, blocks, showBoxes = true, selectedId, hoveredId = null, tool, editable, zoom, fit, language, onSelect, onHover, onDrawStart, onCreate, onRelate, onMove, elements = [], onPick, spot = null }: SurfaceProps) {
  const pageRef = useRef<HTMLDivElement>(null);
  const drawing = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const boxDrag = useRef<{ id: string; mode: 'move' | ResizeHandle; pointerId: number; x: number; y: number; bbox: NormalizedTextBox; moved: boolean } | null>(null);
  const [draft, setDraft] = useState<NormalizedTextBox | null>(null);
  const [boxEdit, setBoxEdit] = useState<{ id: string; bbox: NormalizedTextBox } | null>(null);
  const [points, setPoints] = useState<ShapePoint[]>([]); const [pointer, setPointer] = useState<ShapePoint | null>(null);
  const [trail, setTrail] = useState<ShapePoint[]>([]); const [relateFrom, setRelateFrom] = useState<string | null>(null);
  const kind = shapeTool(tool);
  const reset = () => { drawing.current = null; setDraft(null); setPoints([]); setPointer(null); setTrail([]); setRelateFrom(null); };
  useEffect(reset, [tool]);
  // Keep the selected box in view when it was chosen from the list, a search result or Next to review.
  useEffect(() => {
    if (!selectedId) return;
    const frame = requestAnimationFrame(() => pageRef.current?.querySelector(`[data-region-id="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }));
    return () => cancelAnimationFrame(frame);
  }, [selectedId]);

  useEffect(() => { if (spot) pageRef.current?.querySelector('.ocr-spot')?.scrollIntoView({ block: 'center', inline: 'nearest' }); }, [spot]);

  const pointOnPage = (event: PointerEvent<HTMLElement>) => {
    const rect = pageRef.current!.getBoundingClientRect();
    return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
  };
  const finishShape = (path: ShapePoint[]) => {
    setPoints([]); setPointer(null);
    if (kind && canFinish(kind, path)) onCreate(shapeBox(path), { kind, points: path });
  };
  /** Lines and areas are clicked point by point, so they also work by touch. */
  const addPoint = (point: ShapePoint) => {
    const rect = pageRef.current!.getBoundingClientRect(); const close = (other?: ShapePoint) => Boolean(other) && Math.hypot((other!.x - point.x) * rect.width, (other!.y - point.y) * rect.height) < 10;
    if (points.length > 1 && (close(points.at(-1)) || kind === 'polygon' && close(points[0]))) { if (canFinish(kind!, points)) finishShape(points); return; }
    if (!points.length) onDrawStart?.();
    setPoints([...points, point]);
  };
  useEffect(() => {
    if (!points.length) return;
    const keys = (event: KeyboardEvent) => { if (event.key !== 'Enter' && event.key !== 'Backspace') return; event.preventDefault(); event.stopPropagation(); if (event.key === 'Backspace') setPoints(points.slice(0, -1)); else if (canFinish(kind!, points)) finishShape(points); };
    window.addEventListener('keydown', keys, true); return () => window.removeEventListener('keydown', keys, true);
  });
  const beginDraw = (event: PointerEvent<HTMLDivElement>) => {
    if (!editable || tool === 'select' || tool === 'element' || tool === 'relation' || event.button !== 0) return;
    event.preventDefault();
    if (kind === 'point') { onCreate(shapeBox([pointOnPage(event)]), { kind, points: [pointOnPage(event)] }); return; }
    if (kind === 'polyline' || kind === 'polygon') { addPoint(pointOnPage(event)); return; }
    const point = pointOnPage(event); drawing.current = { ...point, pointerId: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId); setDraft({ ...point, width: 0, height: 0 }); if (kind === 'freehand') setTrail([point]); onDrawStart?.();
  };
  const drawBounds = (event: PointerEvent<HTMLDivElement>): NormalizedTextBox | null => {
    const start = drawing.current; if (!start || start.pointerId !== event.pointerId) return null;
    const point = pointOnPage(event);
    return { x: Math.min(start.x, point.x), y: Math.min(start.y, point.y), width: Math.abs(point.x - start.x), height: Math.abs(point.y - start.y) };
  };
  const finishDraw = (event: PointerEvent<HTMLDivElement>) => {
    const start = drawing.current; let bbox = drawBounds(event);
    if (!start || !bbox) return;
    drawing.current = null; setDraft(null); setPointer(null); setTrail([]);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (kind === 'freehand') { const path = simplifyPath([...trail, pointOnPage(event)]); const around = shapeBox(path); if (Math.max(around.width, around.height) > minimumDraw) onCreate(around, { kind, points: path }); return; }
    if (kind === 'highlight') {
      const marked = markText(bbox, elements); if (!marked && (bbox.width < minimumDraw || bbox.height < minimumDraw / 2)) return;
      const shape = highlightShape(marked?.boxes ?? [bbox]); onCreate(shapeBox(shape.points), shape, marked?.text); return;
    }
    if (kind === 'arrow') { const path = [{ x: start.x, y: start.y }, pointOnPage(event)]; if (bbox.width >= minimumDraw || bbox.height >= minimumDraw) onCreate(shapeBox(path), { kind, points: path }); return; }
    if (tool === 'note' && bbox.width < minimumDraw && bbox.height < minimumDraw) bbox = { x: Math.min(.76, start.x), y: Math.min(.88, start.y), width: .24, height: .12 };
    if (bbox.width < minimumDraw || bbox.height < minimumDraw) return;
    onCreate(bbox);
  };

  /** Selected boxes can be dragged to move them, or resized from a corner handle; the change is reported on release. */
  const beginBoxEdit = (event: PointerEvent<HTMLElement>, block: PaperBlock, mode: 'move' | ResizeHandle) => {
    if (!editable || block.link || tool !== 'select' || selectedId !== block.id || event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    boxDrag.current = { id: block.id, mode, pointerId: event.pointerId, x: event.clientX, y: event.clientY, bbox: block.bbox, moved: false };
  };
  const editedBox = (event: PointerEvent<HTMLElement>): NormalizedTextBox | null => {
    const drag = boxDrag.current; const rect = pageRef.current?.getBoundingClientRect();
    if (!drag || drag.pointerId !== event.pointerId || !rect?.width || !rect.height) return null;
    const dx = (event.clientX - drag.x) / rect.width; const dy = (event.clientY - drag.y) / rect.height;
    return drag.mode === 'move' ? moveBox(drag.bbox, dx, dy) : resizeBox(drag.bbox, drag.mode, dx, dy);
  };
  const moveBoxEdit = (event: PointerEvent<HTMLElement>) => {
    const drag = boxDrag.current; const bbox = editedBox(event);
    if (!drag || !bbox || (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3)) return;
    drag.moved = true; setBoxEdit({ id: drag.id, bbox });
  };
  const finishBoxEdit = (event: PointerEvent<HTMLElement>) => {
    const drag = boxDrag.current; if (!drag || drag.pointerId !== event.pointerId) return;
    const bbox = editedBox(event); boxDrag.current = null; setBoxEdit(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (drag.moved && bbox) onMove(drag.id, bbox);
  };
  const cancelBoxEdit = () => { boxDrag.current = null; setBoxEdit(null); };

  const drawnShape = (shape: AnnotationShape, key: string, className: string, color?: string) => {
    if (shape.kind === 'highlight') return <g key={key} className={`is-highlight ${className}`} style={color ? { '--block-color': color } as CSSProperties : undefined}>{highlightBoxes(shape.points).map((box, index) => <rect key={index} x={box.x * width} y={box.y * height} width={box.width * width} height={box.height * height} />)}</g>;
    const at = shape.points.map((point) => [point.x * width, point.y * height] as const); const path = at.map((point) => point.join(',')).join(' ');
    const [x, y] = at.at(-1)!; const [fromX, fromY] = at.at(-2) ?? [x, y]; const angle = Math.atan2(y - fromY, x - fromX); const unit = Math.max(width, height) / 100;
    const wing = (turn: number) => `${x - Math.cos(angle + turn) * unit * 1.8},${y - Math.sin(angle + turn) * unit * 1.8}`;
    return <g key={key} className={className} style={color ? { '--block-color': color } as CSSProperties : undefined}>
      {shape.kind === 'point' ? <circle cx={x} cy={y} r={unit * .7} /> : shape.kind === 'polygon' ? <polygon points={path} /> : <polyline points={path} />}
      {shape.kind === 'arrow' && <polyline points={`${wing(.45)} ${x},${y} ${wing(-.45)}`} />}
    </g>;
  };
  const boxOf = (id: string) => boxEdit?.id === id ? boxEdit.bbox : blocks.find((block) => block.id === id)?.bbox;
  /** The mark as it is right now: a relation follows its ends while one of them is dragged. */
  const markOf = (block: PaperBlock) => { const ends = block.link && [boxOf(block.link.from), boxOf(block.link.to)]; return ends?.[0] && ends[1] ? { kind: 'arrow' as const, points: linePoints(ends[0], ends[1]) } : (boxEdit?.id === block.id ? withBox(block, boxEdit.bbox) : block).shape; };
  const relating = relateFrom && pointer && boxOf(relateFrom);
  const pending = relating ? linePoints(relating, { ...pointer, width: 0, height: 0 }) : kind === 'freehand' ? trail : kind && kind !== 'point' && kind !== 'highlight' ? kind === 'arrow' ? drawing.current && pointer ? [drawing.current, pointer] : [] : [...points, ...(points.length && pointer ? [pointer] : [])] : [];

  return <div ref={pageRef} className={`ocr-page is-fit-${fit}${zoom >= 1.6 ? ' has-labels' : ''}${tool !== 'select' ? ' is-drawing' : ''}${tool === 'relation' ? ' is-relating' : ''}`} style={{ '--ratio': width / height, '--ocr-zoom': zoom } as CSSProperties} onPointerDown={beginDraw} onPointerMove={(event) => { if (points.length || relateFrom || kind === 'arrow' && drawing.current) setPointer(pointOnPage(event)); if (kind === 'freehand' && drawing.current) { const point = pointOnPage(event); setTrail((path) => [...path, point]); } const next = drawBounds(event); if (next) setDraft(next); }} onPointerUp={finishDraw} onPointerCancel={reset}>
    <img src={image} draggable={false} alt={alt} />
    {showBoxes && blocks.map((block, index) => {
      const editing = boxEdit?.id === block.id; const line = block.link && markOf(block)!.points; const bbox = line ? { x: (line[0]!.x + line[1]!.x) / 2, y: (line[0]!.y + line[1]!.y) / 2, width: 0, height: 0 } : editing ? boxEdit.bbox : block.bbox;
      const selected = block.id === selectedId; const canEdit = selected && tool === 'select' && editable && !block.link;
      const name = block.label || (block.link ? relationName : kindNames[block.type])[language];
      return <button key={block.id} data-region-id={block.id} type="button" className={`ocr-region${block.link ? ' is-link' : block.shape ? ' has-shape' : ''}${block.id === relateFrom ? ' is-hovered' : ''}${selected ? ' is-selected' : ''}${block.id === hoveredId ? ' is-hovered' : ''}${needsReview(block) ? ' is-uncertain' : ''}${canEdit ? ' is-editable' : ''}${editing ? ' is-editing' : ''}`}
        aria-label={`${name} ${index + 1}`} aria-pressed={selected} title={canEdit ? editHint[language] : undefined}
        style={{ left: `${bbox.x * 100}%`, top: `${bbox.y * 100}%`, width: `${bbox.width * 100}%`, height: `${bbox.height * 100}%`, '--block-color': paperBlockColors[block.type] } as CSSProperties}
        onClick={() => { if (tool !== 'relation') onSelect(block); else if (!relateFrom) setRelateFrom(block.id); else { if (relateFrom !== block.id) onRelate?.(relateFrom, block.id); setRelateFrom(null); } }} onMouseEnter={() => onHover?.(block.id)} onMouseLeave={() => onHover?.(null)}
        onPointerDown={(event) => beginBoxEdit(event, block, 'move')} onPointerMove={moveBoxEdit} onPointerUp={finishBoxEdit} onPointerCancel={cancelBoxEdit}>
        <span><b>{index + 1}</b><em>{name}</em></span>
        {canEdit && resizeHandles.map((handle) => <i key={handle} className={`ocr-handle is-${handle}`} aria-hidden="true" onPointerDown={(event) => beginBoxEdit(event, block, handle)} />)}
      </button>;
    })}
    {(pending.length > 0 || showBoxes && blocks.some((block) => block.shape)) && <svg className="ocr-shapes" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      {showBoxes && blocks.map((block) => { const mark = markOf(block); return mark && drawnShape(mark, block.id, `${block.id === selectedId || block.id === hoveredId ? 'is-selected' : ''}${needsReview(block) ? ' is-uncertain' : ''}${block.link ? ' is-relation' : ''}`, paperBlockColors[block.type]); })}
      {pending.length > 0 && drawnShape({ kind: relating ? 'arrow' : pending.length < 3 && kind === 'polygon' ? 'polyline' : kind!, points: pending }, 'draft', 'is-draft')}
    </svg>}
    {kind && canFinish(kind, points) && <button type="button" className="ocr-shape-done" style={{ left: `${points.at(-1)!.x * 100}%`, top: `${points.at(-1)!.y * 100}%` }} onPointerDown={(event) => event.stopPropagation()} onClick={() => finishShape(points)}>{finishText[language]}</button>}
    {tool === 'element' && editable && elements.map(({ boundingBox: box, text }, index) => <button key={index} type="button" className="ocr-element" aria-label={text.slice(0, 80)} style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.width * 100}%`, height: `${box.height * 100}%` }} onClick={() => onPick?.(elements[index]!)} />)}
    {spot && <div className="ocr-spot" style={{ left: `${spot.x * 100}%`, top: `${spot.y * 100}%`, width: `${spot.width * 100}%`, height: `${spot.height * 100}%` }} />}
    {draft && kind !== 'arrow' && kind !== 'freehand' && <div className="ocr-draft-region" style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%`, width: `${draft.width * 100}%`, height: `${draft.height * 100}%` }} />}
  </div>;
}
