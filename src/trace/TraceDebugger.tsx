import { useEffect, useMemo, useRef, useState } from 'react';
import { Ban, Download, FileText, FolderOpen, ScanLine, X } from 'lucide-react';
import { assetUrl } from '../runtime';
import { useI18n } from '../i18n';
import SvgStage from '../runs/SvgStage';
import { buildReport, linkNames, madeUpName, outcomeNames, partialNames, seconds, streamName, symbolNames } from './report';
import { anchorAt, describePc, extent, filterRange, functionSpans, instructionRow, LatestQuery, momentAt, newView, operationNear, parseListing, queryTrace, readTrace, readView, selectedMotion, selectElement, selectInstruction, selectOperation, strokes, summarize, symbolState, thin, traceLimits, writeView, type Listing, type SavedView, type Trace, type TraceAnswer, type TraceView } from './trace';
import '../widgets/widget-studio.css';
import '../runs/runs.css';
import './trace-debugger.css';

const colors = ['#1f6f66', '#b4532a'];
const kindNames: Record<string, { ja: string; en: string; 'zh-CN': string }> = { draw: { ja: '描く', en: 'Draw', 'zh-CN': '绘制' }, travel: { ja: '移動', en: 'Move', 'zh-CN': '移动' } };
const examples = ['trace-normal.jsonl', 'trace-stopped.jsonl', 'trace-fw-1.0.listing.json', 'trace-fw-1.1.listing.json', 'trace-fw-1.1-stripped.listing.json'];
const save = (text: string, name: string, type: string) => { const url = URL.createObjectURL(new Blob([text], { type })); const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
const matching = (trace: Trace, listings: Listing[]) => (listings.find((item) => symbolState(trace, item) === 'ok') ?? listings.find((item) => symbolState(trace, item) === 'stripped'))?.key ?? '';
const rowHeight = 28;

function Stage({ trace, view, color, onChange }: { trace: Trace; view: TraceView; color: string; onChange: (view: TraceView) => void }) {
  const { tr } = useI18n(); const { header } = trace; const scale = header.mmPerUnit;
  const points = (items: ReadonlyArray<{ x: number; y: number }>) => items.map(({ x, y }) => `${x / scale},${y / scale}`).join(' ');
  const all = useMemo(() => strokes(trace.motion), [trace]);
  const chosen = useMemo(() => view.elementId || view.operationId ? strokes(selectedMotion(trace, view)) : [], [trace, view.elementId, view.operationId, view.from, view.to]);
  const lost = useMemo(() => trace.motion.flatMap((sample, at) => at && sample.n !== trace.motion[at - 1]!.n + 1 ? [[trace.motion[at - 1]!, sample]] : []), [trace]);
  const waiting = header.operations.filter((operation) => operation.elementId && !trace.spans.some((span) => span.op === operation.id));
  const size = Math.max(1, ...header.operations.flatMap((operation) => operation.plan.flatMap(({ x, y }) => [x / scale, y / scale])));
  const now = useMemo(() => momentAt(trace, view.time), [trace, view.time]); const last = trace.motion.at(-1);
  return <SvgStage svg={header.svg} label={header.name} selected={view.elementId || undefined} onPoint={(place) => {
    const hit = operationNear(trace, place, size * 0.05); if (!hit) { onChange({ ...view, operationId: '', elementId: '', from: null, to: null, instruction: null }); return; }
    const next = selectOperation(trace, view, hit.operationId); onChange(hit.time === null ? next : { ...next, time: hit.time });
  }}>
    {waiting.map((operation) => <polyline key={operation.id} points={points(operation.plan)} fill="none" stroke="#e0a030" strokeWidth={size / 100} strokeDasharray={`${size / 60} ${size / 60}`} />)}
    {all.map((line, at) => <polyline key={at} points={points(line)} fill="none" stroke={color} strokeOpacity={0.55} strokeWidth={size / 160} />)}
    {chosen.map((line, at) => <polyline key={at} points={points(line)} fill="none" stroke={color} strokeWidth={size / 60} strokeLinecap="round" />)}
    {thin(lost, 200).map((pair, at) => <polyline key={at} points={points(pair)} fill="none" stroke="#e0a030" strokeWidth={size / 60} strokeDasharray={`${size / 80} ${size / 80}`} />)}
    {last && trace.outcome !== 'completed' && <circle cx={last.x / scale} cy={last.y / scale} r={size / 30} fill="none" stroke="#a33a2c" strokeWidth={size / 110}><title>{tr(outcomeNames[trace.outcome])}</title></circle>}
    {now.sample && <circle cx={now.sample.x / scale} cy={now.sample.y / scale} r={size / 55} fill={now.certain ? color : '#fff'} stroke={color} strokeWidth={size / 110} />}
  </SvgStage>;
}

function Timeline({ trace, view, listing, onChange }: { trace: Trace; view: TraceView; listing: Listing | undefined; onChange: (view: TraceView) => void }) {
  const { tr } = useI18n(); const whole = useMemo(() => extent(trace), [trace]); const length = Math.max(1, whole.to - whole.from + trace.header.periodMs);
  const place = (from: number, to: number) => ({ left: `${(from - whole.from) / length * 100}%`, width: `${Math.max(0.2, (to - from) / length * 100)}%` });
  const functions = useMemo(() => functionSpans(trace, listing), [trace, listing]);
  const operations = useMemo(() => new Map(trace.header.operations.map((item) => [item.id, item])), [trace]);
  const lanes = useMemo(() => trace.header.sensors.map((sensor) => {
    const offset = trace.header.clocks.find((clock) => clock.id === sensor.clock)?.offsetMs; if (offset == null) return { sensor, lines: [] as string[], empty: [] as number[] };
    const items = thin(trace.readings.filter((item) => item.id === sensor.id), 600); const values = items.flatMap((item) => item.value === null ? [] : [item.value]);
    const [low, high] = [values.reduce((a, b) => Math.min(a, b), Infinity), values.reduce((a, b) => Math.max(a, b), -Infinity)]; const lines: string[][] = [[]]; const empty: number[] = [];
    for (const item of items) { const x = (item.t - offset - whole.from) / length * 1000; if (item.value === null) { empty.push(item.t - offset); lines.push([]); } else lines.at(-1)!.push(`${x},${22 - (item.value - low) / (high - low || 1) * 18}`); }
    return { sensor, lines: lines.map((line) => line.join(' ')), empty };
  }), [trace, whole, length]);
  const selection = view.from !== null && view.to !== null && (view.operationId || view.elementId) ? <i className="trc-range" style={place(view.from, view.to)} /> : null;
  const marks = (stream: string) => <>{selection}{thin(trace.gaps.filter((gap) => gap.stream === stream && gap.from !== null && gap.to !== null), 200).map((gap, at) => <i key={at} className="trc-gap" style={place(gap.from!, gap.to!)} title={`${tr({ ja: '欠落 {count}', en: '{count} missing', 'zh-CN': '缺失 {count}' }, { count: gap.count })}`} />)}{thin(trace.slips, 200).map((slip, at) => <i key={`s${at}`} className="trc-slip" style={place(slip.from, slip.to)} title={`${slip.byMs} ms`} />)}<i className="trc-now" style={{ left: `${(view.time - whole.from) / length * 100}%` }} /></>;
  return <div className="trc-time">
    <span>{tr({ ja: '作業', en: 'Operations', 'zh-CN': '作业' })}</span><div>{thin(trace.spans, 300).map((span) => { const operation = operations.get(span.op)!; return <button key={span.op} tabIndex={-1} className={operation.elementId ? 'is-draw' : ''} aria-pressed={view.operationId === span.op} title={`${span.op} ${operation.elementId}`} aria-label={`${span.op} ${operation.elementId}`} style={place(span.from, span.to)} onClick={() => onChange(selectOperation(trace, view, span.op))}>{(span.to - span.from) / length > 0.03 && operation.elementId}</button>; })}{marks('motion')}</div>
    {lanes.map(({ sensor, lines, empty }) => <div className="trc-lane" key={sensor.id}><span>{sensor.id === 'distance' ? tr({ ja: '距離センサー', en: 'Distance sensor', 'zh-CN': '距离传感器' }) : sensor.id}</span><div><svg viewBox="0 0 1000 24" preserveAspectRatio="none" aria-hidden="true">{lines.map((line, at) => <polyline key={at} points={line} fill="none" stroke="#56564f" vectorEffect="non-scaling-stroke" />)}</svg>{empty.length > 0 && <i className="trc-empty" style={place(empty[0]!, empty.at(-1)! + trace.header.periodMs)} title={tr({ ja: '値なし', en: 'No value', 'zh-CN': '无值' })} />}{marks(sensor.id)}</div></div>)}
    <span>{tr({ ja: '関数', en: 'Functions', 'zh-CN': '函数' })}</span><div>{functions.map((span, at) => <i key={at} className="trc-fn" data-fn={span.name} style={place(span.from, span.to)} title={span.name || span.pc}>{(span.to - span.from) / length > 0.03 && (span.name || span.pc)}</i>)}{marks('instructions')}</div>
    <output>{seconds(view.time)}</output><input type="range" min={whole.from} max={whole.to} step={trace.header.periodMs} value={view.time} aria-label={tr({ ja: '時刻', en: 'Time', 'zh-CN': '时间' })} onChange={(event) => onChange({ ...view, time: Number(event.target.value) })} />
  </div>;
}

function Instructions({ trace, view, listing, onChange }: { trace: Trace; view: TraceView; listing: Listing | undefined; onChange: (view: TraceView) => void }) {
  const { tr } = useI18n(); const [top, setTop] = useState(0); const [answer, setAnswer] = useState<TraceAnswer | null>(null); const [error, setError] = useState(''); const box = useRef<HTMLDivElement>(null); const shown = useRef<number | null>(null);
  const [latest] = useState(() => new LatestQuery(async (query, signal) => { await new Promise((resolve) => setTimeout(resolve)); signal.throwIfAborted(); return queryTrace(tracesNow.current, query); }, (value) => { setError(''); setAnswer(value); }, setError));
  const tracesNow = useRef(trace); tracesNow.current = trace;
  const range = filterRange(trace, listing, view.filter);
  const asked = JSON.stringify([trace.key, view.from, view.to, view.operationId, view.elementId, range]); const answered = answer && JSON.stringify([answer.query.run, answer.query.from, answer.query.to, answer.query.operationId, answer.query.elementId, { pcFrom: answer.query.pcFrom, pcTo: answer.query.pcTo }]);
  const offset = Math.max(0, Math.floor(top / rowHeight) - 10); const selected = Boolean(view.operationId || view.elementId);
  useEffect(() => { if (range) void latest.send({ run: trace.key, from: selected ? view.from : null, to: selected ? view.to : null, operationId: view.operationId, elementId: view.elementId, ...range, offset, limit: 40, find: view.instruction }); else latest.stop(); }, [asked, offset, view.instruction, latest]);
  useEffect(() => () => latest.stop(), [latest]);
  const fresh = answered === asked ? answer : null;
  useEffect(() => {
    if (!fresh || !box.current || fresh.query.find !== view.instruction || shown.current === view.instruction) return;
    shown.current = view.instruction; const at = fresh.position * rowHeight; if (at < 0) return;
    if (at < box.current.scrollTop || at > box.current.scrollTop + box.current.clientHeight - rowHeight) box.current.scrollTop = Math.max(0, at - box.current.clientHeight / 2);
  }, [fresh, view.instruction]);
  const chosen = view.instruction === null || view.instruction >= trace.instructions.length ? null : instructionRow(trace, view.instruction); const about = chosen && describePc(trace, listing, chosen.pc);
  return <>
    <h2>{tr({ ja: '命令', en: 'Instructions', 'zh-CN': '指令' })} <span data-testid="trace-count">{fresh ? fresh.total.toLocaleString('en-US') : range ? '…' : 0}{fresh && (fresh.cut || fresh.partial) && <i className="run-badge" data-status="partial">{fresh.cut ? tr({ ja: '先頭{min}分のみ', en: 'First {min} min only', 'zh-CN': '仅前 {min} 分钟' }, { min: traceLimits.rangeMs / 60_000 }) : tr({ ja: '一部のみ', en: 'Partial', 'zh-CN': '仅部分' })}</i>}</span></h2>
    {error && <p role="alert">{error}</p>}
    <input className="trc-filter" value={view.filter} list="trace-functions" placeholder={tr({ ja: '関数名 / PC', en: 'Function / PC', 'zh-CN': '函数名 / PC' })} aria-label={tr({ ja: '関数名 / PC', en: 'Function / PC', 'zh-CN': '函数名 / PC' })} onChange={(event) => onChange({ ...view, filter: event.target.value.slice(0, 200) })} />
    <datalist id="trace-functions">{symbolState(trace, listing) === 'ok' && listing!.functions.slice(0, 500).map((item) => <option key={item.from} value={item.name} />)}</datalist>
    <div ref={box} className="trc-rows" data-testid="trace-rows" onScroll={(event) => setTop(event.currentTarget.scrollTop)}><div style={{ height: (fresh?.total ?? 0) * rowHeight }}>{fresh?.rows.map((row, at) => <button key={row.index} aria-pressed={row.index === view.instruction} style={{ top: (fresh.query.offset + at) * rowHeight }} onClick={() => { shown.current = null; onChange(selectInstruction(trace, view, row.index)); }}>
      <code>{row.pc}</code><span>{describePc(trace, listing, row.pc)?.fn || '—'}</span><em data-link={row.link}>{row.from === null ? `#${row.n}` : seconds(row.from)} {tr(linkNames[row.link])}</em></button>)}</div></div>
    {chosen && <dl data-testid="trace-instruction">
      <dt>PC</dt><dd><code>{chosen.pc}</code> #{chosen.n}</dd>
      <dt>{tr({ ja: '時刻', en: 'Time', 'zh-CN': '时间' })}</dt><dd>{chosen.from === null ? '' : `${seconds(chosen.from)}${chosen.to !== chosen.from ? ` – ${seconds(chosen.to!)}` : ''} `}{tr(linkNames[chosen.link])}</dd>
      <dt>{tr({ ja: '作業', en: 'Operation', 'zh-CN': '作业' })}</dt><dd>{chosen.op || '—'}</dd>
      <dt>{tr({ ja: '命令', en: 'Instruction', 'zh-CN': '指令' })}</dt><dd>{about?.text ? <><code>{about.text}</code> <code>{about.bytes}</code></> : tr(symbolNames[symbolState(trace, listing)])}</dd>
      <dt>{tr({ ja: 'ソース', en: 'Source', 'zh-CN': '源码' })}</dt><dd>{about?.source ? <>{about.source} {about.code === null ? tr({ ja: '参照できません', en: 'Not available', 'zh-CN': '无法引用' }) : <code>{about.code.trim()}</code>}</> : '—'}</dd>
    </dl>}
  </>;
}

/** Follows a recorded run between the drawing, its operations, the sensors and the instructions, for one or two logs. */
export default function TraceDebugger() {
  const { tr } = useI18n();
  const [traces, setTraces] = useState<Trace[]>([]); const [listings, setListings] = useState<Listing[]>([]);
  const [views, setViews] = useState<TraceView[]>([]); const [active, setActive] = useState(0); const [waiting, setWaiting] = useState<SavedView[]>([]);
  const [loading, setLoading] = useState<{ name: string; read: number; total: number } | null>(null); const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null); const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const open = async (files: Array<{ name: string; blob: Blob }>) => {
    abort.current?.abort(); const control = abort.current = new AbortController(); setError('');
    let [logs, books, looks, saved] = [traces, listings, views, waiting];
    try {
      for (const { name, blob } of files) {
        const start = await blob.slice(0, 200).text();
        if (/"kind"\s*:\s*"astra-trace"/u.test(start)) {
          if (logs.length >= traceLimits.logs) throw new Error(`Up to ${traceLimits.logs} logs can be open.`);
          setLoading({ name, read: 0, total: 0 });
          const trace = await readTrace(blob, { signal: control.signal, progress: (read, total) => { if (abort.current === control) setLoading({ name, read, total }); } });
          if (logs.some((item) => item.key === trace.key)) continue;
          logs = [...logs, trace]; if (looks.length < 2 && !saved.length) looks = [...looks, newView(trace)];
          if (trace.partial === 'cancelled') break;
        } else {
          if (blob.size > traceLimits.characters) throw new Error('This file is too large.');
          const source = await blob.text();
          if (/"kind"\s*:\s*"astra-trace-view"/u.test(start)) { saved = readView(source); looks = []; } else { const listing = await parseListing(source); if (!books.some((item) => item.key === listing.key)) books = [...books, listing]; }
        }
      }
      if (saved.length && saved.every((item) => logs.some((trace) => trace.key === item.digest))) { looks = saved.map((item) => item.view); saved = []; }
    } catch (cause) { if (abort.current === control) setError(cause instanceof Error ? cause.message : String(cause)); }
    // A newer opening owns the screen; this one's result no longer belongs to it.
    if (abort.current !== control) return;
    looks = looks.map((view) => view.listing && books.some((item) => item.key === view.listing) ? view : { ...view, listing: matching(logs.find((trace) => trace.key === view.run)!, books) });
    setTraces(logs); setListings(books); setViews(looks); setWaiting(saved); setLoading(null); setActive((value) => Math.min(value, Math.max(0, looks.length - 1)));
  };
  const openExample = async () => {
    try { await open(await Promise.all(examples.map(async (name) => { const response = await fetch(assetUrl(`demos/${name}`)); if (!response.ok) throw new Error(`HTTP ${response.status}`); return { name, blob: await response.blob() }; }))); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const change = (at: number, view: TraceView) => { setActive(at); setViews((items) => items.map((item, index) => index === at ? view : item)); };
  const shown = views.map((view) => { const trace = traces.find((item) => item.key === view.run)!; return { view, trace, listing: listings.find((item) => item.key === view.listing) }; });
  const current = shown[active];
  const numbers = useMemo(() => shown.map(({ trace, view }) => summarize(trace, view)), [traces, ...[0, 1].map((at) => { const view = views[at]; return view ? `${view.run}/${view.operationId}/${view.elementId}/${view.from}/${view.to}` : ''; })]);
  const moment = useMemo(() => current && momentAt(current.trace, current.view.time), [current?.trace, current?.view.time]);
  const anchor = current ? anchorAt(current.trace, current.view.time) : null; const anchorRow = current && anchor !== null ? instructionRow(current.trace, anchor) : null;
  const act = (work: () => void) => { setError(''); try { work(); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } };
  const rows: Array<[string, (at: number) => React.ReactNode, ((at: number) => string)?]> = [
    [tr({ ja: '結果', en: 'Result', 'zh-CN': '结果' }), (at) => { const { trace } = shown[at]!; return <><i className="run-badge" data-status={trace.outcome === 'completed' ? 'passed' : trace.outcome === 'stopped' ? 'failed' : 'partial'}>{tr(outcomeNames[trace.outcome])}</i>{trace.partial && <i className="run-badge" data-status="partial">{tr(partialNames[trace.partial])} {trace.read.toLocaleString('en-US')} / {trace.header.records.toLocaleString('en-US')}</i>}</>; }],
    [tr({ ja: '選択', en: 'Selection', 'zh-CN': '选择' }), (at) => { const { view, trace } = shown[at]!; const other = shown[1 - at]?.view.elementId; return <>{view.elementId || view.operationId ? [view.elementId, view.operationId].filter(Boolean).join(' · ') : tr({ ja: '全体', en: 'Whole run', 'zh-CN': '全部' })}{other && other !== view.elementId && trace.header.operations.some((item) => item.elementId === other) && <button onClick={() => change(at, selectElement(trace, view, other))}>{tr({ ja: '{name}を選ぶ', en: 'Select {name}', 'zh-CN': '选择{name}' }, { name: other })}</button>}</>; }],
    [tr({ ja: '時間', en: 'Duration', 'zh-CN': '时长' }), (at) => seconds(numbers[at]!.durationMs)],
    [tr({ ja: '移動距離', en: 'Distance', 'zh-CN': '移动距离' }), (at) => `${numbers[at]!.distance.toFixed(1)} mm`],
    [tr({ ja: '計画との差', en: 'Largest offset', 'zh-CN': '最大偏差' }), (at) => numbers[at]!.deviation === null ? '—' : `${numbers[at]!.deviation!.toFixed(2)} mm`],
    [tr({ ja: '欠落', en: 'Gaps', 'zh-CN': '缺失' }), (at) => shown[at]!.trace.gaps.length ? <span className="is-uncertain">{[...new Set(shown[at]!.trace.gaps.map((gap) => gap.stream))].map((stream) => `${streamName(stream)} ${shown[at]!.trace.gaps.reduce((sum, gap) => gap.stream === stream ? sum + gap.count : sum, 0)}`).join(' · ')}</span> : '—'],
    [tr({ ja: '時刻のずれ', en: 'Clock slips', 'zh-CN': '时钟偏移' }), (at) => shown[at]!.trace.slips.length ? <span className="is-uncertain">{shown[at]!.trace.slips.slice(0, 3).map((slip) => `${slip.byMs} ms`).join(' · ')}{shown[at]!.trace.slips.length > 3 && ` +${shown[at]!.trace.slips.length - 3}`}</span> : '—'],
    [tr({ ja: '図', en: 'Drawing', 'zh-CN': '图纸' }), (at) => shown[at]!.trace.header.versions.scene, (at) => shown[at]!.trace.header.versions.scene],
    [tr({ ja: '校正', en: 'Calibration', 'zh-CN': '校准' }), (at) => shown[at]!.trace.header.versions.calibration, (at) => shown[at]!.trace.header.versions.calibration],
    ['Firmware', (at) => <>{shown[at]!.trace.header.versions.firmware} <code>{shown[at]!.trace.header.buildId}</code></>, (at) => shown[at]!.trace.header.buildId],
    [tr({ ja: '逆アセンブル', en: 'Disassembly', 'zh-CN': '反汇编' }), (at) => { const { trace, view, listing } = shown[at]!; const state = symbolState(trace, listing); return <><select value={view.listing} aria-label={tr({ ja: '逆アセンブル', en: 'Disassembly', 'zh-CN': '反汇编' })} onChange={(event) => change(at, { ...view, listing: event.target.value })}><option value="">—</option>{listings.map((item) => <option key={item.key} value={item.key}>{item.name}</option>)}</select>{state !== 'none' && <i className="run-badge" data-status={state === 'ok' ? 'passed' : state === 'mismatch' ? 'failed' : 'partial'}>{tr(symbolNames[state])}</i>}{listing?.madeUp && <i className="run-badge">{tr(madeUpName)}</i>}</>; }],
  ];

  return <div className="wst-shell" data-testid="trace-debugger">
    <header>
      <span className="brand-mark"><ScanLine size={16} /></span><h1>{shown.length ? shown.map(({ trace }) => trace.header.name).join(' / ') : tr({ ja: '動作ログ', en: 'Motion logs', 'zh-CN': '动作日志' })}</h1>
      {loading && <><output data-testid="trace-loading">{loading.read.toLocaleString('en-US')}{loading.total > 0 && ` / ${loading.total.toLocaleString('en-US')}`}</output><button onClick={() => abort.current?.abort()}><Ban size={15} />{tr({ ja: '中止', en: 'Stop', 'zh-CN': '停止' })}</button></>}
      {shown.length > 0 && !loading && <><button onClick={() => file.current?.click()}><FolderOpen size={15} />{tr({ ja: '開く', en: 'Open', 'zh-CN': '打开' })}</button>
        <button disabled={shown.some(({ trace }) => !trace.digest)} onClick={() => act(() => save(writeView(shown), 'trace-view.json', 'application/json'))}><Download size={15} />{tr({ ja: '保存', en: 'Save', 'zh-CN': '保存' })}</button>
        <button className="wst-primary" onClick={() => act(() => save(buildReport(shown, new DOMParser(), new XMLSerializer()), 'trace-report.html', 'text/html'))}><FileText size={15} />{tr({ ja: 'レポート', en: 'Report', 'zh-CN': '报告' })}</button></>}
    </header>
    <input ref={file} className="visually-hidden" type="file" multiple accept=".jsonl,.json" data-testid="trace-file" onChange={(event) => { const items = Array.from(event.target.files ?? [], (blob) => ({ name: blob.name, blob })); event.target.value = ''; if (items.length) void open(items); }} />
    {error && <p className="wst-error" role="alert">{error}</p>}
    {!current || !moment ? <main className="wst-empty">
      {waiting.map((item) => <span key={item.digest}>{item.name} <code>{item.digest.slice(0, 12)}</code></span>)}
      <button className="wst-primary" disabled={Boolean(loading)} onClick={() => file.current?.click()}><FolderOpen size={16} />{tr({ ja: 'ログを開く', en: 'Open logs', 'zh-CN': '打开日志' })}</button>
      {!waiting.length && <button disabled={Boolean(loading)} onClick={() => void openExample()}>{tr({ ja: '例を見る', en: 'See an example', 'zh-CN': '查看示例' })}</button>}
    </main> : <main>
      <section className="wst-preview trc-main">
        <div className="trc-views">{shown.map(({ trace, view, listing }, at) => <article key={at} data-active={at === active} data-testid={`trace-view-${at}`} onPointerDown={() => setActive(at)}>
          <div className="trc-head"><i style={{ background: colors[at] }} /><select value={view.run} aria-label={tr({ ja: 'ログ', en: 'Log', 'zh-CN': '日志' })} onChange={(event) => { const next = traces.find((item) => item.key === event.target.value)!; change(at, newView(next, matching(next, listings))); }}>{traces.map((item) => <option key={item.key} value={item.key}>{item.header.name}{item.partial ? ` (${tr(partialNames[item.partial])})` : ''}</option>)}</select>
            {shown.length > 1 ? <button aria-label={tr({ ja: '{name}を閉じる', en: 'Close {name}', 'zh-CN': '关闭{name}' }, { name: trace.header.name })} onClick={(event) => { event.stopPropagation(); setViews(views.filter((_, index) => index !== at)); setActive(0); }}><X size={14} /></button> : traces.length > 1 && <button onClick={() => { const next = traces.find((item) => item.key !== view.run)!; setViews([view, newView(next, matching(next, listings))]); }}>{tr({ ja: '比較', en: 'Compare', 'zh-CN': '比较' })}</button>}</div>
          <Stage trace={trace} view={view} color={colors[at]!} onChange={(next) => change(at, next)} />
          <Timeline trace={trace} view={view} listing={listing} onChange={(next) => change(at, next)} />
        </article>)}</div>
        <table className="trc-table" data-testid="trace-compare"><tbody>{rows.map(([label, cell, value]) => <tr key={label} className={value && shown.length === 2 && value(0) !== value(1) ? 'is-different' : ''}><th>{label}</th>{shown.map((_, at) => <td key={at}>{cell(at)}</td>)}</tr>)}</tbody></table>
      </section>
      <aside data-testid="trace-detail">
        <h2><i className="trc-dot" style={{ background: colors[active] }} />{current.trace.header.name} <span>{seconds(current.view.time)}</span></h2>
        <dl>
          <dt>{tr({ ja: '位置', en: 'Position', 'zh-CN': '位置' })}</dt><dd className={moment.certain ? '' : 'is-uncertain'}>{moment.sample ? `${moment.sample.x.toFixed(2)}, ${moment.sample.y.toFixed(2)} mm` : '—'}{!moment.certain && ` · ${tr({ ja: '未確定', en: 'uncertain', 'zh-CN': '未确定' })}`}</dd>
          {moment.readings.map(({ sensor, reading }) => <div key={sensor.id}><dt>{sensor.id === 'distance' ? tr({ ja: '距離センサー', en: 'Distance sensor', 'zh-CN': '距离传感器' }) : sensor.id}</dt><dd>{!reading ? '—' : reading.value === null ? tr({ ja: '値なし', en: 'No value', 'zh-CN': '无值' }) : `${reading.value.toFixed(2)} ${sensor.unit}`}</dd></div>)}
          <dt>{tr({ ja: '関数', en: 'Function', 'zh-CN': '函数' })}</dt><dd>{anchorRow ? <button className="trc-link" onClick={() => change(active, selectInstruction(current.trace, current.view, anchor!))}>{describePc(current.trace, current.listing, anchorRow.pc)?.fn || anchorRow.pc}</button> : '—'}{anchorRow && ` ${tr(linkNames[anchorRow.link])}`}</dd>
          <dt>{tr({ ja: '画像', en: 'Picture', 'zh-CN': '图像' })}</dt><dd>{moment.picture ? <><img src={moment.picture.item.image} alt="" />{seconds(moment.picture.t)} ± {moment.picture.error} ms</> : '—'}{moment.untimed > 0 && ` ${tr({ ja: '時刻なし {count}', en: '{count} without time', 'zh-CN': '无时间 {count}' }, { count: moment.untimed })}`}</dd>
        </dl>
        <Instructions key={`${active}/${current.trace.key}`} trace={current.trace} view={current.view} listing={current.listing} onChange={(next) => change(active, next)} />
        <h2>{tr({ ja: '作業', en: 'Operations', 'zh-CN': '作业' })} <span>{current.trace.header.operations.length}</span></h2>
        <ul className="trc-operations">{current.trace.header.operations.slice(0, 200).map((operation) => { const span = current.trace.spans.find((item) => item.op === operation.id); return <li key={operation.id} className={current.view.operationId === operation.id ? 'is-selected' : ''}><button className="wst-row" aria-pressed={current.view.operationId === operation.id} onClick={() => change(active, selectOperation(current.trace, current.view, operation.id))}><b>{operation.id}</b><span>{operation.elementId || tr(kindNames[operation.kind] ?? { ja: operation.kind, en: operation.kind, 'zh-CN': operation.kind })}</span><span>{span ? seconds(span.from) : tr({ ja: '記録なし', en: 'No record', 'zh-CN': '无记录' })}</span></button></li>; })}</ul>
        {current.trace.header.operations.length > 200 && <p>200 / {current.trace.header.operations.length}</p>}
      </aside>
    </main>}
  </div>;
}
