import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowUpRight, Bot, ChevronLeft, ChevronRight, CircleDot, Copy, Download, CaretsToAxisDashedVertical, ImageDown, MousePointer2, Pause, Play, Redo2, RotateCw, Send, Sparkles, Square, Trash2, Undo2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { RunActions } from '../runs/RunParts';
import { digest, isPartial } from '../runs/runs';
import { executionState, runFigures, type SketchRun } from './executor';
import { runKey, type CancelRequest, type ExportRequest, type HistoryRequest, type PlanRequest, type RunRequest } from './host';
import { mismatchNames, problemNames, roleNames, sourceNames, stateNames, stateTone, type Label } from './labels';
import { applyPatch, canUndo, centreOf, currentOf, isStale, mismatches, observationFor, planInput, poseOf, referenceOf, replay, resolve, revisionChanges, type Capabilities, type Observation, type Pair, type PatchOp, type PatchRequest, type Primitive, type Purpose, type Role, type Sketch, type SketchEvent, type SketchSession } from './sketch';
import SketchStage, { type StageAction, type StageLayer, type StageTool } from './SketchStage';
import './sketch.css';

export type RobotSketchWorkspaceProps = {
  session: SketchSession;
  /** The newest image the host has. The plan stays on its own image until the person moves it. */
  observation: Observation | null;
  sketch: Sketch;
  capabilities: Capabilities;
  executionSnapshot: { runs: readonly SketchRun[] };
  onPatchRequest: (request: PatchRequest | HistoryRequest) => void;
  onPlanRequest: (request: PlanRequest) => void;
  onSimulationRequest: (request: RunRequest) => void;
  onExecuteRequest: (request: RunRequest) => void;
  onCancelRequest: (request: CancelRequest) => void;
  onExportRequest: (request: ExportRequest) => void;
  /** The host's own controls, in the header, under the image and in the details. */
  toolbar?: ReactNode; children?: ReactNode; settings?: ReactNode;
};
const toolNames: Record<StageTool, Label> = { select: { ja: '選択', en: 'Select', 'zh-CN': '选择' }, box: { ja: '箱', en: 'Box', 'zh-CN': '框' }, point: { ja: '点', en: 'Point', 'zh-CN': '点' }, arrow: { ja: '矢印', en: 'Arrow', 'zh-CN': '箭头' } };
const toolIcons = { select: MousePointer2, box: Square, point: CircleDot, arrow: ArrowUpRight };
const changeNames = { added: { ja: '追加', en: 'added', 'zh-CN': '新增' }, removed: { ja: '削除', en: 'removed', 'zh-CN': '删除' }, changed: { ja: '変更', en: 'changed', 'zh-CN': '更改' } };
const clock = (value: string) => new Date(value).toLocaleTimeString('en-GB');
const newId = (prefix: string) => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;

/** Edits a plan on one image and shows what became of it. It owns no session, connection or robot: the host decides. */
export default function RobotSketchWorkspace(props: RobotSketchWorkspaceProps) {
  const { session, observation: latest, sketch, capabilities, executionSnapshot: { runs }, onPatchRequest, onPlanRequest, onSimulationRequest, onExecuteRequest, onCancelRequest, onExportRequest } = props;
  const { tr } = useI18n();
  const [tool, setTool] = useState<StageTool>('select'); const [selected, setSelected] = useState(''); const [shownProposal, setShownProposal] = useState('');
  const [view, setView] = useState({ zoom: 1, mirror: false, turns: 0, revision: 0 }); const look = (patch: Partial<typeof view>) => setView((value) => ({ ...value, ...patch, revision: value.revision + 1 }));
  const [pinned, setPinned] = useState(true); const [playing, setPlaying] = useState(false); const [step, setStep] = useState<number | null>(null);
  const [digests, setDigests] = useState<{ of: unknown; values: Map<string, string> }>({ of: null, values: new Map() });
  useEffect(() => { setSelected(''); setShownProposal(''); setPinned(true); setPlaying(false); setStep(null); setTool('select'); }, [session.id]);
  const frames = session.observations; const now = currentOf(sketch); const handoff = capabilities.mode === 'handoff';

  // What each plan would run with at this moment. A result belongs to a plan only while these are the same.
  const inputs = useMemo(() => session.sketches.flatMap((item) => (['simulate', 'execute'] as const).map((purpose) => [`${item.sketchId}/${purpose}`, planInput(session, item, capabilities, latest, purpose)] as const)), [session.id, session.sketches, session.observations, session.display, capabilities, latest]);
  useEffect(() => { let live = true; void Promise.all(inputs.map(async ([key, input]) => [key, await digest(input)] as const)).then((values) => { if (live) setDigests({ of: inputs, values: new Map(values) }); }); return () => { live = false; }; }, [inputs]);
  const known = digests.of === inputs ? digests.values : null;
  const isCurrent = (run: SketchRun) => known?.get(`${run.manifest.input.sketchId}/${run.manifest.input.purpose}`) === run.manifest.inputDigest;
  const problemsOf = (item: Sketch) => resolve(session, item, capabilities, latest); const problems = problemsOf(sketch);
  const cancelRequested = new Set(session.events.flatMap((event) => event.type === 'run.cancel-requested' ? [event.runId] : []));
  const planning = session.events.some((event) => event.type === 'plan.requested' && event.sketchId === sketch.sketchId && !session.events.some((other) => other.type === 'plan.ended' && other.requestId === event.requestId));

  // Going back through the log: the plan as it was, on the image it was on.
  const past = useMemo(() => step === null ? null : replay(session, step), [session, step]);
  const eventSketch = (event: SketchEvent) => event.type === 'sketch.patch' ? event.request.sketchId : 'sketchId' in event ? event.sketchId : event.type === 'proposal.arrived' ? event.proposal.request.sketchId : event.type === 'target.sent' ? event.target.sketchId : '';
  const pastSketch = past?.sketches.find((item) => item.sketchId === (past.events.map(eventSketch).filter(Boolean).at(-1) ?? sketch.sketchId)) ?? past?.sketches[0];
  const shownPlan = pastSketch ? currentOf(pastSketch) : now;
  const reference = observationFor(session, shownPlan.reference); const missingReference: Observation = { ...shownPlan.reference, width: 640, height: 480, source: 'recorded', image: null, regions: [] };
  const stage = past || pinned || !latest ? reference ?? missingReference : latest;
  const onReference = stage.id === shownPlan.reference.id && stage.contentHash === shownPlan.reference.contentHash;
  const readOnly = Boolean(past) || !onReference;

  const base = () => ({ requestId: newId('request'), sessionId: session.id, sketchId: sketch.sketchId });
  const patch = (ops: PatchOp[], request?: PatchRequest) => onPatchRequest(request ?? { schemaVersion: '0.1', type: 'sketch.patch.request', eventId: newId('event'), ...base(), taskId: session.taskId, stepId: session.stepId, referenceObservationId: now.reference.id, basePlanRevision: sketch.current, observation: referenceOf(now.reference), displayAssetRevision: session.display.revision, viewportRevision: view.revision, patch: ops, provenance: { kind: 'human-edit' } });
  const history = (move: 'undo' | 'redo') => onPatchRequest({ type: 'sketch.history.request', ...base(), move });
  type Asked = { [Kind in PlanRequest['kind']]: Omit<Extract<PlanRequest, { kind: Kind }>, 'type' | 'requestId' | 'sessionId' | 'sketchId' | 'basePlanRevision'> }[PlanRequest['kind']];
  const plan = (request: Asked, target: Sketch = sketch) => onPlanRequest({ type: 'plan.request', ...base(), sketchId: target.sketchId, basePlanRevision: target.current, ...request } as PlanRequest);
  const observe = (item: Observation) => { setPinned(item.id === now.reference.id && item.contentHash === now.reference.contentHash); plan({ kind: 'observe', observationId: item.id }); };
  const run = async (item: Sketch, purpose: Purpose) => {
    const inputDigest = await digest(planInput(session, item, capabilities, latest, purpose));
    (purpose === 'simulate' ? onSimulationRequest : onExecuteRequest)({ type: 'run.request', ...base(), sketchId: item.sketchId, planRevision: item.current, purpose, inputDigest, idempotencyKey: runKey(inputDigest, runs) });
  };
  /** The same key asks for the same run again; nothing starts a second time. */
  const askAgain = ({ manifest: { runId, inputDigest, input } }: SketchRun) => (input.purpose === 'simulate' ? onSimulationRequest : onExecuteRequest)({ type: 'run.request', ...base(), sketchId: input.sketchId, planRevision: input.planRevision, purpose: input.purpose, inputDigest, idempotencyKey: runId });
  const exportAs = (format: ExportRequest['format']) => onExportRequest({ type: 'export.request', ...base(), planRevision: sketch.current, format });

  const act = (action: StageAction) => {
    if (action.type === 'change') return patch([{ op: 'update', primitive: action.primitive }]);
    if (action.type === 'remove') { setSelected(''); return patch([{ op: 'remove', id: action.id }]); }
    if (action.type === 'arrow') {
      if (now.relations.some((item) => item.from === action.from && item.to === action.to)) return;
      const place = typeof action.to === 'string' ? null : { id: newId('goal'), kind: 'point' as const, role: 'goal' as const, xy: action.to }; const to = place ? place.id : action.to as string;
      setTool('select'); return patch([...(place ? [{ op: 'add' as const, primitive: place }] : []), { op: 'add-relation', relation: { id: newId('move'), kind: 'move-to', from: action.from, to } }]);
    }
    if (action.type === 'pick') {
      const mark = handoff ? marks.find(({ xyxy }) => action.at[0] >= xyxy[0] && action.at[0] <= xyxy[2] && action.at[1] >= xyxy[1] && action.at[1] <= xyxy[3]) : undefined;
      if (!mark) return;
      const id = newId('inspect'); setSelected(id);
      return patch([...now.primitives.filter((item) => item.role === 'inspect').map((item): PatchOp => ({ op: 'remove', id: item.id })), { op: 'add', primitive: { id, kind: 'box', role: 'inspect', xyxy: mark.xyxy } }]);
    }
    const role: Role = handoff ? 'inspect' : action.type === 'box' ? 'target' : now.primitives.some((item) => item.role === 'goal') ? 'grasp' : 'goal'; const id = newId(action.type); setTool('select'); setSelected(id);
    return patch([{ op: 'add', primitive: action.type === 'box' ? { id, kind: 'box', role, xyxy: action.xyxy } : { id, kind: 'point', role, xy: action.xy } }]);
  };

  useEffect(() => {
    if (!playing) return undefined;
    const index = frames.findIndex((item) => item === latest);
    if (index < 0 || index >= frames.length - 1) { setPlaying(false); return undefined; }
    const timer = setTimeout(() => observe(frames[index + 1]!), 900); return () => clearTimeout(timer);
  }, [playing, latest]);

  const nameOf = (id: string, list: Primitive[] = now.primitives) => { const role = list.find((item) => item.id === id)?.role; return role ? tr(roleNames[role]) : id; };
  const marks = handoff && onReference && !past ? stage.regions.filter((item) => item.role === 'inspect') : [];
  const open = session.proposals.filter((item) => !item.settled);
  const layers: StageLayer[] = [{ key: 'plan', primitives: shownPlan.primitives, relations: shownPlan.relations, look: onReference ? 'plan' : 'other-image' }];
  const looked = past ? undefined : open.find((item) => item.request.requestId === shownProposal);
  if (looked && looked.request.observation.id === stage.id && looked.request.observation.contentHash === stage.contentHash) {
    const source = session.sketches.find((item) => item.sketchId === looked.request.sketchId)?.revisions.find((item) => item.revision === looked.request.basePlanRevision);
    try { if (source) { const after = applyPatch(source, looked.request.patch, 'model'); const changed = new Set(revisionChanges(source, { ...source, ...after }).map(({ id }) => id)); layers.push({ key: 'proposal', look: 'proposal', primitives: after.primitives, relations: after.relations.filter((item) => changed.has(item.id) || changed.has(item.from) || changed.has(item.to)), only: changed }); } } catch { /* It doesn't fit; the list says so. */ }
  }
  const trails = past || !onReference ? [] : runs.filter((item) => item.manifest.input.sketchId === sketch.sketchId && item.manifest.input.observation.contentHash === stage.contentHash).slice(-1).map((item) => ({ key: item.manifest.runId, current: isCurrent(item), points: item.samples.flatMap(({ data }): Pair[] => data.type === 'action' ? [[data.x, data.y]] : []) }));

  const badge = (item: SketchRun) => { const state = executionState(item, cancelRequested.has(item.manifest.runId)); return <><i className="run-badge" data-status={stateTone[state]} title={item.reason || undefined}>{tr(stateNames[state])}</i>
    {item.missing.length > 0 && <i className="run-badge" data-status="partial">{tr({ ja: '欠落 {count}', en: '{count} missing', 'zh-CN': '缺失 {count}' }, { count: item.missing.length })}</i>}
    {known && !isCurrent(item) && <i className="run-badge" data-status="partial">{tr({ ja: '変更前の結果', en: 'Before your changes', 'zh-CN': '更改前的结果' })}</i>}</>; };
  const tried = session.sketches.map((item) => runs.filter((other) => other.manifest.input.sketchId === item.sketchId && other.manifest.input.purpose === 'simulate').at(-1));
  const ready = session.sketches.filter((item) => !problemsOf(item).length);
  const state = planning ? { ja: '候補を待っています', en: 'Waiting for proposals', 'zh-CN': '等待候选' } : isStale(problems) ? { ja: '確認が必要', en: 'Check again', 'zh-CN': '需要重新确认' } : problems.length ? { ja: '不足あり', en: 'Incomplete', 'zh-CN': '尚有缺项' } : { ja: '準備完了', en: 'Ready', 'zh-CN': '就绪' };
  const frameIndex = frames.findIndex((item) => item === latest); const executorKind = tr(sourceNames[capabilities.executor.kind]);
  const eventText = (event: SketchEvent): string => {
    const plan_ = (id: string) => session.sketches.find((item) => item.sketchId === id)?.name ?? '';
    switch (event.type) {
      case 'sketch.created': return tr({ ja: '案{name}を作成', en: 'Plan {name} created', 'zh-CN': '创建方案 {name}' }, { name: event.name });
      case 'sketch.patch': return `${plan_(event.request.sketchId)} · ${event.request.provenance.kind === 'model' ? tr({ ja: '候補を取り込み', en: 'Proposal applied', 'zh-CN': '采用候选' }) : tr({ ja: '手で編集', en: 'Edited by hand', 'zh-CN': '手动编辑' })}`;
      case 'sketch.history': return `${plan_(event.sketchId)} · ${event.move === 'undo' ? tr({ ja: '元に戻す', en: 'Undo', 'zh-CN': '撤销' }) : tr({ ja: 'やり直す', en: 'Redo', 'zh-CN': '重做' })}`;
      case 'plan.requested': return tr({ ja: '候補を依頼', en: 'Proposals requested', 'zh-CN': '请求候选' });
      case 'plan.ended': return event.outcome === 'answered' ? tr({ ja: '候補の作成が終了', en: 'Proposals finished', 'zh-CN': '候选生成完成' }) : tr({ ja: '候補の作成を中断', en: 'Proposals stopped', 'zh-CN': '候选生成中断' });
      case 'proposal.arrived': return `${tr({ ja: '候補が到着', en: 'Proposal arrived', 'zh-CN': '候选到达' })} · ${event.proposal.summary?.goal ?? ''}`;
      case 'proposal.dismissed': return tr({ ja: '候補を閉じる', en: 'Proposal closed', 'zh-CN': '关闭候选' });
      case 'display.changed': return tr({ ja: '背景の配置を変更', en: 'Background laid out again', 'zh-CN': '更改背景布局' });
      case 'run.submitted': return `${plan_(event.sketchId)} v${event.planRevision} · ${event.purpose === 'simulate' ? tr({ ja: '試行を送信', en: 'Trial sent', 'zh-CN': '发送试运行' }) : tr({ ja: '実行を送信', en: 'Run sent', 'zh-CN': '发送执行' })}`;
      case 'run.cancel-requested': return tr({ ja: '停止を依頼', en: 'Stop requested', 'zh-CN': '请求停止' });
      case 'run.state': return `${tr({ ja: '実行先', en: 'Executor', 'zh-CN': '执行端' })} · ${tr(stateNames[event.state])}`;
      case 'target.sent': return `${tr({ ja: '検査へ渡した', en: 'Sent to inspection', 'zh-CN': '已送检' })} · ${event.target.target.name}`;
    }
  };
  const chosen = now.primitives.find((item) => item.id === selected);
  const setNumber = (item: Primitive, index: number, value: number) => {
    if (!Number.isFinite(value) || value < 0 || value > (index % 2 ? stage.height : stage.width)) return;
    if (item.kind === 'point') patch([{ op: 'update', primitive: { ...item, xy: item.xy.map((old, at) => at === index ? value : old) as Pair } }]);
    else if (item.kind === 'box') { const xyxy = item.xyxy.map((old, at) => at === index ? value : old) as typeof item.xyxy; if (xyxy[2] > xyxy[0] && xyxy[3] > xyxy[1]) patch([{ op: 'update', primitive: { ...item, xyxy } }]); }
  };

  return <div className="skt-root"><div className="wst-shell skt-shell" data-testid="robot-sketch">
    <header>
      <h1>{session.name}</h1>
      <span className="skt-where"><i className="run-badge" data-testid="sketch-source">{tr({ ja: '画像', en: 'Image', 'zh-CN': '图像' })}: {tr(sourceNames[stage.source])}</i><i className="run-badge" data-testid="sketch-executor">{handoff ? tr({ ja: '渡す先', en: 'Goes to', 'zh-CN': '交给' }) : tr({ ja: '実行先', en: 'Runs on', 'zh-CN': '执行端' })}: {capabilities.executor.name} ({executorKind})</i></span>
      {props.toolbar}
      <button onClick={() => exportAs('json')}><Download size={15} />{tr({ ja: '保存', en: 'Save', 'zh-CN': '保存' })}</button>
      <button disabled={!reference} onClick={() => exportAs('svg')}><ImageDown size={15} />SVG</button>
      {handoff ? <button className="wst-primary" data-testid="sketch-primary" disabled={problems.length > 0 || Boolean(past)} onClick={() => exportAs('target')}><Send size={15} />{tr({ ja: '検査へ渡す', en: 'Send to inspection', 'zh-CN': '送检' })}</button>
        : <button className="wst-primary" data-testid="sketch-primary" disabled={problems.length > 0 || !capabilities.execute || Boolean(past)} onClick={() => void run(sketch, 'execute')}><Play size={15} />{tr({ ja: '案{name}を実行 ({kind})', en: 'Run {name} ({kind})', 'zh-CN': '执行方案 {name}（{kind}）' }, { name: sketch.name, kind: executorKind })}</button>}
    </header>
    <main>
      <section className="wst-preview skt-main">
        <div className="skt-tools" role="toolbar" aria-label={tr({ ja: '計画の編集', en: 'Edit the plan', 'zh-CN': '编辑计划' })}>
          {(Object.keys(toolNames) as StageTool[]).filter((item) => item !== 'arrow' || capabilities.relations.length > 0).map((item) => { const Icon = toolIcons[item]; return <button key={item} aria-pressed={tool === item} disabled={readOnly && item !== 'select'} onClick={() => setTool(item)}><Icon size={14} />{tr(toolNames[item])}</button>; })}
          <button aria-label={tr({ ja: '元に戻す', en: 'Undo', 'zh-CN': '撤销' })} disabled={Boolean(past) || !canUndo(sketch)} onClick={() => history('undo')}><Undo2 size={14} /></button>
          <button aria-label={tr({ ja: 'やり直す', en: 'Redo', 'zh-CN': '重做' })} disabled={Boolean(past) || !sketch.redo.length} onClick={() => history('redo')}><Redo2 size={14} /></button>
          <span />
          <input type="range" min={1} max={4} step={0.25} value={view.zoom} aria-label={tr({ ja: '拡大', en: 'Zoom', 'zh-CN': '缩放' })} onChange={(event) => look({ zoom: Number(event.target.value) })} />
          <button aria-label={tr({ ja: '表示を左右反転', en: 'Mirror the view', 'zh-CN': '左右翻转视图' })} aria-pressed={view.mirror} onClick={() => look({ mirror: !view.mirror })}><CaretsToAxisDashedVertical size={14} /></button>
          <button aria-label={tr({ ja: '表示を回す', en: 'Rotate the view', 'zh-CN': '旋转视图' })} onClick={() => look({ turns: (view.turns + 1) % 4 })}><RotateCw size={14} /></button>
        </div>
        <SketchStage observation={stage} crop={(past ?? session).display.crop} view={view} layers={layers} trails={trails} tool={tool} selected={selected} readOnly={readOnly} marks={marks} onSelect={setSelected} onAction={act} />
        {past ? <div className="skt-frames" data-testid="sketch-replay"><i className="run-badge" data-status="partial">{tr({ ja: '履歴 {n}/{total}', en: 'History {n}/{total}', 'zh-CN': '历史 {n}/{total}' }, { n: step!, total: session.events.length })}</i><b>{pastSketch?.name} v{pastSketch?.current}</b><span>{eventText(past.events.at(-1)!)}</span><button onClick={() => setStep(null)}>{tr({ ja: '今に戻る', en: 'Back to now', 'zh-CN': '回到现在' })}</button></div>
          : <div className="skt-frames" data-testid="sketch-frames">
            {frames.length > 1 && <><button aria-label={playing ? tr({ ja: '一時停止', en: 'Pause', 'zh-CN': '暂停' }) : tr({ ja: '画像を順に見る', en: 'Play the images', 'zh-CN': '依次播放图像' })} onClick={() => { if (!playing && frameIndex >= frames.length - 1) observe(frames[0]!); setPlaying(!playing); }}>{playing ? <Pause size={14} /> : <Play size={14} />}</button>
              <button aria-label={tr({ ja: '前の画像', en: 'Previous image', 'zh-CN': '上一张' })} disabled={frameIndex < 1} onClick={() => observe(frames[frameIndex - 1]!)}><ChevronLeft size={14} /></button><button aria-label={tr({ ja: '次の画像', en: 'Next image', 'zh-CN': '下一张' })} disabled={frameIndex < 0 || frameIndex >= frames.length - 1} onClick={() => observe(frames[frameIndex + 1]!)}><ChevronRight size={14} /></button></>}
            <span data-testid="sketch-image">{stage.id} · {clock(stage.capturedAt)}</span>
            {onReference ? <i className="run-badge" data-status="passed">{tr({ ja: '計画の画像', en: 'Plan’s image', 'zh-CN': '计划图像' })}</i> : <><i className="run-badge" data-status="partial">{tr({ ja: '計画は {id}', en: 'Plan is on {id}', 'zh-CN': '计划基于 {id}' }, { id: now.reference.id })}</i>
              <button onClick={() => { const item = observationFor(session, now.reference); if (item) observe(item); else setPinned(true); }}>{tr({ ja: '計画の画像へ戻る', en: 'Back to the plan’s image', 'zh-CN': '返回计划图像' })}</button><button disabled={!stage.image} onClick={() => { setPinned(true); patch([{ op: 'set-reference', observation: referenceOf(stage) }]); }}>{tr({ ja: 'この画像で計画', en: 'Plan on this image', 'zh-CN': '用此图像计划' })}</button></>}
            {onReference && latest && latest.contentHash !== stage.contentHash && <button data-testid="sketch-newer" onClick={() => setPinned(false)}>{tr({ ja: '新しい画像 {id}', en: 'Newer image {id}', 'zh-CN': '新图像 {id}' }, { id: latest.id })}</button>}
          </div>}
        {!handoff && (session.sketches.length > 1 || tried.some(Boolean)) && <div className="skt-scroll-x"><table className="skt-result" data-testid="sketch-compare"><thead><tr><th />{session.sketches.map((item) => <th key={item.sketchId}>{item.name} v{item.current}</th>)}</tr></thead><tbody>
          <tr><th>{tr({ ja: '試した結果', en: 'Trial', 'zh-CN': '试运行' })}</th>{tried.map((item, index) => <td key={index}>{item ? badge(item) : '—'}</td>)}</tr>
          <tr><th>{tr({ ja: '違反', en: 'Violations', 'zh-CN': '违规' })}</th>{tried.map((item, index) => <td key={index}>{item && !isPartial(item) ? runFigures(item).violations.join(', ') || tr({ ja: 'なし', en: 'None', 'zh-CN': '无' }) : '—'}</td>)}</tr>
          <tr><th>{tr({ ja: '距離', en: 'Distance', 'zh-CN': '距离' })}</th>{tried.map((item, index) => { const figures = item && !isPartial(item) ? runFigures(item) : null; return <td key={index}>{figures ? `${figures.distance.toFixed(figures.unit === 'm' ? 2 : 0)} ${figures.unit}` : '—'}</td>; })}</tr>
          <tr><th>{tr({ ja: '時間', en: 'Time', 'zh-CN': '时间' })}</th>{tried.map((item, index) => <td key={index}>{item && !isPartial(item) ? `${(runFigures(item).milliseconds / 1000).toFixed(1)} s` : '—'}</td>)}</tr>
          <tr><th>{tr({ ja: '到達できるか', en: 'Reachability', 'zh-CN': '可达性' })}</th>{session.sketches.map((item) => <td key={item.sketchId}>{tr({ ja: '未評価', en: 'Not evaluated', 'zh-CN': '未评估' })}</td>)}</tr>
          {new Set(session.sketches.map((item) => currentOf(item).reference.contentHash)).size > 1 && <tr className="is-different"><th>{tr({ ja: '画像の違い', en: 'Other image', 'zh-CN': '图像不同' })}</th>{session.sketches.map((item) => <td key={item.sketchId}>{currentOf(item).reference.id}</td>)}</tr>}
        </tbody></table></div>}
        {props.children}
      </section>
      <aside>
        {session.instruction && <p className="skt-instruction">{session.instruction}</p>}
        <h2>{tr({ ja: '計画', en: 'Plan', 'zh-CN': '计划' })} {past ? <span>{pastSketch?.name} v{pastSketch?.current}</span> : <i className="run-badge" data-testid="sketch-state" data-status={problems.length ? 'partial' : 'passed'}>{tr(state)}</i>}</h2>
        {!past && <div className="skt-plans">{session.sketches.map((item) => <button key={item.sketchId} aria-pressed={item.sketchId === sketch.sketchId} onClick={() => { setSelected(''); plan({ kind: 'select' }, item); }}>{item.name} v{item.current}</button>)}
          <button aria-label={tr({ ja: 'この案を複製', en: 'Duplicate this plan', 'zh-CN': '复制此方案' })} disabled={session.sketches.length >= 4} onClick={() => plan({ kind: 'branch' })}><Copy size={14} /></button>
          {capabilities.simulate && <button data-testid="sketch-try" disabled={!ready.length} onClick={() => { for (const item of ready) void run(item, 'simulate'); }}><Bot size={14} />{session.sketches.length > 1 ? tr({ ja: '試して比べる', en: 'Try and compare', 'zh-CN': '试运行并比较' }) : tr({ ja: '試す', en: 'Try', 'zh-CN': '试运行' })}</button>}</div>}
        {!past && problems.length > 0 && <ul className="skt-problems" data-testid="sketch-problems">{problems.map(({ code, detail }, index) => <li key={index}>{tr(problemNames[code])}{detail && <span> {nameOf(detail)}</span>}{code === 'display-changed' && <button onClick={() => patch([{ op: 'confirm-display', displayAssetRevision: session.display.revision }])}>{tr({ ja: '位置を確認した', en: 'Positions are right', 'zh-CN': '位置已确认' })}</button>}</li>)}</ul>}
        <ul className="skt-shapes">{shownPlan.primitives.map((item) => <li key={item.id} className={item.id === selected ? 'is-selected' : ''}>
          <button className="skt-pick" aria-pressed={item.id === selected} onClick={() => setSelected(item.id === selected ? '' : item.id)}><b>{nameOf(item.id, shownPlan.primitives)}</b><span>{item.kind === 'unknown' ? item.name : item.kind === 'point' ? item.xy.map(Math.round).join(', ') : `${item.xyxy.slice(0, 2).map(Math.round).join(', ')} – ${item.xyxy.slice(2).map(Math.round).join(', ')}`}</span></button>
          <button aria-label={tr({ ja: '{name}を削除', en: 'Delete {name}', 'zh-CN': '删除{name}' }, { name: nameOf(item.id, shownPlan.primitives) })} disabled={readOnly} onClick={() => { setSelected(''); patch([{ op: 'remove', id: item.id }]); }}><Trash2 size={14} /></button>
        </li>)}
          {shownPlan.relations.map((item) => <li key={item.id}><span className="skt-pick"><b>{tr(toolNames.arrow)}</b><span>{nameOf(item.from, shownPlan.primitives)} → {nameOf(item.to, shownPlan.primitives)}</span></span><button aria-label={tr({ ja: '矢印を削除', en: 'Delete the arrow', 'zh-CN': '删除箭头' })} disabled={readOnly} onClick={() => patch([{ op: 'remove-relation', id: item.id }])}><Trash2 size={14} /></button></li>)}</ul>
        {chosen && chosen.kind !== 'unknown' && !readOnly && <div className="wst-fields skt-fields">
          <label>{tr({ ja: '役割', en: 'Role', 'zh-CN': '用途' })}<select value={chosen.role ?? ''} onChange={(event) => patch([{ op: 'update', primitive: { ...chosen, role: event.target.value as Role } }])}>{!chosen.role && <option value="">—</option>}{(Object.keys(roleNames) as Role[]).map((role) => <option key={role} value={role}>{tr(roleNames[role])}</option>)}</select></label>
          <span />
          {(chosen.kind === 'point' ? chosen.xy : chosen.xyxy).map((value, index) => <label key={`${chosen.id}-${index}-${value}`}>{chosen.kind === 'point' ? ['X', 'Y'][index] : ['X1', 'Y1', 'X2', 'Y2'][index]}<input type="number" step="any" defaultValue={value} onBlur={(event) => { if (Number(event.target.value) !== value) setNumber(chosen, index, Number(event.target.value)); }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></label>)}
        </div>}
        {capabilities.propose && !past && <button data-testid="sketch-propose" disabled={planning || !reference?.image} onClick={() => plan({ kind: 'propose', observation: referenceOf(now.reference) })}><Sparkles size={14} />{tr({ ja: '候補を出す ({kind})', en: 'Suggest ({kind})', 'zh-CN': '生成候选（{kind}）' }, { kind: tr(sourceNames.fake) })}</button>}
        {open.length > 0 && !past && <ul className="skt-proposals" data-testid="sketch-proposals">{open.map((item) => { const id = item.request.requestId; const why = mismatches(session, item.request); return <li key={id} className={id === shownProposal ? 'is-selected' : ''}>
          <button className="skt-pick" aria-pressed={id === shownProposal} onClick={() => setShownProposal(id === shownProposal ? '' : id)}><b>{item.summary?.goal || tr({ ja: '届いた編集', en: 'Edit received', 'zh-CN': '收到的编辑' })}</b><span>{[item.summary?.constraint, `${session.sketches.find((other) => other.sketchId === item.request.sketchId)?.name ?? ''} v${item.request.basePlanRevision}`, item.request.observation.id].filter(Boolean).join(' · ')}</span></button>
          {why.length > 0 && <i className="run-badge" data-status="partial">{why.map((reason) => tr(mismatchNames[reason])).join(' · ')}</i>}
          <span className="skt-actions"><button disabled={why.length > 0} onClick={() => patch([], item.request)}>{tr({ ja: '取り込む', en: 'Apply', 'zh-CN': '采用' })}</button><button disabled={why.includes('invalid') || why.includes('sketch') || session.sketches.length >= 4} onClick={() => plan({ kind: 'branch', proposalId: id })}>{tr({ ja: '別の案にする', en: 'Make another plan', 'zh-CN': '另建方案' })}</button><button onClick={() => plan({ kind: 'dismiss', proposalId: id })}>{tr({ ja: '閉じる', en: 'Close', 'zh-CN': '关闭' })}</button></span>
        </li>; })}</ul>}
        {runs.length > 0 && <><h2>{tr({ ja: '実行', en: 'Runs', 'zh-CN': '运行' })} <span>{executorKind}</span></h2><ul className="skt-runs" data-testid="sketch-runs">{[...runs].reverse().map((item) => { const { runId, input } = item.manifest; return <li key={runId}>
          <span>{session.sketches.find((other) => other.sketchId === input.sketchId)?.name ?? input.sketchId} v{input.planRevision} · {input.purpose === 'simulate' ? tr({ ja: '試行', en: 'trial', 'zh-CN': '试运行' }) : tr({ ja: '実行', en: 'run', 'zh-CN': '执行' })}</span>
          <span>{badge(item)}<RunActions record={item} onCancel={() => onCancelRequest({ type: 'run.cancel.request', requestId: newId('request'), sessionId: session.id, runId })} onReconnect={() => askAgain(item)} /></span></li>; })}</ul></>}
        <details data-testid="sketch-history"><summary>{tr({ ja: '履歴', en: 'History', 'zh-CN': '历史' })} <span>{session.events.length}</span></summary>
          <input type="range" min={1} max={session.events.length} value={step ?? session.events.length} aria-label={tr({ ja: '履歴の位置', en: 'Place in the history', 'zh-CN': '历史位置' })} onChange={(event) => setStep(Number(event.target.value))} />
          <ol>{session.events.map((event, index) => <li key={event.eventId}><button className="skt-pick" aria-pressed={step === index + 1} onClick={() => setStep(index + 1)}><b>{eventText(event)}</b><span>{clock(event.at)}</span></button></li>)}</ol>
        </details>
        <details data-testid="sketch-details"><summary>{tr({ ja: '詳細', en: 'Details', 'zh-CN': '详细' })}</summary>
          {props.settings}
          <dl>
            <dt>{tr({ ja: '作業', en: 'Session', 'zh-CN': '会话' })}</dt><dd>{session.id}</dd><dt>{tr({ ja: '手順', en: 'Task', 'zh-CN': '任务' })}</dt><dd>{session.taskId} / {session.stepId}</dd>
            <dt>{tr({ ja: '計画の画像', en: 'Plan’s image', 'zh-CN': '计划图像' })}</dt><dd>{now.reference.id} · {now.reference.contentHash.slice(7, 19)}</dd><dt>{tr({ ja: 'カメラ', en: 'Camera', 'zh-CN': '相机' })}</dt><dd>{now.reference.cameraId} · {tr({ ja: '校正', en: 'cal.', 'zh-CN': '校准' })} v{now.reference.calibrationRevision}</dd>
            <dt>{tr({ ja: '大きさ', en: 'Size', 'zh-CN': '尺寸' })}</dt><dd>{reference ? `${reference.width} × ${reference.height}` : '—'}</dd><dt>{tr({ ja: '背景の配置', en: 'Background', 'zh-CN': '背景布局' })}</dt><dd>v{session.display.revision}</dd>
            {reference && !handoff && now.primitives.flatMap((item) => { const at = centreOf(item); if (!at) return []; const pose = poseOf(reference, at); return [<dt key={`${item.id}-name`}>{nameOf(item.id)}</dt>, <dd key={item.id}>{pose && reference.frame ? `${pose.map((value) => value.toFixed(3)).join(', ')} m · ${reference.frame}` : tr({ ja: 'ロボットの位置は不明', en: 'Robot position unknown', 'zh-CN': '机器人位置未知' })}</dd>]; })}
          </dl>
          {now.parent !== null && <ul className="skt-changes">{revisionChanges(sketch.revisions.find((item) => item.revision === now.parent)!, now).map((item) => <li key={item.id}>v{now.parent} → v{now.revision}: {nameOf(item.id)} ({tr(changeNames[item.change])})</li>)}</ul>}
        </details>
      </aside>
    </main>
  </div></div>;
}
