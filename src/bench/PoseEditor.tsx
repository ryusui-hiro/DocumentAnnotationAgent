// src/bench/PoseEditor.tsx
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Redo2, RotateCcw, Undo2 } from 'lucide-react';
import { txt as t } from './summary';
import type { Point, PoseRow } from './poseMeasurements';

type Props = {
  frames: { t: number; imageDataUrl: string }[];
  rows: PoseRow[];
  labels: string[];
  width: number;
  height: number;
  original?: Point[] | null;
  history: EditHistory;
  onHistory: (history: EditHistory) => void;
  active: number;
  onActive: (index: number) => void;
  onChange: (i: number, points: Point[]) => void;
};
type Edit = { frame: number; before: Point[]; after: Point[] };

export type EditHistory = { past: Edit[]; future: Edit[] };
export const noEdits: EditHistory = { past: [], future: [] };
const arrows: Record<string, [number, number] | undefined> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
const clamp = (v: number) => Math.max(0, Math.min(1, v));

export default function PoseEditor({
  frames,
  rows,
  labels,
  width,
  height,
  active,
  onActive,
  onChange,
  original,
  history,
  onHistory,
}: Props) {
  const editor = useRef<HTMLDivElement>(null);
  const [pick, setPick] = useState<{ frame: number; index: number } | null>(null);
  const [hover, setHover] = useState<Point | null>(null);
  const { past, future } = history;
  useLayoutEffect(() => {
    setPick(null);
    setHover(null);
  }, [active]);

  const points = rows[active].points ?? [];
  const selected = pick?.frame === active && pick.index < points.length ? pick.index : null;
  const slot = selected ?? points.length;
  const focus = hover ?? points[selected ?? points.length - 1] ?? { x: 0.5, y: 0.5 };
  const zoom = Math.min(6, 5760 / Math.max(width, height));
  const middle = points.reduce((sum, p) => sum + p.x, 0) / (points.length || 1);
  const px = (p: Point) => '(' + (p.x * width).toFixed(1) + ', ' + (p.y * height).toFixed(1) + ')';

  // A held arrow key is merged into one undo step.
  const commit = (after: Point[], merge = false) => {
    const last = past.at(-1);
    onHistory({
      past:
        merge && last?.frame === active
          ? [...past.slice(0, -1), { ...last, after }]
          : [...past.slice(-99), { frame: active, before: points, after }],
      future: [],
    });
    onChange(active, after);
  };
  const travel = (undo: boolean) => {
    const edit = (undo ? past : future).at(-1);
    if (!edit) return;
    onHistory({ past: undo ? past.slice(0, -1) : [...past, edit], future: undo ? [...future, edit] : future.slice(0, -1) });
    setHover(null);
    onActive(edit.frame);
    onChange(edit.frame, undo ? edit.before : edit.after);
  };
  const place = (point: Point, merge = false) => {
    const next = points.slice();
    next[slot] = point;
    commit(next, merge);
  };
  const locate = (e: MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      rect,
      point: { x: clamp((e.clientX - rect.left) / rect.width), y: clamp((e.clientY - rect.top) / rect.height) },
    };
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (key === 'z' || key === 'y')) {
      e.preventDefault();
      travel(key === 'z' && !e.shiftKey);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (e.repeat || points.length >= 3) return;
      commit([...points, { x: 0.5, y: 0.5 }]);
      setPick({ frame: active, index: points.length });
      setHover(null);
      return;
    }
    const move = Object.hasOwn(arrows, e.key) ? arrows[e.key] : undefined;
    if (!move || selected === null) return;
    e.preventDefault();
    setHover(null);
    const old = points[selected];
    const step = e.shiftKey ? 10 : 1;
    const next = { x: clamp(old.x + (move[0] * step) / width), y: clamp(old.y + (move[1] * step) / height) };
    if (next.x !== old.x || next.y !== old.y) place(next, e.repeat);
  };

  return (
    <>
      <div className="ps-previews">
        {frames.map(({ t: time, imageDataUrl }, i) => (
          <button
            key={time}
            type="button"
            aria-pressed={active === i}
            onClick={() => {
              setPick(null);
              setHover(null);
              onActive(i);
            }}
          >
            <img src={imageDataUrl} alt="" />
            <span>
              {time.toFixed(3)} s · {rows[i].points?.length ?? 0}/3
            </span>
          </button>
        ))}
      </div>
      <div
        ref={editor}
        className="ps-editor ps-precise"
        data-testid="pose-points"
        role="button"
        tabIndex={0}
        aria-label={t(
          '画像上に点を置く。番号を選び矢印で1 px、Shift+矢印で10 px移動。Enterで中央に追加',
          'Place points. Select a number, then arrows move 1 px, Shift+arrows 10 px. Enter adds at center',
          '放置点。选择编号后，方向键移动 1 px，Shift+方向键移动 10 px。回车在中央添加',
        )}
        onKeyDown={onKeyDown}
        onPointerMove={(e) => setHover(locate(e).point)}
        onPointerLeave={() => setHover(null)}
        onClick={(e) => {
          const { rect, point } = locate(e);
          if (slot < 3) {
            place(point);
            setPick(null);
            return;
          }
          const ds = points.map((p) => Math.hypot((p.x - point.x) * rect.width, (p.y - point.y) * rect.height));
          const near = Math.min(...ds) < 18 ? ds.indexOf(Math.min(...ds)) : -1;
          if (near >= 0) setPick({ frame: active, index: near });
        }}
      >
        <img draggable={false} src={frames[active].imageDataUrl} alt="" />
        <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
          {points.slice(1).map((b, i) => {
            const a = points[i];
            const dx = (b.x - a.x) * 0.12;
            const dy = (b.y - a.y) * 0.12;
            return (
              <line
                key={i}
                x1={a.x + dx}
                y1={a.y + dy}
                x2={b.x - dx}
                y2={b.y - dy}
                vectorEffect="non-scaling-stroke"
                stroke="#ffcf48"
                strokeWidth="1.5"
              />
            );
          })}
        </svg>
        {points.map((p, i) => {
          const left = p.x > 0.9 || (p.x >= 0.1 && p.x < middle);
          return (
            <span
              key={i}
              className={'ps-mark' + (left ? ' ps-mark-left' : '') + (i === selected ? ' ps-mark-on' : '')}
              style={{ left: p.x * 100 + '%', top: p.y * 100 + '%' }}
              aria-hidden="true"
            >
              <svg viewBox="-10 -10 20 20">
                <path d="M-10 0h6M4 0h6M0-10v6M0 4v6" />
              </svg>
              <em>{i + 1}</em>
            </span>
          );
        })}
      </div>
      <div className="ps-row">
        {labels.map((label, i) => (
          <button
            key={i}
            type="button"
            aria-pressed={i === slot}
            disabled={i > points.length}
            onClick={() => {
              setPick(i === selected || i >= points.length ? null : { frame: active, index: i });
              setHover(null);
              editor.current?.focus({ preventScroll: true });
            }}
          >
            {i + 1} · {label}
          </button>
        ))}
        <button type="button" data-testid="pose-undo" disabled={!past.length} onClick={() => travel(true)}>
          <Undo2 size={14} />
          {t('元に戻す', 'Undo', '撤销')}
        </button>
        <button type="button" data-testid="pose-redo" disabled={!future.length} onClick={() => travel(false)}>
          <Redo2 size={14} />
          {t('やり直す', 'Redo', '重做')}
        </button>
        <button type="button" disabled={!points.length} onClick={() => commit([])}>
          <RotateCcw size={14} />
          {t('点を消す', 'Clear points', '清除当前点')}
        </button>
        {original && (
          <button
            type="button"
            data-testid="pose-original"
            onClick={() => {
              commit(original);
              setPick(null);
              setHover(null);
            }}
          >
            {t('AI候補に戻す', 'Restore AI points', '恢复 AI 候选点')}
          </button>
        )}
      </div>
      <div className="ps-inspect">
        <div className="ps-lens" data-testid="pose-lens" aria-hidden="true">
          <img
            draggable={false}
            src={frames[active].imageDataUrl}
            alt=""
            style={{
              width: width * zoom,
              height: height * zoom,
              left: `calc(50% - ${focus.x * width * zoom}px)`,
              top: `calc(50% - ${focus.y * height * zoom}px)`,
            }}
          />
          <svg viewBox="-50 -50 100 100">
            <path d="M-70 0h66M4 0h66M0-50v46M0 4v46" />
          </svg>
        </div>
        <div>
          <p>
            {slot >= 3
              ? t('番号を選ぶと点を置き直せます。', 'Pick a number to reposition a point.', '选择编号可重新放置。')
              : t('画像をクリックして指定', 'Click to place', '单击图像标记') + ' · ' + labels[slot]}
          </p>
          <p>
            {t('矢印で1 px、Shiftと矢印で10 px移動', 'Arrows move 1 px, Shift+arrows 10 px', '方向键：1 px · Shift+方向键：10 px')}
          </p>
          <p>
            {t('拡大', 'Zoom', '放大')} · {px(focus)} px
          </p>
          <p>{points.map((p, i) => i + 1 + ' ' + px(p)).join('  ')}</p>
        </div>
      </div>
    </>
  );
}
