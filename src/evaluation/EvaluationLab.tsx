import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Ban, Download, FolderOpen, Grid3x3, Play, Plus, RotateCcw, ScanLine, Trash2, Upload } from 'lucide-react';
import { assetUrl } from '../runtime';
import { useI18n } from '../i18n';
import { RunActions, RunBadge, runnerKindNames } from '../runs/RunParts';
import SvgStage, { type StageHandle } from '../runs/SvgStage';
import { digest, isFinished, readRunFile, writeRunFile } from '../runs/runs';
import { Cross, Outline, placementNames, RunnerFields, saveText, Track, useTabletop } from '../runs/TabletopParts';
import { checkDrawings, comparePlacements, parseTabletopSample, toDrawing, type FakeTrouble, type PlacementResult, type TabletopInput } from '../runs/tabletop';
import { readDrawing } from '../storyboard/storyboard';
import { addVariant, categories, differences, evaluationKind, evaluationLimits, eventsOf, exampleEvaluation, failureOf, generateVariants, gridSize, newEvaluation, nextBatch, parseEvaluationDocument, parseEvaluationInput, reportOf, robots, suggestNear, variantStates, variedFields, versionsOf, type Boxes, type Category, type EvaluationDocument, type EvaluationInput, type EvaluationRun, type Fixed, type Part, type Range, type VariantProblem, type VariedField } from './evaluation';
import './evaluation-lab.css';

type Words = { ja: string; en: string; 'zh-CN': string };
const categoryNames: Record<Category, Words> = { success: { ja: '達成', en: 'Passed', 'zh-CN': '达成' }, unmet: { ja: '未達', en: 'Not met', 'zh-CN': '未达成' }, error: { ja: '実行エラー', en: 'Run error', 'zh-CN': '运行错误' }, invalid: { ja: '作れない条件', en: 'Can’t be set up', 'zh-CN': '无法生成' }, unfinished: { ja: '未完了', en: 'Unfinished', 'zh-CN': '未完成' } };
const categoryBadges: Record<Category, string> = { success: 'passed', unmet: 'failed', error: 'error', invalid: 'cancelled', unfinished: 'partial' };
const problemNames: Record<VariantProblem['code'], Words> = {
  overlap: { ja: '重なり', en: 'Overlap', 'zh-CN': '重叠' }, 'off-table': { ja: '台の外', en: 'Off the table', 'zh-CN': '超出台面' }, 'target-blocked': { ja: '置き場所がふさがる', en: 'Target is taken', 'zh-CN': '目标位置被占用' }, 'too-heavy': { ja: '重すぎる', en: 'Too heavy', 'zh-CN': '过重' }, 'too-wide': { ja: 'つかめない幅', en: 'Too wide to grasp', 'zh-CN': '过宽无法抓取' }, 'too-long': { ja: '時間が長すぎる', en: 'Takes too long', 'zh-CN': '时间过长' },
  'not-found': { ja: '図にない', en: 'Not in the drawing', 'zh-CN': '图中没有' }, 'no-height': { ja: '高さが不明', en: 'Height is unknown', 'zh-CN': '高度未知' }, 'no-mass': { ja: '質量が不明', en: 'Mass is unknown', 'zh-CN': '质量未知' }, 'no-target': { ja: '置き場所がない', en: 'No target', 'zh-CN': '没有目标位置' }, 'bad-value': { ja: '値が範囲外', en: 'Value out of range', 'zh-CN': '数值超出范围' },
};
const fieldNames: Record<VariedField, Words> = { dx: { ja: '右へ (mm)', en: 'Right (mm)', 'zh-CN': '向右 (mm)' }, dy: { ja: '下へ (mm)', en: 'Down (mm)', 'zh-CN': '向下 (mm)' }, yaw: { ja: '向き (°)', en: 'Turn (°)', 'zh-CN': '朝向 (°)' }, height: { ja: '高さ (mm)', en: 'Height (mm)', 'zh-CN': '高度 (mm)' } };
const policyNames: Record<Fixed['policy'], Words> = { taught: { ja: '教示した位置へ行く', en: 'Goes to taught places', 'zh-CN': '前往示教位置' }, 'by-id': { ja: '対象を見て追う', en: 'Follows the object', 'zh-CN': '跟踪对象' } };
const robotNames: Record<string, Words> = { 'point-gripper-low': { ja: '低く運ぶ (60 mm)', en: 'Carries low (60 mm)', 'zh-CN': '低位搬运 (60 mm)' }, 'point-gripper-high': { ja: '高く運ぶ (150 mm)', en: 'Carries high (150 mm)', 'zh-CN': '高位搬运 (150 mm)' } };
const eventNames: Record<string, Words> = { grasped: { ja: 'つかむ', en: 'Grasped', 'zh-CN': '抓取' }, missed: { ja: 'つかめず', en: 'Nothing to grasp', 'zh-CN': '未抓到' }, dropped: { ja: '落下', en: 'Dropped', 'zh-CN': '掉落' }, released: { ja: '離す', en: 'Released', 'zh-CN': '释放' }, 'off-target': { ja: '位置ずれ', en: 'Off target', 'zh-CN': '位置偏差' }, end: { ja: '終了', en: 'End', 'zh-CN': '结束' } };
const otherNames: Record<string, Words> = { scene: { ja: '図の版', en: 'Drawing', 'zh-CN': '图纸版本' }, mmPerUnit: { ja: '縮尺', en: 'Scale', 'zh-CN': '比例' }, calibration: { ja: '縮尺の版', en: 'Scale version', 'zh-CN': '比例版本' }, robot: { ja: 'ロボット', en: 'Robot', 'zh-CN': '机器人' }, policy: { ja: '動き方', en: 'Policy', 'zh-CN': '策略' }, tolerance: { ja: '許容 (mm)', en: 'Within (mm)', 'zh-CN': '允许 (mm)' }, pickNoise: { ja: '位置の誤差 (mm)', en: 'Position noise (mm)', 'zh-CN': '位置误差 (mm)' }, seed: { ja: '乱数', en: 'Seed', 'zh-CN': '随机种子' }, samplesPerSecond: { ja: '記録（回/秒）', en: 'Records per second', 'zh-CN': '记录（次/秒）' } };

/** Varies conditions on a drawing, runs a limited number of them and compares two at a time. */
export default function EvaluationLab() {
  const { tr } = useI18n();
  const [doc, setDoc] = useState<EvaluationDocument | null>(null);
  const [part, setPart] = useState('');
  const [variantId, setVariantId] = useState('');
  const [compared, setCompared] = useState<string[]>([]);
  const [filter, setFilter] = useState<Category | ''>('');
  const [limit, setLimit] = useState(20);
  const [parallel, setParallelCount] = useState(2);
  const [time, setTime] = useState(Infinity);
  const [trouble, setTrouble] = useState<FakeTrouble>('none');
  const [error, setError] = useState('');
  const [measured, setMeasured] = useState<Record<string, Boxes>>({});
  const { book, runnerId, blender, choose, setParallel } = useTabletop<EvaluationInput>();
  const runs = useSyncExternalStore(book.subscribe, book.snapshot) as readonly EvaluationRun[];
  const stage = useRef<StageHandle>(null); const file = useRef<HTMLInputElement>(null); const replacing = useRef(false);

  const key = doc?.fixed.scene ?? '';
  const drawing = useMemo(() => { try { return doc ? readDrawing(doc.drawings[key]!.svg, new DOMParser()) : null; } catch { return null; } }, [doc?.drawings, key]);
  // The drawing is in the page once the stage's own effect has run, so its parts are measured here.
  useEffect(() => { if (stage.current && drawing && !measured[key]) setMeasured((value) => ({ ...value, [key]: Object.fromEntries(drawing.ids.flatMap((id) => { const box = stage.current?.boxOf(id); return box && box.width > 0 && box.height > 0 ? [[id, box]] : []; })) })); });
  const boxes = measured[key];
  const states = useMemo(() => doc && boxes && drawing ? variantStates(doc, runs, boxes, drawing.bounds) : [], [doc, runs, boxes, drawing]);

  const show = (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause));
  const begin = (next: EvaluationDocument, past: EvaluationRun[] = []) => { book.restore(past); setDoc(next); setPart(''); setVariantId(''); setCompared([]); setFilter(''); setError(''); };
  const open = async (name: string, text: string) => {
    setError(''); const replace = replacing.current; replacing.current = false;
    try {
      if (text.trimStart().startsWith('{')) {
        const saved = await readRunFile(text, evaluationKind, { document: parseEvaluationDocument, input: parseEvaluationInput, sample: parseTabletopSample });
        await checkDrawings(saved.document.drawings, [saved.document.fixed.scene, ...saved.runs.map(({ manifest }) => manifest.input.spec.fixed.scene)]); begin(saved.document, saved.runs); return;
      }
      readDrawing(text, new DOMParser()); const scene = (await digest(text)).slice(0, 16);
      // Runs keep pointing at the drawing they were made from, so the old one stays in the file.
      if (replace && doc) setDoc({ ...doc, drawings: { ...doc.drawings, [scene]: { name, svg: text } }, fixed: { ...doc.fixed, scene } }); else begin(newEvaluation(name.replace(/\.[^.]+$/u, ''), scene, text));
    } catch (cause) { show(cause); }
  };
  const openExample = async () => { try { const response = await fetch(assetUrl('demos/evaluation-desk.svg')); if (!response.ok) throw new Error(`HTTP ${response.status}`); const svg = await response.text(); begin(generateVariants(exampleEvaluation((await digest(svg)).slice(0, 16), svg), new Set())); } catch (cause) { show(cause); } };
  const pick = (replace: boolean) => { replacing.current = replace; if (file.current) { file.current.accept = replace ? '.svg,image/svg+xml' : '.svg,.json,image/svg+xml,application/json'; file.current.click(); } };
  const attempt = (work: () => EvaluationDocument) => { setError(''); try { setDoc(work()); } catch (cause) { show(cause); } };
  const combine = () => {
    if (!doc) return;
    if (doc.ranges.some(({ steps }) => !Number.isInteger(steps) || steps < 1)) { setError(tr({ ja: '段階は1〜{max}の整数です。', en: 'Steps are whole numbers from 1 to {max}.', 'zh-CN': '级数须为 1–{max} 的整数。' }, { max: evaluationLimits.steps })); return; }
    const used = new Set(runs.map(({ manifest }) => manifest.input.spec.variantId)); const total = doc.variants.filter(({ id, origin }) => used.has(id) || origin !== 'range').length + gridSize(doc.ranges);
    if (total > evaluationLimits.variants) { setError(tr({ ja: '条件は{max}件までです。この組み合わせでは{total}件になります。', en: 'Up to {max} variants fit; this would make {total}.', 'zh-CN': '条件最多 {max} 项，此组合将有 {total} 项。' }, { max: evaluationLimits.variants, total })); return; }
    attempt(() => generateVariants(doc, used));
  };
  const fix = (patch: Partial<Fixed>) => setDoc((value) => value && { ...value, fixed: { ...value.fixed, ...patch } });
  const change = (id: string, patch: Partial<Part>) => setDoc((value) => value && { ...value, fixed: { ...value.fixed, parts: value.fixed.parts.map((item) => item.id === id ? { ...item, ...patch } : item) } });
  const setRange = (partId: string, field: VariedField, patch: Partial<Range> | null) => setDoc((value) => { if (!value) return value; const others = value.ranges.filter((range) => range.partId !== partId || range.field !== field); const old = value.ranges.find((range) => range.partId === partId && range.field === field); return { ...value, ranges: patch ? value.ranges.map((range) => range === old ? { ...old, ...patch } : range).concat(old ? [] : [{ partId, field, from: 0, to: 0, steps: 3, ...patch }]) : others }; });

  const batch = nextBatch(states, limit);
  const run = async (items: typeof states) => {
    setError('');
    try { for (const { spec, scene } of items) if (scene) await book.start({ spec, scene, ...(runnerId === 'fake-tabletop' && trouble !== 'none' ? { trouble } : {}) }, versionsOf(spec)); } catch (cause) { show(cause); }
  };
  const save = async () => {
    if (!doc) return;
    try {
      const used = new Set([doc.fixed.scene, ...runs.map(({ manifest }) => manifest.input.spec.fixed.scene)]);
      const text = writeRunFile(evaluationKind, { ...doc, drawings: Object.fromEntries(Object.entries(doc.drawings).filter(([name]) => used.has(name))), report: reportOf(states) }, runs);
      await readRunFile(text, evaluationKind, { document: parseEvaluationDocument, input: parseEvaluationInput, sample: parseTabletopSample }); saveText(text, `${doc.name}.evaluation.json`);
    } catch (cause) { show(cause); }
  };

  const report = reportOf(states); const active = runs.filter((item) => !isFinished(item) && item.status !== 'disconnected');
  const shown = compared.flatMap((id) => runs.find(({ manifest }) => manifest.runId === id) ?? []);
  const end = Math.max(0, ...shown.map((item) => item.samples.at(-1)?.data.t ?? 0)); const now = Math.min(time, end);
  const selected = states.find(({ variant }) => variant.id === variantId); const edited = doc?.fixed.parts.find(({ id }) => id === part);
  const varied = [...new Set(states.flatMap(({ variant }) => Object.keys(variant.values)))]; const suggestions = suggestNear(states);
  const older = runs.filter(({ manifest }) => !states.some(({ run: latest }) => latest?.manifest.runId === manifest.runId));
  const keyName = (name: string) => { if (otherNames[name]) return tr(otherNames[name]); const dot = name.lastIndexOf('.'); const field = name.slice(dot + 1); return `${name.slice(0, dot)} ${fieldNames[field as VariedField] ? tr(fieldNames[field as VariedField]) : field === 'mass' ? tr({ ja: '質量 (kg)', en: 'Mass (kg)', 'zh-CN': '质量 (kg)' }) : field === 'target' ? tr({ ja: '置き場所', en: 'Target', 'zh-CN': '目标位置' }) : tr({ ja: '役割', en: 'Role', 'zh-CN': '角色' })}`; };
  const valueName = (name: string, value: string) => name === 'policy' ? tr(policyNames[value as Fixed['policy']]) : name === 'robot' ? tr(robotNames[value]!) : name === 'scene' ? value.slice(0, 8) : value;
  const toggle = (id: string, on: boolean) => { setCompared((value) => on ? [...value.slice(-1), id] : value.filter((other) => other !== id)); setTime(Infinity); };
  const reason = (item: EvaluationRun) => { const failure = failureOf(item); if (!failure) return item.status === 'error' || item.status === 'disconnected' ? item.reason : ''; return `${failure.objectId} ${tr(placementNames[failure.result as PlacementResult])}${failure.graspedId && failure.result === 'wrong-object' ? ` (${failure.graspedId})` : ''}${failure.near ? ` · ${failure.near}` : ''}`; };
  const runnerName = (item: EvaluationRun) => item.manifest.runner.kind === 'fake' ? tr(runnerKindNames.fake) : `Blender ${item.manifest.runner.version}`;

  const walls = (scene: TabletopInput, mm: number) => scene.obstacles.map((item) => { const { x, y } = toDrawing(item, mm); return <rect key={item.id} data-obstacle={item.id} x={-item.width / mm / 2} y={-item.depth / mm / 2} width={item.width / mm} height={item.depth / mm} transform={`translate(${x} ${y}) rotate(${-item.yaw})`} fill="#77766f" fillOpacity={0.35} stroke="#56564f" strokeWidth={1.5} />; });
  const runStage = (item: EvaluationRun, index: number) => {
    const { spec, scene } = item.manifest.input; const mm = spec.fixed.mmPerUnit; const svg = doc!.drawings[spec.fixed.scene]?.svg; const pose = item.samples.filter(({ data }) => data.t <= now).at(-1)?.data; const failure = failureOf(item);
    return <section className="tt-panel" key={item.manifest.runId} data-testid="evaluation-run"><header><b>{'AB'[index]} · {spec.variantId}</b><span>{runnerName(item)}</span><RunBadge record={item} /></header>
      {svg && <SvgStage svg={svg} label={spec.variantId}>{walls(scene, mm)}
        {scene.operations.map((operation) => { const [from, to] = [toDrawing(operation.pick, mm), toDrawing(operation.place, mm)]; return <g key={operation.operationId}><line x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke="#56564f" strokeWidth={1.5} strokeDasharray="6 4" /><Outline scene={scene} id={operation.objectId} at={operation.place} mmPerUnit={mm} color="#56564f" dashed /></g>; })}
        <Track samples={item.samples} mmPerUnit={mm} color="#1f6f66" until={now} />
        {pose?.objects.map((object) => <Outline key={object.id} scene={scene} id={object.id} at={object} mmPerUnit={mm} color="#1f6f66" />)}
        {failure?.at && failure.at.t <= now && <Cross at={failure.at} mmPerUnit={mm} />}</SvgStage>}</section>;
  };

  return <div className="wst-shell" data-testid="evaluation-lab">
    <header>
      <span className="brand-mark"><ScanLine size={16} /></span><h1>{doc?.name ?? tr({ ja: 'ロボットの条件くらべ', en: 'Compare robot conditions', 'zh-CN': '机器人条件对比' })}</h1>
      {doc && <button onClick={() => pick(false)}><FolderOpen size={15} />{tr({ ja: '開く', en: 'Open', 'zh-CN': '打开' })}</button>}
      {doc && <button onClick={() => void save()}><Download size={15} />{tr({ ja: '保存', en: 'Save', 'zh-CN': '保存' })}</button>}
      {active.length > 0 && <button onClick={() => { for (const { manifest } of active) book.cancel(manifest.runId); }}><Ban size={15} />{tr({ ja: 'すべて停止', en: 'Stop all', 'zh-CN': '全部停止' })}</button>}
      {doc && <button className="wst-primary" disabled={!batch.length} onClick={() => void run(batch)}><Play size={15} />{tr({ ja: '{count}件を実行', en: 'Run {count}', 'zh-CN': '运行 {count} 项' }, { count: batch.length })}</button>}
    </header>
    <input ref={file} className="visually-hidden" type="file" data-testid="evaluation-file" onChange={(event) => { const item = event.target.files?.[0]; event.target.value = ''; if (item) void item.text().then((text) => open(item.name, text)); }} />
    {error && <p className="wst-error" role="alert">{error}</p>}
    {!doc ? <main className="wst-empty">
      <button className="wst-primary" onClick={() => pick(false)}><FolderOpen size={16} />{tr({ ja: '図を開く', en: 'Open a drawing', 'zh-CN': '打开图纸' })}</button>
      <button onClick={() => void openExample()}>{tr({ ja: '例を見る', en: 'See an example', 'zh-CN': '查看示例' })}</button>
    </main> : <main>
      <section className="wst-preview tt-main">
        {shown.length > 0 && <>
          <div className="tt-panels">{shown.map(runStage)}</div>
          <div className="tt-block" data-testid="evaluation-compare"><label className="evl-time"><input type="range" min={0} max={end} step={100} value={now} aria-label={tr({ ja: '時刻', en: 'Time', 'zh-CN': '时间' })} onChange={(event) => setTime(Number(event.target.value))} /><output>{(now / 1000).toFixed(1)} s</output></label>
            <div className="tt-scroll"><table><thead><tr><th />{shown.map((item, index) => <th key={item.manifest.runId}>{'AB'[index]} · {item.manifest.input.spec.variantId}</th>)}</tr></thead><tbody>
              {(shown.length === 2 ? differences(shown[0]!.manifest.input.spec, shown[1]!.manifest.input.spec) : shown[0]!.manifest.input.spec.changed.map(({ key: name, value }) => ({ key: name, values: [String(value)] }))).map(({ key: name, values }) => <tr key={name} className="is-different"><th>{keyName(name)}</th>{values.map((value, index) => <td key={index}>{valueName(name, value)}</td>)}</tr>)}
              <tr><th>{tr({ ja: '理由', en: 'Reason', 'zh-CN': '原因' })}</th>{shown.map((item) => { const at = failureOf(item)?.at; return <td key={item.manifest.runId}>{at ? <button onClick={() => setTime(at.t)}>{reason(item)} · {(at.t / 1000).toFixed(1)} s</button> : reason(item) || '—'}</td>; })}</tr>
              <tr><th>{tr({ ja: '目標とのずれ', en: 'Off target by', 'zh-CN': '与目标偏差' })}</th>{shown.map((item) => <td key={item.manifest.runId}>{comparePlacements(item.manifest.input.scene, item.samples).map(({ objectId, distance }) => `${objectId} ${distance === null ? '—' : `${distance.toFixed(2)} mm`}`).join(', ')}</td>)}</tr>
              <tr><th>{tr({ ja: '観測', en: 'Observed', 'zh-CN': '观测' })}</th>{shown.map((item) => <td key={item.manifest.runId}><div className="evl-events">{eventsOf(item).map((sample, index) => <button key={index} onClick={() => setTime(sample.t)}>{(sample.t / 1000).toFixed(1)} s {tr(eventNames[sample.event]!)} {sample.objectId}</button>)}</div></td>)}</tr>
            </tbody></table></div></div></>}
        <div className={shown.length ? 'visually-hidden' : 'tt-panel evl-base'} aria-hidden={shown.length > 0}><header><b>{selected ? selected.variant.id : tr({ ja: '元の図', en: 'Base drawing', 'zh-CN': '原图' })}</b><button tabIndex={shown.length ? -1 : 0} onClick={() => pick(true)}><Upload size={14} />{tr({ ja: '差し替え', en: 'Replace', 'zh-CN': '替换' })}</button></header>
          <SvgStage key={key} ref={stage} svg={doc.drawings[key]!.svg} label={tr({ ja: '図', en: 'Drawing', 'zh-CN': '图纸' })} selected={part || undefined} onSelect={(id) => setPart(id)}>
            {selected?.scene && <>{walls(selected.scene, doc.fixed.mmPerUnit)}{selected.scene.objects.map((object) => <Outline key={object.id} scene={selected.scene!} id={object.id} at={object} mmPerUnit={doc.fixed.mmPerUnit} color="#1f6f66" />)}</>}</SvgStage></div>
        <div className="tt-block"><header><h2>{tr({ ja: '物理タスクの結果', en: 'Physical task results', 'zh-CN': '物理任务结果' })}</h2></header>
          <div className="evl-tally" data-testid="evaluation-tally">{categories.map((category) => <button key={category} aria-pressed={filter === category} onClick={() => setFilter(filter === category ? '' : category)}><i className="run-badge" data-status={categoryBadges[category]}>{tr(categoryNames[category])}</i>{report.counts[category]} / {report.total}</button>)}</div>
          <dl className="evl-other"><dt>{tr({ ja: '生成映像の品質', en: 'Generated video quality', 'zh-CN': '生成视频质量' })}</dt><dd>{tr({ ja: '値なし', en: 'No value', 'zh-CN': '无数值' })}</dd><dt>{tr({ ja: '実機の結果', en: 'Real robot result', 'zh-CN': '实机结果' })}</dt><dd>{tr({ ja: '値なし', en: 'No value', 'zh-CN': '无数值' })}</dd></dl>
          <div className="tt-scroll evl-list"><table data-testid="evaluation-variants"><thead><tr><th>A/B</th><th /><th>{tr({ ja: '結果', en: 'Result', 'zh-CN': '结果' })}</th>{varied.map((name) => <th key={name}>{keyName(name)}</th>)}<th>{tr({ ja: '理由', en: 'Reason', 'zh-CN': '原因' })}</th><th /></tr></thead>
            <tbody>{states.filter(({ category }) => !filter || filter === category).map(({ variant, category, problems, run: item, spec, scene }) => { const id = item?.manifest.runId ?? ''; return <tr key={variant.id} className={variant.id === variantId ? 'is-selected' : ''}>
              <td><input type="checkbox" disabled={!item?.samples.length} checked={compared.includes(id)} aria-label={tr({ ja: '{name}を比べる', en: 'Compare {name}', 'zh-CN': '对比{name}' }, { name: variant.id })} onChange={(event) => toggle(id, event.target.checked)} /></td>
              <td><button className="evl-link" onClick={() => { setVariantId(variant.id === variantId ? '' : variant.id); setCompared([]); }}>{variant.id}</button></td>
              <td>{item ? <RunBadge record={item} /> : <i className="run-badge" data-status={category === 'invalid' ? categoryBadges.invalid : ''}>{category === 'invalid' ? tr(categoryNames.invalid) : tr({ ja: '未実行', en: 'Not run', 'zh-CN': '未执行' })}</i>}</td>{varied.map((name) => <td key={name}>{variant.values[name] ?? '—'}</td>)}
              <td>{item ? reason(item) : problems.map(({ code, ids }) => `${tr(problemNames[code])}: ${ids.join(' × ')}`).join(', ')}</td>
              <td>{item && (!isFinished(item) || item.missing.length > 0) ? <RunActions record={item} onCancel={() => book.cancel(id)} onReconnect={() => book.reconnect(id)} /> : item ? <button onClick={() => void run([{ variant, spec, scene, problems, run: item, category }])}><RotateCcw size={14} />{tr({ ja: '再実行', en: 'Run again', 'zh-CN': '重新运行' })}</button> : <button aria-label={tr({ ja: '{name}を削除', en: 'Delete {name}', 'zh-CN': '删除{name}' }, { name: variant.id })} disabled={runs.some(({ manifest }) => manifest.input.spec.variantId === variant.id)} onClick={() => setDoc({ ...doc, variants: doc.variants.filter((other) => other !== variant) })}><Trash2 size={14} /></button>}</td></tr>; })}</tbody></table></div>
        </div>
      </section>
      <aside>
        <div className="tt-form"><RunnerFields runnerId={runnerId} blender={blender} choose={choose} trouble={trouble} onTrouble={setTrouble} />
          <label>{tr({ ja: '一度に頼む件数', en: 'Runs per start', 'zh-CN': '每次运行数' })}<select value={limit} onChange={(event) => setLimit(Number(event.target.value))}>{[5, 10, 20, 50].map((count) => <option key={count}>{count}</option>)}</select></label>
          <label>{tr({ ja: '同時に動かす数', en: 'At the same time', 'zh-CN': '并行数' })}<select value={parallel} onChange={(event) => { setParallel(Number(event.target.value)); setParallelCount(Number(event.target.value)); }}>{[1, 2, 3, 4].map((count) => <option key={count}>{count}</option>)}</select></label></div>
        <h2>{tr({ ja: '固定する条件', en: 'Fixed conditions', 'zh-CN': '固定条件' })}</h2>
        <div className="tt-form" data-testid="evaluation-fixed">
          <label>{tr(otherNames.robot!)}<select value={doc.fixed.robot} onChange={(event) => fix({ robot: event.target.value })}>{robots.map(({ id }) => <option key={id} value={id}>{tr(robotNames[id]!)}</option>)}</select></label>
          <label>{tr(otherNames.policy!)}<select value={doc.fixed.policy} onChange={(event) => fix({ policy: event.target.value as Fixed['policy'] })}>{Object.entries(policyNames).map(([id, name]) => <option key={id} value={id}>{tr(name)}</option>)}</select></label>
          {([['tolerance', 1000], ['pickNoise', 1000], ['seed', 4294967295], ['mmPerUnit', 1000]] as const).map(([name, max]) => <label key={name}>{name === 'mmPerUnit' ? tr({ ja: '縮尺 (mm／単位)', en: 'Scale (mm per unit)', 'zh-CN': '比例（毫米／单位）' }) : tr(otherNames[name]!)}<input type="number" min={0} max={max} step="any" value={doc.fixed[name]} onChange={(event) => { const value = Number(event.target.value); if (value >= 0 && value <= max) fix({ [name]: value, ...(name === 'mmPerUnit' ? { calibration: doc.fixed.calibration + 1 } : {}) }); }} /></label>)}
          <label>{tr(otherNames.samplesPerSecond!)}<select value={doc.fixed.samplesPerSecond} onChange={(event) => fix({ samplesPerSecond: Number(event.target.value) })}>{[2, 10, 30].map((count) => <option key={count}>{count}</option>)}</select></label></div>
        <h2>{tr({ ja: '図の要素', en: 'Parts of the drawing', 'zh-CN': '图中元素' })}</h2>
        <ul>{doc.fixed.parts.map((item) => { const ranges = doc.ranges.filter(({ partId }) => partId === item.id); return <li key={item.id} className={item.id === part ? 'is-selected' : ''}>
          <button className="wst-row tt-row" aria-expanded={item.id === part} onClick={() => setPart(item.id === part ? '' : item.id)}><b>{item.id}</b><span>{ranges.length ? ranges.map(({ field, from, to }) => `${tr(fieldNames[field])} ${from}…${to}`).join(', ') : tr({ ja: '固定', en: 'Fixed', 'zh-CN': '固定' })}</span></button>
          {item.id === part && <div className="wst-fields">
            <label>{tr({ ja: '役割', en: 'Role', 'zh-CN': '角色' })}<select value={item.role} onChange={(event) => change(item.id, { role: event.target.value as Part['role'], targetId: '' })}><option value="object">{tr({ ja: '運ぶ物', en: 'Object', 'zh-CN': '搬运物' })}</option><option value="obstacle">{tr({ ja: '障害物', en: 'Obstacle', 'zh-CN': '障碍物' })}</option></select></label>
            <label>{tr(fieldNames.height)}<input type="number" min={0} max={1000} value={item.height ?? ''} onChange={(event) => { const value = Number(event.target.value); if (value <= 1000) change(item.id, { height: value > 0 ? value : null }); }} /></label>
            {item.role === 'object' && <><label>{tr({ ja: '質量 (g)', en: 'Mass (g)', 'zh-CN': '质量 (g)' })}<input type="number" min={0} value={item.mass === null ? '' : Math.round(item.mass * 1000)} onChange={(event) => { const value = Number(event.target.value) / 1000; if (value <= 100) change(item.id, { mass: value > 0 ? value : null }); }} /></label>
              <label>{tr({ ja: '置き場所', en: 'Target', 'zh-CN': '目标位置' })}<select value={item.targetId} onChange={(event) => change(item.id, { targetId: event.target.value })}><option value="">—</option>{[...new Set([item.targetId, ...Object.keys(boxes ?? {})])].filter((id) => id && !doc.fixed.parts.some((other) => other.id === id)).map((id) => <option key={id}>{id}</option>)}</select></label></>}
            {variedFields.map((field) => { const range = ranges.find((other) => other.field === field); return <div key={field} className="evl-range"><label><input type="checkbox" checked={Boolean(range)} onChange={(event) => setRange(item.id, field, event.target.checked ? field === 'height' ? { from: item.height ?? 10, to: item.height ?? 10 } : {} : null)} />{tr(fieldNames[field])}</label>
              {range && (['from', 'to', 'steps'] as const).map((bound) => <label key={bound}>{bound === 'from' ? tr({ ja: 'から', en: 'From', 'zh-CN': '从' }) : bound === 'to' ? tr({ ja: 'まで', en: 'To', 'zh-CN': '到' }) : tr({ ja: '段階', en: 'Steps', 'zh-CN': '级数' })}<input type="number" value={range[bound]} onChange={(event) => { const value = Number(event.target.value); if (Math.abs(value) <= (bound === 'steps' ? 20 : 10_000) && (bound !== 'steps' || value >= 0)) setRange(item.id, field, { [bound]: value }); }} /></label>)}</div>; })}
          </div>}</li>; })}</ul>
        {part && !edited && boxes?.[part] && <button onClick={() => fix({ parts: [...doc.fixed.parts, { id: part, role: 'obstacle', shape: drawing?.round.includes(part) ? 'cylinder' : 'box', height: null, mass: null, targetId: '' }] })}><Plus size={14} />{tr({ ja: '{name}を使う', en: 'Use {name}', 'zh-CN': '使用{name}' }, { name: part })}</button>}
        {doc.ranges.length > 0 && <button onClick={combine}><Grid3x3 size={14} />{tr({ ja: '組み合わせを作る ({count})', en: 'Make combinations ({count})', 'zh-CN': '生成组合 ({count})' }, { count: gridSize(doc.ranges) })}</button>}
        {suggestions.length > 0 && <><h2>{tr({ ja: '達成と未達の境目', en: 'Between passed and not met', 'zh-CN': '达成与未达成的边界' })}</h2><ul className="tt-runs" data-testid="evaluation-suggestions">{suggestions.map((item) => <li key={JSON.stringify(item.values)}><span>{keyName(item.key)} {item.values[item.key]} · {item.between.join('–')}</span><button onClick={() => attempt(() => addVariant(doc, item.values, 'suggested', item.basis))}><Plus size={14} />{tr({ ja: '加える', en: 'Add', 'zh-CN': '添加' })}</button></li>)}</ul></>}
        {older.length > 0 && <><h2>{tr({ ja: '以前の実行', en: 'Earlier runs', 'zh-CN': '以前的运行' })}</h2><ul className="tt-runs" data-testid="evaluation-older">{[...older].reverse().map((item) => { const id = item.manifest.runId; return <li key={id}><label><input type="checkbox" checked={compared.includes(id)} disabled={!item.samples.length} onChange={(event) => toggle(id, event.target.checked)} />{item.manifest.input.spec.variantId} · {runnerName(item)}</label><span><RunBadge record={item} /></span></li>; })}</ul></>}
      </aside>
    </main>}
  </div>;
}
