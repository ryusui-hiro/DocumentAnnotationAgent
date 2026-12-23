import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { Check, CircleAlert, Pencil, Sparkles } from 'lucide-react';
import { moveBox, resizeBox, type ResizeHandle } from '../annotationEditing';
import { elementsAt, markText, type PageElements } from '../elementPicking';
import { layerNames, layerOf, type AnnotationLayer } from '../layers';
import { kindNames, needsReview, paperBlockColors, type PaperBlock } from '../paperOcrTypes';
import { linePoints, relationName } from '../relations';
import { canFinish, highlightBoxes, highlightShape, shapeBox, shapeKinds, simplifyPath, withBox, type AnnotationShape, type ShapeKind, type ShapePoint } from '../shapes';
import type { NormalizedTextBox } from '../types';
import { moveInMenu } from './ActionMenu';
import './page-surface.css';

export type SurfaceTool = 'select' | 'rectangle' | 'note' | 'element' | 'relation' | ShapeKind;
/** The state has a sign of its own, so it doesn't hang on the colour. */
const layerIcons: Record<AnnotationLayer, ReactNode> = { manual: <Pencil size={9} />, candidate: <Sparkles size={9} />, approved: <Check size={10} strokeWidth={3} />, warning: <CircleAlert size={10} /> };
const resizeHandles: ResizeHandle[] = ['nw', 'ne', 'sw', 'se'];
const minimumDraw = 0.008;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const finishText = { ja: '完了', en: 'Done', 'zh-CN': '完成' };
const chooseText = { ja: 'ここにあるもの', en: 'At this place', 'zh-CN': '此处的对象' };
const shapeTool = (tool: SurfaceTool) => shapeKinds.find((kind) => kind === tool);
const editHint = { ja: 'ドラッグで移動、角でサイズ変更（Shift+矢印で微調整）', en: 'Drag to move, drag a corner to resize (Shift+arrows to nudge)', 'zh-CN': '拖动以移动，拖动角以调整大小（Shift+方向键微调）' };

type SurfaceProps = {
  image: string; alt: string; width: number; height: number;
  blocks: PaperBlock[]; /** Not drawn and not clickable; the numbers of the others stay. */ hiddenIds?: ReadonlySet<string>; /** Outlines the text of the page without making it clickable. */ showElements?: boolean; selectedId: string | null; /** Marked while several are selected; `selectedId` is null then. */ selectedIds?: readonly string[]; hoveredId?: string | null;
  tool: SurfaceTool; editable: boolean; zoom: number; fit: 'width' | 'page'; language: 'ja' | 'en' | 'zh-CN';
  onSelect: (block: PaperBlock, add?: boolean) => void;
  /** A frame was dragged around these. Without this, dragging on the empty page does nothing. */
  onSelectMany?: (ids: string[], add: boolean) => void;
  onHover?: (id: string | null) => void;
  onDrawStart?: () => void;
  onCreate: (bbox: NormalizedTextBox, shape?: AnnotationShape, text?: string) => void;
  /** The `relation` tool chose two annotations. */
  onRelate?: (from: string, to: string) => void;
  onMove: (id: string, bbox: NormalizedTextBox) => void;
  /** What the `element` tool can pick. */
  elements?: PageElements;
  onPick?: (elements: PageElements) => void;
  /** A place to point out without making an annotation, such as a search result. */
  spot?: NormalizedTextBox | null;
};

/**
 * Shows one page and its boxes, and turns pointer input into normalized page
 * coordinates. It holds only the gesture in progress; whoever renders it owns the
 * annotations. The app and the embedded editor both use this component.
 */
export default function PageSurface({ image, alt, width, height, blocks, hiddenIds, showElements = false, selectedId, selectedIds = [], hoveredId = null, tool, editable, zoom, fit, language, onSelect, onSelectMany, onHover, onDrawStart, onCreate, onRelate, onMove, elements = [], onPick, spot = null }: SurfaceProps) {
  const pageRef = useRef<HTMLDivElement>(null);
  const drawing = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const boxDrag = useRef<{ id: string; mode: 'move' | ResizeHandle; pointerId: number; x: number; y: number; bbox: NormalizedTextBox; moved: boolean } | null>(null);
  const [draft, setDraft] = useState<NormalizedTextBox | null>(null);
  const [boxEdit, setBoxEdit] = useState<{ id: string; bbox: NormalizedTextBox } | null>(null);
  const [points, setPoints] = useState<ShapePoint[]>([]); const [pointer, setPointer] = useState<ShapePoint | null>(null);
  const [trail, setTrail] = useState<ShapePoint[]>([]); const [relateFrom, setRelateFrom] = useState<string | null>(null);
  const [picked, setPicked] = useState<readonly number[]>([]); const dragged = useRef(false);
  /** Things under one click. */
  const [choices, setChoices] = useState<{ at: ShapePoint; items: Array<{ key: string; name: string; text?: string; current: boolean; id?: string; choose: () => void }> } | null>(null);
  const kind = shapeTool(tool); const shown = blocks.filter((block) => !hiddenIds?.has(block.id));
  const reset = () => { drawing.current = null; setDraft(null); setPoints([]); setPointer(null); setTrail([]); setRelateFrom(null); setPicked([]); setChoices(null); };
  useEffect(reset, [tool]);
  // Keep the selected box in view when it was chosen from the list, a search result or Next to review.
  useEffect(() => {
    if (!selectedId) return;
    const frame = requestAnimationFrame(() => pageRef.current?.querySelector(`[data-region-id="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }));
    return () => cancelAnimationFrame(frame);
  }, [selectedId]);

  useEffect(() => { if (spot) pageRef.current?.querySelector('.ocr-spot')?.scrollIntoView({ block: 'center', inline: 'nearest' }); }, [spot]);

  const pointOnPage = (event: Pick<MouseEvent<HTMLElement>, 'clientX' | 'clientY'>) => {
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
  useEffect(() => { setPicked([]); }, [elements]);
  const pick = (indexes: readonly number[]) => { setPicked([]); setChoices(null); if (indexes.length) onPick?.([...indexes].sort((a, b) => a - b).map((index) => elements[index]!)); };
  useEffect(() => {
    if (!picked.length || choices) return;
    const keys = (event: KeyboardEvent) => { if (event.key !== 'Backspace' && (event.key !== 'Enter' || event.shiftKey)) return; event.preventDefault(); event.stopPropagation(); if (event.key === 'Backspace') setPicked(picked.slice(0, -1)); else pick(picked); };
    window.addEventListener('keydown', keys, true); return () => window.removeEventListener('keydown', keys, true);
  });
  useEffect(() => {
    if (!choices) return;
    const close = (event: Event) => { if (event instanceof KeyboardEvent ? event.key === 'Escape' : !(event.target as Element).closest?.('.ocr-choices')) { setChoices(null); if (event instanceof KeyboardEvent) { event.preventDefault(); event.stopPropagation(); } } };
    window.addEventListener('pointerdown', close, true); window.addEventListener('keydown', close, true); return () => { window.removeEventListener('pointerdown', close, true); window.removeEventListener('keydown', close, true); };
  }, [choices]);
  /** Whether a click means this annotation. The box around a line holds much that is not the line. */
  const hit = (block: PaperBlock, point: ShapePoint) => {
    const rect = pageRef.current!.getBoundingClientRect(); const { bbox, shape } = block; const near = 8;
    const inside = (box: NormalizedTextBox, slack = 0) => point.x >= box.x - slack / rect.width && point.x <= box.x + box.width + slack / rect.width && point.y >= box.y - slack / rect.height && point.y <= box.y + box.height + slack / rect.height;
    if (block.link) return false;
    if (!shape) return inside(bbox);
    if (shape.kind === 'highlight') return highlightBoxes(shape.points).some((box) => inside(box));
    if (shape.kind === 'point') return inside(bbox, near);
    const path = shape.kind === 'polygon' ? [...shape.points, shape.points[0]!] : shape.points; let within = false;
    for (let index = 1; index < path.length; index += 1) {
      const a = path[index - 1]!; const b = path[index]!; const [ax, ay, bx, by] = [(a.x - point.x) * rect.width, (a.y - point.y) * rect.height, (b.x - point.x) * rect.width, (b.y - point.y) * rect.height];
      const length = (bx - ax) ** 2 + (by - ay) ** 2; const share = length ? clamp(-(ax * (bx - ax) + ay * (by - ay)) / length) : 0; if (Math.hypot(ax + share * (bx - ax), ay + share * (by - ay)) <= near) return true;
      if (shape.kind === 'polygon' && (a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) within = !within;
    }
    return within;
  };
  const clickRegion = (event: MouseEvent<HTMLElement>, block: PaperBlock) => {
    if (dragged.current) { dragged.current = false; return; }
    if (tool === 'relation') { if (!relateFrom) setRelateFrom(block.id); else { if (relateFrom !== block.id) onRelate?.(relateFrom, block.id); setRelateFrom(null); } return; }
    // A key press and a click on the number name one annotation already.
    const point = pointOnPage(event); const hits = event.detail && tool === 'select' && !(event.target as Element).closest('span') ? shown.filter((item) => hit(item, point)).sort((a, b) => a.bbox.width * a.bbox.height - b.bbox.width * b.bbox.height) : [];
    const chosen = hits.find((item) => item.id === selectedId) ?? hits[0] ?? block; onSelect(chosen, event.shiftKey);
    if (hits.length > 1 && !event.shiftKey) setChoices({ at: point, items: hits.map((item) => ({ key: item.id, id: item.id, current: item === chosen, name: `${blocks.indexOf(item) + 1} ${item.label || kindNames[item.type][language]}`, text: item.extractedText.slice(0, 30), choose: () => onSelect(item) })) });
  };
  const clickElement = (point: ShapePoint, add: boolean) => {
    const found = elementsAt(point, elements).map((choice) => ({ ...choice, indexes: choice.elements.map((element) => elements.indexOf(element)) }));
    const take = (indexes: number[]) => { if (add || picked.length) setPicked(indexes.every((index) => picked.includes(index)) ? picked.filter((index) => !indexes.includes(index)) : [...new Set([...picked, ...indexes])]); else pick(indexes); };
    if (found.length < 2) { if (found[0]) take(found[0].indexes); return; }
    setChoices({ at: point, items: found.map((choice, index) => ({ key: String(index), current: false, name: choice.elements.length > 1 ? `${choice.name} (${choice.elements.length})` : choice.name.slice(0, 80), choose: () => take(choice.indexes) })) });
  };
  useEffect(() => {
    if (!points.length) return;
    const keys = (event: KeyboardEvent) => { if (event.key !== 'Enter' && event.key !== 'Backspace') return; event.preventDefault(); event.stopPropagation(); if (event.key === 'Backspace') setPoints(points.slice(0, -1)); else if (canFinish(kind!, points)) finishShape(points); };
    window.addEventListener('keydown', keys, true); return () => window.removeEventListener('keydown', keys, true);
  });
  const beginDraw = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as Element).closest('.ocr-choices')) return;
    // With the hand tool a finger scrolls the page, so only a mouse or a pen drags a frame.
    if (tool === 'select' ? !onSelectMany || event.pointerType === 'touch' || (event.target as Element).closest('button') : tool === 'relation' || !editable) return;
    if (tool !== 'select') event.preventDefault();
    if (kind === 'point') { onCreate(shapeBox([pointOnPage(event)]), { kind, points: [pointOnPage(event)] }); return; }
    if (kind === 'polyline' || kind === 'polygon') { addPoint(pointOnPage(event)); return; }
    const point = pointOnPage(event); drawing.current = { ...point, pointerId: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId); setDraft({ ...point, width: 0, height: 0 }); if (kind === 'freehand') setTrail([point]); if (tool !== 'select' && tool !== 'element') onDrawStart?.();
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
    if (tool === 'select' || tool === 'element') {
      const rect = pageRef.current!.getBoundingClientRect(); const frame = bbox; const still = Math.hypot(bbox.width * rect.width, bbox.height * rect.height) < 4;
      const touched = (box: NormalizedTextBox) => box.x < frame.x + frame.width && box.x + box.width > frame.x && box.y < frame.y + frame.height && box.y + box.height > frame.y;
      if (tool === 'element') { if (still) clickElement({ x: start.x, y: start.y }, event.shiftKey); else setPicked([...new Set([...(event.shiftKey ? picked : []), ...elements.flatMap((element, index) => touched(element.boundingBox) ? [index] : [])])]); return; }
      const ids = still ? [] : shown.filter((block) => touched(placeOf(block))).map((block) => block.id); if (!still || selectedIds.length > 1) onSelectMany?.(ids, event.shiftKey); return;
    }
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
    if (drag.moved && bbox) { dragged.current = true; onMove(drag.id, bbox); }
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
  /** Where its button stands: a relation has one in the middle of its line. */
  const placeOf = (block: PaperBlock): NormalizedTextBox => { const line = block.link && markOf(block)?.points; return line ? { x: (line[0]!.x + line[1]!.x) / 2, y: (line[0]!.y + line[1]!.y) / 2, width: 0, height: 0 } : boxOf(block.id)!; };
  const relating = relateFrom && pointer && boxOf(relateFrom);
  const pending = relating ? linePoints(relating, { ...pointer, width: 0, height: 0 }) : kind === 'freehand' ? trail : kind && kind !== 'point' && kind !== 'highlight' ? kind === 'arrow' ? drawing.current && pointer ? [drawing.current, pointer] : [] : [...points, ...(points.length && pointer ? [pointer] : [])] : [];

  return <div ref={pageRef} className={`ocr-page is-fit-${fit}${zoom >= 1.6 ? ' has-labels' : ''}${tool !== 'select' ? ' is-drawing' : ''}${tool === 'relation' ? ' is-relating' : ''}`} style={{ '--ratio': width / height, '--ocr-zoom': zoom } as CSSProperties} onPointerDownCapture={() => { dragged.current = false; }} onPointerDown={beginDraw} onPointerMove={(event) => { if (points.length || relateFrom || kind === 'arrow' && drawing.current) setPointer(pointOnPage(event)); if (kind === 'freehand' && drawing.current) { const point = pointOnPage(event); setTrail((path) => [...path, point]); } const next = drawBounds(event); if (next) setDraft(next); }} onPointerUp={finishDraw} onPointerCancel={reset}>
    <img src={image} draggable={false} alt={alt} />
    {showElements && tool !== 'element' && elements.map(({ boundingBox: box }, index) => <i key={index} className="ocr-element-outline" aria-hidden="true" style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.width * 100}%`, height: `${box.height * 100}%` }} />)}
    {shown.map((block) => {
      const index = blocks.indexOf(block); const layer = layerOf(block);
      const editing = boxEdit?.id === block.id; const bbox = placeOf(block);
      const selected = block.id === selectedId || selectedIds.includes(block.id); const canEdit = block.id === selectedId && tool === 'select' && editable && !block.link;
      const name = block.label || (block.link ? relationName : kindNames[block.type])[language];
      return <button key={block.id} data-region-id={block.id} type="button" className={`ocr-region${block.link ? ' is-link' : block.shape ? ' has-shape' : ''}${block.id === relateFrom ? ' is-hovered' : ''}${selected ? ' is-selected' : ''}${block.id === hoveredId ? ' is-hovered' : ''}${needsReview(block) ? ' is-uncertain' : ''}${canEdit ? ' is-editable' : ''}${editing ? ' is-editing' : ''}`}
        aria-label={`${name} ${index + 1}, ${layerNames[layer][language]}`} aria-pressed={selected} title={canEdit ? editHint[language] : undefined}
        style={{ left: `${bbox.x * 100}%`, top: `${bbox.y * 100}%`, width: `${bbox.width * 100}%`, height: `${bbox.height * 100}%`, '--block-color': paperBlockColors[block.type] } as CSSProperties}
        onClick={(event) => clickRegion(event, block)} onMouseEnter={() => onHover?.(block.id)} onMouseLeave={() => onHover?.(null)}
        onPointerDown={(event) => beginBoxEdit(event, block, 'move')} onPointerMove={moveBoxEdit} onPointerUp={finishBoxEdit} onPointerCancel={cancelBoxEdit}>
        <span><b>{index + 1}</b>{layerIcons[layer]}<em>{name}</em></span>
        {canEdit && resizeHandles.map((handle) => <i key={handle} className={`ocr-handle is-${handle}`} aria-hidden="true" onPointerDown={(event) => beginBoxEdit(event, block, handle)} />)}
      </button>;
    })}
    {(pending.length > 0 || shown.some((block) => block.shape)) && <svg className="ocr-shapes" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      {shown.map((block) => { const mark = markOf(block); return mark && drawnShape(mark, block.id, `${block.id === selectedId || selectedIds.includes(block.id) || block.id === hoveredId ? 'is-selected' : ''}${needsReview(block) ? ' is-uncertain' : ''}${block.link ? ' is-relation' : ''}`, paperBlockColors[block.type]); })}
      {pending.length > 0 && drawnShape({ kind: relating ? 'arrow' : pending.length < 3 && kind === 'polygon' ? 'polyline' : kind!, points: pending }, 'draft', 'is-draft')}
    </svg>}
    {kind && canFinish(kind, points) && <button type="button" className="ocr-shape-done" style={{ left: `${points.at(-1)!.x * 100}%`, top: `${points.at(-1)!.y * 100}%` }} onPointerDown={(event) => event.stopPropagation()} onClick={() => finishShape(points)}>{finishText[language]}</button>}
    {tool === 'element' && editable && elements.map(({ boundingBox: box, text }, index) => <button key={index} type="button" className={`ocr-element${picked.includes(index) ? ' is-picked' : ''}`} aria-label={text.slice(0, 80)} aria-pressed={picked.includes(index)} style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.width * 100}%`, height: `${box.height * 100}%` }} onClick={(event) => { if (event.detail) return; if (event.shiftKey) setPicked(picked.includes(index) ? picked.filter((item) => item !== index) : [...picked, index]); else pick([index]); }} />)}
    {picked.length > 0 && (() => { const { x, y, width: wide, height: high } = elements[picked.at(-1)!]!.boundingBox; return <button type="button" className="ocr-shape-done" style={{ left: `${Math.min(.85, x + wide) * 100}%`, top: `${(y + high) * 100}%` }} onPointerDown={(event) => event.stopPropagation()} onClick={() => pick(picked)}>{finishText[language]} ({picked.length})</button>; })()}
    {choices && <div className="ocr-choices" role="menu" aria-label={chooseText[language]} onKeyDown={moveInMenu} style={{ [choices.at.x > .6 ? 'right' : 'left']: `${(choices.at.x > .6 ? 1 - choices.at.x : choices.at.x) * 100}%`, [choices.at.y > .7 ? 'bottom' : 'top']: `${(choices.at.y > .7 ? 1 - choices.at.y : choices.at.y) * 100}%` }}>{choices.items.map((item) => <button key={item.key} type="button" role="menuitemradio" autoFocus={item === choices.items[0]} aria-checked={item.current} onFocus={() => item.id && onHover?.(item.id)} onMouseEnter={() => item.id && onHover?.(item.id)} onMouseLeave={() => onHover?.(null)} onClick={() => { setChoices(null); item.choose(); }}>{item.name}{item.text && <small>{item.text}</small>}</button>)}</div>}
    {spot && <div className="ocr-spot" style={{ left: `${spot.x * 100}%`, top: `${spot.y * 100}%`, width: `${spot.width * 100}%`, height: `${spot.height * 100}%` }} />}
    {draft && kind !== 'arrow' && kind !== 'freehand' && <div className="ocr-draft-region" style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%`, width: `${draft.width * 100}%`, height: `${draft.height * 100}%` }} />}
  </div>;
}
