import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Copy, Download, FolderOpen, Play, Plus, ScanLine, Trash2 } from 'lucide-react';
import { assetUrl } from '../runtime';
import { useI18n } from '../i18n';
import { RunActions, RunBadge, runnerKindNames } from '../runs/RunParts';
import SvgStage, { type StageHandle } from '../runs/SvgStage';
import { digest, isFinished, isPartial, readRunFile, RunBook, writeRunFile } from '../runs/runs';
import { clockBreaks, createScenarioRunner, newScenario, parseScenarioDocument, parseScenarioInput, parseScenarioSample, passesThrough, pointAt, scenarioProblems, stateAt, tickMs, type Problem, type Scenario, type ScenarioDocument, type ScenarioRun } from './scenario';
import './scenario-lab.css';

const fileKind = 'astra-scenarios';
const runColors = ['#1f6f66', '#b4532a'];
const faultNames = { none: { ja: '正常', en: 'Normal', 'zh-CN': '正常' }, missing: { ja: '欠測', en: 'No reading', 'zh-CN': '缺测' }, delay: { ja: '遅延', en: 'Late reading', 'zh-CN': '延迟' } };
const expectNames = { completes: { ja: '最後まで動く', en: 'Reaches the end', 'zh-CN': '运行到终点' }, stops: { ja: '止まる', en: 'Stops', 'zh-CN': '停止' } };
const stateNames = { MOVE: { ja: '移動', en: 'Moving', 'zh-CN': '移动' }, HOLD: { ja: '待ち', en: 'Waiting', 'zh-CN': '等待' }, STOP: { ja: '停止', en: 'Stopped', 'zh-CN': '停止' } };
const sensorNames = { distance: { ja: '距離センサー', en: 'Distance sensor', 'zh-CN': '距离传感器' }, camera: { ja: 'カメラ', en: 'Camera', 'zh-CN': '相机' } };
const runnerFaultNames = { none: { ja: 'なし', en: 'None', 'zh-CN': '无' }, timeout: { ja: '応答が止まる', en: 'Stops answering', 'zh-CN': '停止响应' }, desync: { ja: '時刻がずれる', en: 'Clock slips', 'zh-CN': '时钟偏移' }, partial: { ja: 'ログが欠ける', en: 'Log has gaps', 'zh-CN': '日志缺失' } };
const problemNames: Record<Problem, { ja: string; en: string; 'zh-CN': string }> = {
  'no-path': { ja: '工具経路を選んでください', en: 'Choose the tool path', 'zh-CN': '请选择刀具路径' }, 'no-scale': { ja: '縮尺を入れてください', en: 'Enter the scale', 'zh-CN': '请输入比例' },
  'no-element': { ja: '図で場所を選んでください', en: 'Select a place in the drawing', 'zh-CN': '请在图中选择位置' }, 'not-on-path': { ja: '経路がこの場所を通りません', en: 'The path does not cross this place', 'zh-CN': '路径不经过此处' },
  'choose-pass': { ja: '何回目の通過かを選んでください', en: 'Choose which pass', 'zh-CN': '请选择第几次经过' }, 'bad-time': { ja: '時間は20〜60000ミリ秒です', en: 'Time must be 20–60000 ms', 'zh-CN': '时间须为 20–60000 毫秒' },
  'bad-speed': { ja: '速度は2000 mm/s以下です', en: 'Speed must be up to 2000 mm/s', 'zh-CN': '速度须不超过 2000 mm/s' }, 'unsupported-sensor': { ja: 'この実行先にはカメラがありません', en: 'This runner has no camera', 'zh-CN': '此运行端没有相机' },
};
const save = (text: string, name: string) => { const url = URL.createObjectURL(new Blob([text], { type: 'application/json' })); const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };

/** Turns places in a drawing into fault conditions, runs them on a virtual controller and compares the results. */
export default function ScenarioLab() {
  const { tr } = useI18n();
  const [doc, setDoc] = useState<ScenarioDocument | null>(null);
  const [current, setCurrent] = useState('');
  const [compared, setCompared] = useState<string[]>([]);
  const [time, setTime] = useState(0);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(0);
  const stage = useRef<StageHandle>(null);
  const file = useRef<HTMLInputElement>(null);
  const [book] = useState(() => new RunBook(createScenarioRunner(), { parallel: 2, silenceMs: 1500 }));
  const runs = useSyncExternalStore(book.subscribe, book.snapshot) as readonly ScenarioRun[];
  useEffect(() => () => book.dispose(), [book]);
  useEffect(() => { setReady((value) => value + 1); }, [doc?.svg]);

  const path = useMemo(() => {
    const element = doc && stage.current?.pathOf(doc.pathId);
    return element && doc ? element.map(({ x, y }) => ({ x: x * doc.mmPerUnit, y: y * doc.mmPerUnit })) : [];
  }, [doc?.pathId, doc?.mmPerUnit, ready]);
  const passes = (scenario: Scenario) => {
    const box = doc && scenario.elementId ? stage.current?.boxOf(scenario.elementId) : null;
    return box && doc ? passesThrough(path, { x: box.x * doc.mmPerUnit, y: box.y * doc.mmPerUnit, width: box.width * doc.mmPerUnit, height: box.height * doc.mmPerUnit }) : null;
  };
  const open = async (text: string, name: string) => {
    setError('');
    try {
      if (text.trimStart().startsWith('{')) {
        const saved = await readRunFile(text, fileKind, { document: parseScenarioDocument, input: parseScenarioInput, sample: parseScenarioSample });
        book.restore(saved.runs); setDoc(saved.document); setCurrent(saved.document.scenarios[0]?.id ?? ''); setCompared(saved.runs.slice(-2).map((run) => run.manifest.runId));
      } else {
        book.restore([]); setCompared([]); setCurrent('');
        setDoc({ name: name.replace(/\.[^.]+$/u, ''), svg: text, pathId: '', mmPerUnit: 0, calibration: 1, scenarios: [] });
      }
      setTime(0);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const openExample = async () => {
    try {
      const response = await fetch(assetUrl('demos/scenario-cell.svg')); if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const svg = await response.text();
      const base = { ...newScenario(tr(faultNames.none)), elementId: 'narrow-gap' };
      const scenarios: Scenario[] = [base, { ...base, id: crypto.randomUUID(), name: tr(faultNames.missing), fault: 'missing' }, { ...base, id: crypto.randomUUID(), name: tr(faultNames.delay), fault: 'delay' }];
      book.restore([]); setCompared([]); setTime(0); setError('');
      setDoc({ name: 'scenario-cell', svg, pathId: 'tool-path', mmPerUnit: 0.5, calibration: 1, scenarios }); setCurrent(scenarios[1]!.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };

  const scenario = doc?.scenarios.find((item) => item.id === current);
  /** Runs keep the revision they started with, so any edit after a run makes the next one. */
  const change = (patch: Partial<Scenario>) => setDoc((value) => value && { ...value, scenarios: value.scenarios.map((item) => item.id !== current ? item : { ...item, ...patch, revision: Math.max(item.revision, ...runs.filter((run) => run.manifest.input.scenario.id === item.id).map((run) => run.manifest.input.scenario.revision + 1)) }) });
  const add = (from?: Scenario) => { if (!doc) return; const item = { ...(from ?? newScenario(tr({ ja: '条件 {n}', en: 'Case {n}', 'zh-CN': '条件 {n}' }, { n: doc.scenarios.length + 1 }))), id: crypto.randomUUID(), revision: 1 }; if (from) item.name = `${from.name} 2`; setDoc({ ...doc, scenarios: [...doc.scenarios, item] }); setCurrent(item.id); };
  const run = async (items: Scenario[]) => {
    if (!doc) return;
    setError('');
    try {
      const drawing = (await digest(doc.svg)).slice(0, 12); const started: string[] = [];
      for (const item of items) {
        const range = item.fault === 'none' ? null : passes(item)![item.pass]!;
        const record = await book.start({ scenario: item, path, fault: range }, { drawing, calibration: String(doc.calibration), firmware: item.firmware, model: 'plotter-1', scenario: `${item.revision}` });
        started.push(record.manifest.runId);
      }
      setCompared((value) => items.length > 1 ? started.slice(0, 2) : [...value.slice(-1), ...started]); setTime(0);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };

  const problems = scenario && doc ? scenarioProblems(scenario, path, doc.mmPerUnit, passes(scenario)) : [];
  const runnable = doc?.scenarios.filter((item) => !scenarioProblems(item, path, doc.mmPerUnit, passes(item)).length) ?? [];
  const shown = compared.flatMap((id) => runs.find((item) => item.manifest.runId === id) ?? []);
  const end = Math.max(0, ...shown.flatMap((item) => item.samples.at(-1)?.data.t ?? 0));
  const scenarioPasses = scenario ? passes(scenario) : null;
  const range = scenario && scenario.fault !== 'none' ? scenarioPasses?.[scenario.pass] : undefined;
  const line = (points: Array<{ x: number; y: number }>, scale: number) => points.map(({ x, y }) => `${x / scale},${y / scale}`).join(' ');
  const differences = shown.length === 2 ? (Object.keys(shown[0]!.manifest.input.scenario) as Array<keyof Scenario>).filter((key) => !['id', 'name', 'revision', 'elementId', 'pass'].includes(key) && shown[0]!.manifest.input.scenario[key] !== shown[1]!.manifest.input.scenario[key]) : [];
  const versionDifferences = shown.length === 2 ? ['drawing', 'calibration', 'model'].filter((key) => shown[0]!.manifest.versions[key] !== shown[1]!.manifest.versions[key]) : [];
  const fieldNames: Partial<Record<keyof Scenario, string>> = { fault: tr({ ja: '状況', en: 'Fault', 'zh-CN': '情况' }), milliseconds: tr({ ja: '時間', en: 'Time', 'zh-CN': '时间' }), expect: tr({ ja: '期待', en: 'Expected', 'zh-CN': '预期' }), firmware: 'Firmware', sensor: tr({ ja: 'センサー', en: 'Sensor', 'zh-CN': '传感器' }), speed: tr({ ja: '速度', en: 'Speed', 'zh-CN': '速度' }), seed: tr({ ja: '乱数', en: 'Seed', 'zh-CN': '随机种子' }), runnerFault: tr({ ja: '実行先の故障', en: 'Runner fault', 'zh-CN': '运行端故障' }) };
  const shownValue = (item: Scenario, key: keyof Scenario) => key === 'fault' ? tr(faultNames[item.fault]) : key === 'expect' ? tr(expectNames[item.expect]) : key === 'runnerFault' ? tr(runnerFaultNames[item.runnerFault]) : key === 'milliseconds' ? `${item.milliseconds} ms` : key === 'speed' ? `${item.speed} mm/s` : String(item[key]);

  return <div className="wst-shell" data-testid="scenario-lab">
    <header>
      <span className="brand-mark"><ScanLine size={16} /></span><h1>{doc?.name ?? tr({ ja: '図で作る動作テスト', en: 'Tests drawn on a layout', 'zh-CN': '在图上制作动作测试' })}</h1>
      {doc && <button onClick={() => file.current?.click()}><FolderOpen size={15} />{tr({ ja: '開く', en: 'Open', 'zh-CN': '打开' })}</button>}
      {doc && <button onClick={() => save(writeRunFile(fileKind, doc, runs), `${doc.name}.scenarios.json`)}><Download size={15} />{tr({ ja: '保存', en: 'Save', 'zh-CN': '保存' })}</button>}
      {doc && <button className="wst-primary" disabled={!runnable.length} onClick={() => void run(runnable)}><Play size={15} />{tr({ ja: '{count}件を実行', en: 'Run {count}', 'zh-CN': '运行 {count} 项' }, { count: runnable.length })}</button>}
    </header>
    <input ref={file} className="visually-hidden" type="file" accept=".svg,.json,image/svg+xml,application/json" data-testid="scenario-file" onChange={(event) => { const item = event.target.files?.[0]; event.target.value = ''; if (item) void item.text().then((text) => open(text, item.name)); }} />
    {error && <p className="wst-error" role="alert">{error}</p>}
    {!doc ? <main className="wst-empty">
      <button className="wst-primary" onClick={() => file.current?.click()}><FolderOpen size={16} />{tr({ ja: '図を開く', en: 'Open a drawing', 'zh-CN': '打开图纸' })}</button>
      <button onClick={() => void openExample()}>{tr({ ja: '例を見る', en: 'See an example', 'zh-CN': '查看示例' })}</button>
    </main> : <main>
      <section className="wst-preview scn-main">
        <SvgStage key={doc.svg} ref={stage} svg={doc.svg} label={tr({ ja: '図', en: 'Drawing', 'zh-CN': '图纸' })} selected={scenario?.elementId || undefined}
          onSelect={(elementId) => { if (!doc.pathId) setDoc({ ...doc, pathId: elementId }); else if (scenario && elementId !== doc.pathId) { const box = stage.current?.boxOf(elementId); const count = box ? passesThrough(path, { x: box.x * doc.mmPerUnit, y: box.y * doc.mmPerUnit, width: box.width * doc.mmPerUnit, height: box.height * doc.mmPerUnit }).length : 0; change({ elementId, pass: count > 1 ? -1 : 0 }); } }}>
          {range && <polyline points={line(Array.from({ length: 40 }, (_, index) => pointAt(path, range.from + (range.to - range.from) * index / 39)), doc.mmPerUnit)} fill="none" stroke="#e0a030" strokeWidth={9} strokeOpacity={0.45} strokeLinecap="round" />}
          {shown.map((item, index) => { const now = stateAt(item, Math.min(time, item.samples.at(-1)?.data.t ?? 0)); return <g key={item.manifest.runId} transform={`translate(${index * 3} ${index * 3})`}>
            <polyline points={line(item.samples.filter(({ data }) => data.t <= time).map(({ data }) => data), doc.mmPerUnit)} fill="none" stroke={runColors[index]} strokeWidth={2.5} />
            {now && <circle cx={now.sample.x / doc.mmPerUnit} cy={now.sample.y / doc.mmPerUnit} r={6} fill={now.certain ? runColors[index] : '#fff'} stroke={runColors[index]} strokeWidth={2} />}
          </g>; })}
        </SvgStage>
        {shown.length > 0 && <div className="scn-result">
          <label className="scn-time"><input type="range" min={0} max={end} step={tickMs} value={Math.min(time, end)} aria-label={tr({ ja: '仮想時刻', en: 'Virtual time', 'zh-CN': '虚拟时间' })} onChange={(event) => setTime(Number(event.target.value))} /><output>{tr({ ja: '仮想時刻', en: 'Virtual time', 'zh-CN': '虚拟时间' })} {(Math.min(time, end) / 1000).toFixed(2)} s</output></label>
          <table data-testid="scenario-compare"><thead><tr><th />{shown.map((item, index) => <th key={item.manifest.runId}><i style={{ background: runColors[index] }} />{item.manifest.input.scenario.name} v{item.manifest.input.scenario.revision}</th>)}</tr></thead><tbody>
            <tr><th>{tr({ ja: '結果', en: 'Result', 'zh-CN': '结果' })}</th>{shown.map((item) => <td key={item.manifest.runId}><RunBadge record={item} /></td>)}</tr>
            <tr><th>{tr({ ja: '期待', en: 'Expected', 'zh-CN': '预期' })}</th>{shown.map((item) => <td key={item.manifest.runId}>{tr(expectNames[item.manifest.input.scenario.expect])}</td>)}</tr>
            {differences.filter((key) => key !== 'expect').map((key) => <tr key={key} className="is-different"><th>{fieldNames[key]}</th>{shown.map((item) => <td key={item.manifest.runId}>{shownValue(item.manifest.input.scenario, key)}</td>)}</tr>)}
            {versionDifferences.map((key) => <tr key={key} className="is-different"><th>{key === 'drawing' ? tr({ ja: '図の版', en: 'Drawing', 'zh-CN': '图纸版本' }) : key === 'calibration' ? tr({ ja: '縮尺の版', en: 'Scale version', 'zh-CN': '比例版本' }) : key}</th>{shown.map((item) => <td key={item.manifest.runId}>{item.manifest.versions[key]}</td>)}</tr>)}
            {([['x', tr({ ja: '位置', en: 'Position', 'zh-CN': '位置' })], ['reading', tr({ ja: '入力', en: 'Input', 'zh-CN': '输入' })], ['state', tr({ ja: '状態', en: 'State', 'zh-CN': '状态' })], ['fn', tr({ ja: '関数 / PC', en: 'Function / PC', 'zh-CN': '函数 / PC' })]] as const).map(([key, label]) => <tr key={key}><th>{label}</th>{shown.map((item) => {
              const now = stateAt(item, time);
              if (!now) return <td key={item.manifest.runId}>—</td>;
              const { sample } = now;
              return <td key={item.manifest.runId} className={now.certain ? '' : 'is-uncertain'}>{key === 'x' ? `${sample.along.toFixed(1)} mm` : key === 'reading' ? sample.reading === null ? tr({ ja: '値なし', en: 'No value', 'zh-CN': '无值' }) : `${sample.reading.toFixed(1)} mm${sample.age ? ` (−${sample.age} ms)` : ''}` : key === 'state' ? <>{tr(stateNames[sample.state])}{!now.certain && ` · ${tr({ ja: '未確定', en: 'uncertain', 'zh-CN': '未确定' })}`}</> : <code>{sample.fn} {sample.pc}</code>}</td>;
            })}</tr>)}
            {shown.some((item) => clockBreaks(item.samples).length > 0) && <tr><th>{tr({ ja: '時刻のずれ', en: 'Clock breaks', 'zh-CN': '时钟偏移' })}</th>{shown.map((item) => <td key={item.manifest.runId}>{clockBreaks(item.samples).map((at) => `${(at / 1000).toFixed(2)} s`).join(', ') || '—'}</td>)}</tr>}
          </tbody></table>
        </div>}
      </section>
      <aside>
        <div className="scn-scale"><label>{tr({ ja: '工具経路', en: 'Tool path', 'zh-CN': '刀具路径' })}<input value={doc.pathId} placeholder={tr({ ja: '図で線を選ぶ', en: 'Select a line', 'zh-CN': '在图中选择线条' })} onChange={(event) => setDoc({ ...doc, pathId: event.target.value })} /></label>
          <label>{tr({ ja: '縮尺 (mm／図の1単位)', en: 'Scale (mm per unit)', 'zh-CN': '比例（毫米／单位）' })}<input type="number" min={0} step="any" value={doc.mmPerUnit || ''} onChange={(event) => setDoc({ ...doc, mmPerUnit: Number(event.target.value), calibration: runs.some((item) => item.manifest.versions.calibration === String(doc.calibration)) ? doc.calibration + 1 : doc.calibration })} /></label></div>
        <h2>{tr({ ja: '条件', en: 'Cases', 'zh-CN': '条件' })}</h2>
        <ul>{doc.scenarios.map((item) => <li key={item.id} className={item.id === current ? 'is-selected' : ''}>
          <button className="wst-row" aria-expanded={item.id === current} onClick={() => setCurrent(item.id === current ? '' : item.id)}><b>{item.name}</b><span>{tr(faultNames[item.fault])}{item.fault !== 'none' && ` ${item.milliseconds} ms`} → {tr(expectNames[item.expect])}</span></button>
          {item.id === current && <div className="wst-fields">
            <label>{tr({ ja: '名前', en: 'Name', 'zh-CN': '名称' })}<input value={item.name} maxLength={100} onChange={(event) => change({ name: event.target.value })} /></label>
            <label>{tr({ ja: '状況', en: 'Fault', 'zh-CN': '情况' })}<select value={item.fault} onChange={(event) => change({ fault: event.target.value as Scenario['fault'] })}>{Object.entries(faultNames).map(([key, label]) => <option key={key} value={key}>{tr(label)}</option>)}</select></label>
            {item.fault !== 'none' && <><label>{tr({ ja: '場所', en: 'Place', 'zh-CN': '位置' })}<input readOnly value={item.elementId} placeholder={tr({ ja: '図で選ぶ', en: 'Select in the drawing', 'zh-CN': '在图中选择' })} /></label>
              {(scenarioPasses?.length ?? 0) > 1 && <label>{tr({ ja: '何回目の通過', en: 'Which pass', 'zh-CN': '第几次经过' })}<select value={item.pass} onChange={(event) => change({ pass: Number(event.target.value) })}><option value={-1}>—</option>{scenarioPasses!.map((_, index) => <option key={index} value={index}>{index + 1}</option>)}</select></label>}
              <label>{tr({ ja: '時間 (ms)', en: 'Time (ms)', 'zh-CN': '时间（毫秒）' })}<input type="number" min={tickMs} max={60000} step={tickMs} value={item.milliseconds} onChange={(event) => change({ milliseconds: Number(event.target.value) })} /></label></>}
            <label>{tr({ ja: '期待', en: 'Expected', 'zh-CN': '预期' })}<select value={item.expect} onChange={(event) => change({ expect: event.target.value as Scenario['expect'] })}>{Object.entries(expectNames).map(([key, label]) => <option key={key} value={key}>{tr(label)}</option>)}</select></label>
            <label>Firmware<select value={item.firmware} onChange={(event) => change({ firmware: event.target.value as Scenario['firmware'] })}><option>fw-1.0</option><option>fw-1.1</option></select></label>
            <label>{tr({ ja: 'センサー', en: 'Sensor', 'zh-CN': '传感器' })}<select value={item.sensor} onChange={(event) => change({ sensor: event.target.value as Scenario['sensor'] })}>{Object.entries(sensorNames).map(([key, label]) => <option key={key} value={key}>{tr(label)}</option>)}</select></label>
            <label>{tr({ ja: '速度 (mm/s)', en: 'Speed (mm/s)', 'zh-CN': '速度（mm/s）' })}<input type="number" min={1} max={2000} value={item.speed} onChange={(event) => change({ speed: Number(event.target.value) })} /></label>
            <label>{tr({ ja: '乱数', en: 'Seed', 'zh-CN': '随机种子' })}<input type="number" value={item.seed} onChange={(event) => change({ seed: Number(event.target.value) })} /></label>
            <label>{tr({ ja: '実行先の故障', en: 'Runner fault', 'zh-CN': '运行端故障' })}<select value={item.runnerFault} onChange={(event) => change({ runnerFault: event.target.value as Scenario['runnerFault'] })}>{Object.entries(runnerFaultNames).map(([key, label]) => <option key={key} value={key}>{tr(label)}</option>)}</select></label>
            {problems.length > 0 && <p className="scn-problem" role="status">{problems.map((problem) => tr(problemNames[problem])).join(' · ')}</p>}
            <div className="scn-actions"><button disabled={problems.length > 0} onClick={() => void run([item])}><Play size={14} />{tr({ ja: '実行', en: 'Run', 'zh-CN': '运行' })}</button><button onClick={() => add(item)}><Copy size={14} />{tr({ ja: '複製', en: 'Duplicate', 'zh-CN': '复制' })}</button><button aria-label={tr({ ja: '{name}を削除', en: 'Delete {name}', 'zh-CN': '删除{name}' }, { name: item.name })} onClick={() => setDoc({ ...doc, scenarios: doc.scenarios.filter((other) => other.id !== item.id) })}><Trash2 size={14} /></button></div>
          </div>}
        </li>)}</ul>
        <button onClick={() => add()}><Plus size={14} />{tr({ ja: '条件を追加', en: 'Add a case', 'zh-CN': '添加条件' })}</button>
        {runs.length > 0 && <><h2>{tr({ ja: '実行', en: 'Runs', 'zh-CN': '运行' })} <span>{tr(runnerKindNames[book.runner.kind])}</span></h2>
          <ul className="scn-runs">{[...runs].reverse().map((item) => { const id = item.manifest.runId; return <li key={id} className={compared.includes(id) ? 'is-selected' : ''}>
            <label><input type="checkbox" checked={compared.includes(id)} onChange={(event) => { setCompared((value) => event.target.checked ? [...value.slice(-1), id] : value.filter((other) => other !== id)); }} />{item.manifest.input.scenario.name} v{item.manifest.input.scenario.revision}</label>
            <span><RunBadge record={item} />{(!isFinished(item) || isPartial(item)) && <RunActions record={item} onCancel={() => book.cancel(id)} onReconnect={() => book.reconnect(id)} />}</span>
          </li>; })}</ul></>}
      </aside>
    </main>}
  </div>;
}
