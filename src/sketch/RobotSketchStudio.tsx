import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FolderOpen, ScanLine } from 'lucide-react';
import { tr as translate, useI18n } from '../i18n';
import { assetUrl } from '../runtime';
import { createSketchExecutor, fakePolicy } from './executor';
import { SketchHost, type ExportRequest } from './host';
import { errorNames, faultNames, roleNames } from './labels';
import RobotSketchWorkspace from './RobotSketchWorkspace';
import { createFakePlanner, fakeCapabilities, readRecording, readStill } from './scenes';
import type { Capabilities, Fault } from './sketch';
import { isSketchSvg, readSketchFile, writeSketchFile, writeSketchSvg } from './sketchFile';

const save = (text: string, type: string, name: string) => { const url = URL.createObjectURL(new Blob([text], { type })); const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
const modes = ['cartesian-intent', 'policy-native-action', 'mismatch', 'handoff'] as const;
const scenes = ['cup', 'inspection'] as const;

/** The standalone page: a host for the workspace whose planner and executor are fakes in this tab. */
export default function RobotSketchStudio() {
  const { tr, language } = useI18n(); const file = useRef<HTMLInputElement>(null); const [opening, setOpening] = useState<{ code: string; detail: string } | null>(null);
  const [host] = useState(() => new SketchHost({ runner: createSketchExecutor({ policy: fakePolicy }), planner: createFakePlanner(translate) }));
  const state = useSyncExternalStore(host.subscribe, host.snapshot);
  useEffect(() => { host.resume(); return () => host.dispose(); }, [host]);
  const nameFor = (mode: Capabilities['mode']) => mode === 'handoff' ? tr({ ja: '検査アプリ', en: 'inspection app', 'zh-CN': '检查应用' }) : tr({ ja: '見本の腕', en: 'sample arm', 'zh-CN': '示例机械臂' });
  const attempt = async (action: () => Promise<void>) => { setOpening(null); try { await action(); } catch (cause) { const { code = 'other', detail, message } = cause as { code?: string; detail?: string; message: string }; setOpening({ code, detail: detail ?? message }); } };
  const openScene = (name: typeof scenes[number]) => attempt(async () => {
    if (host.workspace(`${name}-${language}`)) return host.switchTo(`${name}-${language}`);
    const response = await fetch(assetUrl(`demos/sketch-${name}.json`)); if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { session, mode } = await readRecording(await response.json(), language, `${name}-${language}`);
    host.open(session, fakeCapabilities(mode, nameFor(mode), { propose: true }));
  });
  const openFile = (item: File) => attempt(async () => {
    const text = /\.(json|svg)$/iu.test(item.name) ? await item.text() : '';
    if (text && (item.name.toLowerCase().endsWith('.json') || isSketchSvg(text))) {
      const saved = await readSketchFile(text); const inspects = saved.session.observations.some((other) => other.regions.some(({ role }) => role === 'inspect')); const known = saved.session.observations.some((other) => other.regions.length);
      const mode = inspects ? 'handoff' : 'cartesian-intent';
      host.open(saved.session, fakeCapabilities(mode, nameFor(mode), { propose: known }), saved.runs);
    } else host.open(await readStill(item, crypto.randomUUID()), fakeCapabilities('cartesian-intent', nameFor('cartesian-intent')));
  });
  const chooser = <input ref={file} className="visually-hidden" type="file" accept=".json,.svg,.png,.jpg,.jpeg,.webp" data-testid="sketch-file" aria-label={tr({ ja: 'ファイルを開く', en: 'Open a file', 'zh-CN': '打开文件' })} tabIndex={-1} onChange={(event) => { const item = event.target.files?.[0]; event.target.value = ''; if (item) void openFile(item); }} />;
  const sceneNames = { cup: tr({ ja: 'カップを移す', en: 'Move a cup', 'zh-CN': '移动杯子' }), inspection: tr({ ja: '検査する場所を選ぶ', en: 'Choose what to inspect', 'zh-CN': '选择检查位置' }) };
  const problem = opening ?? state?.error; const error = problem && <p className="wst-error" role="alert">{errorNames[problem.code] ? tr(errorNames[problem.code]!) : problem.detail}{errorNames[problem.code] && problem.detail && problem.code !== 'not-ready' && ` (${problem.detail})`}</p>;

  if (!state) return <div className="wst-shell" data-testid="sketch-start">
    <header><span className="brand-mark"><ScanLine size={16} /></span><h1>{tr({ ja: '画像の上でロボットの作業を決める', en: 'Plan a robot task on an image', 'zh-CN': '在图像上规划机器人任务' })}</h1></header>{chooser}{error}
    <main className="wst-empty skt-start"><button className="wst-primary" onClick={() => file.current?.click()}><FolderOpen size={16} />{tr({ ja: '画像か計画を開く', en: 'Open an image or plan', 'zh-CN': '打开图像或计划' })}</button>{scenes.map((name) => <button key={name} onClick={() => void openScene(name)}>{sceneNames[name]}</button>)}</main>
  </div>;

  const { session, capabilities, received } = state; const sketch = session.sketches.find((item) => item.sketchId === state.sketchId)!;
  const mode = capabilities.mode === 'policy-native-action' && capabilities.policy?.action.join() !== capabilities.accepts?.action.join() ? 'mismatch' : capabilities.mode;
  const setCapabilities = (next: Capabilities) => host.setCapabilities(session.id, next);
  const exportRequest = (request: ExportRequest) => {
    const name = session.name.replace(/[^\p{L}\p{N}-]+/gu, '-') || 'sketch';
    if (request.format === 'json') save(writeSketchFile(session, state.runs), 'application/json', `${name}.sketch.json`);
    else if (request.format === 'svg') { const roles = new Map(sketch.revisions.at(-1)!.primitives.concat(sketch.revisions.flatMap((item) => item.primitives)).map((item) => [item.id, item.role])); save(writeSketchSvg(session, sketch, (id) => { const role = roles.get(id); return role ? tr(roleNames[role]) : id; }), 'image/svg+xml', `${name}-${sketch.name}-v${sketch.current}.svg`); }
    else host.onExportRequest(request);
  };
  const modeNames: Record<typeof modes[number], string> = { 'cartesian-intent': tr({ ja: 'ロボットの座標', en: 'Robot coordinates', 'zh-CN': '机器人坐标' }), 'policy-native-action': tr({ ja: 'モデルの行動', en: 'Model actions', 'zh-CN': '模型动作' }), mismatch: tr({ ja: 'モデルの行動 (形が違う)', en: 'Model actions (wrong shape)', 'zh-CN': '模型动作（形状不符）' }), handoff: tr({ ja: '検査へ渡す', en: 'Send to inspection', 'zh-CN': '送检' }) };
  const target = received?.target;
  return <div className="skt-page">{chooser}{error}<RobotSketchWorkspace session={session} observation={state.observation} sketch={sketch} capabilities={capabilities} executionSnapshot={state}
    onPatchRequest={host.onPatchRequest} onPlanRequest={host.onPlanRequest} onSimulationRequest={(request) => void host.onSimulationRequest(request)} onExecuteRequest={(request) => void host.onExecuteRequest(request)} onCancelRequest={host.onCancelRequest} onExportRequest={exportRequest}
    toolbar={<><select aria-label={tr({ ja: '例', en: 'Example', 'zh-CN': '示例' })} data-testid="sketch-scene" value={scenes.find((name) => session.id === `${name}-${language}`) ?? ''} onChange={(event) => { if (event.target.value) void openScene(event.target.value as typeof scenes[number]); }}><option value="">{tr({ ja: '例を選ぶ', en: 'Examples', 'zh-CN': '选择示例' })}</option>{scenes.map((name) => <option key={name} value={name}>{sceneNames[name]}</option>)}</select><button onClick={() => file.current?.click()}><FolderOpen size={15} />{tr({ ja: '開く', en: 'Open', 'zh-CN': '打开' })}</button></>}
    settings={<div className="wst-fields skt-fields">
      <label>{tr({ ja: '動かし方', en: 'How it runs', 'zh-CN': '执行方式' })}<select data-testid="sketch-mode" value={mode} onChange={(event) => { const next = event.target.value as typeof modes[number]; const chosen = next === 'mismatch' ? 'policy-native-action' : next; setCapabilities({ ...fakeCapabilities(chosen, nameFor(chosen), { propose: capabilities.propose, actionMismatch: next === 'mismatch' }), ...(capabilities.fault ? { fault: capabilities.fault } : {}) }); }}>{modes.map((item) => <option key={item} value={item}>{modeNames[item]}</option>)}</select></label>
      {capabilities.mode !== 'handoff' && <label>{tr({ ja: '実行先の故障', en: 'Executor fault', 'zh-CN': '执行端故障' })}<select data-testid="sketch-fault" value={capabilities.fault ?? 'none'} onChange={(event) => setCapabilities({ ...capabilities, fault: event.target.value as Fault })}>{(Object.keys(faultNames) as Fault[]).map((item) => <option key={item} value={item}>{tr(faultNames[item])}</option>)}</select></label>}
      <label>{tr({ ja: '背景の配置', en: 'Background', 'zh-CN': '背景布局' })}<select data-testid="sketch-layout" value={session.display.crop ? 'crop' : 'all'} onChange={(event) => { const size = state.observation ?? session.observations[0]!; host.layOut(session.id, event.target.value === 'crop' ? [Math.round(size.width * 0.1), Math.round(size.height * 0.2), size.width, size.height] : null); }}><option value="all">{tr({ ja: '全体', en: 'Whole image', 'zh-CN': '整幅' })}</option><option value="crop">{tr({ ja: '端を切る', en: 'Edges cut off', 'zh-CN': '裁去边缘' })}</option></select></label>
    </div>}>
    {received && target && <section className="skt-received" data-testid="sketch-received"><h2>{tr({ ja: '検査アプリ', en: 'Inspection app', 'zh-CN': '检查应用' })} <i className="run-badge">{tr({ ja: '見本', en: 'Sample', 'zh-CN': '示例' })}</i></h2><dl><dt>{tr({ ja: '検査する場所', en: 'Inspect', 'zh-CN': '检查位置' })}</dt><dd>{target.name}</dd><dt>{tr({ ja: '位置', en: 'Position', 'zh-CN': '位置' })}</dt><dd>{(target.kind === 'box' ? target.xyxy : target.xy).join(', ')}</dd><dt>{tr({ ja: '画像', en: 'Image', 'zh-CN': '图像' })}</dt><dd>{received.observation.id}</dd></dl></section>}
  </RobotSketchWorkspace></div>;
}
