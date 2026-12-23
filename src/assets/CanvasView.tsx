import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { composeSvg, type AssetLayer, type AssetProject } from './project';
import { fitDrawing } from './SourceView';
import { browserDom, drawn, paintedElements, type Box } from './svgAsset';

type Props = { project: AssetProject; selected: string; onSelect: (id: string) => void; onMove: (id: string, x: number, y: number) => void; onRemove: (id: string) => void; onMeasure: (drawn: Map<string, Box>) => void };

export default function CanvasView({ project, selected, onSelect, onMove, onRemove, onMeasure }: Props) {
  const { tr } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const [covered, setCovered] = useState(new Map<string, Box>());
  const [drag, setDrag] = useState<{ layer: AssetLayer; clientX: number; clientY: number; dx: number; dy: number } | null>(null);
  const { layers, width, height, background } = project;
  const svg = useMemo(() => composeSvg(project, browserDom(), { mark: true }), [layers, width, height, background]);
  useEffect(() => {
    const shadow = host.current!.shadowRoot ?? host.current!.attachShadow({ mode: 'open' });
    const root = document.importNode(new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement, true);
    fitDrawing(shadow, root);
    // New wording can be longer than the frame it came in, so the area is read from what was drawn.
    const page = root.getBoundingClientRect(); const scale = width / page.width; const boxes = new Map<string, Box>();
    for (const part of root.querySelectorAll('[data-layer]')) {
      const rects = part.getAttribute('overflow') === 'hidden' ? [] : [...drawn(part)].filter((element) => paintedElements.has(element.localName)).map((element) => element.getBoundingClientRect()).filter((rect) => rect.width || rect.height);
      if (!rects.length) continue;
      const left = Math.min(...rects.map((rect) => rect.left)); const top = Math.min(...rects.map((rect) => rect.top));
      boxes.set(part.getAttribute('data-layer')!, { x: (left - page.left) * scale, y: (top - page.top) * scale, width: (Math.max(...rects.map((rect) => rect.right)) - left) * scale, height: (Math.max(...rects.map((rect) => rect.bottom)) - top) * scale });
    }
    setCovered(boxes); onMeasure(boxes);
  }, [svg]);

  const shown = (id: string) => [...host.current!.shadowRoot!.querySelectorAll('[data-layer]')].find((element) => element.getAttribute('data-layer') === id);
  const move = (event: React.PointerEvent) => {
    if (!drag) return;
    const scale = width / host.current!.getBoundingClientRect().width; const dx = Math.round((event.clientX - drag.clientX) * scale); const dy = Math.round((event.clientY - drag.clientY) * scale);
    // Only the drawing on screen moves while dragging; the project changes once, on release.
    const element = shown(drag.layer.id); element?.setAttribute('x', String(drag.layer.x + dx)); element?.setAttribute('y', String(drag.layer.y + dy));
    setDrag({ ...drag, dx, dy });
  };
  const stop = (keep: boolean) => {
    if (!drag) return;
    const { layer, dx, dy } = drag; setDrag(null);
    if (keep && (dx || dy)) { onMove(layer.id, layer.x + dx, layer.y + dy); return; }
    const element = shown(layer.id); element?.setAttribute('x', String(layer.x)); element?.setAttribute('y', String(layer.y));
  };
  const layer = layers.find((item) => item.id === selected && item.visible);
  const frame = layer && (covered.get(layer.id) ?? layer);
  const keys = (event: React.KeyboardEvent) => {
    const step = event.shiftKey ? 10 : 1; const by = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, [number, number]>)[event.key];
    if (!layer) return;
    if (by) { event.preventDefault(); onMove(layer.id, layer.x + by[0], layer.y + by[1]); }
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); onRemove(layer.id); }
  };

  return <div className="ast-stage is-canvas" style={{ aspectRatio: `${width} / ${height}` }} tabIndex={0} role="group" aria-label={tr({ ja: 'キャンバス', en: 'Canvas', 'zh-CN': '画布' })} onKeyDown={keys}
    onPointerDown={(event) => {
      if (event.button) return;
      const id = host.current!.shadowRoot!.elementFromPoint(event.clientX, event.clientY)?.closest('[data-layer]')?.getAttribute('data-layer') ?? '';
      const hit = layers.find((item) => item.id === id); onSelect(id);
      if (hit) { event.currentTarget.setPointerCapture(event.pointerId); setDrag({ layer: hit, clientX: event.clientX, clientY: event.clientY, dx: 0, dy: 0 }); }
    }}
    onPointerMove={move} onPointerUp={() => stop(true)} onPointerCancel={() => stop(false)}>
    <div ref={host} className="ast-drawing" data-testid="asset-canvas" />
    {frame && <span className="ast-frame" style={{ left: `${(frame.x + (drag?.dx ?? 0)) / width * 100}%`, top: `${(frame.y + (drag?.dy ?? 0)) / height * 100}%`, width: `${frame.width / width * 100}%`, height: `${frame.height / height * 100}%` }} />}
  </div>;
}
