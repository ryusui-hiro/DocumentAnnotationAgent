import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { moveBox, resizeBox, type ResizeHandle } from '../annotationEditing';
import { kindNames, needsReview, paperBlockColors, type PaperBlock } from '../paperOcrTypes';
import type { NormalizedTextBox } from '../types';
import './page-surface.css';

export type SurfaceTool = 'select' | 'rectangle' | 'note';
const resizeHandles: ResizeHandle[] = ['nw', 'ne', 'sw', 'se'];
const minimumDraw = 0.008;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const editHint = { ja: 'ドラッグで移動、角でサイズ変更（Shift+矢印で微調整）', en: 'Drag to move, drag a corner to resize (Shift+arrows to nudge)', 'zh-CN': '拖动以移动，拖动角以调整大小（Shift+方向键微调）' };

type SurfaceProps = {
  image: string; alt: string; width: number; height: number;
  blocks: PaperBlock[]; showBoxes?: boolean; selectedId: string | null; hoveredId?: string | null;
  tool: SurfaceTool; editable: boolean; zoom: number; fit: 'width' | 'page'; language: 'ja' | 'en' | 'zh-CN';
  onSelect: (block: PaperBlock) => void;
  onHover?: (id: string | null) => void;
  onDrawStart?: () => void;
  onCreate: (bbox: NormalizedTextBox) => void;
  onMove: (id: string, bbox: NormalizedTextBox) => void;
};

/**
 * Shows one page and its boxes, and turns pointer input into normalized page
 * coordinates. It holds only the gesture in progress; whoever renders it owns the
 * annotations. The app and the embedded editor both use this component.
 */
export default function PageSurface({ image, alt, width, height, blocks, showBoxes = true, selectedId, hoveredId = null, tool, editable, zoom, fit, language, onSelect, onHover, onDrawStart, onCreate, onMove }: SurfaceProps) {
  const pageRef = useRef<HTMLDivElement>(null);
  const drawing = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const boxDrag = useRef<{ id: string; mode: 'move' | ResizeHandle; pointerId: number; x: number; y: number; bbox: NormalizedTextBox; moved: boolean } | null>(null);
  const [draft, setDraft] = useState<NormalizedTextBox | null>(null);
  const [boxEdit, setBoxEdit] = useState<{ id: string; bbox: NormalizedTextBox } | null>(null);
  useEffect(() => { drawing.current = null; setDraft(null); }, [tool]);
  // Keep the selected box in view when it was chosen from the list, a search result or Next to review.
  useEffect(() => {
    if (!selectedId) return;
    const frame = requestAnimationFrame(() => pageRef.current?.querySelector(`[data-region-id="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }));
    return () => cancelAnimationFrame(frame);
  }, [selectedId]);

  const pointOnPage = (event: PointerEvent<HTMLElement>) => {
    const rect = pageRef.current!.getBoundingClientRect();
    return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
  };
  const beginDraw = (event: PointerEvent<HTMLDivElement>) => {
    if (!editable || tool === 'select' || event.button !== 0) return;
    event.preventDefault();
    const point = pointOnPage(event); drawing.current = { ...point, pointerId: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId); setDraft({ ...point, width: 0, height: 0 }); onDrawStart?.();
  };
  const drawBounds = (event: PointerEvent<HTMLDivElement>): NormalizedTextBox | null => {
    const start = drawing.current; if (!start || start.pointerId !== event.pointerId) return null;
    const point = pointOnPage(event);
    return { x: Math.min(start.x, point.x), y: Math.min(start.y, point.y), width: Math.abs(point.x - start.x), height: Math.abs(point.y - start.y) };
  };
  const finishDraw = (event: PointerEvent<HTMLDivElement>) => {
    const start = drawing.current; let bbox = drawBounds(event);
    if (!start || !bbox) return;
    drawing.current = null; setDraft(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (tool === 'note' && bbox.width < minimumDraw && bbox.height < minimumDraw) bbox = { x: Math.min(.76, start.x), y: Math.min(.88, start.y), width: .24, height: .12 };
    if (bbox.width < minimumDraw || bbox.height < minimumDraw) return;
    onCreate(bbox);
  };

  /** Selected boxes can be dragged to move them, or resized from a corner handle; the change is reported on release. */
  const beginBoxEdit = (event: PointerEvent<HTMLElement>, block: PaperBlock, mode: 'move' | ResizeHandle) => {
    if (!editable || tool !== 'select' || selectedId !== block.id || event.button !== 0) return;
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

  return <div ref={pageRef} className={`ocr-page is-fit-${fit}${zoom >= 1.6 ? ' has-labels' : ''}${tool !== 'select' ? ' is-drawing' : ''}`} style={{ '--ratio': width / height, '--ocr-zoom': zoom } as CSSProperties} onPointerDown={beginDraw} onPointerMove={(event) => { const next = drawBounds(event); if (next) setDraft(next); }} onPointerUp={finishDraw} onPointerCancel={() => { drawing.current = null; setDraft(null); }}>
    <img src={image} draggable={false} alt={alt} />
    {showBoxes && blocks.map((block, index) => {
      const editing = boxEdit?.id === block.id; const bbox = editing ? boxEdit.bbox : block.bbox;
      const selected = block.id === selectedId; const canEdit = selected && tool === 'select' && editable;
      const name = block.label || kindNames[block.type][language];
      return <button key={block.id} data-region-id={block.id} type="button" className={`ocr-region${selected ? ' is-selected' : ''}${block.id === hoveredId ? ' is-hovered' : ''}${needsReview(block) ? ' is-uncertain' : ''}${canEdit ? ' is-editable' : ''}${editing ? ' is-editing' : ''}`}
        aria-label={`${name} ${index + 1}`} aria-pressed={selected} title={canEdit ? editHint[language] : undefined}
        style={{ left: `${bbox.x * 100}%`, top: `${bbox.y * 100}%`, width: `${bbox.width * 100}%`, height: `${bbox.height * 100}%`, '--block-color': paperBlockColors[block.type] } as CSSProperties}
        onClick={() => onSelect(block)} onMouseEnter={() => onHover?.(block.id)} onMouseLeave={() => onHover?.(null)}
        onPointerDown={(event) => beginBoxEdit(event, block, 'move')} onPointerMove={moveBoxEdit} onPointerUp={finishBoxEdit} onPointerCancel={cancelBoxEdit}>
        <span><b>{index + 1}</b><em>{name}</em></span>
        {canEdit && resizeHandles.map((handle) => <i key={handle} className={`ocr-handle is-${handle}`} aria-hidden="true" onPointerDown={(event) => beginBoxEdit(event, block, handle)} />)}
      </button>;
    })}
    {draft && <div className="ocr-draft-region" style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%`, width: `${draft.width * 100}%`, height: `${draft.height * 100}%` }} />}
  </div>;
}
