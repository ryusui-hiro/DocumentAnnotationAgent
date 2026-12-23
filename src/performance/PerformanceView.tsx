import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Download, FolderOpen, ScanLine, Share2 } from 'lucide-react';
import { assetUrl } from '../runtime';
import { useI18n } from '../i18n';
import SvgStage, { type StageHandle } from '../runs/SvgStage';
import { digest, readRunFile, writeRunFile } from '../runs/runs';
import { prepareSvg } from '../widgets/svgDocument';
import '../widgets/widget-studio.css';
import '../runs/runs.css';
import { blobSource, cellOf, changeOf, compareConditions, comparisonHtml, conditionKeys, exceeds, formatChange, formatTime, parseComparison, ReportShelf, statsOf, unitFor, urlSource, type Block, type Cell, type Change, type ComparisonDocument, type Conditions, type Entry, type Layer, type Method, type Reason, type UnitRef, type WorkUnit } from './performance';
import './performance-view.css';

type Words = { ja: string; en: string; 'zh-CN': string };
type Subject = 'a' | 'b' | 'change';
const fileKind = 'astra-performance-comparison';
const firstUnits = 64;
const methodNames: Record<Method, Words> = { hardware: { ja: '実機測定', en: 'Timed on hardware', 'zh-CN': '实机测量' }, virtual: { ja: '仮想環境の時間', en: 'Virtual time', 'zh-CN': '虚拟环境时间' }, static: { ja: '静的予測', en: 'Static prediction', 'zh-CN': '静态预测' } };
const layerNames: Record<Layer, Words> = { time: { ja: '時間', en: 'Time', 'zh-CN': '时间' }, error: { ja: '誤差', en: 'Error', 'zh-CN': '误差' }, prediction: { ja: '予測', en: 'Predicted', 'zh-CN': '预测' } };
const subjectNames: Record<Subject, Words> = { a: { ja: '基準', en: 'Baseline', 'zh-CN': '基准' }, b: { ja: '候補', en: 'Candidate', 'zh-CN': '候选' }, change: { ja: '差', en: 'Change', 'zh-CN': '差异' } };
const reasonNames: Record<Reason, Words> = {
  'other-input': { ja: '別の入力', en: 'Other input', 'zh-CN': '其他输入' }, unmeasured: { ja: '未測定', en: 'Not measured', 'zh-CN': '未测量' }, 'not-loaded': { ja: '未読込', en: 'Not loaded', 'zh-CN': '未加载' }, damaged: { ja: '破損', en: 'Damaged', 'zh-CN': '已损坏' }, unreachable: { ja: '取得失敗', en: 'Couldn’t be read', 'zh-CN': '读取失败' },
  failed: { ja: '実行失敗', en: 'Run failed', 'zh-CN': '运行失败' }, missing: { ja: '値なし', en: 'No value', 'zh-CN': '无值' }, 'not-timed': { ja: '測定ではない', en: 'Not a measurement', 'zh-CN': '非测量' }, unsupported: { ja: '未対応のCPU', en: 'CPU not supported', 'zh-CN': '不支持的 CPU' }, 'other-cpu': { ja: '別CPUの解析', en: 'Analysed for another CPU', 'zh-CN': '其他 CPU 的分析' },
};
const conditionNames: Record<keyof Conditions, Words> = {
  cpu: { ja: 'CPU', en: 'CPU', 'zh-CN': 'CPU' }, isa: { ja: 'ISA', en: 'ISA', 'zh-CN': 'ISA' }, compiler: { ja: 'コンパイラ', en: 'Compiler', 'zh-CN': '编译器' }, flags: { ja: 'フラグ', en: 'Flags', 'zh-CN': '编译选项' }, build: { ja: 'ビルド', en: 'Build', 'zh-CN': '构建' }, runtime: { ja: '実行環境', en: 'Runtime', 'zh-CN': '运行环境' },
  numeric: { ja: '数値型', en: 'Number type', 'zh-CN': '数值类型' }, repetitions: { ja: '計測回数', en: 'Repetitions', 'zh-CN': '测量次数' }, tolerance: { ja: '許容誤差', en: 'Tolerance', 'zh-CN': '容许误差' }, errorUnit: { ja: '誤差の単位', en: 'Error unit', 'zh-CN': '误差单位' },
};
const blockNames: Record<Block, Words> = { 'same-report': { ja: '同じレポート', en: 'Same report', 'zh-CN': '同一报告' }, input: { ja: '入力が違う', en: 'Other input', 'zh-CN': '输入不同' }, method: { ja: '測定方法が違う', en: 'Other method', 'zh-CN': '测量方法不同' }, cpu: { ja: 'CPUが違う', en: 'Other CPU', 'zh-CN': 'CPU 不同' }, isa: { ja: 'ISAが違う', en: 'Other ISA', 'zh-CN': 'ISA 不同' }, errorUnit: { ja: '誤差の単位が違う', en: 'Other error unit', 'zh-CN': '误差单位不同' } };
const changeNames: Record<Extract<Change, { reason: string }>['reason'], Words> = { conditions: { ja: '比較できない', en: 'Can’t compare', 'zh-CN': '无法比较' }, granularity: { ja: '粒度が違う', en: 'Other granularity', 'zh-CN': '粒度不同' }, 'no-value': { ja: '値がそろわない', en: 'A value is missing', 'zh-CN': '数值不全' } };
const mappingNames: Record<WorkUnit['mapping'], Words> = { element: { ja: '要素ごと', en: 'One element', 'zh-CN': '单个元素' }, batch: { ja: '{n}要素まとめて', en: '{n} elements together', 'zh-CN': '{n} 个元素合计' }, estimated: { ja: '対応は推定', en: 'Estimated link', 'zh-CN': '对应为推定' } };
/** Light to dark. Predictions have their own hue, and so has virtual time, so neither looks like a measurement on hardware. */
const ramps: Record<Layer, [string, string]> = { time: ['#9cc3dd', '#0b3a66'], error: ['#e6c08a', '#7a3d06'], prediction: ['#c9b6e4', '#4b2a86'] };
const virtualRamp: [string, string] = ['#a9cfae', '#1d5a2b'];
const changeRamp = ['#1f6f66', '#c9c8c1', '#b4532a'] as const;
const mix = (from: string, to: string, share: number) => `#${[1, 3, 5].map((at) => Math.round(Number.parseInt(from.slice(at, at + 2), 16) * (1 - share) + Number.parseInt(to.slice(at, at + 2), 16) * share).toString(16).padStart(2, '0')).join('')}`;
const save = (text: string, name: string, type = 'application/json') => { const url = URL.createObjectURL(new Blob([text], { type })); const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
const drawable = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);

/** Compares two saved reports on the drawing they were made from: time, output error and predicted cycles, each by itself. */
export default function PerformanceView() {
  const { tr } = useI18n();
  const [svg, setSvg] = useState('');
  const [name, setName] = useState('');
  const [input, setInput] = useState('');
  const [keys, setKeys] = useState<[string, string]>(['', '']);
  const [kernel, setKernel] = useState('');
  const [elementId, setElementId] = useState('');
  const [layer, setLayer] = useState<Layer>('time');
  const [subject, setSubject] = useState<Subject>('b');
  const [error, setError] = useState('');
  const [ready, setReady] = useState(0);
  const [exporting, setExporting] = useState(false);
  const stage = useRef<StageHandle>(null);
  const picture = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const opening = useRef(0);
  const [shelf] = useState(() => new ReportShelf());
  const entries = useSyncExternalStore(shelf.subscribe, shelf.snapshot);
  useEffect(() => () => shelf.clear(), [shelf]);
  useEffect(() => { setReady((value) => value + 1); }, [svg]);

  const a = entries.find(({ key }) => key === keys[0]); const b = entries.find(({ key }) => key === keys[1]);
  const kernels = [...new Set([a, b].flatMap((entry) => entry?.header.units.map((unit) => unit.kernel) ?? []))];
  const step = kernels.includes(kernel) ? kernel : kernels[0] ?? '';
  const refsOf = (entry: Entry | undefined) => entry?.header.units.filter((ref) => ref.kernel === step) ?? [];
  const one = unitFor(a, step, elementId); const two = unitFor(b, step, elementId);
  useEffect(() => { for (const entry of [a, b]) if (entry) void shelf.load(entry.key, refsOf(entry).slice(0, firstUnits).map(({ id }) => id)); }, [shelf, a?.key, b?.key, step]);
  useEffect(() => { if (a && one) void shelf.load(a.key, [one.id]); if (b && two) void shelf.load(b.key, [two.id]); }, [shelf, a?.key, b?.key, one?.id, two?.id]);

  const parts = useMemo(() => {
    if (!svg) return { shapes: [] as Array<{ id: string; points: string }>, parents: new Map<string, string[]>() };
    try {
      const { root, elements } = prepareSvg(svg, new DOMParser()); const parents = new Map<string, string[]>();
      for (const [id, element] of elements) { const chain: string[] = []; for (let part: Element | null = element; part && part !== root; part = part.parentNode as Element | null) { const own = part.getAttribute('id'); if (own) chain.push(own); } parents.set(id, chain); }
      const view = root.getAttribute('viewBox')?.trim().split(/[\s,]+/u).map(Number); const area = view ? view[2]! * view[3]! : Infinity;
      const shapes = [...elements].filter(([, element]) => drawable.has(element.localName)).flatMap(([id]) => {
        const box = stage.current?.boxOf(id); const points = stage.current?.pathOf(id);
        // A sheet behind everything is background, not work.
        if (!box || !points || box.width * box.height >= area * 0.98) return [];
        const every = Math.ceil(points.length / 400);
        return [{ id, points: points.filter((_, index) => index % every === 0 || index === points.length - 1).map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ') }];
      });
      return { shapes, parents };
    } catch { return { shapes: [], parents: new Map<string, string[]>() }; }
  }, [svg, ready]);

  const fail = (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause));
  const show = async (text: string, title: string) => { prepareSvg(text, new DOMParser()); const hash = await digest(text); return () => { setSvg(text); setName(title); setInput(hash); setElementId(''); }; };
  const choose = (opened: string[]) => setKeys((value) => { const next: [string, string] = [...value]; for (const key of opened) { if (!next[0]) next[0] = key; else if (key !== next[0]) next[1] = key; } return next; });
  const openFiles = async (files: File[]) => {
    const turn = ++opening.current; setError('');
    try {
      const opened: string[] = [];
      for (const item of files) {
        const head = await item.slice(0, 200).text();
        if (!head.trimStart().startsWith('{')) { const apply = await show(await item.text(), item.name.replace(/\.[^.]+$/u, '')); if (turn !== opening.current) return; apply(); continue; }
        if (head.includes(`"${fileKind}"`)) {
          const { document } = await readRunFile<ComparisonDocument, null, null>(await item.text(), fileKind, { document: parseComparison, input: () => null, sample: () => null });
          const apply = await show(document.svg, document.name); if (turn !== opening.current) return;
          shelf.clear(); const found: string[] = [];
          for (const report of document.reports) { const key = await shelf.open(blobSource(new Blob([report]))); if (turn !== opening.current || !key) return; found.push(key); }
          if (found.some((key, index) => key !== document.keys[index])) { shelf.clear(); throw new Error(tr({ ja: 'レポートの条件が保存後に変更されています。', en: 'The conditions of a report were changed after it was saved.', 'zh-CN': '报告条件在保存后被更改。' })); }
          apply(); setKeys([found[0] ?? '', found[1] ?? '']); setKernel(document.kernel); setElementId(document.elementId); continue;
        }
        const key = await shelf.open(blobSource(item)); if (turn !== opening.current) return; if (key) opened.push(key);
      }
      choose(opened);
    } catch (cause) { if (turn === opening.current) fail(cause); }
  };
  const openExample = async () => {
    const turn = ++opening.current; setError('');
    try {
      const response = await fetch(assetUrl('demos/performance-part.svg')); if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const apply = await show(await response.text(), tr({ ja: '例：部品の輪郭', en: 'Example: part outline', 'zh-CN': '示例：零件轮廓' })); if (turn !== opening.current) return;
      shelf.clear(); const opened: string[] = [];
      for (const report of ['baseline', 'fixed-point', 'size', 'emulated', 'older-drawing', 'prediction']) { const key = await shelf.open(urlSource(assetUrl(`demos/performance-${report}.perf.jsonl`))); if (turn !== opening.current || !key) return; opened.push(key); }
      apply(); setKeys([opened[0]!, opened[1]!]); setKernel('flatten'); setElementId('dense-curve');
    } catch (cause) { if (turn === opening.current) fail(cause); }
  };

  const comparison = a && b ? compareConditions(a, b) : null;
  const shownSubject = subject === 'change' && (layer !== 'time' || !comparison || comparison.blocks.length) ? 'b' : subject;
  const painted = shownSubject === 'a' ? a : b ?? a;
  const cells = new Map<string, { cell: Cell; over: boolean }>(parts.shapes.map(({ id }) => {
    const mine = unitFor(painted, step, id);
    let cell: Cell = painted ? cellOf(painted, mine, layer, input) : { reason: 'unmeasured' };
    if (shownSubject === 'change' && a && b && 'value' in cell) { const before = cellOf(a, unitFor(a, step, id), layer, input); const change = changeOf(a, b, unitFor(a, step, id), mine); cell = 'reason' in before ? before : 'median' in change ? { value: change.median } : { reason: 'missing' }; }
    return [id, { cell, over: Boolean(painted && mine && painted.header.input.digest === input && exceeds(painted, painted.units[mine.id])) }];
  }));
  // One scale for both sides only when their numbers mean the same thing.
  const top = Math.max(0, ...(comparison && !comparison.blocks.length ? [a, b] : [painted]).flatMap((entry) => entry ? refsOf(entry).map((ref) => { const cell = cellOf(entry, ref, layer, input); return 'value' in cell ? cell.value : 0; }) : []));
  const ramp = layer === 'time' && painted?.header.method === 'virtual' ? virtualRamp : ramps[layer];
  const colorOf = (value: number) => shownSubject === 'change' ? mix(changeRamp[1], changeRamp[value < 0 ? 0 : 2], Math.min(1, Math.abs(value) / 0.5)) : mix(...ramp, top ? value / top : 0);
  const gaps = [...cells.values()].reduce((count, { cell }) => 'reason' in cell ? count.set(cell.reason, (count.get(cell.reason) ?? 0) + 1) : count, new Map<Reason, number>());
  const layerValue = (value: number) => layer === 'time' ? formatTime(value) : layer === 'error' ? `${Number(value.toPrecision(3))} ${painted?.header.conditions.errorUnit ?? ''}` : `${value} ${tr({ ja: 'サイクル', en: 'cycles', 'zh-CN': '周期' })}`;

  const rows = [...refsOf(a), ...refsOf(b).filter((ref) => !refsOf(a).some(({ id }) => id === ref.id))];
  const waiting = [a, b].flatMap((entry) => entry ? [{ entry, ids: refsOf(entry).filter(({ id }) => !entry.units[id] && entry.failed[id] !== 'damaged').map(({ id }) => id) }] : []);
  const left = Math.max(0, ...waiting.map(({ ids }) => ids.length));
  const busy = [a, b].some((entry) => entry && entry.loading.size > 0);
  const reasonBadge = (reason: Reason) => <i className="run-badge" data-status={reason === 'failed' || reason === 'damaged' ? 'failed' : 'partial'}>{tr(reasonNames[reason])}</i>;
  const changeText = (change: Change) => 'median' in change ? formatChange(change.median) : tr(changeNames[change.reason]);
  const overBadge = <i className="run-badge" data-status="failed">{tr({ ja: '許容超え', en: 'Over tolerance', 'zh-CN': '超出容许' })}</i>;
  const cellText = (cell: Cell, format: (value: number) => string) => 'value' in cell ? format(cell.value) : reasonBadge(cell.reason);

  const columns = ([['a', a, one], ['b', b, two]] as Array<['a' | 'b', Entry | undefined, UnitRef | undefined]>).flatMap(([side, entry, ref]) => entry ? [{ side, entry, ref, unit: ref && entry.units[ref.id], stats: ref ? statsOf(entry.units[ref.id]?.times ?? null) : null }] : []);
  const scale = Math.max(1, ...columns.map(({ stats }) => stats?.worst ?? 0));
  const change = a && b ? changeOf(a, b, one, two) : null;
  type Column = (typeof columns)[number];
  // The unit's own state; whether it belongs to this drawing is said once, beside the report.
  const own = ({ entry, ref }: Column, which: Layer) => cellOf(entry, ref, which, entry.header.input.digest);
  const detail: Array<[string, (column: Column) => React.ReactNode]> = [
    [tr({ ja: '中央値', en: 'Median', 'zh-CN': '中位数' }), (column) => <b>{cellText(own(column, 'time'), formatTime)}</b>],
    [tr({ ja: '最悪', en: 'Worst', 'zh-CN': '最差' }), ({ stats }) => stats ? formatTime(stats.worst) : '—'],
    [tr({ ja: '分布', en: 'Spread', 'zh-CN': '分布' }), ({ unit, stats }) => stats && unit?.times ? <svg className="prf-dots" viewBox="0 0 200 18" preserveAspectRatio="none" role="img" aria-label={`${formatTime(stats.min)} – ${formatTime(stats.worst)}`}><path d="M0 17.5H200" stroke="#d6d5cf" />{unit.times.slice(0, 400).map((value, index) => <rect key={index} x={value / scale * 197} y={3} width={1.5} height={12} fill="#0b3a66" fillOpacity={0.35} />)}</svg> : '—'],
    [tr({ ja: '回数', en: 'Runs', 'zh-CN': '次数' }), ({ unit, stats }) => unit ? <>{stats?.count ?? 0}{unit.failures > 0 && ` · ${tr({ ja: '失敗 {n}', en: '{n} failed', 'zh-CN': '失败 {n}' }, { n: unit.failures })}`}</> : '—'],
    [tr({ ja: '最大誤差', en: 'Largest error', 'zh-CN': '最大误差' }), (column) => <span className="prf-badges">{cellText(own(column, 'error'), (value) => `${value} / ${column.entry.header.conditions.tolerance}`)}{exceeds(column.entry, column.unit) && overBadge}</span>],
    [tr({ ja: 'コード', en: 'Code size', 'zh-CN': '代码大小' }), ({ unit }) => unit?.codeBytes != null ? `${unit.codeBytes} B` : '—'],
    [tr({ ja: '静的予測', en: 'Predicted', 'zh-CN': '静态预测' }), (column) => cellText(own(column, 'prediction'), (value) => `${value} ${tr({ ja: 'サイクル', en: 'cycles', 'zh-CN': '周期' })}`)],
    [tr({ ja: '対応', en: 'Link', 'zh-CN': '对应' }), ({ unit, ref }) => unit && ref ? <>{tr(mappingNames[unit.mapping], { n: ref.elementIds.length })} · {unit.mappingMethod}</> : '—'],
    [tr({ ja: '関数', en: 'Function', 'zh-CN': '函数' }), ({ unit }) => unit ? <code>{unit.fn}</code> : '—'],
    [tr({ ja: '出力', en: 'Output', 'zh-CN': '输出' }), ({ unit }) => unit?.outputDigest ? <code>{unit.outputDigest.slice(0, 12)}</code> : '—'],
  ];
  const facts = (entry: Entry): Array<[string, string]> => { const { header } = entry; return [
    [tr({ ja: '方法', en: 'Method', 'zh-CN': '方法' }), tr(methodNames[header.method])], [tr({ ja: '実装', en: 'Implementation', 'zh-CN': '实现' }), `${header.implementation.name} · ${header.implementation.revision}`],
    ...conditionKeys.map((key): [string, string] => [tr(conditionNames[key]), String(header.conditions[key]) || tr({ ja: '不明', en: 'Unknown', 'zh-CN': '未知' })]),
    [tr({ ja: '入力', en: 'Input', 'zh-CN': '输入' }), `${header.input.name} · ${header.input.digest.slice(0, 12)}`], [tr({ ja: '測定元', en: 'Raw data', 'zh-CN': '原始数据' }), `${header.source.tool} · ${header.source.reference} · ${header.source.digest.slice(0, 12)}`], [tr({ ja: 'レポート', en: 'Report', 'zh-CN': '报告' }), entry.key.slice(0, 12)],
  ]; };
  const pair = [a, b].filter((entry) => entry !== undefined);
  const table = pair.map(facts);

  const saveFile = async () => {
    setError('');
    try {
      const reports = await Promise.all(pair.map(({ key }) => shelf.textOf(key)));
      save(writeRunFile<ComparisonDocument, null, null>(fileKind, { name, svg, reports, keys: pair.map(({ key }) => key), kernel: step, elementId }, []), `${name}.performance.json`);
    } catch (cause) { fail(cause); }
  };
  const share = async () => { setError(''); await Promise.all(pair.map(({ key, header }) => shelf.load(key, header.units.map(({ id }) => id)))); setExporting(true); };
  const writePage = () => {
    try {
      const full = pair; const [first, second] = full; const plain = (cell: Cell, format: (value: number) => string) => 'value' in cell ? format(cell.value) : tr(reasonNames[cell.reason]);
      const describe = (entry: Entry, ref: UnitRef | undefined) => { const at = { entry, ref } as Column; const unit = ref && entry.units[ref.id]; const stats = statsOf(unit?.times ?? null); return [plain(own(at, 'time'), formatTime), stats ? formatTime(stats.worst) : '—', `${plain(own(at, 'error'), String)}${exceeds(entry, unit) ? ` ⚠ ${tr({ ja: '許容超え', en: 'Over tolerance', 'zh-CN': '超出容许' })}` : ''}`, unit?.codeBytes != null ? `${unit.codeBytes} B` : '—', plain(own(at, 'prediction'), String), unit && ref ? `${tr(mappingNames[unit.mapping], { n: ref.elementIds.length })} · ${unit.mappingMethod}` : '—']; };
      const all = [...first!.header.units, ...(second?.header.units.filter((ref) => !first!.header.units.some(({ id }) => id === ref.id)) ?? [])];
      const headings = [tr({ ja: '中央値', en: 'Median', 'zh-CN': '中位数' }), tr({ ja: '最悪', en: 'Worst', 'zh-CN': '最差' }), tr({ ja: '最大誤差', en: 'Largest error', 'zh-CN': '最大误差' }), tr({ ja: 'コード', en: 'Code size', 'zh-CN': '代码大小' }), tr({ ja: '静的予測 (サイクル)', en: 'Predicted (cycles)', 'zh-CN': '静态预测（周期）' }), tr({ ja: '対応', en: 'Link', 'zh-CN': '对应' })];
      const sides = full.map((entry, index) => `${tr(subjectNames[index ? 'b' : 'a'])}: ${entry.header.name}${entry.header.fake ? ` (${tr({ ja: '模擬データ', en: 'made-up data', 'zh-CN': '模拟数据' })})` : ''}`);
      const blocked = comparison?.blocks.map((block) => tr(blockNames[block])).join(', ');
      save(comparisonHtml(`${name} · ${sides.join(' / ')}`, picture.current?.querySelector('.run-stage')?.outerHTML ?? '', [
        { title: `${tr({ ja: '図の色', en: 'Colours', 'zh-CN': '图中颜色' })}: ${step} · ${tr(layerNames[layer])} · ${tr(subjectNames[shownSubject])}`, rows: [[tr({ ja: '最大', en: 'Highest', 'zh-CN': '最大' }), ...[...gaps].map(([reason]) => tr(reasonNames[reason]))], [shownSubject === 'change' ? '—' : layerValue(top), ...[...gaps.values()].map(String)]] },
        { title: tr({ ja: '条件', en: 'Conditions', 'zh-CN': '条件' }), rows: [['', ...sides], ...facts(first!).map(([label, value], index) => [label, value, ...(second ? [facts(second)[index]![1]] : [])]), ...(blocked ? [[tr({ ja: '比較できない', en: 'Can’t compare', 'zh-CN': '无法比较' }), blocked]] : [])] },
        ...full.map((entry, index) => ({ title: sides[index]!, rows: [['', ...headings], ...all.map((ref) => [`${ref.kernel} · ${ref.label}`, ...describe(entry, entry.header.units.find(({ id }) => id === ref.id))])] })),
        ...(second ? [{ title: tr(subjectNames.change), rows: [['', tr({ ja: '中央値', en: 'Median', 'zh-CN': '中位数' }), tr({ ja: '最悪', en: 'Worst', 'zh-CN': '最差' })], ...all.map((ref) => { const value = changeOf(first!, second, first!.header.units.find(({ id }) => id === ref.id), second.header.units.find(({ id }) => id === ref.id)); return [`${ref.kernel} · ${ref.label}`, `${changeText(value)}${exceeds(second, second.units[ref.id]) ? ` ⚠ ${tr({ ja: '許容超え', en: 'Over tolerance', 'zh-CN': '超出容许' })}` : ''}`, 'median' in value ? formatChange(value.worst) : '—']; })] }] : []),
      ]), `${name}.performance.html`, 'text/html');
    } catch (cause) { fail(cause); }
  };
  // Written after the last units are drawn, so the picture and the tables agree.
  useEffect(() => { if (exporting) { setExporting(false); writePage(); } }, [exporting]);
  const pick = (id: string) => { const chain = parts.parents.get(id) ?? [id]; setElementId(chain.find((item) => one?.elementIds.includes(item) || unitFor(a, step, item) || unitFor(b, step, item)) ?? id); };
  const selectedIds = new Set([...(one?.elementIds ?? []), ...(two?.elementIds ?? []), elementId]);

  return <div className="wst-shell" data-testid="performance-view">
    <header>
      <span className="brand-mark"><ScanLine size={16} /></span><h1>{name || tr({ ja: '処理コストと誤差の比較', en: 'Cost and error comparison', 'zh-CN': '处理成本与误差比较' })}</h1>
      {pair.some(({ header }) => header.fake) && <i className="run-badge" data-status="partial">{tr({ ja: '模擬データ', en: 'Made-up data', 'zh-CN': '模拟数据' })}</i>}
      {(svg || entries.length > 0) && <button onClick={() => file.current?.click()}><FolderOpen size={15} />{tr({ ja: '開く', en: 'Open', 'zh-CN': '打开' })}</button>}
      {svg && pair.length > 0 && <><button onClick={() => void saveFile()}><Download size={15} />{tr({ ja: '保存', en: 'Save', 'zh-CN': '保存' })}</button>
        <button className="wst-primary" onClick={() => void share()}><Share2 size={15} />{tr({ ja: 'HTMLに書き出す', en: 'Export as HTML', 'zh-CN': '导出 HTML' })}</button></>}
    </header>
    <input ref={file} className="visually-hidden" type="file" multiple accept=".svg,.json,.jsonl,image/svg+xml,application/json" data-testid="performance-file" onChange={(event) => { const items = [...event.target.files ?? []]; event.target.value = ''; if (items.length) void openFiles(items); }} />
    {error && <p className="wst-error" role="alert">{error}</p>}
    {!svg ? <main className="wst-empty">
      <button className="wst-primary" onClick={() => file.current?.click()}><FolderOpen size={16} />{entries.length ? tr({ ja: '測定した図を開く', en: 'Open the measured drawing', 'zh-CN': '打开被测图纸' }) : tr({ ja: '図とレポートを開く', en: 'Open a drawing and reports', 'zh-CN': '打开图纸和报告' })}</button>
      {!entries.length && <button onClick={() => void openExample()}>{tr({ ja: '例を見る', en: 'See an example', 'zh-CN': '查看示例' })}</button>}
    </main> : <main>
      <section className="wst-preview prf-main">
        <div ref={picture}>
          <div className="prf-bar">
            <span className="prf-choice" role="group" aria-label={tr({ ja: '色の意味', en: 'Colour by', 'zh-CN': '颜色含义' })}>{(Object.keys(layerNames) as Layer[]).map((key) => <button key={key} aria-pressed={layer === key} onClick={() => setLayer(key)}>{tr(layerNames[key])}</button>)}</span>
            <span className="prf-choice" role="group" aria-label={tr({ ja: '表示する側', en: 'Show', 'zh-CN': '显示对象' })}>{(Object.keys(subjectNames) as Subject[]).map((key) => <button key={key} aria-pressed={shownSubject === key} disabled={key === 'change' ? layer !== 'time' || !comparison || comparison.blocks.length > 0 : key === 'a' ? !a : !b} onClick={() => setSubject(key)}>{tr(subjectNames[key])}</button>)}</span>
          </div>
          <SvgStage key={svg} ref={stage} svg={svg} label={tr({ ja: '図', en: 'Drawing', 'zh-CN': '图纸' })} onSelect={pick}>
            {parts.shapes.map(({ id, points }) => { const { cell, over } = cells.get(id)!; return <g key={id} fill="none" strokeLinecap="round" strokeLinejoin="round" data-element={id} data-reason={'reason' in cell ? cell.reason : undefined}>
              {selectedIds.has(id) && <polyline points={points} stroke="#1f1f1d" strokeOpacity={0.22} strokeWidth={18} />}
              {over && <polyline points={points} stroke="#e5604d" strokeOpacity={0.55} strokeWidth={12} />}
              <polyline points={points} stroke="#fff" strokeWidth={6} />
              {'value' in cell ? <polyline points={points} stroke={colorOf(cell.value)} strokeWidth={5} /> : <polyline points={points} stroke="#a5a49d" strokeWidth={2} strokeDasharray="5 6" />}
            </g>; })}
          </SvgStage>
          <div className="prf-legend" data-testid="performance-legend">
            {painted && <b>{tr(layer === 'prediction' ? methodNames.static : methodNames[painted.header.method])}</b>}
            {shownSubject === 'change' ? <span>−50 %<i style={{ background: `linear-gradient(90deg, ${changeRamp.join(', ')})` }} />+50 %</span> : top > 0 && <span>0<i style={{ background: `linear-gradient(90deg, ${ramp.join(', ')})` }} />{layerValue(top)}</span>}
            {[...cells.values()].some(({ over }) => over) && <span><i className="is-over" />{tr({ ja: '許容超え', en: 'Over tolerance', 'zh-CN': '超出容许' })}</span>}
            {gaps.size > 0 && <span><i className="is-gap" />{[...gaps].map(([reason, count]) => `${tr(reasonNames[reason])} ${count}`).join(' · ')}</span>}
          </div>
        </div>
        {elementId && columns.length > 0 && <div className="prf-detail" data-testid="performance-detail">
          <h2>{elementId} <span>{step}</span></h2>
          <table><thead><tr><th />{columns.map(({ side, entry }) => <th key={side}>{tr(subjectNames[side])} <i className="run-badge" data-status={entry.header.method === 'hardware' ? undefined : 'partial'}>{tr(methodNames[entry.header.method])}</i></th>)}</tr></thead><tbody>
            {change && <tr><th>{tr(subjectNames.change)}</th><td colSpan={2}><span className="prf-badges">{'median' in change ? <><b>{formatChange(change.median)}</b> · {tr({ ja: '最悪', en: 'worst', 'zh-CN': '最差' })} {formatChange(change.worst)}{change.overlap && <i className="run-badge" data-status="partial">{tr({ ja: '範囲が重なる', en: 'Ranges overlap', 'zh-CN': '范围重叠' })}</i>}{b && two && exceeds(b, b.units[two.id]) && overBadge}</> : <i className="run-badge" data-status="partial">{tr(changeNames[change.reason])}</i>}</span></td></tr>}
            {detail.map(([label, cell]) => <tr key={label}><th>{label}</th>{columns.map((column) => <td key={column.side}>{cell(column)}</td>)}</tr>)}
          </tbody></table>
          {columns.some(({ unit }) => unit?.code.length) && <details><summary>{tr({ ja: '命令', en: 'Instructions', 'zh-CN': '指令' })}</summary><table><tbody><tr><th />{columns.map(({ side, unit }) => <td key={side}><pre>{unit?.code.map((line) => `${line.address}  ${line.text}`).join('\n') || '—'}</pre></td>)}</tr></tbody></table></details>}
          {columns.some(({ unit }) => unit?.times) && <details><summary>{tr({ ja: '測定値 (ns)', en: 'Raw times (ns)', 'zh-CN': '原始测量值 (ns)' })}</summary><table><tbody><tr><th />{columns.map(({ side, unit }) => <td key={side}>{unit?.times ? `${unit.times.slice(0, 1000).join(', ')}${unit.times.length > 1000 ? ` … (${unit.times.length})` : ''}` : '—'}</td>)}</tr></tbody></table></details>}
        </div>}
      </section>
      <aside className="prf-side">
        {([0, 1] as const).map((side) => <label key={side}>{tr(subjectNames[side ? 'b' : 'a'])}<select data-testid={side ? 'performance-candidate' : 'performance-baseline'} value={keys[side]} onChange={(event) => { const { value } = event.target; setKeys((old) => side ? [old[0], value] : [value, old[1]]); }}><option value="">—</option>{entries.map(({ key, header }) => <option key={key} value={key}>{header.name} · {tr(methodNames[header.method])}{entries.some((other) => other.key !== key && other.header.name === header.name) ? ` · ${key.slice(0, 6)}` : ''}</option>)}</select></label>)}
        {pair.some(({ header }) => header.input.digest !== input) && <p role="status"><i className="run-badge" data-status="partial">{tr({ ja: '別の図の測定', en: 'Measured on another drawing', 'zh-CN': '在其他图纸上测量' })}</i> {pair.filter(({ header }) => header.input.digest !== input).map(({ header }) => header.name).join(', ')}</p>}
        {comparison && comparison.blocks.length > 0 && <p role="status" data-testid="performance-blocks"><i className="run-badge" data-status="failed">{tr({ ja: '比較できない', en: 'Can’t compare', 'zh-CN': '无法比较' })}</i> {comparison.blocks.map((block) => tr(blockNames[block])).join(' · ')}</p>}
        {comparison && comparison.differences.length > 0 && <><h2>{tr({ ja: '違う条件', en: 'Different conditions', 'zh-CN': '不同条件' })}</h2><table className="prf-conditions" data-testid="performance-differences"><tbody>{comparison.differences.map((key) => <tr key={key} className="is-different"><th>{tr(conditionNames[key])}</th>{pair.map((entry, index) => <td key={index}>{String(entry.header.conditions[key]) || tr({ ja: '不明', en: 'Unknown', 'zh-CN': '未知' })}</td>)}</tr>)}</tbody></table></>}
        {pair.length > 0 && <details><summary>{tr({ ja: 'すべての条件と測定元', en: 'All conditions and raw data', 'zh-CN': '全部条件与原始数据' })}</summary><table className="prf-conditions" data-testid="performance-conditions"><tbody>{table[0]!.map(([label, value], index) => <tr key={label} className={table[1] && table[1][index]![1] !== value ? 'is-different' : ''}><th>{label}</th><td>{value}</td>{table[1] && <td>{table[1][index]![1]}</td>}</tr>)}</tbody></table></details>}
        {kernels.length > 0 && <label>{tr({ ja: '処理', en: 'Kernel', 'zh-CN': '处理' })}<select data-testid="performance-kernel" value={step} onChange={(event) => setKernel(event.target.value)}>{kernels.map((item) => <option key={item}>{item}</option>)}</select></label>}
        <ul className="prf-units">{rows.slice(0, 200).map((ref) => { const x = a?.header.units.find(({ id }) => id === ref.id); const y = b?.header.units.find(({ id }) => id === ref.id); const value = a && b ? changeOf(a, b, x, y) : null; const only = b ? cellOf(b, y, 'time', b.header.input.digest) : a ? cellOf(a, x, 'time', a.header.input.digest) : null; const over = b && y && exceeds(b, b.units[y.id]); return <li key={ref.id} className={ref.elementIds.includes(elementId) ? 'is-selected' : ''}>
          <button className="wst-row" aria-pressed={ref.elementIds.includes(elementId)} onClick={() => setElementId(ref.elementIds[0] ?? '')}><b>{ref.label}</b><span className="prf-badges">{over && overBadge}{value && 'median' in value ? formatChange(value.median) : only && cellText(only, formatTime)}</span></button>
        </li>; })}</ul>
        {rows.length > 200 && <p>{tr({ ja: 'ほか {n} 件', en: '{n} more', 'zh-CN': '另有 {n} 项' }, { n: rows.length - 200 })}</p>}
        {left > 0 && <button disabled={busy} onClick={() => { for (const { entry, ids } of waiting) void shelf.load(entry.key, ids); }}><Download size={14} />{tr({ ja: '残り {n} 件を読む', en: 'Load {n} more', 'zh-CN': '加载其余 {n} 项' }, { n: left })}</button>}
      </aside>
    </main>}
  </div>;
}
