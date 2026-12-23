import { createFakeRunner, type FakeResult, type RunRecord } from '../runs/runs';

export type Point = { x: number; y: number };
export type Unit = 'm' | 'cm' | 'mm';
/** A place in the drawing (y down, drawing units) and the same place on the real floor (y up, in `unit`). */
export type ControlPoint = { drawing: Point; floor: Point };
export type Calibration = { revision: number; unit: Unit; points: ControlPoint[]; /** Measured distance in metres between the first two points; catches a wrong unit. */ checkMetres: number | null };
/** floor = scale · R(rotation) · (x, −y) + offset, in metres. */
export type Transform = { scale: number; rotation: number; dx: number; dy: number };
export type CalibrationProblem = 'too-few' | 'same-place' | 'unchecked' | 'flipped' | 'unit' | 'residual';
export type RegionKind = 'wall' | 'keepout' | 'unknown';
/** Corners in drawing units, so the view's zoom and rotation never move it. */
export type Region = { id: string; name: string; kind: RegionKind; from: Point; to: Point };
export type Layout = { id: string; name: string; revision: number; regions: Region[] };
export type Robot = { name: string; length: number; width: number; drive: 'differential' | 'ackermann' };
export type Drawing = { width: number; height: number };
/** Values as in a Nav2 occupancy grid: 0 free, 100 occupied, −1 unknown; rows from the lowest y. Yaw is always 0. */
export type Grid = { resolution: number; width: number; height: number; origin: Point; map: number[]; mask: number[] };
export type FloorInput = { layout: Layout; transform: Transform; grid: Grid; start: Point; goal: Point; robot: Robot };
export type Pose = Point & { heading: number };
export type PlanResult = 'path' | 'no-path' | 'unknown-area' | 'collision' | 'unsupported';
export type FloorRun = RunRecord<FloorInput, Pose>;
export type FloorDocument = { name: string; svg: string; calibration: Calibration; layouts: Layout[]; start: Point | null; goal: Point | null; robot: Robot; resolution: number };

const metres: Record<Unit, number> = { m: 1, cm: 0.01, mm: 0.001 };
export const maxCells = 250_000;

function fit(points: Array<[Point, Point]>): { transform: Transform; residual: number } {
  const mean = (pick: (pair: [Point, Point]) => number) => points.reduce((sum, pair) => sum + pick(pair), 0) / points.length;
  const [ax, ay, bx, by] = [mean(([a]) => a.x), mean(([a]) => a.y), mean(([, b]) => b.x), mean(([, b]) => b.y)];
  let dot = 0; let cross = 0; let size = 0;
  for (const [a, b] of points) { const [px, py, qx, qy] = [a.x - ax, a.y - ay, b.x - bx, b.y - by]; dot += px * qx + py * qy; cross += px * qy - py * qx; size += px * px + py * py; }
  const scale = Math.hypot(dot, cross) / size; const rotation = Math.atan2(cross, dot);
  const [cos, sin] = [Math.cos(rotation) * scale, Math.sin(rotation) * scale];
  const transform = { scale, rotation, dx: bx - cos * ax + sin * ay, dy: by - sin * ax - cos * ay };
  const residual = Math.max(...points.map(([a, b]) => Math.hypot(cos * a.x - sin * a.y + transform.dx - b.x, sin * a.x + cos * a.y + transform.dy - b.y)));
  return { transform, residual };
}

/** Fits scale, rotation and offset. `blocking` problems leave no usable transform; the others are shown next to the result. */
export function calibrate({ points, unit, checkMetres }: Calibration): { transform: Transform | null; residual: number; problems: CalibrationProblem[] } {
  if (points.length < 2) return { transform: null, residual: 0, problems: ['too-few'] };
  const pairs = points.map(({ drawing, floor }): [Point, Point] => [{ x: drawing.x, y: -drawing.y }, { x: floor.x * metres[unit], y: floor.y * metres[unit] }]);
  const apart = (side: 0 | 1) => Math.max(...pairs.map((pair) => Math.hypot(pair[side].x - pairs[0]![side].x, pair[side].y - pairs[0]![side].y)));
  if (apart(0) < 1e-6 || apart(1) < 1e-9) return { transform: null, residual: 0, problems: ['same-place'] };
  const { transform, residual } = fit(pairs);
  const problems: CalibrationProblem[] = [];
  if (points.length === 2) problems.push('unchecked');
  const allowed = apart(1) * 0.02;
  if (residual > allowed) problems.push(fit(pairs.map(([a, b]) => [{ x: a.x, y: -a.y }, b])).residual <= allowed ? 'flipped' : 'residual');
  if (checkMetres !== null) {
    const measured = Math.hypot(pairs[1]![1].x - pairs[0]![1].x, pairs[1]![1].y - pairs[0]![1].y);
    if (!(checkMetres > 0) || Math.abs(measured / checkMetres - 1) > 0.05) problems.push('unit');
  }
  return { transform: problems.some((problem) => problem !== 'unchecked') ? null : transform, residual, problems };
}

export function toFloor({ scale, rotation, dx, dy }: Transform, { x, y }: Point): Point {
  const [cos, sin] = [Math.cos(rotation) * scale, Math.sin(rotation) * scale];
  return { x: cos * x + sin * y + dx, y: sin * x - cos * y + dy };
}
export function toDrawing({ scale, rotation, dx, dy }: Transform, { x, y }: Point): Point {
  const [cos, sin] = [Math.cos(rotation) / scale, Math.sin(rotation) / scale];
  return { x: cos * (x - dx) + sin * (y - dy), y: sin * (x - dx) - cos * (y - dy) };
}

/** Marks each cell by its centre. The calibration's rotation goes into the cells, because a costmap ignores a rotated origin. */
export function rasterize(layout: Layout, transform: Transform, drawing: Drawing, resolution: number): Grid {
  const corners = [{ x: 0, y: 0 }, { x: drawing.width, y: 0 }, { x: 0, y: drawing.height }, { x: drawing.width, y: drawing.height }].map((point) => toFloor(transform, point));
  const [left, bottom] = [Math.min(...corners.map(({ x }) => x)), Math.min(...corners.map(({ y }) => y))];
  const cells = (span: number) => Math.max(1, Math.ceil(span / resolution - 1e-6));
  const width = cells(Math.max(...corners.map(({ x }) => x)) - left); const height = cells(Math.max(...corners.map(({ y }) => y)) - bottom);
  if (!(resolution > 0) || width * height > maxCells) throw new Error(`The map would have more than ${maxCells.toLocaleString('en-US')} cells.`);
  const round = (value: number) => Math.round(value * 1e6) / 1e6 + 0;
  const grid: Grid = { resolution, width, height, origin: { x: round(left), y: round(bottom) }, map: [], mask: [] };
  const inside = (region: Region, { x, y }: Point) => x >= Math.min(region.from.x, region.to.x) && x <= Math.max(region.from.x, region.to.x) && y >= Math.min(region.from.y, region.to.y) && y <= Math.max(region.from.y, region.to.y);
  for (let index = 0; index < width * height; index += 1) {
    const point = toDrawing(transform, { x: left + (index % width + 0.5) * resolution, y: bottom + (Math.floor(index / width) + 0.5) * resolution });
    const kinds = new Set(layout.regions.filter((region) => inside(region, point)).map((region) => region.kind));
    const outside = point.x < 0 || point.y < 0 || point.x > drawing.width || point.y > drawing.height;
    grid.map.push(kinds.has('wall') ? 100 : outside || kinds.has('unknown') ? -1 : 0);
    grid.mask.push(kinds.has('keepout') ? 100 : 0);
  }
  return grid;
}

/** Pixel values that stay on their side of the thresholds written beside them. */
const pixels = new Map([[0, 254], [100, 0], [-1, 128]]);
export const thresholds = { occupied: 0.65, free: 0.25 };
export function mapFiles(grid: Grid, values: number[], name: string): { pgm: Uint8Array; yaml: string } {
  const header = new TextEncoder().encode(`P5\n${grid.width} ${grid.height}\n255\n`);
  const pgm = new Uint8Array(header.length + values.length); pgm.set(header);
  values.forEach((value, index) => { pgm[header.length + (grid.height - 1 - Math.floor(index / grid.width)) * grid.width + index % grid.width] = pixels.get(value)!; });
  return { pgm, yaml: `image: ${name}.pgm\nmode: trinary\nresolution: ${grid.resolution}\norigin: [${grid.origin.x}, ${grid.origin.y}, 0]\nnegate: 0\noccupied_thresh: ${thresholds.occupied}\nfree_thresh: ${thresholds.free}\n` };
}
/** Reads a map back the way map_server's trinary mode does. */
export function readMap(pgm: Uint8Array, yaml: string): number[] {
  const [, width, height] = /^P5\n(\d+) (\d+)\n255\n/u.exec(new TextDecoder('latin1').decode(pgm.subarray(0, 40)))!.map(Number) as [number, number, number];
  const setting = (name: string) => Number(new RegExp(`^${name}: (.+)$`, 'mu').exec(yaml)![1]);
  const start = pgm.length - width * height;
  return Array.from({ length: width * height }, (_, index) => {
    const occupied = (255 - pgm[start + (height - 1 - Math.floor(index / width)) * width + index % width]!) / 255;
    return occupied > setting('occupied_thresh') ? 100 : occupied < setting('free_thresh') ? 0 : -1;
  });
}

/** Cells of the grid that a rectangle with this pose touches. Null: part of it is outside the map. */
function footprint(grid: Grid, robot: Robot, pose: Pose): number[] | null {
  const [cos, sin, step] = [Math.cos(pose.heading), Math.sin(pose.heading), grid.resolution / 2]; const cells = new Set<number>();
  const along = Math.max(1, Math.ceil(robot.length / step)); const across = Math.max(1, Math.ceil(robot.width / step));
  for (let i = 0; i <= along; i += 1) for (let j = 0; j <= across; j += 1) {
    const [u, v] = [(i / along - 0.5) * robot.length, (j / across - 0.5) * robot.width];
    const x = Math.floor((pose.x + cos * u - sin * v - grid.origin.x) / grid.resolution); const y = Math.floor((pose.y + sin * u + cos * v - grid.origin.y) / grid.resolution);
    if (x < 0 || y < 0 || x >= grid.width || y >= grid.height) return null;
    cells.add(y * grid.width + x);
  }
  return [...cells];
}

/** Every pose of a path is checked with the whole robot, not its centre line. */
export function pathFits(grid: Grid, robot: Robot, path: Pose[]) { return path.every((pose) => footprint(grid, robot, pose)?.every((cell) => grid.map[cell] === 0 && grid.mask[cell] === 0) ?? false); }

/** Stand-in for a planner: a grid search that keeps the robot's outer circle clear, so it can turn anywhere. It is not Nav2. */
export function fakePlan({ grid, start, goal, robot }: FloorInput): FakeResult<Pose> {
  const end = (result: PlanResult, samples: Pose[] = []): FakeResult<Pose> => ({ samples, outcome: result === 'path' ? 'passed' : result === 'unsupported' ? 'error' : 'failed', reason: result });
  if (robot.drive !== 'differential') return end('unsupported');
  const { width, height, resolution, origin } = grid; const radius = Math.hypot(robot.length, robot.width) / 2;
  const reach = Math.ceil(radius / resolution) + 1; const near: Point[] = [];
  for (let y = -reach; y <= reach; y += 1) for (let x = -reach; x <= reach; x += 1) if (Math.hypot(Math.max(0, Math.abs(x) - 1), Math.max(0, Math.abs(y) - 1)) * resolution < radius) near.push({ x, y });
  const worst = (cell: number): 'free' | 'unknown' | 'blocked' => {
    let state: 'free' | 'unknown' = 'free';
    for (const { x, y } of near) {
      const [cx, cy] = [cell % width + x, Math.floor(cell / width) + y];
      const value = cx < 0 || cy < 0 || cx >= width || cy >= height ? -1 : grid.mask[cy * width + cx] === 100 ? 100 : grid.map[cy * width + cx]!;
      if (value === 100) return 'blocked'; if (value === -1) state = 'unknown';
    }
    return state;
  };
  const cellOf = ({ x, y }: Point) => { const [cx, cy] = [Math.floor((x - origin.x) / resolution), Math.floor((y - origin.y) / resolution)]; return cx < 0 || cy < 0 || cx >= width || cy >= height ? -1 : cy * width + cx; };
  const states = Array.from({ length: width * height }, (_, cell) => worst(cell));
  const [from, to] = [cellOf(start), cellOf(goal)];
  if (from < 0 || to < 0 || states[from] === 'blocked' || states[to] === 'blocked') return end('collision');
  const search = (allowUnknown: boolean): number[] | null => {
    const cost = new Float64Array(width * height).fill(Infinity); const previous = new Int32Array(width * height).fill(-1); const buckets: number[][] = [[from]]; cost[from] = 0;
    // Costs are tenths of a cell: 10 straight, 14 diagonal, so one bucket per cost keeps the search ordered.
    for (let at = 0; at < buckets.length; at += 1) for (const cell of buckets[at] ?? []) {
      if (cost[cell] !== at) continue;
      if (cell === to) { const path = [cell]; while (previous[path[0]!]! >= 0) path.unshift(previous[path[0]!]!); return path; }
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const [x, y] = [cell % width + dx, Math.floor(cell / width) + dy]; const next = y * width + x;
        if ((!dx && !dy) || x < 0 || y < 0 || x >= width || y >= height || !(states[next] === 'free' || (allowUnknown && states[next] === 'unknown'))) continue;
        const total = at + (dx && dy ? 14 : 10); if (total < cost[next]!) { cost[next] = total; previous[next] = cell; (buckets[total] ??= []).push(next); }
      }
    }
    return null;
  };
  const cells = states[from] === 'free' && states[to] === 'free' ? search(false) : null;
  if (!cells) return end(search(true) ? 'unknown-area' : 'no-path');
  const points = [start, ...cells.slice(1, -1).map((cell) => ({ x: origin.x + (cell % width + 0.5) * resolution, y: origin.y + (Math.floor(cell / width) + 0.5) * resolution })), goal];
  return end('path', points.map((point, index) => { const [a, b] = index + 1 < points.length ? [point, points[index + 1]!] : [points[index - 1] ?? point, point]; return { ...point, heading: Math.atan2(b.y - a.y, b.x - a.x) }; }));
}

export const createFloorRunner = (stepMs = 2) => createFakeRunner<FloorInput, Pose>({ id: 'fake-planner', version: '1', stepMs, simulate: fakePlan });

export const pathLength = (run: FloorRun) => run.samples.reduce((total, { data }, index) => total + (index ? Math.hypot(data.x - run.samples[index - 1]!.data.x, data.y - run.samples[index - 1]!.data.y) : 0), 0);
/** What differs between two runs' conditions. Only the layout should, for a fair comparison. */
export function conditionChanges(a: FloorInput, b: FloorInput): Array<'calibration' | 'goal' | 'robot' | 'resolution'> {
  const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
  return [...(!same(a.transform, b.transform) ? ['calibration' as const] : []), ...(!same([a.start, a.goal], [b.start, b.goal]) ? ['goal' as const] : []), ...(!same(a.robot, b.robot) ? ['robot' as const] : []), ...(a.grid.resolution !== b.grid.resolution ? ['resolution' as const] : [])];
}
export function regionChanges(a: Layout, b: Layout): Array<{ name: string; change: 'added' | 'removed' | 'changed' }> {
  const shape = ({ kind, from, to }: Region) => JSON.stringify([kind, from, to]);
  return [...a.regions.flatMap((region): Array<{ name: string; change: 'removed' | 'changed' }> => { const other = b.regions.find((item) => item.id === region.id); return !other ? [{ name: region.name, change: 'removed' }] : shape(other) !== shape(region) ? [{ name: other.name, change: 'changed' }] : []; }),
    ...b.regions.filter((region) => !a.regions.some((item) => item.id === region.id)).map((region) => ({ name: region.name, change: 'added' as const }))];
}

const fail = (name: string): never => { throw new Error(`The file has no valid ${name}.`); };
const record = (value: unknown, name: string) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail(name);
const text = (value: unknown, name: string, max = 200) => typeof value === 'string' && value.length <= max ? value : fail(name);
const number = (value: unknown, name: string) => typeof value === 'number' && Number.isFinite(value) ? value : fail(name);
const list = <T>(value: unknown, name: string, max: number, read: (item: unknown) => T): T[] => Array.isArray(value) && value.length <= max ? value.map(read) : fail(name);
const oneOf = <T extends string>(value: unknown, options: readonly T[], name: string): T => options.includes(value as T) ? value as T : fail(name);
const point = (value: unknown, name = 'position'): Point => { const item = record(value, name); return { x: number(item.x, name), y: number(item.y, name) }; };
const parseLayout = (value: unknown): Layout => { const item = record(value, 'layout'); return { id: text(item.id, 'layout'), name: text(item.name, 'layout'), revision: number(item.revision, 'layout'), regions: list(item.regions, 'areas', 2000, (area) => { const region = record(area, 'area'); return { id: text(region.id, 'area'), name: text(region.name, 'area'), kind: oneOf(region.kind, ['wall', 'keepout', 'unknown'], 'area kind'), from: point(region.from), to: point(region.to) }; }) }; };
const parseRobot = (value: unknown): Robot => { const item = record(value, 'robot'); return { name: text(item.name, 'robot'), length: number(item.length, 'robot size'), width: number(item.width, 'robot size'), drive: oneOf(item.drive, ['differential', 'ackermann'], 'drive') }; };
export function parseFloorDocument(value: unknown): FloorDocument {
  const item = record(value, 'document'); const calibration = record(item.calibration, 'calibration');
  return {
    name: text(item.name, 'name'), svg: text(item.svg, 'drawing', 5_000_000), layouts: list(item.layouts, 'layouts', 50, parseLayout), start: item.start === null ? null : point(item.start), goal: item.goal === null ? null : point(item.goal), robot: parseRobot(item.robot), resolution: number(item.resolution, 'resolution'),
    calibration: { revision: number(calibration.revision, 'calibration'), unit: oneOf(calibration.unit, ['m', 'cm', 'mm'], 'unit'), checkMetres: calibration.checkMetres === null ? null : number(calibration.checkMetres, 'check distance'), points: list(calibration.points, 'calibration points', 100, (entry) => { const pair = record(entry, 'calibration point'); return { drawing: point(pair.drawing), floor: point(pair.floor) }; }) },
  };
}
export function parseFloorInput(value: unknown): FloorInput {
  const item = record(value, 'run input'); const grid = record(item.grid, 'map'); const transform = record(item.transform, 'calibration');
  const parsed = { resolution: number(grid.resolution, 'map'), width: number(grid.width, 'map'), height: number(grid.height, 'map'), origin: point(grid.origin, 'map'), map: list(grid.map, 'map', maxCells, (cell) => number(cell, 'map')), mask: list(grid.mask, 'map', maxCells, (cell) => number(cell, 'map')) };
  if (parsed.map.length !== parsed.width * parsed.height || parsed.mask.length !== parsed.map.length) fail('map');
  return { layout: parseLayout(item.layout), robot: parseRobot(item.robot), start: point(item.start), goal: point(item.goal), grid: parsed, transform: { scale: number(transform.scale, 'calibration'), rotation: number(transform.rotation, 'calibration'), dx: number(transform.dx, 'calibration'), dy: number(transform.dy, 'calibration') } };
}
export function parsePose(value: unknown): Pose { return { ...point(value, 'pose'), heading: number(record(value, 'pose').heading, 'pose') }; }
