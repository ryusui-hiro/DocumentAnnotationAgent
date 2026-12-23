import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Download, FolderOpen, Play, Plus, ScanLine, Sparkles, Trash2, Upload } from 'lucide-react';
import { assetUrl } from '../runtime';
import { useI18n } from '../i18n';
import { RunActions, RunBadge, runnerKindNames } from '../runs/RunParts';
import SvgStage, { type StageHandle } from '../runs/SvgStage';
import { isFinished, isPartial, readRunFile, writeRunFile } from '../runs/runs';
import { Cross, Outline, placementNames, RunnerFields, saveText, Track, useTabletop } from '../runs/TabletopParts';
import { checkDrawings, parseTabletopSample, toDrawing, type FakeTrouble } from '../runs/tabletop';
import { basisOf, cardResults, editCard, massOf, mergeProposal, newStory, parseStoryDocument, parseStoryInput, planStory, readDrawing, revise, roles, ruleProvider, runApplies, storyInput, storyKind, storyVersions, withDrawing, type Box, type Boxes, type Card, type CardField, type CardProblem, type CardResult, type Fact, type Part, type Role, type StoryDocument, type StoryInput, type StoryRun } from './storyboard';

type Words = { ja: string; en: string; 'zh-CN': string };
const roleNames: Record<Role, Words> = { instruction: { ja: '作業標準書', en: 'Work instruction', 'zh-CN': '作业标准书' }, observation: { ja: '現場の観測', en: 'Observed now', 'zh-CN': '现场观测' }, goal: { ja: '完成図', en: 'Finished state', 'zh-CN': '完成图' } };
const cardNames: Record<Card['action'], Words> = { place: { ja: '{part} を置く', en: 'Place {part}', 'zh-CN': '放置 {part}' }, fasten: { ja: '{part} を締める', en: 'Fasten {part}', 'zh-CN': '紧固 {part}' } };
const actionNames: Record<Card['action'], Words> = { place: { ja: '置く', en: 'Place', 'zh-CN': '放置' }, fasten: { ja: '締める', en: 'Fasten', 'zh-CN': '紧固' } };
const sourceNames: Record<Fact['source'], Words> = { document: { ja: '文書', en: 'Document', 'zh-CN': '文档' }, estimate: { ja: '推定', en: 'Estimate', 'zh-CN': '估计' }, person: { ja: '入力', en: 'Entered', 'zh-CN': '输入' }, unknown: { ja: '不明', en: 'Unknown', 'zh-CN': '未知' } };
const problemNames: Record<CardProblem, Words> = {
  'not-found': { ja: '対象が見つかりません', en: 'Part not found', 'zh-CN': '找不到对象' }, 'no-target': { ja: '完成図に対象がありません', en: 'Not in the finished state', 'zh-CN': '完成图中没有该对象' }, duplicate: { ja: '同じ部品を二重に使っています', en: 'Part used twice', 'zh-CN': '重复使用同一零件' },
  cycle: { ja: '順序が循環しています', en: 'Order goes in a circle', 'zh-CN': '顺序循环' }, 'after-missing': { ja: '前のカードがありません', en: 'Earlier card is missing', 'zh-CN': '缺少前置卡片' }, 'no-done': { ja: '完了条件がありません', en: 'No completion condition', 'zh-CN': '缺少完成条件' }, 'no-height': { ja: '高さが不明です', en: 'Height is unknown', 'zh-CN': '高度未知' },
  unsupported: { ja: 'この実行先ではできません', en: 'Not supported here', 'zh-CN': '此运行端不支持' }, waits: { ja: '前のカードを実行できません', en: 'An earlier card can’t run', 'zh-CN': '前置卡片无法执行' }, overlap: { ja: '部品が重なっています', en: 'Parts overlap', 'zh-CN': '零件重叠' }, 'off-table': { ja: '台からはみ出します', en: 'Off the table', 'zh-CN': '超出台面' },
  'target-blocked': { ja: '置き場所がふさがっています', en: 'Target is taken', 'zh-CN': '目标位置被占用' }, 'too-heavy': { ja: '重すぎます', en: 'Too heavy', 'zh-CN': '过重' }, 'too-wide': { ja: '幅が広すぎてつかめません', en: 'Too wide to grasp', 'zh-CN': '过宽无法抓取' },
};
const resultNames: Record<CardResult['status'], Words> = { done: { ja: '完了', en: 'Done', 'zh-CN': '完成' }, failed: { ja: '失敗', en: 'Failed', 'zh-CN': '失败' }, unconfirmed: { ja: '実行済み・未確認', en: 'Run, not confirmed', 'zh-CN': '已执行，未确认' }, blocked: { ja: '実行不可', en: 'Can’t run', 'zh-CN': '无法执行' }, 'not-run': { ja: '未実行', en: 'Not run', 'zh-CN': '未执行' }, unknown: { ja: '結果不明', en: 'Result unknown', 'zh-CN': '结果未知' } };
const badgeOf: Record<CardResult['status'], string> = { done: 'passed', failed: 'failed', unconfirmed: 'partial', blocked: 'cancelled', 'not-run': 'cancelled', unknown: 'disconnected' };
const exampleFiles: Record<Role, string> = { instruction: 'storyboard-instruction.svg', observation: 'storyboard-observation.svg', goal: 'storyboard-goal.svg' };
const provider = ruleProvider();

/** Makes work cards from a finished drawing and a work instruction, tries them and shows planned against observed. */
export default function Storyboard() {
  const { tr, language } = useI18n();
  const [doc, setDoc] = useState<StoryDocument | null>(null);
  const [current, setCurrent] = useState('');
  const [viewed, setViewed] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<FakeTrouble>('none');
  const [measured, setMeasured] = useState<Record<string, Boxes>>({});
  const [saved, setSaved] = useState('');
  const { book, runnerId, blender, choose } = useTabletop<StoryInput>();
  const runs = useSyncExternalStore(book.subscribe, book.snapshot) as readonly StoryRun[];
  const latest = useRef(doc); latest.current = doc;
  const file = useRef<HTMLInputElement>(null); const replaced = useRef<Role | null>(null);

  const show = (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause));
  const run = runs.find((item) => item.manifest.runId === viewed);
  const shownKey = (role: Role) => run?.manifest.versions[role] ?? doc?.sources[role] ?? '';
  const drawings = useMemo(() => Object.fromEntries(Object.entries(doc?.drawings ?? {}).map(([key, { svg }]) => { try { return [key, readDrawing(svg, new DOMParser())]; } catch { return [key, null]; } })), [doc?.drawings]);
  const stages = useRef<Record<string, StageHandle | null>>({});
  // The drawings are in the page once the stages' own effects have run, so their parts are measured here.
  useEffect(() => {
    const found = Object.entries(stages.current).flatMap(([key, handle]) => !handle || measured[key] || !drawings[key] ? [] : [[key, Object.fromEntries(drawings[key].ids.flatMap((id) => { const box = handle.boxOf(id); return box && box.width > 0 && box.height > 0 ? [[id, box]] : []; }))]]);
    if (found.length) setMeasured((value) => ({ ...value, ...Object.fromEntries(found) }));
  });

  const change = (next: StoryDocument) => { if (doc) setDoc(revise(doc, next, runs)); setViewed(''); };
  const edit = (id: string, patch: Partial<Pick<Card, CardField>>) => { if (doc) change(editCard(doc, id, patch)); };
  const begin = (next: StoryDocument) => { book.restore([]); setDoc(next); setCurrent(''); setViewed(''); setError(''); setSaved(''); };
  const openExample = async () => {
    try {
      let next = newStory('WI-07');
      for (const role of roles) { const response = await fetch(assetUrl(`demos/${exampleFiles[role]}`)); if (!response.ok) throw new Error(`HTTP ${response.status}`); next = await withDrawing(next, role, exampleFiles[role], await response.text()); }
      begin(next);
    } catch (cause) { show(cause); }
  };
  const open = async (name: string, text: string) => {
    const role = replaced.current; replaced.current = null; setError('');
    try {
      if (role && doc) {
        readDrawing(text, new DOMParser());
        const next = await withDrawing(doc, role, name, text); change(next); return;
      }
      const story = await readRunFile(text, storyKind, { document: parseStoryDocument, input: parseStoryInput, sample: parseTabletopSample });
      await checkDrawings(story.document.drawings, [...Object.values(story.document.sources), ...story.runs.flatMap(({ manifest }) => roles.map((item) => manifest.versions[item] ?? ''))]);
      begin(story.document); book.restore(story.runs);
    } catch (cause) { show(cause); }
  };
  const pick = (role: Role | null) => { replaced.current = role; if (file.current) { file.current.accept = role ? '.svg,image/svg+xml' : '.json,application/json'; file.current.click(); } };

  const observed = doc ? measured[doc.sources.observation] : undefined; const goal = doc ? measured[doc.sources.goal] : undefined; const bounds: Box | undefined = doc ? drawings[doc.sources.observation]?.bounds : undefined;
  const plan = useMemo(() => doc && observed && goal && bounds ? planStory(doc, observed, goal, bounds) : null, [doc, observed, goal, bounds]);
  const propose = async () => {
    if (!doc || !observed || !goal) return;
    setBusy(true); setError('');
    try {
      const proposal = await provider.propose({ basis: basisOf(doc), lines: drawings[doc.sources.instruction]?.lines ?? [], round: drawings[doc.sources.observation]?.round ?? [], observed, goal });
      // The document may have changed while the candidates were on their way.
      const now = latest.current; const next = now && mergeProposal(now, proposal);
      if (now && next) { setDoc(revise(now, next, runs)); setViewed(''); setCurrent((value) => value || next.cards[0]?.id || ''); } else if (now) setError(tr({ ja: '図が変わったため、届いた候補は使いませんでした。', en: 'The drawings changed, so the candidates that arrived were not used.', 'zh-CN': '图纸已更改，未采用收到的候选。' }));
    } catch (cause) { show(cause); } finally { setBusy(false); }
  };
  const start = async () => {
    if (!doc || !plan) return;
    setError('');
    try { const runId = crypto.randomUUID(); await book.start(storyInput(doc, plan, runId, runnerId === 'fake-tabletop' ? trouble : 'none'), storyVersions(doc), runId); setViewed(runId); } catch (cause) { show(cause); }
  };
  const fingerprint = doc && `${JSON.stringify(doc)}${runs.map(({ status, nextSeq }) => `${status}${nextSeq}`).join()}`;
  const save = async () => {
    if (!doc || !fingerprint) return;
    try {
      const used = new Set([...Object.values(doc.sources), ...runs.flatMap(({ manifest }) => roles.map((role) => manifest.versions[role]))]);
      const content = writeRunFile(storyKind, { ...doc, drawings: Object.fromEntries(Object.entries(doc.drawings).filter(([key]) => used.has(key))) }, runs);
      // Read it back first: a file that can't be opened again is not a save.
      await readRunFile(content, storyKind, { document: parseStoryDocument, input: parseStoryInput, sample: parseTabletopSample });
      saveText(content, `${doc.name}.storyboard.json`); setSaved(fingerprint); setError('');
    } catch (cause) { show(cause); }
  };
  useEffect(() => { if (doc && runs.length && viewed && !run) setViewed(''); }, [doc, runs, viewed, run]);

  const card = doc?.cards.find(({ id }) => id === current);
  const results = run ? cardResults(run) : null;
  const ready = plan?.scene?.operations.length ?? 0;
  const setFact = (id: string, field: 'height' | 'mass', value: string) => { if (!doc) return; const number = Number(value); const next: Fact = value.trim() && number > 0 ? { value: field === 'mass' ? number / 1000 : number, source: 'person' } : field === 'mass' ? { value: null, source: 'estimate' } : { value: null, source: 'unknown' }; change({ ...doc, parts: doc.parts.map((part) => part.id === id ? { ...part, [field]: next } : part) }); };
  const mm = run ? run.manifest.input.mmPerUnit : doc?.mmPerUnit ?? 1;
  const point = (value: { x: number; y: number } | null | undefined) => value ? `${value.x.toFixed(1)}, ${value.y.toFixed(1)}` : '—';
  const time = (value: string) => value ? new Date(value).toLocaleString(language, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  const rows: Array<{ card: Card; problems: CardProblem[]; planned: { x: number; y: number } | null; result?: CardResult }> = results ? results.map((result) => ({ card: result.card, problems: result.problems, planned: result.placement && toDrawing(result.placement.planned, mm), result })) : (plan?.cards ?? []).map(({ card: item, problems, to }) => ({ card: item, problems, planned: to }));
  const titleOf = (item: Card) => tr(cardNames[item.action], { part: item.partId || '—' });
  const doneText = (done: Card['done']) => done.kind === 'position' ? `±${done.tolerance} mm` : done.kind === 'look' ? done.text : '—';
  const factCell = (part: Part, field: 'height' | 'mass') => { const fact = part[field]; const value = field === 'mass' && doc ? massOf(doc, part.id, observed?.[part.id]) : fact.value; return <td className={value === null ? 'is-open' : ''}><input type="number" min={0} step="any" aria-label={`${part.id} ${field === 'mass' ? tr({ ja: '質量', en: 'mass', 'zh-CN': '质量' }) : tr({ ja: '高さ', en: 'height', 'zh-CN': '高度' })}`} value={value === null ? '' : field === 'mass' ? Math.round(value * 1000) : value} onChange={(event) => setFact(part.id, field, event.target.value)} /> {tr(sourceNames[value === null ? 'unknown' : fact.source])}</td>; };

  const overlay = (role: Role) => {
    if (role === 'instruction' || !doc) return null;
    const scene = run?.manifest.input.scene ?? plan?.scene;
    return <>{scene && role === 'goal' && scene.operations.map((operation) => <Outline key={operation.operationId} scene={scene} id={operation.objectId} at={operation.place} mmPerUnit={mm} color="#56564f" dashed />)}
      {role === 'observation' && !run && plan?.cards.filter(({ problems, from, to }) => !problems.length && from && to).map(({ card: item, from, to }) => <line key={item.id} x1={from!.x} y1={from!.y} x2={to!.x} y2={to!.y} stroke="#1f6f66" strokeWidth={item.id === current ? 3 : 1.5} strokeDasharray="6 4" />)}
      {run && role === 'observation' && <Track samples={run.samples} mmPerUnit={mm} color="#1f6f66" />}
      {run && role === 'goal' && results?.map(({ card: item, placement }) => placement?.actual && <Outline key={item.id} scene={run.manifest.input.scene} id={placement.objectId} at={placement.actual} mmPerUnit={mm} color={placement.result === 'done' ? '#1f6f66' : '#a33a2c'} />)}
      {run && results?.map(({ card: item, placement }) => placement?.at && <Cross key={item.id} at={placement.at} mmPerUnit={mm} />)}</>;
  };
  const panel = (role: Role) => {
    const key = shownKey(role); const drawing = doc?.drawings[key];
    const selected = role === 'instruction' ? card?.evidence?.source === key ? card.evidence.elementId : undefined : card?.partId;
    return <section className="tt-panel" key={role} data-role={role}><header><b>{tr(roleNames[role])}</b>
      <span>{role === 'observation' ? time(run?.manifest.input.observation.at ?? doc!.observation.at) : ''}</span>
      <button onClick={() => pick(role)} aria-label={tr({ ja: '{name}を開く', en: 'Open {name}', 'zh-CN': '打开{name}' }, { name: tr(roleNames[role]) })}><Upload size={14} />{drawing ? tr({ ja: '差し替え', en: 'Replace', 'zh-CN': '替换' }) : tr({ ja: '開く', en: 'Open', 'zh-CN': '打开' })}</button></header>
      {drawing && <SvgStage key={key} ref={(handle) => { stages.current[key] = handle; }} svg={drawing.svg} label={tr(roleNames[role])} selected={selected}
        onSelect={(elementId) => {
          if (role === 'instruction') { const line = drawings[key]?.lines.find((item) => item.elementId === elementId); if (card && line && !run) edit(card.id, { evidence: { source: key, elementId, quote: line.text } }); return; }
          const found = doc!.cards.find(({ partId }) => partId === elementId); if (found && card?.target.kind !== 'fixed') setCurrent(found.id);
        }}
        onPoint={role === 'goal' && card?.target.kind === 'fixed' && !run ? ({ x, y }) => { if (card.target.kind === 'fixed') edit(card.id, { target: { ...card.target, x: Math.round(x), y: Math.round(y) } }); } : undefined}>{overlay(role)}</SvgStage>}
    </section>;
  };

  return <div className="wst-shell" data-testid="storyboard">
    <header>
      <span className="brand-mark"><ScanLine size={16} /></span><h1>{doc?.name ?? tr({ ja: '完成図から作る作業カード', en: 'Work cards from a finished drawing', 'zh-CN': '由完成图生成作业卡片' })}</h1>
      {doc && fingerprint !== saved && <i className="run-badge">{tr({ ja: '未保存', en: 'Not saved', 'zh-CN': '未保存' })}</i>}
      {doc && <button onClick={() => pick(null)}><FolderOpen size={15} />{tr({ ja: '開く', en: 'Open', 'zh-CN': '打开' })}</button>}
      {doc && <button onClick={() => void save()}><Download size={15} />{tr({ ja: '保存', en: 'Save', 'zh-CN': '保存' })}</button>}
      {doc && doc.cards.length > 0 && <button disabled={busy || !observed || !goal} onClick={() => void propose()}><Sparkles size={15} />{tr({ ja: '候補を更新', en: 'Update candidates', 'zh-CN': '更新候选' })}</button>}
      {doc && (doc.cards.length ? <button className="wst-primary" disabled={!ready} onClick={() => void start()}><Play size={15} />{tr({ ja: '{count}枚を試す', en: 'Try {count} cards', 'zh-CN': '试行 {count} 张' }, { count: ready })}</button>
        : <button className="wst-primary" disabled={busy || !observed || !goal} onClick={() => void propose()}><Sparkles size={15} />{tr({ ja: 'カードを作る', en: 'Make cards', 'zh-CN': '生成卡片' })}</button>)}
    </header>
    <input ref={file} className="visually-hidden" type="file" data-testid="storyboard-file" onChange={(event) => { const item = event.target.files?.[0]; event.target.value = ''; if (item) void item.text().then((text) => open(item.name, text)); }} />
    {error && <p className="wst-error" role="alert">{error}</p>}
    {!doc ? <main className="wst-empty">
      <button className="wst-primary" onClick={() => begin(newStory(tr({ ja: '新しい作業', en: 'New work', 'zh-CN': '新作业' })))}><Plus size={16} />{tr({ ja: '図から始める', en: 'Start from drawings', 'zh-CN': '从图纸开始' })}</button>
      <button onClick={() => pick(null)}>{tr({ ja: '保存したファイルを開く', en: 'Open a saved file', 'zh-CN': '打开已保存的文件' })}</button>
      <button onClick={() => void openExample()}>{tr({ ja: '例を見る', en: 'See an example', 'zh-CN': '查看示例' })}</button>
    </main> : <main>
      <section className="wst-preview tt-main">
        <div className="tt-panels">{panel('observation')}{panel('goal')}</div>
        {rows.length > 0 && <div className="tt-block" data-testid="storyboard-table"><header><h2>{run ? `v${run.manifest.input.plan} ${tr({ ja: '計画と実際', en: 'Planned and observed', 'zh-CN': '计划与实际' })}` : `v${doc.plan} ${tr({ ja: '計画', en: 'Plan', 'zh-CN': '计划' })}`}</h2>
          {run && !runApplies(run, doc) && <i className="run-badge" data-status="partial">{tr({ ja: '以前の条件の結果', en: 'Result of earlier conditions', 'zh-CN': '先前条件的结果' })}</i>}{run && !['passed', 'failed'].includes(run.status) && <RunBadge record={run} />}
          {run && <button onClick={() => setViewed('')}>{tr({ ja: '現在の計画へ', en: 'Current plan', 'zh-CN': '返回当前计划' })}</button>}</header>
          <div className="tt-scroll"><table><thead><tr><th>{tr({ ja: '順', en: 'Order', 'zh-CN': '顺序' })}</th><th>{tr({ ja: 'カード', en: 'Card', 'zh-CN': '卡片' })}</th><th>{tr({ ja: '完了条件', en: 'Done when', 'zh-CN': '完成条件' })}</th><th>{tr({ ja: '計画 x, y', en: 'Planned x, y', 'zh-CN': '计划 x, y' })}</th>{run && <><th>{tr({ ja: '実際 x, y', en: 'Observed x, y', 'zh-CN': '实际 x, y' })}</th><th>{tr({ ja: 'ずれ', en: 'Off by', 'zh-CN': '偏差' })}</th></>}<th>{run ? tr({ ja: '結果', en: 'Result', 'zh-CN': '结果' }) : tr({ ja: '予定', en: 'Dry run', 'zh-CN': '预演' })}</th></tr></thead>
            <tbody>{rows.map(({ card: item, problems, planned, result }, index) => { const placement = result?.placement; return <tr key={item.id}><td>{index + 1}</td><td>{titleOf(item)}</td><td>{doneText(item.done)}</td><td>{point(planned)}</td>{run && <><td>{point(placement?.actual && toDrawing(placement.actual, mm))}</td><td>{placement?.distance == null ? '—' : `${placement.distance.toFixed(2)} mm`}</td></>}
              <td>{run && result && !isFinished(run) && result.status !== 'blocked' ? <RunBadge record={{ ...run, missing: [] }} /> : result ? <><i className="run-badge" data-status={badgeOf[result.status]}>{tr(resultNames[result.status])}</i> {result.status === 'failed' && placement && `${tr(placementNames[placement.result])}${placement.result === 'wrong-object' ? ` (${placement.graspedId})` : ''}`}</> : <i className="run-badge" data-status={problems.length ? 'cancelled' : 'passed'}>{problems.length ? tr(resultNames.blocked) : tr({ ja: '実行できる', en: 'Ready', 'zh-CN': '可执行' })}</i>} {problems.length > 0 && <span className="is-open">{problems.map((problem) => tr(problemNames[problem])).join(' · ')}</span>}
                {!problems.length && !result && (item.start || item.open) && <span className="is-open">{tr({ ja: '人の確認が必要', en: 'Needs a person’s check', 'zh-CN': '需要人工确认' })}: {[item.start, item.open].filter(Boolean).join(' · ')}</span>}</td></tr>; })}</tbody></table></div>
          {(run?.manifest.input.omitted ?? plan?.omitted ?? []).length > 0 && <p className="is-open">{tr({ ja: '高さ不明のため除外', en: 'Left out, height unknown', 'zh-CN': '因高度未知而排除' })}: {(run?.manifest.input.omitted ?? plan!.omitted).join(', ')}</p>}
        </div>}
        <div className="tt-panels">{panel('instruction')}
          {doc.parts.length > 0 && <div className="tt-block"><header><h2>{tr({ ja: '部品', en: 'Parts', 'zh-CN': '零件' })}</h2></header><div className="tt-scroll"><table data-testid="storyboard-parts"><thead><tr><th /><th>{tr({ ja: '高さ mm', en: 'Height mm', 'zh-CN': '高度 mm' })}</th><th>{tr({ ja: '質量 g', en: 'Mass g', 'zh-CN': '质量 g' })}</th></tr></thead><tbody>{doc.parts.map((part) => <tr key={part.id}><th>{part.id}</th>{factCell(part, 'height')}{factCell(part, 'mass')}</tr>)}
            {doc.trayId && <tr><th>{tr({ ja: 'トレーの壁', en: 'Tray wall', 'zh-CN': '托盘壁' })}</th><td className={doc.trayWall.value === null ? 'is-open' : ''}><input type="number" min={0} aria-label={tr({ ja: 'トレーの壁の高さ', en: 'Tray wall height', 'zh-CN': '托盘壁高度' })} value={doc.trayWall.value ?? ''} onChange={(event) => change({ ...doc, trayWall: Number(event.target.value) > 0 ? { value: Number(event.target.value), source: 'person' } : { value: null, source: 'unknown' } })} /> {tr(sourceNames[doc.trayWall.source])}</td><td /></tr>}</tbody></table></div></div>}</div>
      </section>
      <aside>
        <div className="tt-form"><label>{tr({ ja: '縮尺 (mm／図の1単位)', en: 'Scale (mm per unit)', 'zh-CN': '比例（毫米／单位）' })}<input type="number" min={0} step="any" value={doc.mmPerUnit || ''} onChange={(event) => { const mmPerUnit = Number(event.target.value); if (mmPerUnit >= 0 && mmPerUnit <= 1000) change({ ...doc, mmPerUnit, calibration: doc.calibration + 1 }); }} /></label>
          <RunnerFields runnerId={runnerId} blender={blender} choose={choose} trouble={trouble} onTrouble={setTrouble} /></div>
        {doc.cards.length > 0 && <h2>{tr({ ja: 'カード', en: 'Cards', 'zh-CN': '卡片' })}</h2>}
        <ul>{doc.cards.map((item) => <li key={item.id} className={item.id === current ? 'is-selected' : ''}>
          <button className="wst-row tt-row" aria-expanded={item.id === current} onClick={() => setCurrent(item.id === current ? '' : item.id)}><b>{titleOf(item)}</b><span>{item.edited.length || item.origin === 'person' ? tr({ ja: '修正済み', en: 'Edited', 'zh-CN': '已修改' }) : tr({ ja: '候補', en: 'Candidate', 'zh-CN': '候选' })}</span></button>
          {item.id === current && <div className="wst-fields">
            <label>{tr({ ja: '対象', en: 'Part', 'zh-CN': '对象' })}<select value={item.partId} onChange={(event) => edit(item.id, { partId: event.target.value })}>{[...new Set([item.partId, ...doc.parts.map(({ id }) => id)])].map((id) => <option key={id} value={id}>{id || '—'}</option>)}</select></label>
            <label>{tr({ ja: '作業', en: 'Action', 'zh-CN': '动作' })}<select value={item.action} onChange={(event) => edit(item.id, { action: event.target.value as Card['action'] })}>{Object.entries(actionNames).map(([key, name]) => <option key={key} value={key}>{tr(name)}</option>)}</select></label>
            <label className="tt-wide">{tr({ ja: '目標位置', en: 'Target', 'zh-CN': '目标位置' })}<select value={item.target.kind} onChange={(event) => { const to = plan?.cards.find((other) => other.card.id === item.id)?.to; edit(item.id, { target: event.target.value === 'goal' ? { kind: 'goal' } : { kind: 'fixed', x: to?.x ?? 0, y: to?.y ?? 0, yaw: to?.yaw ?? 0 } }); }}><option value="goal">{tr({ ja: '完成図に合わせる', en: 'Follow the finished state', 'zh-CN': '跟随完成图' })}</option><option value="fixed">{tr({ ja: '固定値（完成図でクリック）', en: 'Fixed (click the finished state)', 'zh-CN': '固定值（在完成图上点击）' })}</option></select></label>
            {item.target.kind === 'fixed' && (['x', 'y', 'yaw'] as const).map((axis) => <label key={axis}>{axis === 'yaw' ? tr({ ja: '向き (°)', en: 'Turn (°)', 'zh-CN': '朝向 (°)' }) : axis}<input type="number" value={item.target.kind === 'fixed' ? item.target[axis] : 0} onChange={(event) => { const value = Number(event.target.value); if (item.target.kind === 'fixed' && Math.abs(value) <= (axis === 'yaw' ? 360 : 1e5)) edit(item.id, { target: { ...item.target, [axis]: value } }); }} /></label>)}
            <fieldset className="tt-checks"><legend>{tr({ ja: '先に終えるカード', en: 'After', 'zh-CN': '前置卡片' })}</legend>{doc.cards.filter(({ id }) => id !== item.id).map((other) => <label key={other.id}><input type="checkbox" checked={item.after.includes(other.id)} onChange={(event) => edit(item.id, { after: event.target.checked ? [...item.after, other.id] : item.after.filter((id) => id !== other.id) })} />{titleOf(other)}</label>)}</fieldset>
            <label className="tt-wide">{tr({ ja: '開始条件', en: 'Start when', 'zh-CN': '开始条件' })}<input value={item.start} maxLength={1000} onChange={(event) => edit(item.id, { start: event.target.value })} /></label>
            <label>{tr({ ja: '完了条件', en: 'Done when', 'zh-CN': '完成条件' })}<select value={item.done.kind} onChange={(event) => edit(item.id, { done: event.target.value === 'position' ? { kind: 'position', tolerance: 3 } : event.target.value === 'look' ? { kind: 'look', text: '' } : { kind: 'none' } })}><option value="none">—</option><option value="position">{tr({ ja: '位置のずれ', en: 'Position', 'zh-CN': '位置偏差' })}</option><option value="look">{tr({ ja: '目で確認', en: 'Seen by a person', 'zh-CN': '目视确认' })}</option></select></label>
            {item.done.kind === 'position' && <label>{tr({ ja: '許容 (mm)', en: 'Within (mm)', 'zh-CN': '允许 (mm)' })}<input type="number" min={0.1} max={1000} step="any" value={item.done.tolerance} onChange={(event) => { const tolerance = Number(event.target.value); if (tolerance >= 0 && tolerance <= 1000) edit(item.id, { done: { kind: 'position', tolerance } }); }} /></label>}
            {item.done.kind === 'look' && <label>{tr({ ja: '見る内容', en: 'What to see', 'zh-CN': '确认内容' })}<input value={item.done.text} maxLength={1000} onChange={(event) => edit(item.id, { done: { kind: 'look', text: event.target.value } })} /></label>}
            <label className="tt-wide">{tr({ ja: '未解決', en: 'Open question', 'zh-CN': '未解决' })}<input value={item.open} maxLength={1000} onChange={(event) => edit(item.id, { open: event.target.value })} /></label>
            <label className="tt-wide">{tr({ ja: '文書の根拠', en: 'Evidence', 'zh-CN': '文档依据' })}<input readOnly value={item.evidence?.quote ?? ''} placeholder={tr({ ja: '作業標準書で選ぶ', en: 'Select in the work instruction', 'zh-CN': '在作业标准书中选择' })} /></label>
            <div className="tt-actions"><button aria-label={tr({ ja: '{name}を削除', en: 'Delete {name}', 'zh-CN': '删除{name}' }, { name: titleOf(item) })} onClick={() => change({ ...doc, cards: doc.cards.filter(({ id }) => id !== item.id), dismissed: item.origin === 'candidate' ? [...doc.dismissed, item.id] : doc.dismissed })}><Trash2 size={14} /></button></div>
          </div>}
        </li>)}</ul>
        {doc.parts.length > 0 && <button onClick={() => { const id = `card-${crypto.randomUUID().slice(0, 8)}`; change({ ...doc, cards: [...doc.cards, { id, partId: doc.parts[0]!.id, action: 'place', target: { kind: 'goal' }, after: [], start: '', done: { kind: 'none' }, open: '', evidence: null, origin: 'person', edited: [] }] }); setCurrent(id); }}><Plus size={14} />{tr({ ja: 'カードを追加', en: 'Add a card', 'zh-CN': '添加卡片' })}</button>}
        {runs.length > 0 && <><h2>{tr({ ja: '試した結果', en: 'Tries', 'zh-CN': '试行结果' })}</h2>
          <ul className="tt-runs">{[...runs].reverse().map((item) => { const id = item.manifest.runId; const unconfirmed = item.status === 'passed' && cardResults(item).some(({ status }) => status !== 'done'); return <li key={id} className={id === viewed ? 'is-selected' : ''}>
            <label><input type="radio" name="storyboard-run" checked={id === viewed} onChange={() => setViewed(id)} />v{item.manifest.input.plan} · {item.manifest.runner.kind === 'fake' ? tr(runnerKindNames.fake) : `Blender ${item.manifest.runner.version}`}</label>
            <span>{unconfirmed && !item.missing.length ? <i className="run-badge" data-status="partial">{tr({ ja: '一部未確認', en: 'Partly confirmed', 'zh-CN': '部分未确认' })}</i> : <RunBadge record={item} />}{(!isFinished(item) || isPartial(item)) && <RunActions record={item} onCancel={() => book.cancel(id)} onReconnect={() => book.reconnect(id)} />}</span>
          </li>; })}</ul></>}
      </aside>
    </main>}
  </div>;
}
