import assert from 'node:assert/strict';
import test from 'node:test';
import { calibrate, conditionChanges, createFloorRunner, fakePlan, mapFiles, parseFloorDocument, parseFloorInput, parsePose, pathFits, rasterize, readMap, regionChanges, toDrawing, toFloor, type Calibration, type FloorInput, type Layout, type Region, type Robot } from './floor/floor';
import { readRunFile, RunBook, writeRunFile } from './runs/runs';

const pair = (dx: number, dy: number, x: number, y: number) => ({ drawing: { x: dx, y: dy }, floor: { x, y } });
const calibration = (points: Calibration['points'], patch: Partial<Calibration> = {}): Calibration => ({ revision: 1, unit: 'm', points, checkMetres: null, ...patch });
const region = (id: string, kind: Region['kind'], x: number, y: number, width: number, height: number): Region => ({ id, name: id, kind, from: { x, y }, to: { x: x + width, y: y + height } });
const layout = (...regions: Region[]): Layout => ({ id: 'a', name: 'A', revision: 1, regions });
const robot: Robot = { name: 'cart', length: 0.8, width: 0.5, drive: 'differential' };
const plain = { scale: 0.1, rotation: 0, dx: 0, dy: 10 };
const input = (areas: Region[], patch: Partial<FloorInput> = {}): FloorInput => ({ layout: layout(...areas), transform: plain, grid: rasterize(layout(...areas), plain, { width: 100, height: 100 }, 0.25), start: { x: 1.1, y: 5.1 }, goal: { x: 8.9, y: 5.1 }, robot, ...patch });

test('three measured points give the scale, rotation and offset, and wrong ones are named', () => {
  const good = [pair(0, 100, 10, 20), pair(100, 100, 10, 30), pair(0, 0, 0, 20)];
  const { transform, residual, problems } = calibrate(calibration(good));
  assert.deepEqual(problems, []); assert.ok(residual < 1e-9);
  assert.ok(Math.abs(transform!.rotation - Math.PI / 2) < 1e-9 && Math.abs(transform!.scale - 0.1) < 1e-9);
  const back = toDrawing(transform!, toFloor(transform!, { x: 37, y: 61 }));
  assert.ok(Math.hypot(back.x - 37, back.y - 61) < 1e-9);
  const run = (points: Calibration['points'], patch = {}) => { const result = calibrate(calibration(points, patch)); return [result.problems, Boolean(result.transform)]; };
  assert.deepEqual(run(good.slice(0, 1)), [['too-few'], false]);
  assert.deepEqual(run(good.slice(0, 2)), [['unchecked'], true]);
  assert.deepEqual(run([good[0]!, good[0]!]), [['same-place'], false]);
  assert.deepEqual(run([pair(0, 100, 10, 20), pair(100, 100, 10, 30), pair(0, 0, 20, 20)]), [['flipped'], false]);
  assert.deepEqual(run([...good.slice(0, 2), pair(0, 0, 4, 27)]), [['residual'], false]);
  assert.deepEqual(run(good, { unit: 'mm', checkMetres: 10 }), [['unit'], false]);
  assert.deepEqual(run(good, { checkMetres: 10 }), [[], true]);
});

test('a drawing turned by 90 degrees lands in the cells Nav2 reads, with map and mask apart', () => {
  // The case described in the issue: 3 × 2 cells of 0.5 m, turned counter-clockwise around (10, 20).
  const turned = { scale: 0.5, rotation: Math.PI / 2, dx: 10 - 1, dy: 20 };
  const near = toFloor(turned, { x: 0, y: 2 }); assert.ok(Math.hypot(near.x - 10, near.y - 20) < 1e-9);
  const grid = rasterize(layout(region('w', 'wall', 0.1, 0.1, 0.8, 0.8), region('u', 'unknown', 1.1, 0.1, 0.8, 0.8), region('k', 'keepout', 2.1, 1.1, 0.8, 0.8)), turned, { width: 3, height: 2 }, 0.5);
  assert.deepEqual([grid.width, grid.height, grid.origin], [2, 3, { x: 9, y: 20 }]);
  assert.deepEqual(grid.map, [100, 0, -1, 0, 0, 0]);
  assert.deepEqual(grid.mask, [0, 0, 0, 0, 0, 100]);
  const map = mapFiles(grid, grid.map, 'map'); const mask = mapFiles(grid, grid.mask, 'keepout');
  assert.match(map.yaml, /origin: \[9, 20, 0\]/);
  assert.deepEqual([readMap(map.pgm, map.yaml), readMap(mask.pgm, mask.yaml)], [grid.map, grid.mask], 'unknown cells do not come back as free');
});

test('the planner tells path, no path, unknown area, collision and unsupported apart, using the whole robot', () => {
  const gap = (size: number) => [region('w1', 'wall', 48, 0, 4, 50 - size / 2), region('w2', 'wall', 48, 50 + size / 2, 4, 50 - size / 2)];
  const wide = fakePlan(input(gap(24)));
  assert.equal(wide.reason, 'path');
  assert.ok(pathFits(input(gap(24)).grid, robot, wide.samples));
  assert.equal(fakePlan(input(gap(6))).reason, 'no-path', 'a centre line fits through 0.6 m, the robot does not');
  assert.equal(fakePlan(input([region('u', 'unknown', 48, 0, 4, 100)])).reason, 'unknown-area');
  assert.equal(fakePlan(input([region('k', 'keepout', 48, 0, 4, 100)])).reason, 'no-path');
  assert.equal(fakePlan(input([region('w', 'wall', 85, 45, 8, 8)])).reason, 'collision');
  assert.deepEqual([fakePlan(input([], { robot: { ...robot, drive: 'ackermann' } })).outcome, fakePlan(input([], { robot: { ...robot, drive: 'ackermann' } })).reason], ['error', 'unsupported']);
});

test('a saved floor keeps its areas and old results keep the layout they were planned for', async () => {
  const book = new RunBook(createFloorRunner(0));
  await book.start(input([region('w', 'wall', 48, 0, 4, 30)]), { calibration: '1' }, 'old');
  for (let index = 0; index < 500 && book.get('old')!.status !== 'passed'; index += 1) await new Promise((resolve) => setTimeout(resolve, 2));
  const document = { name: 'Floor', svg: '<svg/>', calibration: calibration([pair(0, 0, 0, 0)]), layouts: [layout(region('w', 'wall', 0, 0, 1, 1), region('k', 'keepout', 1, 1, 2, 2))], start: { x: 1, y: 2 }, goal: null, robot, resolution: 0.25 };
  const file = await readRunFile(writeRunFile('astra-floor', document, book.records), 'astra-floor', { document: parseFloorDocument, input: parseFloorInput, sample: parsePose });
  assert.deepEqual(file.document, document);
  assert.deepEqual(file.runs[0]!.manifest.input.layout.regions[0]!.to, { x: 52, y: 30 });
  assert.deepEqual(regionChanges(file.runs[0]!.manifest.input.layout, document.layouts[0]!), [{ name: 'w', change: 'changed' }, { name: 'k', change: 'added' }]);
  assert.deepEqual(conditionChanges(input([]), input([], { goal: { x: 2, y: 2 } })), ['goal']);
});
