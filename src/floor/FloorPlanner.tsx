import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Copy, Download, FolderOpen, Map as MapIcon, Play, Plus, RotateCw, ScanLine, Trash2 } from 'lucide-react';
import { assetUrl } from '../runtime';
import { useI18n } from '../i18n';
import { RunActions, RunBadge, runnerKindNames } from '../runs/RunParts';
import SvgStage from '../runs/SvgStage';
import { digest, isFinished, isPartial, readRunFile, RunBook, writeRunFile } from '../runs/runs';
import { calibrate, conditionChanges, createFloorRunner, mapFiles, parseFloorDocument, parseFloorInput, parsePose, pathLength, rasterize, regionChanges, toDrawing, toFloor, type CalibrationProblem, type FloorDocument, type FloorInput, type FloorRun, type Layout, type PlanResult, type Point, type RegionKind, type Unit } from './floor';
import './floor.css';

type Tool = 'none' | 'calibrate' | 'start' | 'goal' | RegionKind;
type Label = { ja: string; en: string; 'zh-CN': string };
const fileKind = 'astra-floor';
const runColors = ['#1f6f66', '#b4532a'];
const areaColors: Record<RegionKind, string> = { wall: '#4c4c47', keepout: '#c0392b', unknown: '#7a6bb0' };
const toolNames: Record<Exclude<Tool, 'none'>, Label> = { calibrate: { ja: '対応点', en: 'Match point', 'zh-CN': '对应点' }, wall: { ja: '壁', en: 'Wall', 'zh-CN': '墙' }, keepout: { ja: '進入禁止', en: 'Keep out', 'zh-CN': '禁止进入' }, unknown: { ja: '不明', en: 'Unknown', 'zh-CN': '未知' }, start: { ja: '出発', en: 'Start', 'zh-CN': '起点' }, goal: { ja: '目標', en: 'Goal', 'zh-CN': '目标' } };
const problemNames: Record<CalibrationProblem, Label> = {
  'too-few': { ja: '対応点が2つ以上いります', en: 'Needs two or more points', 'zh-CN': '至少需要两个对应点' }, 'same-place': { ja: '対応点が同じ場所です', en: 'The points are in one place', 'zh-CN': '对应点在同一位置' },
  unchecked: { ja: '3点目がなく、誤差を確かめられません', en: 'Add a third point to check the error', 'zh-CN': '缺少第三点，无法检验误差' }, flipped: { ja: '軸の向きが逆です', en: 'An axis is reversed', 'zh-CN': '坐标轴方向相反' },
  unit: { ja: '単位が実測と合いません', en: 'The unit does not match the measured distance', 'zh-CN': '单位与实测不符' }, residual: { ja: '対応点どうしが食い違います', en: 'The points disagree', 'zh-CN': '对应点互相矛盾' },
};
const resultNames: Record<PlanResult, Label> = { path: { ja: '通れる', en: 'Path found', 'zh-CN': '可通行' }, 'no-path': { ja: '経路なし', en: 'No path', 'zh-CN': '无路径' }, 'unknown-area': { ja: '不明な場所を通る', en: 'Crosses an unknown area', 'zh-CN': '经过未知区域' }, collision: { ja: '出発か目標で衝突', en: 'Collision at start or goal', 'zh-CN': '起点或目标处碰撞' }, unsupported: { ja: 'この走行方式は未対応', en: 'Drive not supported', 'zh-CN': '不支持此驱动方式' } };
const changeNames = { calibration: { ja: '校正', en: 'Calibration', 'zh-CN': '校准' }, goal: { ja: '出発・目標', en: 'Start / goal', 'zh-CN': '起点／目标' }, robot: { ja: 'ロボット', en: 'Robot', 'zh-CN': '机器人' }, resolution: { ja: 'セル', en: 'Cell', 'zh-CN': '栅格' }, added: { ja: '追加', en: 'added', 'zh-CN': '新增' }, removed: { ja: '削除', en: 'removed', 'zh-CN': '删除' }, changed: { ja: '変更', en: 'changed', 'zh-CN': '更改' } };
const save = (blob: Blob, name: string) => { const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
const drawingSize = (svg: string) => { const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement; const box = root.getAttribute('viewBox')?.trim().split(/[\s,]+/u).map(Number); return { x: box?.[0] ?? 0, y: box?.[1] ?? 0, width: box?.[2] ?? (Number.parseFloat(root.getAttribute('width') ?? '') || 300), height: box?.[3] ?? (Number.parseFloat(root.getAttribute('height') ?? '') || 150) }; };
const isResult = (value: string): value is PlanResult => value in resultNames;

/** Fits a floor drawing to real measurements, marks areas on it and compares where a robot can go in two layouts. */
export default function FloorPlanner() {
  const { tr } = useI18n();
  const [doc, setDoc] = useState<FloorDocument | null>(null);
  const [layoutId, setLayoutId] = useState('');
  const [tool, setTool] = useState<Tool>('none');
  const [corner, setCorner] = useState<Point | null>(null);
  const [selected, setSelected] = useState('');
  const [compared, setCompared] = useState<string[]>([]);
  const [view, setView] = useState({ zoom: 1, turns: 0 });
  const [error, setError] = useState('');
  const [currentDigests, setCurrentDigests] = useState<ReadonlyMap<string, string>>(new Map());
  const file = useRef<HTMLInputElement>(null);
  const [book] = useState(() => new RunBook(createFloorRunner(), { parallel: 2, silenceMs: 3000 }));
  const runs = useSyncExternalStore(book.subscribe, book.snapshot) as readonly FloorRun[];
  useEffect(() => () => book.dispose(), [book]);

  const size = useMemo(() => drawingSize(doc?.svg ?? '<svg/>'), [doc?.svg]);
  const fitted = useMemo(() => doc && calibrate(doc.calibration), [doc?.calibration]);
  const layout = doc?.layouts.find((item) => item.id === layoutId);
  /** What each layout would be planned with now, or why it can't be. */
  const inputs = useMemo(() => {
    const result = new Map<string, FloorInput | string>();
    if (!doc || !fitted?.transform || !doc.start || !doc.goal) return result;
    for (const item of doc.layouts) try {
      result.set(item.id, { layout: item, transform: fitted.transform, grid: rasterize(item, fitted.transform, size, doc.resolution), start: toFloor(fitted.transform, doc.start), goal: toFloor(fitted.transform, doc.goal), robot: doc.robot });
    } catch (cause) { result.set(item.id, cause instanceof Error ? cause.message : String(cause)); }
    return result;
  }, [doc, fitted, size]);
  useEffect(() => { let live = true; void Promise.all([...inputs].map(async ([id, value]) => [id, typeof value === 'string' ? '' : await digest(value)] as const)).then((entries) => { if (live) setCurrentDigests(new Map(entries)); }); return () => { live = false; }; }, [inputs]);
  const isCurrent = (run: FloorRun) => currentDigests.get(run.manifest.input.layout.id) === run.manifest.inputDigest;

  const open = async (text: string, name: string) => {
    setError(''); setTool('none'); setCorner(null);
    try {
      if (text.trimStart().startsWith('{')) {
        const saved = await readRunFile(text, fileKind, { document: parseFloorDocument, input: parseFloorInput, sample: parsePose });
        book.restore(saved.runs); setDoc(saved.document); setLayoutId(saved.document.layouts[0]?.id ?? ''); setCompared(saved.runs.slice(-2).map((run) => run.manifest.runId));
      } else {
        const id = crypto.randomUUID();
        book.restore([]); setCompared([]); setLayoutId(id);
        setDoc({ name: name.replace(/\.[^.]+$/u, ''), svg: text, calibration: { revision: 1, unit: 'm', points: [], checkMetres: null }, layouts: [{ id, name: 'A', revision: 1, regions: [] }], start: null, goal: null, robot: { name: tr({ ja: '搬送台車', en: 'Cart', 'zh-CN': '搬运车' }), length: 0.8, width: 0.6, drive: 'differential' }, resolution: 0.1 });
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const openExample = async () => {
    try {
      const response = await fetch(assetUrl('demos/floor-warehouse.svg')); if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const svg = await response.text();
      const area = (id: string, name: string, kind: RegionKind, x: number, y: number, width: number, height: number) => ({ id, name, kind, from: { x, y }, to: { x: x + width, y: y + height } });
      const walls = [area('n', 'North', 'wall', 0, 0, 600, 8), area('s', 'South', 'wall', 0, 352, 600, 8), area('w', 'West', 'wall', 0, 0, 8, 360), area('e', 'East', 'wall', 592, 0, 8, 360), area('a', 'Shelf A', 'wall', 190, 8, 24, 200), area('b', 'Shelf B', 'wall', 370, 150, 24, 202), area('bench', 'Workbench', 'wall', 490, 60, 70, 40)];
      const keep = area('k', tr(toolNames.keepout), 'keepout', 394, 100, 30, 60);
      book.restore([]); setCompared([]); setError(''); setLayoutId('a');
      setDoc({ name: 'floor-warehouse', svg, calibration: { revision: 1, unit: 'mm', checkMetres: 11.2, points: [{ drawing: { x: 20, y: 332 }, floor: { x: 0, y: 0 } }, { drawing: { x: 580, y: 332 }, floor: { x: 11200, y: 0 } }, { drawing: { x: 20, y: 28 }, floor: { x: 0, y: 6080 } }] },
        layouts: [{ id: 'a', name: 'A', revision: 1, regions: [...walls, keep] }, { id: 'b', name: 'B', revision: 1, regions: [...walls.map((item) => item.id === 'b' ? { ...item, from: { x: 370, y: 40 } } : item), keep] }],
        start: { x: 90, y: 90 }, goal: { x: 505, y: 280 }, robot: { name: tr({ ja: '搬送台車', en: 'Cart', 'zh-CN': '搬运车' }), length: 0.8, width: 0.6, drive: 'differential' }, resolution: 0.1 });
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };

  const changeCalibration = (patch: Partial<FloorDocument['calibration']>) => setDoc((value) => value && { ...value, calibration: { ...value.calibration, ...patch, revision: runs.some((run) => run.manifest.versions.calibration === String(value.calibration.revision)) ? value.calibration.revision + 1 : value.calibration.revision } });
  const changeLayout = (regions: (current: Layout['regions']) => Layout['regions']) => setDoc((value) => value && { ...value, layouts: value.layouts.map((item) => item.id !== layoutId ? item : { ...item, regions: regions(item.regions), revision: item.revision + (runs.some((run) => run.manifest.input.layout.id === item.id && run.manifest.input.layout.revision === item.revision) ? 1 : 0) }) });
  const place = (at: Point) => {
    if (!doc || tool === 'none') return;
    const point = { x: Math.round(at.x * 100) / 100, y: Math.round(at.y * 100) / 100 };
    if (tool === 'start' || tool === 'goal') { setDoc({ ...doc, [tool]: point }); setTool('none'); }
    else if (tool === 'calibrate') changeCalibration({ points: [...doc.calibration.points, { drawing: point, floor: { x: 0, y: 0 } }] });
    else if (!corner) setCorner(point);
    else { const id = crypto.randomUUID(); changeLayout((regions) => [...regions, { id, name: `${tr(toolNames[tool])} ${regions.filter((item) => item.kind === tool).length + 1}`, kind: tool, from: corner, to: point }]); setCorner(null); setSelected(id); }
  };
  const plan = async () => {
    if (!doc) return;
    setError('');
    try {
      const drawing = (await digest(doc.svg)).slice(0, 12); const started: string[] = [];
      for (const item of doc.layouts) {
        const input = inputs.get(item.id);
        if (typeof input !== 'object') { if (input) setError(input); continue; }
        const inputDigest = await digest(input);
        // A finished plan for exactly these conditions is already the answer.
        const known = runs.find((run) => run.manifest.inputDigest === inputDigest && isFinished(run) && !isPartial(run));
        started.push((known ?? await book.start(input, { drawing, calibration: String(doc.calibration.revision), layout: String(item.revision) })).manifest.runId);
      }
      setCompared(started.slice(0, 2));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const exportMap = async () => {
    const input = inputs.get(layoutId);
    if (!doc || typeof input !== 'object') return;
    const { default: JSZip } = await import('jszip'); const zip = new JSZip();
    for (const [name, values] of [['map', input.grid.map], ['keepout_mask', input.grid.mask]] as const) { const { pgm, yaml } = mapFiles(input.grid, values, name); zip.file(`${name}.pgm`, pgm); zip.file(`${name}.yaml`, yaml); }
    zip.file('source.json', JSON.stringify({ drawing: await digest(doc.svg), calibration: doc.calibration, layout: { id: input.layout.id, revision: input.layout.revision }, note: 'Made from the drawing. Not checked with Nav2 or a robot.' }, null, 2));
    save(await zip.generateAsync({ type: 'blob' }), `${doc.name}-${input.layout.name}-map.zip`);
  };

  const shown = compared.flatMap((id) => runs.find((run) => run.manifest.runId === id) ?? []);
  const unit = Math.max(size.width, size.height) / 100;
  const visible = shown.filter((run) => run.manifest.input.layout.id === layoutId);
  const conditions = shown.length === 2 ? conditionChanges(shown[0]!.manifest.input, shown[1]!.manifest.input) : [];
  const areas = shown.length === 2 ? regionChanges(shown[0]!.manifest.input.layout, shown[1]!.manifest.input.layout) : [];
  const cannot = !fitted?.transform || !doc?.start || !doc.goal;
  const place2 = (point: Point | null) => point && fitted?.transform ? (({ x, y }) => `${x.toFixed(2)}, ${y.toFixed(2)} m`)(toFloor(fitted.transform, point)) : '—';

  return <div className="wst-shell" data-testid="floor-planner">
    <header>
      <span className="brand-mark"><ScanLine size={16} /></span><h1>{doc?.name ?? tr({ ja: '図面でロボットの通り道を比べる', en: 'Compare robot routes on a floor plan', 'zh-CN': '在平面图上比较机器人路线' })}</h1>
      {doc && <button onClick={() => file.current?.click()}><FolderOpen size={15} />{tr({ ja: '開く', en: 'Open', 'zh-CN': '打开' })}</button>}
      {doc && <button onClick={() => save(new Blob([writeRunFile(fileKind, doc, runs)], { type: 'application/json' }), `${doc.name}.floor.json`)}><Download size={15} />{tr({ ja: '保存', en: 'Save', 'zh-CN': '保存' })}</button>}
      {doc && <button disabled={typeof inputs.get(layoutId) !== 'object'} onClick={() => void exportMap()}><MapIcon size={15} />{tr({ ja: '地図', en: 'Map', 'zh-CN': '地图' })}</button>}
      {doc && <button className="wst-primary" disabled={cannot} onClick={() => void plan()}><Play size={15} />{tr({ ja: '経路を計算', en: 'Plan routes', 'zh-CN': '计算路线' })}</button>}
    </header>
    <input ref={file} className="visually-hidden" type="file" accept=".svg,.json,image/svg+xml,application/json" data-testid="floor-file" onChange={(event) => { const item = event.target.files?.[0]; event.target.value = ''; if (item) void item.text().then((text) => open(text, item.name)); }} />
    {error && <p className="wst-error" role="alert">{error}</p>}
    {!doc ? <main className="wst-empty">
      <button className="wst-primary" onClick={() => file.current?.click()}><FolderOpen size={16} />{tr({ ja: '図面を開く', en: 'Open a floor plan', 'zh-CN': '打开平面图' })}</button>
      <button onClick={() => void openExample()}>{tr({ ja: '例を見る', en: 'See an example', 'zh-CN': '查看示例' })}</button>
    </main> : <main>
      <section className="wst-preview flr-main">
        <div className="flr-tools" role="toolbar" aria-label={tr({ ja: '図に置くもの', en: 'Place on the drawing', 'zh-CN': '放置到图纸' })}>
          {(Object.keys(toolNames) as Array<keyof typeof toolNames>).map((item) => <button key={item} aria-pressed={tool === item} onClick={() => { setTool(tool === item ? 'none' : item); setCorner(null); }}>{item in areaColors && <i style={{ background: areaColors[item as RegionKind] }} />}{tr(toolNames[item])}</button>)}
          <span />
          <input type="range" min={1} max={4} step={0.25} value={view.zoom} aria-label={tr({ ja: '拡大', en: 'Zoom', 'zh-CN': '缩放' })} onChange={(event) => setView({ ...view, zoom: Number(event.target.value) })} />
          <button aria-label={tr({ ja: '表示を回す', en: 'Rotate the view', 'zh-CN': '旋转视图' })} onClick={() => setView({ ...view, turns: (view.turns + 1) % 4 })}><RotateCw size={14} /></button>
        </div>
        <div className="flr-view" data-tool={tool}><div style={{ width: `${view.zoom * 100}%`, transform: `rotate(${view.turns * 90}deg)`, margin: view.turns % 2 ? `${Math.max(0, (size.width / size.height - 1) * 50 * size.height / size.width)}% 0` : undefined }}>
          <SvgStage svg={doc.svg} label={tr({ ja: '図面', en: 'Floor plan', 'zh-CN': '平面图' })} onPoint={place}>
            {layout?.regions.map((region) => <rect key={region.id} x={Math.min(region.from.x, region.to.x)} y={Math.min(region.from.y, region.to.y)} width={Math.abs(region.to.x - region.from.x)} height={Math.abs(region.to.y - region.from.y)} fill={areaColors[region.kind]} fillOpacity={region.kind === 'wall' ? 0.5 : 0.22} stroke={areaColors[region.kind]} strokeWidth={region.id === selected ? unit / 2 : unit / 6} strokeDasharray={region.kind === 'unknown' ? unit : undefined} />)}
            {corner && <circle cx={corner.x} cy={corner.y} r={unit / 1.5} fill="#1f1f1d" />}
            {tool === 'calibrate' && doc.calibration.points.map(({ drawing }, index) => <g key={index}><circle cx={drawing.x} cy={drawing.y} r={unit} fill="none" stroke="#1f6f66" strokeWidth={unit / 3} /><text x={drawing.x + unit * 1.5} y={drawing.y - unit} fontSize={unit * 2.4} fill="#1f6f66">{index + 1}</text></g>)}
            {visible.map((run) => { const { transform, robot } = run.manifest.input; const color = runColors[shown.indexOf(run)]; const current = isCurrent(run); const every = Math.max(1, Math.round(robot.length / 2 / run.manifest.input.grid.resolution)); return <g key={run.manifest.runId} opacity={current ? 1 : 0.35}>
              {run.samples.filter((_, index) => index % every === 0 || index === run.samples.length - 1).map(({ seq, data }) => <polygon key={seq} fill={color} fillOpacity={0.12} stroke={color} strokeOpacity={0.35} strokeWidth={unit / 8} points={[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => { const [a, b] = [u! * robot.length / 2, v! * robot.width / 2]; const { x, y } = toDrawing(transform, { x: data.x + Math.cos(data.heading) * a - Math.sin(data.heading) * b, y: data.y + Math.sin(data.heading) * a + Math.cos(data.heading) * b }); return `${x},${y}`; }).join(' ')} />)}
              <polyline fill="none" stroke={color} strokeWidth={unit / 3} strokeDasharray={current ? undefined : unit} points={run.samples.map(({ data }) => { const { x, y } = toDrawing(transform, data); return `${x},${y}`; }).join(' ')} />
            </g>; })}
            {doc.start && <circle cx={doc.start.x} cy={doc.start.y} r={unit} fill="#fff" stroke="#1f1f1d" strokeWidth={unit / 2.5} />}
            {doc.goal && <><circle cx={doc.goal.x} cy={doc.goal.y} r={unit * 1.3} fill="none" stroke="#1f1f1d" strokeWidth={unit / 3} /><circle cx={doc.goal.x} cy={doc.goal.y} r={unit / 1.7} fill="#1f1f1d" /></>}
          </SvgStage>
        </div></div>
        {shown.length > 0 && <table className="flr-result" data-testid="floor-compare"><thead><tr><th />{shown.map((run, index) => <th key={run.manifest.runId}><i style={{ background: runColors[index] }} />{run.manifest.input.layout.name} v{run.manifest.versions.layout}</th>)}</tr></thead><tbody>
          <tr><th>{tr({ ja: '判定', en: 'Result', 'zh-CN': '判定' })}</th>{shown.map((run) => <td key={run.manifest.runId}>{isFinished(run) && isResult(run.reason) ? <i className="run-badge" data-status={run.status}>{tr(resultNames[run.reason])}</i> : <RunBadge record={run} />}{!isCurrent(run) && <i className="run-badge" data-status="partial">{tr({ ja: '変更前の結果', en: 'Before your changes', 'zh-CN': '更改前的结果' })}</i>}</td>)}</tr>
          <tr><th>{tr({ ja: '距離', en: 'Distance', 'zh-CN': '距离' })}</th>{shown.map((run) => <td key={run.manifest.runId}>{run.status === 'passed' && !isPartial(run) ? `${pathLength(run).toFixed(1)} m` : '—'}</td>)}</tr>
          {areas.length > 0 && <tr><th>{tr({ ja: '配置の違い', en: 'Layout changes', 'zh-CN': '布局差异' })}</th><td colSpan={2}>{areas.map(({ name, change }) => `${name} (${tr(changeNames[change])})`).join(', ')}</td></tr>}
          {conditions.length > 0 && <tr className="is-different"><th>{tr({ ja: '条件の違い', en: 'Other changes', 'zh-CN': '其他差异' })}</th><td colSpan={2}>{conditions.map((item) => tr(changeNames[item])).join(', ')}</td></tr>}
        </tbody></table>}
      </section>
      <aside>
        <h2>{tr({ ja: '校正', en: 'Calibration', 'zh-CN': '校准' })} <span>v{doc.calibration.revision}</span></h2>
        <div className="wst-fields flr-fields">
          <label>{tr({ ja: '単位', en: 'Unit', 'zh-CN': '单位' })}<select value={doc.calibration.unit} onChange={(event) => changeCalibration({ unit: event.target.value as Unit })}><option>mm</option><option>cm</option><option>m</option></select></label>
          <label>{tr({ ja: '1〜2の実測 (m)', en: 'Measured 1–2 (m)', 'zh-CN': '实测 1–2（m）' })}<input type="number" min={0} step="any" value={doc.calibration.checkMetres ?? ''} onChange={(event) => changeCalibration({ checkMetres: event.target.value === '' ? null : Number(event.target.value) })} /></label>
        </div>
        {doc.calibration.points.length > 0 && <ol className="flr-points">{doc.calibration.points.map((item, index) => <li key={index}><b>{index + 1}</b>{(['x', 'y'] as const).map((axis) => <label key={axis}>{axis.toUpperCase()}<input type="number" step="any" value={item.floor[axis]} aria-label={`${index + 1} ${axis.toUpperCase()}`} onChange={(event) => changeCalibration({ points: doc.calibration.points.map((other, at) => at === index ? { ...other, floor: { ...other.floor, [axis]: Number(event.target.value) } } : other) })} /></label>)}<button aria-label={tr({ ja: '対応点{n}を削除', en: 'Delete point {n}', 'zh-CN': '删除对应点 {n}' }, { n: index + 1 })} onClick={() => changeCalibration({ points: doc.calibration.points.filter((_, at) => at !== index) })}><Trash2 size={14} /></button></li>)}</ol>}
        <p className={fitted?.problems.length ? 'flr-problem' : ''} role="status" data-testid="floor-calibration">{fitted?.problems.length ? fitted.problems.map((problem) => tr(problemNames[problem])).join(' · ') : tr({ ja: '最大の誤差 {value} mm', en: 'Largest error {value} mm', 'zh-CN': '最大误差 {value} mm' }, { value: ((fitted?.residual ?? 0) * 1000).toFixed(0) })}</p>
        <h2>{tr({ ja: '配置', en: 'Layout', 'zh-CN': '布局' })}</h2>
        <div className="flr-layouts">{doc.layouts.map((item) => <button key={item.id} aria-pressed={item.id === layoutId} onClick={() => { setLayoutId(item.id); setCorner(null); }}>{item.name} v{item.revision}</button>)}
          <button aria-label={tr({ ja: '配置を複製', en: 'Duplicate layout', 'zh-CN': '复制布局' })} onClick={() => { const id = crypto.randomUUID(); setDoc({ ...doc, layouts: [...doc.layouts, { id, name: String.fromCharCode(65 + doc.layouts.length % 26), revision: 1, regions: layout?.regions ?? [] }] }); setLayoutId(id); }}>{layout ? <Copy size={14} /> : <Plus size={14} />}</button></div>
        <ul className="flr-areas">{layout?.regions.map((region) => <li key={region.id} className={region.id === selected ? 'is-selected' : ''}><i style={{ background: areaColors[region.kind] }} />
          <input value={region.name} aria-label={tr({ ja: '名前', en: 'Name', 'zh-CN': '名称' })} onFocus={() => setSelected(region.id)} onChange={(event) => changeLayout((regions) => regions.map((item) => item.id === region.id ? { ...item, name: event.target.value } : item))} />
          <select value={region.kind} aria-label={tr({ ja: '種類', en: 'Kind', 'zh-CN': '类型' })} onChange={(event) => changeLayout((regions) => regions.map((item) => item.id === region.id ? { ...item, kind: event.target.value as RegionKind } : item))}>{(Object.keys(areaColors) as RegionKind[]).map((kind) => <option key={kind} value={kind}>{tr(toolNames[kind])}</option>)}</select>
          <button aria-label={tr({ ja: '{name}を削除', en: 'Delete {name}', 'zh-CN': '删除{name}' }, { name: region.name })} onClick={() => changeLayout((regions) => regions.filter((item) => item.id !== region.id))}><Trash2 size={14} /></button></li>)}</ul>
        <h2>{tr({ ja: 'ロボット', en: 'Robot', 'zh-CN': '机器人' })}</h2>
        <div className="wst-fields flr-fields">
          <label>{tr({ ja: '長さ (m)', en: 'Length (m)', 'zh-CN': '长度（m）' })}<input type="number" min={0.05} step={0.05} value={doc.robot.length} onChange={(event) => { const length = Number(event.target.value); if (length > 0 && length < 20) setDoc({ ...doc, robot: { ...doc.robot, length } }); }} /></label>
          <label>{tr({ ja: '幅 (m)', en: 'Width (m)', 'zh-CN': '宽度（m）' })}<input type="number" min={0.05} step={0.05} value={doc.robot.width} onChange={(event) => { const width = Number(event.target.value); if (width > 0 && width < 20) setDoc({ ...doc, robot: { ...doc.robot, width } }); }} /></label>
          <label>{tr({ ja: '走行方式', en: 'Drive', 'zh-CN': '驱动方式' })}<select value={doc.robot.drive} onChange={(event) => setDoc({ ...doc, robot: { ...doc.robot, drive: event.target.value as 'differential' } })}><option value="differential">{tr({ ja: 'その場で回れる', en: 'Turns in place', 'zh-CN': '原地转向' })}</option><option value="ackermann">{tr({ ja: 'ハンドル式', en: 'Steered', 'zh-CN': '转向式' })}</option></select></label>
          <label>{tr({ ja: '地図のセル (m)', en: 'Map cell (m)', 'zh-CN': '地图栅格（m）' })}<input type="number" min={0.02} step={0.01} value={doc.resolution} onChange={(event) => { const resolution = Number(event.target.value); if (resolution >= 0.01) setDoc({ ...doc, resolution }); }} /></label>
        </div>
        <dl className="flr-places"><dt>{tr(toolNames.start)}</dt><dd data-testid="floor-start">{place2(doc.start)}</dd><dt>{tr(toolNames.goal)}</dt><dd data-testid="floor-goal">{place2(doc.goal)}</dd></dl>
        {runs.length > 0 && <><h2>{tr({ ja: '計算', en: 'Plans', 'zh-CN': '计算' })} <span>{tr(runnerKindNames[book.runner.kind])}</span></h2><ul className="flr-runs">{[...runs].reverse().map((run) => { const id = run.manifest.runId; return <li key={id} className={compared.includes(id) ? 'is-selected' : ''}><label><input type="checkbox" checked={compared.includes(id)} onChange={(event) => setCompared((value) => event.target.checked ? [...value.slice(-1), id] : value.filter((other) => other !== id))} />{run.manifest.input.layout.name} v{run.manifest.versions.layout} · {tr({ ja: '校正', en: 'cal.', 'zh-CN': '校准' })} v{run.manifest.versions.calibration}</label>
          <span>{isFinished(run) && isResult(run.reason) ? <i className="run-badge" data-status={run.status}>{tr(resultNames[run.reason])}</i> : <RunBadge record={run} />}<RunActions record={run} onCancel={() => book.cancel(id)} onReconnect={() => book.reconnect(id)} /></span></li>; })}</ul></>}
      </aside>
    </main>}
  </div>;
}
