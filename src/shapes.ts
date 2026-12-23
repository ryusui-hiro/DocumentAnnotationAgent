import type { NormalizedTextBox } from './types';

/** Marks other than a rectangle. The annotation's box is always the box around the points, so code that knows only boxes keeps working. */
export const shapeKinds = ['point', 'arrow', 'polyline', 'polygon', 'freehand', 'highlight'] as const;
export type ShapeKind = (typeof shapeKinds)[number];
export type ShapePoint = { x: number; y: number };
/** Points are page coordinates from 0 to 1. An arrow points at its last point. A highlight holds the top left and bottom right corner of each marked line. */
export type AnnotationShape = { kind: ShapeKind; points: ShapePoint[] };
export const shapeLimits = { points: 500, box: 0.008 } as const;
const fewest: Record<ShapeKind, number> = { point: 1, arrow: 2, polyline: 2, polygon: 3, freehand: 2, highlight: 2 };

export const canFinish = (kind: ShapeKind, points: readonly ShapePoint[]) => points.length >= fewest[kind];

/** The box around the points, widened where a point or a straight line has no area of its own. */
export function shapeBox(points: readonly ShapePoint[]): NormalizedTextBox {
  const side = (values: number[]) => {
    const low = Math.min(...values); const size = Math.max(shapeLimits.box, Math.max(...values) - low);
    const spare = size - (Math.max(...values) - low);
    return { start: Math.min(1 - size, Math.max(0, low - spare / 2)), size };
  };
  const x = side(points.map((point) => point.x)); const y = side(points.map((point) => point.y));
  return { x: x.start, y: y.start, width: x.size, height: y.size };
}

/** The marked lines of a highlight. */
export const highlightBoxes = (points: readonly ShapePoint[]): NormalizedTextBox[] => points.flatMap((point, index) => { const end = points[index + 1]; return index % 2 || !end ? [] : [{ x: point.x, y: point.y, width: end.x - point.x, height: end.y - point.y }]; });
export const highlightShape = (boxes: readonly NormalizedTextBox[]): AnnotationShape => ({ kind: 'highlight', points: boxes.slice(0, shapeLimits.points / 2).flatMap((box) => [{ x: box.x, y: box.y }, { x: Math.min(1, box.x + box.width), y: Math.min(1, box.y + box.height) }]) });

/** Drops the points of a hand-drawn line that lie within `slack` of the line without them, and more when it is still too long to save. */
export function simplifyPath(path: readonly ShapePoint[], slack = 0.0008): ShapePoint[] {
  const keep = new Set([0, path.length - 1]); const open: Array<[number, number]> = [[0, path.length - 1]];
  while (open.length) {
    const [from, to] = open.pop()!; const a = path[from]!; const b = path[to]!; const length = Math.hypot(b.x - a.x, b.y - a.y); let far = 0; let at = -1;
    for (let index = from + 1; index < to; index += 1) { const point = path[index]!; const distance = length ? Math.abs((b.x - a.x) * (a.y - point.y) - (a.x - point.x) * (b.y - a.y)) / length : Math.hypot(point.x - a.x, point.y - a.y); if (distance > far) { far = distance; at = index; } }
    if (far > slack) { keep.add(at); open.push([from, at], [at, to]); }
  }
  return keep.size > shapeLimits.points ? simplifyPath(path, slack * 2) : path.filter((_, index) => keep.has(index));
}

export function unionBox(boxes: readonly NormalizedTextBox[]): NormalizedTextBox {
  const x = Math.min(...boxes.map((box) => box.x)); const y = Math.min(...boxes.map((box) => box.y));
  return { x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y };
}

/** Carries the points along when the box around them is moved or resized. */
export function withBox<T extends { bbox: NormalizedTextBox; shape?: AnnotationShape }>(item: T, bbox: NormalizedTextBox): T {
  if (!item.shape) return { ...item, bbox };
  const from = item.bbox; const unit = (value: number) => Math.min(1, Math.max(0, value));
  return { ...item, bbox, shape: { ...item.shape, points: item.shape.points.map((point) => ({ x: unit(bbox.x + (point.x - from.x) / from.width * bbox.width), y: unit(bbox.y + (point.y - from.y) / from.height * bbox.height) })) } };
}

/** Reads a saved shape. A damaged one is refused instead of being drawn somewhere else. */
export function parseShape(value: unknown): AnnotationShape {
  const input = value as { kind?: unknown; points?: unknown } | null;
  const kind = shapeKinds.find((item) => item === input?.kind); const points = input?.points;
  if (!kind || !Array.isArray(points) || points.length > shapeLimits.points || !canFinish(kind, points)
    || !points.every((point) => [point?.x, point?.y].every((item) => typeof item === 'number' && item >= 0 && item <= 1))
    || kind === 'highlight' && (points.length % 2 || highlightBoxes(points).some((box) => box.width <= 0 || box.height <= 0))) throw new Error('Invalid shape.');
  return { kind, points: points.map(({ x, y }) => ({ x, y })) };
}

/** Area as a share of the page. */
export const polygonArea = (points: readonly ShapePoint[]) => Math.abs(points.reduce((sum, point, index) => { const next = points[(index + 1) % points.length]!; return sum + point.x * next.y - next.x * point.y; }, 0)) / 2;
