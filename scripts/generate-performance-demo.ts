/** Writes the made-up reports of `?view=performance`. Run: npx tsx scripts/generate-performance-demo.ts */
import { readFile, writeFile } from 'node:fs/promises';
import { writeReport, type Conditions, type Method, type ReportHeader, type WorkUnit } from '../src/performance/performance';
import { digest } from '../src/runs/runs';

const folder = new URL('../public/demos/', import.meta.url);
const drawing = await digest(await readFile(new URL('performance-part.svg', folder), 'utf8'));
const base: Conditions = { cpu: 'cortex-m7', isa: 'armv7e-m', compiler: 'clang 19.1.0', flags: '-O2', build: 'release', runtime: 'bare metal, cache on', numeric: 'float32', repetitions: 30, tolerance: 0.1, errorUnit: 'drawing unit' };
type Plan = { id: string; label: string; elements: string[]; ns: number; bytes: number; error: number; mapping?: WorkUnit['mapping']; cycles: number | null };
const hatch = Array.from({ length: 6 }, (_, index) => `hatch-${index + 1}`);
const flatten: Plan[] = [
  { id: 'flatten/dense-curve', label: 'dense-curve', elements: ['dense-curve'], ns: 48_200, bytes: 1184, error: 0.021, cycles: 212 },
  { id: 'flatten/wave', label: 'wave', elements: ['wave'], ns: 21_400, bytes: 1184, error: 0.018, cycles: 212 },
  { id: 'flatten/bore', label: 'bore', elements: ['bore'], ns: 12_900, bytes: 864, error: 0.012, cycles: 148 },
  { id: 'flatten/slot', label: 'slot', elements: ['slot'], ns: 14_300, bytes: 864, error: 0.016, mapping: 'estimated', cycles: null },
  { id: 'flatten/outline', label: 'outline', elements: ['outline'], ns: 6_100, bytes: 864, error: 0.009, cycles: 148 },
];
const transform: Plan[] = [
  { id: 'transform/hatch', label: 'hatch ×6', elements: hatch, ns: 3_900, bytes: 312, error: 0.001, mapping: 'batch', cycles: 34 },
  { id: 'transform/dense-curve', label: 'dense-curve', elements: ['dense-curve'], ns: 2_600, bytes: 312, error: 0.001, cycles: 34 },
  { id: 'transform/wave', label: 'wave', elements: ['wave'], ns: 1_500, bytes: 312, error: 0.001, cycles: 34 },
];
const code = (fixed: boolean) => (fixed
  ? ['ldr r3, [r0], #4', 'smlad r4, r3, r1, r5', 'ssat r4, #16, r4, asr #15', 'strh r4, [r2], #2', 'subs r6, #1', 'bne 0x8001a40']
  : ['vldmia r0!, {s0-s1}', 'vmul.f32 s4, s0, s2', 'vfma.f32 s4, s1, s3', 'vstmia r1!, {s4}', 'subs r3, #1', 'bne 0x8001a40']).map((line, index) => ({ address: `0x${(0x8001a40 + index * 4).toString(16)}`, text: line }));
type Edit = Partial<Record<string, Partial<WorkUnit>>>;
async function write(file: string, name: string, method: Method, options: { conditions?: Partial<Conditions>; speed?: number; error?: number; fixed?: boolean; input?: string; skip?: string[]; edit?: Edit; seed: number; implementation: string; tool: string }) {
  const units = [...flatten.map((plan) => ({ ...plan, kernel: 'flatten' })), ...transform.map((plan) => ({ ...plan, kernel: 'transform' }))].filter(({ id }) => !options.skip?.includes(id));
  const conditions = { ...base, ...options.conditions };
  const records = await Promise.all(units.map(async (plan, index) => ({
    id: plan.id, label: plan.label, kernel: plan.kernel, elementIds: plan.elements, mapping: plan.mapping ?? 'element', mappingMethod: plan.mapping === 'batch' ? 'one timer around the batch' : plan.mapping === 'estimated' ? 'shared by point count' : 'one timer per element',
    // Each run is a little slower than the best one, and a few are much slower.
    times: method === 'static' ? null : Array.from({ length: conditions.repetitions }, (_, run) => { const noise = Math.abs(Math.sin((run + 1) * 12.9898 * (index + options.seed))); return Math.round(plan.ns * (options.speed ?? 1) * (1 + noise * 0.05 + (run % 13 === 7 ? 0.22 : 0))); }),
    failures: 0, codeBytes: Math.round(plan.bytes * (options.fixed ? 0.72 : conditions.flags === '-Os' ? 0.8 : 1)), error: method === 'static' ? null : { max: Math.round(plan.error * (options.error ?? 1) * 1000) / 1000, mean: Math.round(plan.error * (options.error ?? 1) * 300) / 1000 },
    outputDigest: method === 'static' ? '' : (await digest(`${name} ${plan.id}`)).slice(0, 16), fn: `${plan.kernel}_${options.fixed ? 'q15' : 'f32'}`, code: code(options.fixed ?? false),
    analysis: { tool: 'llvm-mca 19.1.0', cpu: conditions.cpu, cycles: plan.cycles === null ? null : Math.round(plan.cycles * (options.fixed ? 0.6 : 1)) },
    ...options.edit?.[plan.id],
  } satisfies Parameters<typeof writeReport>[1][number])));
  const header: Omit<ReportHeader, 'units'> = { kind: 'astra-performance-report', version: 1, name, fake: true, method, timeUnit: 'ns', implementation: { name: options.implementation, revision: 'example-1' }, conditions, input: { name: 'performance-part.svg', digest: options.input ?? drawing }, source: { tool: options.tool, reference: `example/raw/${file}.csv`, digest: await digest(`${name} raw`) } };
  await writeFile(new URL(`performance-${file}.perf.jsonl`, folder), await writeReport(header, records));
}
await write('baseline', 'float32 -O2', 'hardware', { seed: 1, implementation: 'scalar float', tool: 'example-bench 1' });
await write('fixed-point', 'q15 SIMD', 'hardware', { seed: 2, implementation: 'SIMD fixed point', tool: 'example-bench 1', fixed: true, speed: 0.58, error: 3, conditions: { numeric: 'q15' }, edit: { 'flatten/dense-curve': { error: { max: 0.34, mean: 0.08 } }, 'flatten/bore': { times: null, failures: 30, error: null, outputDigest: '' }, 'transform/wave': { times: null, error: null } } });
await write('size', 'float32 -Os', 'hardware', { seed: 3, implementation: 'scalar float', tool: 'example-bench 1', speed: 1.02, conditions: { flags: '-Os' } });
await write('emulated', 'q15 SIMD, emulator', 'virtual', { seed: 4, implementation: 'SIMD fixed point', tool: 'example-emulator 1', fixed: true, speed: 0.3, error: 3, conditions: { numeric: 'q15', runtime: 'emulator, virtual time' } });
await write('older-drawing', 'float32, older drawing', 'hardware', { seed: 5, implementation: 'scalar float', tool: 'example-bench 1', speed: 0.7, input: await digest('an older drawing') });
await write('prediction', 'q15 SIMD, llvm-mca', 'static', { seed: 6, implementation: 'SIMD fixed point', tool: 'llvm-mca 19.1.0', fixed: true, conditions: { numeric: 'q15', repetitions: 0 }, skip: ['flatten/outline'], edit: { 'flatten/wave': { analysis: { tool: 'llvm-mca 19.1.0', cpu: 'cortex-m4', cycles: 90 } } } });
