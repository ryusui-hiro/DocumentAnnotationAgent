import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowDown, ArrowUp, Ban, Check, Download, FolderOpen, PencilLine, Play, Route, ScanLine, Trash2, X } from 'lucide-react';
import { assetUrl } from '../runtime';
import { useI18n } from '../i18n';
import { RunActions, RunBadge, runnerKindNames } from '../runs/RunParts';
import SvgStage, { type StageHandle } from '../runs/SvgStage';
import { digest, isFinished, readRunFile, RunBook, writeRunFile } from '../runs/runs';
import { prepareSvg } from '../widgets/svgDocument';
import { createFakePlotter } from './fakePlotter';
import { addLine, attemptId, continueJob, drawnLines, isJobComplete, jobProgress, jobsOf, largestOffset, parsePlotInput, parsePlotSample, parsePlotterDocument, planChanges, toDrawing, toPlotter, type Calibration, type Change, type Fault, type Kind, type OperationState, type PlotRun, type PlotterAdapter, type PlotterDocument, type Point, type Problem, type ProblemCode, type Step, type Surface } from './plotter';
import './plotter-studio.css';

type Words = { ja: string; en: string; 'zh-CN': string };
const fileKind = 'astra-plotter';
const kindNames: Record<Kind, Words> = { draw: { ja: '描く (ペン下)', en: 'Draw (pen down)', 'zh-CN': '绘制（落笔）' }, trace: { ja: 'なぞる (ペン上)', en: 'Trace (pen up)', 'zh-CN': '描摹（抬笔）' }, photo: { ja: '撮影 (ペン上)', en: 'Photograph (pen up)', 'zh-CN': '拍摄（抬笔）' } };
const surfaceNames: Record<Surface, Words> = { flat: { ja: '平面', en: 'Flat', 'zh-CN': '平面' }, curved: { ja: '曲面', en: 'Curved', 'zh-CN': '曲面' } };
const byNames: Record<Step['by'], Words> = { machine: { ja: 'プロッター', en: 'Plotter', 'zh-CN': '绘图仪' }, person: { ja: '人', en: 'A person', 'zh-CN': '人工' } };
const stateNames: Record<OperationState, Words> = { planned: { ja: '計画', en: 'Planned', 'zh-CN': '已计划' }, running: { ja: '実行中', en: 'Running', 'zh-CN': '运行中' }, partial: { ja: '途中まで', en: 'Partly drawn', 'zh-CN': '部分完成' }, completed: { ja: '完了', en: 'Completed', 'zh-CN': '完成' }, failed: { ja: '失敗', en: 'Failed', 'zh-CN': '失败' }, unknown: { ja: '不明', en: 'Unknown', 'zh-CN': '未知' } };
const stateBadges: Record<OperationState, string> = { planned: '', running: 'running', partial: 'partial', completed: 'passed', failed: 'failed', unknown: 'disconnected' };
const stateColors: Record<OperationState, string> = { planned: '#7c96b8', running: '#1f6f66', partial: '#c98612', completed: '#1f6f66', failed: '#a33a2c', unknown: '#c98612' };
const changeNames: Record<Change, Words> = { same: { ja: '', en: '', 'zh-CN': '' }, added: { ja: '計画にない', en: 'Not in the plan', 'zh-CN': '不在计划中' }, removed: { ja: '図から削除', en: 'Removed', 'zh-CN': '已从图中删除' }, moved: { ja: '順番を変更', en: 'Reordered', 'zh-CN': '顺序已变' }, changed: { ja: '計画と違う', en: 'Differs from the plan', 'zh-CN': '与计划不同' }, person: { ja: '人が描く', en: 'Drawn by a person', 'zh-CN': '人工绘制' } };
const faultNames: Record<Fault, Words> = { none: { ja: 'なし', en: 'None', 'zh-CN': '无' }, plan: { ja: '計画に失敗', en: 'Planning fails', 'zh-CN': '计划失败' }, lost: { ja: '通信が切れる', en: 'Connection drops', 'zh-CN': '通信中断' }, restart: { ja: '本体が再起動', en: 'Plotter restarts', 'zh-CN': '设备重启' }, jam: { ja: 'ペンが引っかかる', en: 'Pen jams', 'zh-CN': '笔架卡住' }, missing: { ja: '報告が欠ける', en: 'Reports get lost', 'zh-CN': '报告缺失' }, repeat: { ja: '古い報告が届く', en: 'Old reports arrive', 'zh-CN': '收到旧报告' } };
const problemNames: Record<ProblemCode, Words> = { 'no-scale': { ja: '図の幅 (mm) を入れてください', en: 'Enter the width of the drawing in mm', 'zh-CN': '请输入图的宽度（mm）' }, 'no-steps': { ja: '描く線を選んでください', en: 'Select a line to draw', 'zh-CN': '请选择要绘制的线' }, 'no-shape': { ja: '線になりません', en: 'Not a line', 'zh-CN': '不是线条' }, 'unsupported-kind': { ja: '未対応の作業', en: 'Not supported', 'zh-CN': '不支持的操作' }, 'unsupported-surface': { ja: 'このプロッターは曲面に描けません', en: 'This plotter can’t draw on a curved surface', 'zh-CN': '此绘图仪不能在曲面上绘制' }, 'out-of-range': { ja: '範囲外', en: 'Out of range', 'zh-CN': '超出范围' }, 'bad-speed': { ja: '速度が範囲外です', en: 'Speed is out of range', 'zh-CN': '速度超出范围' }, 'planner-failed': { ja: '計画を作れませんでした', en: 'The plan could not be made', 'zh-CN': '无法生成计划' } };
const save = (text: string, name: string) => { const url = URL.createObjectURL(new Blob([text], { type: 'application/json' })); const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
const browser = () => /(Edg|Firefox|Chrome|Version)\/[\d.]+/u.exec(navigator.userAgent)?.[0].replace('Version', 'Safari') ?? 'unknown';

/** Outlines with a stroke, in drawing order, and the size of the drawing in its own units. */
function outlines(svg: string): { ids: string[]; width: number; height: number } {
  const { root, elements } = prepareSvg(svg, new DOMParser());
  const box = root.getAttribute('viewBox')?.trim().split(/[\s,]+/u).map(Number); const size = (name: string) => Number.parseFloat(root.getAttribute(name) ?? '') || 0;
  const stroked = (element: Element | null): boolean => { for (let part = element; part; part = part.parentElement) { const stroke = /(?:^|;)\s*stroke\s*:\s*([^;]+)/u.exec(part.getAttribute('style') ?? '')?.[1] ?? part.getAttribute('stroke'); if (stroke) return stroke.trim() !== 'none'; } return false; };
  return { ids: [...elements].filter(([, element]) => /^(path|line|polyline|polygon|rect|circle|ellipse)$/u.test(element.localName) && !element.closest('defs, symbol, clipPath, mask, pattern, marker') && stroked(element)).map(([id]) => id), width: box?.[2] ?? (size('width') || 300), height: box?.[3] ?? (size('height') || 150) };
}

/** Orders the lines of a drawing, plans them in millimetres, runs the plan on a plotter adapter and shows what was reported back. */
export default function PlotterStudio({ adapter: given }: { adapter?: PlotterAdapter } = {}) {
  const { tr } = useI18n();
  const [adapter] = useState<PlotterAdapter>(() => given ?? createFakePlotter());
  const [book] = useState(() => new RunBook(adapter, { parallel: 1, silenceMs: 3000 }));
  const runs = useSyncExternalStore(book.subscribe, book.snapshot) as readonly PlotRun[];
  const [doc, setDoc] = useState<PlotterDocument | null>(null); const [current, setCurrent] = useState(''); const [jobId, setJobId] = useState('');
  const [layers, setLayers] = useState({ source: true, plan: true, result: true }); const [fault, setFault] = useState<Fault>('none');
  const [hand, setHand] = useState<Point[] | null>(null); const [problems, setProblems] = useState<Problem[]>([]); const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [forgotten, setForgotten] = useState<string[]>([]);
  const [ready, setReady] = useState(0); const stage = useRef<StageHandle>(null); const file = useRef<HTMLInputElement>(null); const replace = useRef<HTMLInputElement>(null); const turn = useRef(0);
  useEffect(() => () => book.dispose(), [book]);
  useEffect(() => { setReady((value) => value + 1); }, [doc?.svg]);

  const size = useMemo(() => { try { return doc && outlines(doc.svg); } catch { return null; } }, [doc?.svg]);
  const elements = doc?.steps.map((step) => step.elementId).join('\n');
  const points = useMemo(() => new Map(doc?.steps.map((step) => [step.elementId, stage.current?.pathOf(step.elementId)?.map(({ x, y }) => ({ x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 })) ?? null])), [elements, ready]);
  const steps = useMemo(() => doc?.steps.map((step) => ({ ...step, points: points.get(step.elementId) ?? null })) ?? [], [doc?.steps, points]);
  const jobs = useMemo(() => jobsOf(runs), [runs]); const job = jobs.find((item) => item.id === jobId);
  const plan = job?.attempts[0]!.manifest.input.plan ?? doc?.plan ?? null;
  const progress = useMemo(() => job ? jobProgress(job.attempts) : null, [job]);
  const changes = useMemo(() => plan && doc && ready ? planChanges(plan, steps, doc.calibration, doc.surface) : null, [plan, steps, doc?.calibration, doc?.surface, ready]);
  const planned = useMemo(() => doc?.plan && ready ? !planChanges(doc.plan, steps, doc.calibration, doc.surface).any : false, [doc?.plan, steps, doc?.calibration, doc?.surface, ready]);
  const active = runs.find((run) => ['queued', 'sent', 'running', 'cancelling'].includes(run.status));

  const report = (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause));
  /** Every edit makes an answer from the planner that is still on its way out of date. */
  const edit = (change: (doc: PlotterDocument) => PlotterDocument) => { turn.current += 1; setBusy(false); setProblems([]); setError(''); setDoc((value) => value && change(value)); };
  const calibrate = (patch: Partial<Calibration>) => edit((value) => { const used = Math.max(value.plan?.calibration.version ?? 0, ...runs.map((run) => run.manifest.input.plan.calibration.version)); return { ...value, calibration: { ...value.calibration, ...patch, version: Math.max(value.calibration.version, used + 1) } }; });
  const change = (id: string, patch: Partial<Step>) => edit((value) => ({ ...value, steps: value.steps.map((step) => step.id === id ? { ...step, ...patch } : step) }));
  const move = (at: number, by: number) => edit((value) => { const next = [...value.steps]; const [step] = next.splice(at, 1); next.splice(at + by, 0, step!); return { ...value, steps: next }; });
  /** Ids are never used again, so an old run can't point at a new line. */
  const nextId = (value: PlotterDocument) => { const used = [...value.steps.map((step) => step.id), ...(value.plan?.operations ?? []).map((item) => item.id), ...runs.flatMap((run) => run.manifest.input.plan.operations.map((item) => item.id))].map((id) => Number(/^op-(\d+)$/u.exec(id)?.[1] ?? 0)); return `op-${Math.max(0, ...used) + 1}`; };
  const newStep = (value: PlotterDocument, elementId: string, by: Step['by'] = 'machine'): Step => ({ id: nextId(value), elementId, kind: 'draw', speed: 40, by });
  const load = (svg: string, name: string, calibration: Calibration) => {
    const { ids } = outlines(svg); book.restore([]); turn.current += 1; setBusy(false); setProblems([]); setError(''); setJobId(''); setCurrent(''); setHand(null); setForgotten([]);
    setDoc({ name, svg, surface: 'flat', plan: null, calibration, steps: ids.slice(0, 500).map((elementId, at) => ({ id: `op-${at + 1}`, elementId, kind: 'draw', speed: 40, by: 'machine' })) });
  };
  const open = async (source: string, name: string) => {
    try {
      if (!source.trimStart().startsWith('{')) { load(source, name.replace(/\.[^.]+$/u, ''), { version: 1, mmPerUnit: 0, x: 0, y: 0 }); return; }
      const saved = await readRunFile(source, fileKind, { document: parsePlotterDocument, input: parsePlotInput, sample: parsePlotSample });
      load(saved.document.svg, saved.document.name, saved.document.calibration); book.restore(saved.runs); setDoc(saved.document); setJobId(jobsOf(saved.runs).at(-1)?.id ?? '');
    } catch (cause) { report(cause); }
  };
  const openExample = async () => { try { const response = await fetch(assetUrl('demos/plotter-house.svg')); if (!response.ok) throw new Error(`HTTP ${response.status}`); load(await response.text(), 'plotter-house', { version: 1, mmPerUnit: 0.5, x: 10, y: 10 }); } catch (cause) { report(cause); } };
  /** Puts an edited drawing in place of this one. Lines with the same id keep their operation. */
  const swap = (svg: string) => { try { const { ids } = outlines(svg); edit((value) => { const kept = { ...value, svg, steps: value.steps.filter((step) => ids.includes(step.elementId)) }; for (const elementId of ids) if (!kept.steps.some((step) => step.elementId === elementId)) kept.steps = [...kept.steps, newStep(kept, elementId)]; return kept; }); } catch (cause) { report(cause); } };

  const makePlan = async () => {
    if (!doc) return;
    const mine = turn.current += 1; setBusy(true); setError(''); setProblems([]);
    try {
      const answer = await adapter.plan({ drawing: (await digest(doc.svg)).slice(0, 12), steps, calibration: doc.calibration, surface: doc.surface, fault });
      if (mine !== turn.current) return;
      setProblems(answer.problems); if (answer.plan) { setDoc((value) => value && { ...value, plan: answer.plan }); setJobId(''); }
    } catch (cause) { if (mine === turn.current) report(cause); } finally { if (mine === turn.current) setBusy(false); }
  };
  const start = async (work: () => Promise<Parameters<typeof book.start>[0] | null>) => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      for (const item of jobs) if (item.attempts.at(-1)!.status === 'disconnected' && (await adapter.job(item.id))?.running) throw new Error(tr({ ja: 'プロッターは前の作業を続けています。再接続してください。', en: 'The plotter is still working on the last job. Reconnect to it.', 'zh-CN': '绘图仪仍在执行上一项作业，请重新连接。' }));
      const input = await work(); if (!input) return;
      await book.start(input, { drawing: input.plan.drawing, calibration: String(input.plan.calibration.version), plan: input.plan.id, environment: browser() }, attemptId(input.jobId, input.attempt)); setJobId(input.jobId);
    } catch (cause) { report(cause); } finally { setBusy(false); }
  };
  const draw = () => start(async () => ({ jobId: crypto.randomUUID().slice(0, 8), attempt: 1, plan: doc!.plan!, from: {}, fault }));
  const goOn = (id: string, attempts: PlotRun[]) => start(async () => { const next = await continueJob(adapter, attempts); if (next === 'running') { book.reconnect(attempts.at(-1)!.manifest.runId); return null; } if (!next) setForgotten((value) => [...value, id]); return next; });
  const reconnect = async (id: string, runId: string) => { if (await adapter.job(id)) book.reconnect(runId); else setForgotten((value) => [...new Set([...value, id])]); };
  const finishHand = () => { if (!doc || !hand || hand.length < 2) return; try { const added = addLine(doc.svg, hand); edit((value) => ({ ...value, svg: added.svg, steps: [...value.steps, newStep(value, added.elementId, 'person')] })); setHand(null); } catch (cause) { report(cause); } };

  const line = (items: Point[]) => items.map(({ x, y }) => `${x},${y}`).join(' '); const unit = Math.max(size?.width ?? 300, size?.height ?? 150) / 300;
  const scale = doc && doc.calibration.mmPerUnit > 0 ? doc.calibration : null;
  const corner = scale && toDrawing({ x: 0, y: 0 }, scale); const far = scale && toDrawing({ x: adapter.capabilities.width, y: adapter.capabilities.height }, scale);
  const first = progress && plan ? [...progress.values()] : []; const drawn = first.reduce((sum, item) => sum + item.drawn, 0); const offset = job ? largestOffset(job.attempts) : null;
  const badge = (state: OperationState) => <i className="run-badge" data-status={stateBadges[state]}>{tr(stateNames[state])}</i>;
  const changeBadge = (value: Change) => value !== 'same' && <i className="run-badge" data-status={value === 'person' ? undefined : 'partial'}>{tr(changeNames[value])}</i>;
  const lastRun = job?.attempts.at(-1);
  const jobBadge = (attempts: PlotRun[]) => isJobComplete(attempts) ? badge('completed') : attempts.at(-1)!.status === 'passed' ? <i className="run-badge" data-status="partial">{tr({ ja: '報告が{n}件欠落', en: '{n} reports missing', 'zh-CN': '缺少 {n} 条报告' }, { n: attempts.reduce((sum, run) => sum + run.missing.length, 0) })}</i> : <RunBadge record={attempts.at(-1)!} />;

  return <div className="wst-shell" data-testid="plotter-studio">
    <header>
      <span className="brand-mark"><ScanLine size={16} /></span><h1>{doc?.name ?? tr({ ja: 'ペンプロッター', en: 'Pen plotter', 'zh-CN': '笔式绘图仪' })}</h1>
      {doc && <><button onClick={() => file.current?.click()}><FolderOpen size={15} />{tr({ ja: '開く', en: 'Open', 'zh-CN': '打开' })}</button>
        <button onClick={() => save(writeRunFile(fileKind, doc, runs), `${doc.name}.plotter.json`)}><Download size={15} />{tr({ ja: '保存', en: 'Save', 'zh-CN': '保存' })}</button>
        {active ? <>{!planned && <button disabled={busy} onClick={() => void makePlan()}><Route size={15} />{tr({ ja: '計画を作る', en: 'Plan', 'zh-CN': '生成计划' })}</button>}<button className="wst-primary" disabled={active.status === 'cancelling'} onClick={() => book.cancel(active.manifest.runId)}><Ban size={15} />{tr({ ja: '停止', en: 'Stop', 'zh-CN': '停止' })}</button></>
          : planned ? <button className="wst-primary" disabled={busy} onClick={() => void draw()}><Play size={15} />{adapter.kind === 'fake' ? tr({ ja: '描く (模擬)', en: 'Draw (fake)', 'zh-CN': '绘制（模拟）' }) : tr({ ja: '描く', en: 'Draw', 'zh-CN': '绘制' })}</button>
            : <button className="wst-primary" disabled={busy || !scale} onClick={() => void makePlan()}><Route size={15} />{tr({ ja: '計画を作る', en: 'Plan', 'zh-CN': '生成计划' })}</button>}</>}
    </header>
    <input ref={file} className="visually-hidden" type="file" accept=".svg,.json,image/svg+xml,application/json" data-testid="plotter-file" onChange={(event) => { const item = event.target.files?.[0]; event.target.value = ''; if (item) void item.text().then((source) => open(source, item.name)); }} />
    <input ref={replace} className="visually-hidden" type="file" accept=".svg,image/svg+xml" data-testid="plotter-replace" onChange={(event) => { const item = event.target.files?.[0]; event.target.value = ''; if (item) void item.text().then(swap); }} />
    {error && <p className="wst-error" role="alert">{error}</p>}
    {!doc ? <main className="wst-empty">
      <button className="wst-primary" onClick={() => file.current?.click()}><FolderOpen size={16} />{tr({ ja: '図を開く', en: 'Open a drawing', 'zh-CN': '打开图纸' })}</button>
      <button onClick={() => void openExample()}>{tr({ ja: '例を見る', en: 'See an example', 'zh-CN': '查看示例' })}</button>
    </main> : <main>
      <section className="wst-preview plt-main">
        <div className="plt-tools">
          {([['source', { ja: '原図', en: 'Drawing', 'zh-CN': '原图' }], ['plan', { ja: '計画', en: 'Plan', 'zh-CN': '计划' }], ['result', { ja: '結果', en: 'Result', 'zh-CN': '结果' }]] as const).map(([key, name]) => <label key={key}><input type="checkbox" checked={layers[key]} onChange={(event) => setLayers({ ...layers, [key]: event.target.checked })} />{tr(name)}</label>)}
          <span />
          {hand ? <><button disabled={hand.length < 2} onClick={finishHand}><Check size={14} />{tr({ ja: '線を追加', en: 'Add the line', 'zh-CN': '添加线条' })}</button><button aria-label={tr({ ja: 'やめる', en: 'Cancel', 'zh-CN': '取消' })} onClick={() => setHand(null)}><X size={14} /></button></>
            : <><button onClick={() => setHand([])}><PencilLine size={14} />{tr({ ja: '手描きの線', en: 'Hand-drawn line', 'zh-CN': '手绘线条' })}</button><button onClick={() => replace.current?.click()}>{tr({ ja: '図を差し替え', en: 'Replace drawing', 'zh-CN': '替换图纸' })}</button></>}
        </div>
        <div className="plt-stage" data-source={layers.source} data-hand={Boolean(hand)}>
          <SvgStage ref={stage} svg={doc.svg} label={tr({ ja: '図', en: 'Drawing', 'zh-CN': '图纸' })} selected={doc.steps.find((step) => step.id === current)?.elementId}
            onPoint={hand ? (point) => setHand([...hand, point]) : undefined}
            onSelect={hand ? undefined : (elementId) => { const step = doc.steps.find((item) => item.elementId === elementId); if (step) setCurrent(step.id); else if (size?.ids.includes(elementId)) edit((value) => { const added = newStep(value, elementId); setCurrent(added.id); return { ...value, steps: [...value.steps, added] }; }); }}>
            {corner && far && <rect x={corner.x} y={corner.y} width={far.x - corner.x} height={far.y - corner.y} fill="none" stroke="#8d8c85" strokeWidth={unit} strokeDasharray={`${unit * 5} ${unit * 4}`} />}
            {layers.plan && plan?.operations.map((operation) => { const state = changes?.steps.get(operation.id); const old = !state || state === 'changed' || state === 'person'; return <g key={operation.id} data-plan={operation.id}>
              {operation.source.map((stroke, index) => <polyline key={index} points={line(stroke)} fill="none" stroke={old ? '#c98612' : '#7c96b8'} strokeWidth={unit * 3} strokeOpacity={0.6} strokeDasharray={operation.kind === 'draw' && !old ? undefined : `${unit * 5} ${unit * 4}`} />)}</g>; })}
            {layers.result && job?.attempts.flatMap((run) => drawnLines(run).map((item, at) => { const state = progress!.get(item.op)!.state; const kind = plan!.operations.find((operation) => operation.id === item.op)!.kind; return <polyline key={`${run.manifest.runId}-${at}`} data-result={item.op} points={line(item.points.map((point) => toDrawing(point, run.manifest.input.plan.calibration)))} fill="none" stroke={stateColors[state]} strokeWidth={unit * (current === item.op ? 3.5 : 2)} strokeLinecap="round" strokeDasharray={kind === 'draw' ? undefined : `${unit * 2} ${unit * 4}`} />; }))}
            {layers.plan && plan?.operations.map((operation, at) => { const start = operation.source[0]![0]!; return <g key={operation.id}><circle cx={start.x} cy={start.y} r={unit * 6} fill="#fff" stroke="#7c96b8" strokeWidth={unit} /><text x={start.x} y={start.y + unit * 3} textAnchor="middle" fontSize={unit * 8} fill="#3a3a36">{at + 1}</text></g>; })}
            {hand && <><polyline points={line(hand)} fill="none" stroke="#1f1f1d" strokeWidth={unit * 2} />{hand.map((point, at) => <circle key={at} cx={point.x} cy={point.y} r={unit * 2.5} fill="#1f1f1d" />)}</>}
          </SvgStage>
        </div>
        {plan && <table className="plt-table" data-testid="plotter-result"><tbody>
          <tr><th>{tr({ ja: '実行先', en: 'Runs on', 'zh-CN': '运行端' })}</th><td><i className="run-badge">{tr(runnerKindNames[lastRun?.manifest.runner.kind ?? adapter.kind])}</i> {lastRun?.manifest.runner.id ?? adapter.id} v{lastRun?.manifest.runner.version ?? adapter.version}{lastRun && ` · ${lastRun.manifest.versions.environment}`}</td></tr>
          <tr><th>{tr({ ja: '結果', en: 'Result', 'zh-CN': '结果' })}</th><td>{!job ? tr({ ja: '未実行', en: 'Not run', 'zh-CN': '未运行' }) : <>{jobBadge(job.attempts)} {first.filter((item) => item.state === 'completed').length} / {plan.operations.length}</>}</td></tr>
          <tr><th>{tr({ ja: '長さ', en: 'Length', 'zh-CN': '长度' })}</th><td>{job && `${drawn.toFixed(1)} / `}{plan.length.toFixed(1)} mm</td></tr>
          {offset !== null && <tr><th>{tr({ ja: '計画との差', en: 'Largest offset', 'zh-CN': '最大偏差' })}</th><td>{offset.toFixed(2)} mm</td></tr>}
          <tr className={changes?.any ? 'is-different' : ''}><th>{tr({ ja: '計画の版', en: 'Plan', 'zh-CN': '计划版本' })}</th><td><code>{plan.id}</code> · {tr({ ja: '図', en: 'drawing', 'zh-CN': '图纸' })} <code>{plan.drawing}</code> · {tr({ ja: '校正', en: 'calibration', 'zh-CN': '校准' })} {plan.calibration.version} ({plan.calibration.mmPerUnit.toFixed(4)} mm) {changes?.any && <i className="run-badge" data-status="partial">{tr({ ja: '今の図と違う', en: 'Differs from the drawing', 'zh-CN': '与当前图纸不同' })}</i>}{changes?.calibration && <i className="run-badge" data-status="partial">{tr({ ja: '校正が違う', en: 'Other calibration', 'zh-CN': '校准不同' })}</i>}</td></tr>
        </tbody></table>}
      </section>
      <aside>
        <div className="plt-fields">
          <label>{tr({ ja: '図の幅 (mm)', en: 'Drawing width (mm)', 'zh-CN': '图宽（mm）' })}<input type="number" min={0} step="any" value={scale && size ? Math.round(scale.mmPerUnit * size.width * 100) / 100 : ''} placeholder="—" onChange={(event) => size && calibrate({ mmPerUnit: Math.max(0, Number(event.target.value)) / size.width })} /></label>
          <label>{tr({ ja: '左 (mm)', en: 'Left (mm)', 'zh-CN': '左（mm）' })}<input type="number" step="any" value={doc.calibration.x} onChange={(event) => calibrate({ x: Number(event.target.value) })} /></label>
          <label>{tr({ ja: '上 (mm)', en: 'Top (mm)', 'zh-CN': '上（mm）' })}<input type="number" step="any" value={doc.calibration.y} onChange={(event) => calibrate({ y: Number(event.target.value) })} /></label>
          <label>{tr({ ja: '面', en: 'Surface', 'zh-CN': '表面' })}<select value={doc.surface} onChange={(event) => edit((value) => ({ ...value, surface: event.target.value as Surface }))}>{Object.entries(surfaceNames).map(([key, name]) => <option key={key} value={key}>{tr(name)}</option>)}</select></label>
          {adapter.faults && <label>{tr({ ja: '模擬の故障', en: 'Fake fault', 'zh-CN': '模拟故障' })}<select data-testid="plotter-fault" value={fault} onChange={(event) => { setFault(event.target.value as Fault); setProblems([]); }}>{adapter.faults.map((key) => <option key={key} value={key}>{tr(faultNames[key])}</option>)}</select></label>}
        </div>
        {(problems.some((item) => !item.operationId) || !scale) && <p className="plt-problem" role="status">{(scale ? problems.filter((item) => !item.operationId) : [{ code: 'no-scale' as const }]).map((item) => tr(problemNames[item.code])).join(' · ')}</p>}
        <h2>{tr({ ja: '線の順番', en: 'Order of lines', 'zh-CN': '线条顺序' })}</h2>
        <ol data-testid="plotter-steps">{steps.map((step, at) => { const state = progress?.get(step.id); const difference = changes?.steps.get(step.id) ?? (step.by === 'person' ? 'person' : 'same'); const problem = problems.filter((item) => item.operationId === step.id); const from = step.points?.[0]; const placed = from && toPlotter(from, doc.calibration); return <li key={step.id} data-step={step.id} className={step.id === current ? 'is-selected' : ''}>
          <button className="wst-row" aria-expanded={step.id === current} onClick={() => setCurrent(step.id === current ? '' : step.id)}><b>{at + 1}. {step.elementId}</b><span>{state && badge(state.state)}{changeBadge(difference)}{problem.map((item) => <i key={item.code} className="run-badge" data-status="failed">{tr(problemNames[item.code])}</i>)}</span></button>
          {step.id === current && <div className="wst-fields">
            <label>{tr({ ja: '作業', en: 'Operation', 'zh-CN': '作业' })}<select value={step.kind} onChange={(event) => change(step.id, { kind: event.target.value as Kind })}>{Object.entries(kindNames).map(([key, name]) => <option key={key} value={key}>{tr(name)}</option>)}</select></label>
            <label>{tr({ ja: '速度 (mm/s)', en: 'Speed (mm/s)', 'zh-CN': '速度（mm/s）' })}<input type="number" min={1} max={adapter.capabilities.maxSpeed} value={step.speed} onChange={(event) => change(step.id, { speed: Number(event.target.value) })} /></label>
            <label>{tr({ ja: '描く人', en: 'Drawn by', 'zh-CN': '绘制者' })}<select value={step.by} onChange={(event) => change(step.id, { by: event.target.value as Step['by'] })}>{Object.entries(byNames).map(([key, name]) => <option key={key} value={key}>{tr(name)}</option>)}</select></label>
            <div className="plt-actions"><button disabled={!at} aria-label={tr({ ja: '前へ', en: 'Earlier', 'zh-CN': '提前' })} onClick={() => move(at, -1)}><ArrowUp size={14} /></button><button disabled={at === steps.length - 1} aria-label={tr({ ja: '後へ', en: 'Later', 'zh-CN': '延后' })} onClick={() => move(at, 1)}><ArrowDown size={14} /></button><button aria-label={tr({ ja: '{name}を外す', en: 'Leave out {name}', 'zh-CN': '移除{name}' }, { name: step.elementId })} onClick={() => edit((value) => ({ ...value, steps: value.steps.filter((item) => item.id !== step.id) }))}><Trash2 size={14} /></button></div>
            <dl><dt>{tr({ ja: '図の始点', en: 'Start in drawing', 'zh-CN': '图中起点' })}</dt><dd>{from ? `${from.x.toFixed(1)}, ${from.y.toFixed(1)}` : '—'}</dd><dt>{tr({ ja: '機械の始点', en: 'Start on plotter', 'zh-CN': '设备起点' })}</dt><dd>{placed ? `${placed.x.toFixed(1)}, ${placed.y.toFixed(1)} mm` : '—'}</dd>{state && <><dt>{tr({ ja: '報告された長さ', en: 'Reported length', 'zh-CN': '报告的长度' })}</dt><dd>{state.drawn.toFixed(1)} mm</dd></>}</dl>
          </div>}
        </li>; })}
        {changes?.removed.filter((item) => !doc.steps.some((step) => step.id === item.id)).map((item) => <li key={item.id} data-step={item.id}><div className="plt-removed"><b>{item.elementId}</b><span>{progress?.get(item.id) && badge(progress.get(item.id)!.state)}{changeBadge('removed')}</span></div></li>)}</ol>
        {(jobs.length > 0 || doc.plan) && <><h2>{tr({ ja: '計画と実行', en: 'Plan and runs', 'zh-CN': '计划与运行' })}</h2><ul className="plt-jobs" data-testid="plotter-jobs">
          {doc.plan && <li className={!job ? 'is-selected' : ''}><button className="wst-row" aria-pressed={!job} onClick={() => setJobId('')}><b>{tr({ ja: '今の計画', en: 'Current plan', 'zh-CN': '当前计划' })}</b><span><code>{doc.plan.id.slice(0, 6)}</code></span></button></li>}
          {jobs.map(({ id, attempts }, at) => { const last = attempts.at(-1)!; const complete = isJobComplete(attempts); return <li key={id} data-job={id} className={id === jobId ? 'is-selected' : ''}><button className="wst-row" aria-pressed={id === jobId} onClick={() => setJobId(id)}><b>{tr({ ja: '{n}枚目', en: 'Sheet {n}', 'zh-CN': '第 {n} 张' }, { n: at + 1 })}{attempts.length > 1 && ` · ${tr({ ja: '{n}回目', en: 'part {n}', 'zh-CN': '第 {n} 次' }, { n: attempts.length })}`}</b><span>{jobBadge(attempts)}</span></button>
            {!complete && <div className="plt-actions">{forgotten.includes(id) ? <p className="plt-problem">{tr({ ja: 'プロッターに記録がありません', en: 'The plotter has no record', 'zh-CN': '绘图仪没有记录' })}</p>
              : isFinished(last) && !last.missing.length ? <button disabled={busy || Boolean(active)} onClick={() => void goOn(id, attempts)}><Play size={14} />{tr({ ja: '続きから', en: 'Continue', 'zh-CN': '继续' })}</button> : active !== last && <RunActions record={last} onCancel={() => book.cancel(last.manifest.runId)} onReconnect={() => void reconnect(id, last.manifest.runId)} />}</div>}</li>; })}
        </ul></>}
      </aside>
    </main>}
  </div>;
}
