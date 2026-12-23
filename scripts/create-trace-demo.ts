/**
 * Writes the made-up logs of a virtual two-axis pen plotter used by `?view=trace`.
 * `npx tsx scripts/create-trace-demo.ts` rewrites public/demos/trace-*; `--large 60000 out.jsonl` writes one long log.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deflateSync, crc32 } from 'node:zlib';

const mm = 0.5; const period = 40; const speed = 40;
export const traceSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 160"><rect id="paper" width="240" height="160" fill="#fff"/><g fill="none" stroke="#c9c8c1" stroke-width="2"><rect id="frame" x="20" y="20" width="200" height="120"/><circle id="circle" cx="120" cy="75" r="40"/><path id="baseline" d="M80 128 L160 128"/></g></svg>`;
type Point = [number, number];
type Operation = { id: string; elementId: string; kind: 'draw' | 'travel'; plan: Point[] };
const arc = (from: number, to: number): Point[] => Array.from({ length: 33 }, (_, index) => { const angle = from + (to - from) * index / 32; return [round(60 + 20 * Math.cos(angle)), round(37.5 + 20 * Math.sin(angle))]; });
const round = (value: number) => Math.round(value * 1000) / 1000;
export const operations: Operation[] = [
  { id: 'op-1', elementId: '', kind: 'travel', plan: [[0, 0], [10, 10]] },
  { id: 'op-2', elementId: 'frame', kind: 'draw', plan: [[10, 10], [110, 10], [110, 70], [10, 70], [10, 10]] },
  { id: 'op-3', elementId: '', kind: 'travel', plan: [[10, 10], [80, 37.5]] },
  { id: 'op-4', elementId: 'circle', kind: 'draw', plan: arc(0, Math.PI) },
  { id: 'op-5', elementId: 'circle', kind: 'draw', plan: arc(Math.PI, 2 * Math.PI) },
  { id: 'op-6', elementId: '', kind: 'travel', plan: [[80, 37.5], [40, 64]] },
  { id: 'op-7', elementId: 'baseline', kind: 'draw', plan: [[40, 64], [80, 64]] },
];

function along(plan: Point[], distance: number): { point: Point; done: boolean } {
  let left = distance;
  for (let index = 1; index < plan.length; index += 1) {
    const [a, b] = [plan[index - 1]!, plan[index]!]; const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (left < length) return { point: [a[0] + (b[0] - a[0]) * left / length, a[1] + (b[1] - a[1]) * left / length], done: false };
    left -= length;
  }
  return { point: plan.at(-1)!, done: true };
}

/** An uncompressed grey PNG of what is drawn so far, so the bytes don't depend on the zlib version. */
function picture(drawn: Point[]): string {
  const [width, height] = [60, 40]; const rows = Buffer.alloc((width + 1) * height, 235);
  for (let y = 0; y < height; y += 1) rows[y * (width + 1)] = 0;
  for (const [x, y] of drawn) { const column = Math.round(x / 2); const row = Math.round(y / 2); if (column >= 0 && column < width && row >= 0 && row < height) rows[row * (width + 1) + 1 + column] = 60; }
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]); const size = Buffer.alloc(4); size.writeUInt32BE(data.length); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc32(body)); return Buffer.concat([size, body, sum]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8;
  return `data:image/png;base64,${Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows, { level: 0 })), chunk('IEND', Buffer.alloc(0))]).toString('base64')}`;
}

type Fn = 'travel_step' | 'draw_step' | 'sensor_read' | 'sensor_wait' | 'fault_stop';
type Line = [bytes: string, text: string, source: string | null];
const firmware = {
  'fw-1.0': { buildId: 'fixture-10a4c7e2', at: { travel_step: 0x08001a00, draw_step: 0x08001a40, sensor_read: 0x08001a80, sensor_wait: 0x08001ac0, fault_stop: 0x08001b00 } },
  'fw-1.1': { buildId: 'fixture-11d95b03', at: { travel_step: 0x08001a00, draw_step: 0x08001a40, sensor_read: 0x08001a70, sensor_wait: 0x08001aa0, fault_stop: 0x08001ae0 } },
} as const;
const code: Record<Fn, Line[]> = {
  travel_step: [['b5 10', 'push {r4, lr}', 'motion.c:4'], ['f0 00 f8 3e', 'bl sensor_read', 'motion.c:5'], ['60 20', 'str r0, [r4]', null], ['bd 10', 'pop {r4, pc}', 'motion.c:6']],
  draw_step: [['b5 10', 'push {r4, lr}', 'motion.c:9'], ['f0 00 f8 1e', 'bl sensor_read', 'motion.c:10'], ['28 00', 'cmp r0, #0', 'motion.c:11'], ['d0 02', 'beq sensor_wait', 'motion.c:11'], ['60 60', 'str r0, [r4, #4]', null], ['bd 10', 'pop {r4, pc}', 'motion.c:12']],
  sensor_read: [['48 02', 'ldr r0, [pc, #8]', 'sensor.c:2'], ['68 00', 'ldr r0, [r0]', 'sensor.c:2'], ['47 70', 'bx lr', 'sensor.c:3']],
  sensor_wait: [['34 01', 'adds r4, #1', 'sensor.c:7'], ['2c 03', 'cmp r4, #3', 'sensor.c:8'], ['d2 1c', 'bcs fault_stop', 'sensor.c:8']],
  fault_stop: [['b6 72', 'cpsid i', 'fault.c:3'], ['20 00', 'movs r0, #0', 'fault.c:4'], ['60 08', 'str r0, [r1]', 'fault.c:4'], ['e7 fe', 'b .', 'fault.c:5']],
};
const sources = {
  'motion.c': ['#include "motion.h"', '', 'void travel_step(void) {', '  enter();', '  last = sensor_read();', '}', '', 'void draw_step(void) {', '  enter();', '  int mm = sensor_read();', '  if (!mm) return sensor_wait();', '  step_to(mm); }'],
  'sensor.c': ['int sensor_read(void) {', '  return *DISTANCE;', '}', '', 'static int misses;', 'void sensor_wait(void) {', '  misses += 1;', '  if (misses >= 3) fault_stop();', '}'],
};
const width = (bytes: string) => bytes.split(' ').length;
const address = (base: number, lines: Line[], index: number) => `0x${(base + lines.slice(0, index).reduce((sum, [bytes]) => sum + width(bytes), 0)).toString(16).padStart(8, '0')}`;

export function createListing(version: keyof typeof firmware, stripped = false) {
  const { buildId, at } = firmware[version]; const names = Object.keys(code) as Fn[];
  return {
    kind: 'astra-listing', version: 1, name: `${version}${stripped ? ' stripped' : ''}`, buildId, madeUp: true,
    functions: stripped ? [] : names.map((name) => ({ name, from: address(at[name], code[name], 0), to: address(at[name], code[name], code[name].length) })),
    instructions: names.flatMap((name) => code[name].map(([bytes, text, source], index) => ({ pc: address(at[name], code[name], index), bytes, text: stripped ? text.replace(/(bl|beq|bcs) (\w+)/u, (_, op: string, target: Fn) => `${op} ${address(at[target], code[target], 0)}`) : text, ...(source && !stripped ? { source } : {}) }))),
    // fault.c is left out on purpose: a source that can't be shown.
    sources: stripped ? {} : sources,
  };
}

/** `stopped`: the paper sensor goes quiet halfway round the circle, records are lost and the clock slips once. */
export function createTrace(options: { stopped?: boolean; repeat?: number } = {}): string {
  const { stopped = false } = options; const version = stopped ? 'fw-1.1' : 'fw-1.0'; const { buildId, at } = firmware[version];
  const shift = stopped ? 0.35 : 0; const lines: string[] = []; const drawn: Point[] = [];
  let tick = 0; let pcs = 0; let slip = 0; let misses = 0; let ended = false; let pictures = 0;
  const all = Array.from({ length: options.repeat ?? 1 }, (_, round) => operations.map((item) => round ? { ...item, id: `${item.id}-${round + 1}` } : item)).flat();
  const execute = (name: Fn, t: number | null) => code[name].forEach((_, index) => {
    const n = pcs; pcs += 1;
    if (stopped && n >= 700 && n < 760) return;
    lines.push(JSON.stringify({ k: 'i', n, pc: address(at[name], code[name], index), ...(index === 0 && t !== null ? { t } : {}) }));
  });
  for (const operation of all) {
    for (let step = 0; !ended; step += 1) {
      const { point, done } = along(operation.plan, step * speed * period / 1000);
      if (stopped && tick === 150) slip = -120;
      const t = tick * period + slip; const quiet = stopped && operation.id === 'op-5' && step >= 15;
      const x = round(point[0] + shift + Math.sin(tick * 1.7) * 0.05); const y = round(point[1] - shift / 2 + Math.cos(tick * 1.3) * 0.05);
      if (!(stopped && tick >= 90 && tick < 100)) lines.push(JSON.stringify({ k: 'm', n: tick, t, x, y, op: operation.id }));
      lines.push(JSON.stringify({ k: 's', n: tick, t, id: 'distance', value: quiet ? null : round(12 + Math.sin(tick * 0.9) * 0.2) }));
      if (operation.kind === 'draw') drawn.push([x, y]);
      if (pictures < 50 && tick % 60 === 59) { lines.push(JSON.stringify({ k: 'c', n: pictures, t: t + 35, clock: 'camera', image: picture(drawn) })); pictures += 1; }
      if (quiet) { misses += 1; execute('sensor_wait', t); if (misses === 3) { execute('fault_stop', t); for (let index = 0; index < 8; index += 1) { lines.push(JSON.stringify({ k: 'i', n: pcs, pc: address(at.fault_stop, code.fault_stop, 3) })); pcs += 1; } ended = true; } } else { execute(operation.kind === 'draw' ? 'draw_step' : 'travel_step', t); execute('sensor_read', null); }
      tick += 1;
      if (done) break;
    }
    if (ended) break;
  }
  const header = {
    kind: 'astra-trace', version: 1, runId: stopped ? 'demo-stopped' : 'demo-normal', name: stopped ? 'plotter-stopped' : 'plotter-normal', madeUp: true, svg: traceSvg, mmPerUnit: mm,
    versions: { scene: 'scene-1', calibration: stopped ? 'cal-4' : 'cal-3', firmware: version }, buildId, periodMs: period, records: lines.length,
    clocks: [{ id: 'mcu', offsetMs: 0, errorMs: 0 }, { id: 'camera', offsetMs: 35, errorMs: stopped ? 60 : 10 }], sensors: [{ id: 'distance', unit: 'mm', clock: 'mcu' }], operations: all,
  };
  return `${[JSON.stringify(header), ...lines, JSON.stringify({ k: 'end', records: lines.length, outcome: stopped ? 'stopped' : 'completed', reason: stopped ? 'fault_stop' : '' })].join('\n')}\n`;
}

export const traceFixtures = () => ({
  'trace-normal.jsonl': createTrace(), 'trace-stopped.jsonl': createTrace({ stopped: true }),
  'trace-fw-1.0.listing.json': `${JSON.stringify(createListing('fw-1.0'), null, 1)}\n`, 'trace-fw-1.1.listing.json': `${JSON.stringify(createListing('fw-1.1'), null, 1)}\n`,
  'trace-fw-1.1-stripped.listing.json': `${JSON.stringify(createListing('fw-1.1', true), null, 1)}\n`,
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--large') writeFileSync(process.argv[4]!, createTrace({ repeat: Math.ceil(Number(process.argv[3]) / 3300) }));
  else for (const [name, text] of Object.entries(traceFixtures())) writeFileSync(new URL(`../public/demos/${name}`, import.meta.url), text);
}
