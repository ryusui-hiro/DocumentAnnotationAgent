import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Camera, Download, FolderOpen, Images, Plug, Plus, ScanLine, Send, Unplug } from 'lucide-react';
import { assetUrl } from '../runtime';
import { useI18n } from '../i18n';
import { RunActions, runnerKindNames } from '../runs/RunParts';
import SvgStage, { type StageHandle } from '../runs/SvgStage';
import { digest, isFinished, readRunFile, RunBook, writeRunFile } from '../runs/runs';
import { prepareSvg } from '../widgets/svgDocument';
import { allObservations, candidateLinks, createRobot, fileObservation, judge, linkTo, openRequest, parseObservationDocument, parseRequestInput, parseRequestSample, phaseOf, placeOf, purposes, readExample, readingOf, robotFaults, snapshotDocument, snapshotIntact, takeSnapshot, valueText, type Equipment, type Flag, type Observation, type ObservationDocument, type ObservationSource, type Phase, type Place, type Purpose, type RequestRun, type Robot, type RobotFault, type View } from './observation';
import './observation-board.css';

type Words = { ja: string; en: string; 'zh-CN': string };
const fileKind = 'astra-observations';
const flagNames: Record<Flag | 'ok', Words> = {
  ok: { ja: '正常', en: 'Normal', 'zh-CN': '正常' }, unlinked: { ja: '図に未対応', en: 'Not on the drawing', 'zh-CN': '未对应图纸' }, unconfirmed: { ja: '対応未確認', en: 'Unconfirmed', 'zh-CN': '对应未确认' }, none: { ja: '観測なし', en: 'Not observed', 'zh-CN': '无观测' },
  missing: { ja: '欠測', en: 'No value', 'zh-CN': '缺测' }, unreadable: { ja: '読取不能', en: 'Unreadable', 'zh-CN': '无法读取' }, unit: { ja: '単位違い', en: 'Wrong unit', 'zh-CN': '单位不符' }, low: { ja: '下限未満', en: 'Below limit', 'zh-CN': '低于下限' }, high: { ja: '上限超え', en: 'Above limit', 'zh-CN': '超过上限' },
  conflict: { ja: '同時刻で値が違う', en: 'Two values at once', 'zh-CN': '同一时刻数值不同' }, clock: { ja: '時刻不明', en: 'Time unknown', 'zh-CN': '时间未知' }, stale: { ja: '古い', en: 'Out of date', 'zh-CN': '过期' }, 'image-time': { ja: '画像の時刻違い', en: 'Picture from another time', 'zh-CN': '图片时间不符' }, disconnected: { ja: '受信切断', en: 'Feed lost', 'zh-CN': '接收中断' },
};
const placeNames: Record<Exclude<Place, 'current'>, Words> = {
  'other-drawing': { ja: '別の図面版', en: 'Other drawing version', 'zh-CN': '其他图纸版本' }, 'other-binding': { ja: '別の対応版', en: 'Other link version', 'zh-CN': '其他对应版本' }, 'other-request': { ja: '別設備の結果', en: 'Other equipment’s result', 'zh-CN': '其他设备的结果' }, 'unknown-equipment': { ja: '台帳にない設備', en: 'Not in the ledger', 'zh-CN': '台账外设备' },
};
const purposeNames: Record<Purpose, Words> = { 'same-angle': { ja: '同じ角度でもう一度', en: 'Same angle again', 'zh-CN': '同一角度再拍' }, front: { ja: '正面から', en: 'From the front', 'zh-CN': '从正面' }, closer: { ja: '近づいて', en: 'Closer', 'zh-CN': '靠近' }, thermal: { ja: '赤外線で', en: 'Thermal', 'zh-CN': '红外' } };
const phaseNames: Record<Phase, Words> = {
  queued: { ja: '待機中', en: 'Queued', 'zh-CN': '排队中' }, sent: { ja: '送信済み', en: 'Sent', 'zh-CN': '已发送' }, waiting: { ja: '結果待ち', en: 'Waiting for the result', 'zh-CN': '等待结果' }, unconfirmed: { ja: '受付不明', en: 'Not acknowledged', 'zh-CN': '未确认受理' }, 'waiting-lost': { ja: '受付済み・切断', en: 'Accepted, connection lost', 'zh-CN': '已受理・连接中断' },
  cancelling: { ja: '停止を依頼中', en: 'Stopping', 'zh-CN': '正在停止' }, done: { ja: '完了', en: 'Done', 'zh-CN': '完成' }, 'no-result': { ja: '結果が欠落', en: 'Result missing', 'zh-CN': '结果缺失' }, 'other-result': { ja: '別設備の結果', en: 'Other equipment’s result', 'zh-CN': '其他设备的结果' }, 'not-done': { ja: '未実施', en: 'Not done', 'zh-CN': '未执行' }, error: { ja: '実行エラー', en: 'Run error', 'zh-CN': '运行错误' },
};
const phaseTone: Partial<Record<Phase, string>> = { done: 'passed', 'no-result': 'failed', 'other-result': 'failed', 'not-done': 'failed', error: 'error', unconfirmed: 'disconnected', 'waiting-lost': 'disconnected', cancelling: 'cancelling' };
const faultNames: Record<RobotFault, Words> = { none: { ja: 'なし', en: 'None', 'zh-CN': '无' }, 'not-received': { ja: '依頼が届かない', en: 'Request is lost', 'zh-CN': '请求未送达' }, cut: { ja: '受付後に切断', en: 'Cut after accepting', 'zh-CN': '受理后中断' }, blocked: { ja: '現場へ行けない', en: 'Way is blocked', 'zh-CN': '无法到达现场' }, 'other-equipment': { ja: '別の設備を撮る', en: 'Pictures other equipment', 'zh-CN': '拍到其他设备' } };
const kindNames: Record<Equipment['kind'], Words> = { pressure: { ja: '圧力計', en: 'Pressure gauge', 'zh-CN': '压力表' }, level: { ja: '液面計', en: 'Level gauge', 'zh-CN': '液位计' }, digital: { ja: 'デジタル', en: 'Digital', 'zh-CN': '数字显示' } };
const toneOf = (flags: Flag[]) => !flags.length ? 'ok' : flags.some((flag) => flag === 'low' || flag === 'high') ? 'limit' : 'doubt';
const badge = { ok: 'passed', limit: 'failed', doubt: 'disconnected' };
const newEquipment: Equipment = { id: '', name: '', kind: 'pressure', unit: '', min: null, max: null, staleAfterSeconds: 3600 };
const save = (text: string, name: string) => { const url = URL.createObjectURL(new Blob([text], { type: 'application/json' })); const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };

function readDrawing(svg: string) {
  const { root, elements } = prepareSvg(svg, new DOMParser());
  const size = (name: string) => Number.parseFloat(root.getAttribute(name) ?? '') || 0;
  return { root, elements, box: root.getAttribute('viewBox')?.trim().split(/[\s,]+/u).map(Number) ?? [0, 0, size('width') || 300, size('height') || 150] };
}

/** Observations of equipment on a drawing, the pictures behind them, and requests to look again. It controls nothing. */
export default function ObservationBoard({ robot }: { robot?: Robot }) {
  const { tr, language } = useI18n();
  const [doc, setDoc] = useState<ObservationDocument | null>(null);
  const [source, setSource] = useState<ObservationSource | null>(null);
  const [live, setLive] = useState(true);
  const [current, setCurrent] = useState('');
  const [shownId, setShownId] = useState('');
  const [relinking, setRelinking] = useState(false);
  const [purpose, setPurpose] = useState<Purpose>('front');
  const [fault, setFault] = useState<RobotFault>('none');
  const [draft, setDraft] = useState<Equipment | null>(null);
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState('');
  const stage = useRef<StageHandle>(null);
  const file = useRef<HTMLInputElement>(null);
  const replacing = useRef(false);
  const [adapter] = useState(() => robot ?? createRobot({ unreachable: ['FI-401'] }));
  const [book] = useState(() => new RunBook(adapter, { parallel: 1, silenceMs: 5000 }));
  const runs = useSyncExternalStore(book.subscribe, book.snapshot) as readonly RequestRun[];
  useEffect(() => () => book.dispose(), [book]);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  useEffect(() => {
    if (!source || !live) return;
    let open = true;
    const stop = source({ next: (item) => { if (open) { setNow(Date.now()); setDoc((value) => value && { ...value, observations: fileObservation(value.observations, item) }); } }, lost: () => { if (open) setLive(false); } });
    return () => { open = false; stop(); };
  }, [source, live]);

  const snapshot = doc?.snapshots.find(({ id }) => id === shownId);
  const svg = snapshot?.svg ?? doc?.svg ?? '';
  const drawing = useMemo(() => { try { return svg ? readDrawing(svg) : null; } catch { return null; } }, [svg]);
  const view = useMemo<View | null>(() => snapshot ?? (doc && { drawing: doc.drawing, equipment: doc.equipment, links: doc.links, observations: allObservations(doc.observations, runs), now, connected: source ? live : null }), [snapshot, doc, runs, now, source, live]);
  // Tags sit at the parts' places in this drawing, which are known only once it is on screen.
  useEffect(() => {
    if (!doc || snapshot) return;
    const links = doc.links.map((link) => { const box = stage.current?.boxOf(link.elementId); return box && (Math.abs(box.x - link.x) > 1 || Math.abs(box.y + box.height - link.y) > 1) ? { ...link, x: Math.round(box.x), y: Math.round(box.y + box.height) } : link; });
    if (links.some((link, index) => link !== doc.links[index])) setDoc({ ...doc, links });
  }, [doc, snapshot]);

  const fail = (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause));
  const version = async (text: string) => (await digest(text)).slice(0, 12);
  const start = (document: ObservationDocument, feed: ObservationSource | null) => { setDoc(document); setSource(() => feed); setLive(true); setRelinking(false); setDraft(null); setError(''); setNow(Date.now()); setShownId(''); setCurrent(document.equipment[0]?.id ?? ''); };
  const open = async (text: string, name: string) => {
    const replace = replacing.current; replacing.current = false; setError('');
    try {
      if (text.trimStart().startsWith('{')) {
        const saved = await readRunFile(text, fileKind, { document: parseObservationDocument, input: parseRequestInput, sample: parseRequestSample });
        for (const item of saved.document.snapshots) if (!await snapshotIntact(item)) throw new Error(tr({ ja: 'スナップショットが保存後に変更されています。', en: 'A snapshot was changed after it was saved.', 'zh-CN': '快照在保存后被更改。' }));
        start(saved.document, null); book.restore(saved.runs);
        if (!saved.runs.length) setShownId(saved.document.snapshots.at(-1)?.id ?? '');
      } else {
        const { elements } = readDrawing(text); const next = await version(text);
        if (replace && doc) { if (next !== doc.drawing) setDoc({ ...doc, svg: text, drawing: next, links: candidateLinks(doc.equipment, [...elements.keys()], doc.links) }); } else { start({ name: name.replace(/\.[^.]+$/u, ''), svg: text, drawing: next, equipment: [], links: [], observations: [], snapshots: [] }, null); book.restore([]); setDraft(newEquipment); }
      }
    } catch (cause) { fail(cause); }
  };
  const openExample = async () => {
    try {
      const [picture, data] = await Promise.all(['svg', 'json'].map(async (type) => { const response = await fetch(assetUrl(`demos/observation-plant.${type}`)); if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.text(); }));
      const example = readExample(JSON.parse(data!), picture!, await version(picture!), Date.now(), tr);
      start({ ...example.document, name: tr({ ja: '例：ポンプ室', en: 'Example: pump room', 'zh-CN': '示例：泵房' }) }, example.source); book.restore([]);
    } catch (cause) { fail(cause); }
  };

  const equipment = view?.equipment.find(({ id }) => id === current);
  const link = view?.links.find(({ equipmentId }) => equipmentId === current);
  const reading = view && equipment ? readingOf(view, current) : null;
  const ownRuns = runs.filter((run) => run.manifest.input.equipment.id === current);
  const refusal = adapter.refuses(current, purpose);
  const pending = openRequest(runs, current, purpose);
  const elsewhere = view?.observations.filter((item) => placeOf(view, item) !== 'current' && (item.equipmentId === current || ownRuns.some((run) => run.manifest.runId === item.requestId) || ownRuns.some((run) => item.misfiled && item.id.startsWith(run.manifest.runId.slice(0, 8))))) ?? [];
  const nextRevision = (id: string) => 1 + Math.max(0, ...doc!.links.filter((item) => item.equipmentId === id).map((item) => item.revision), ...[...view!.observations.filter((item) => item.equipmentId === id).map((item) => item.binding), ...runs.filter((run) => run.manifest.input.equipment.id === id).map((run) => run.manifest.versions.binding)].map(Number).filter(Number.isFinite));

  /** A click lands on the smallest part, so look outward: first for a linked part, then for one the author named. */
  const pick = (elementId: string) => {
    if (!view || !drawing) return;
    const chain: string[] = [];
    for (let part: Element | null = drawing.elements.get(elementId) ?? null; part && part !== drawing.root; part = part.parentNode as Element | null) { const id = part.getAttribute('id'); if (id) chain.push(id); }
    const linked = view.links.find((item) => chain.includes(item.elementId));
    if (linked) { setCurrent(linked.equipmentId); setRelinking(false); return; }
    if (snapshot || !doc || !equipment || (link && !relinking)) return;
    setDoc({ ...doc, links: linkTo(doc.links, current, chain.find((id) => !/^part-\d+$/u.test(id)) ?? elementId, nextRevision(current)) }); setRelinking(false);
  };
  const ask = async () => {
    if (!doc || !equipment || !link) return;
    setError('');
    try {
      const requestId = crypto.randomUUID(); const latest = reading?.latest;
      await book.start({ requestId, equipment, purpose, basis: latest ? { id: latest.id, readable: latest.readable } : null, fault }, { drawing: doc.drawing, binding: String(link.revision) }, requestId);
    } catch (cause) { fail(cause); }
  };
  const freeze = async () => { if (!doc || !view) return; try { const item = await takeSnapshot(view, doc.svg, runs); setDoc((value) => value && { ...value, snapshots: [...value.snapshots, item] }); } catch (cause) { fail(cause); } };
  const time = (value: number) => new Intl.DateTimeFormat(language, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(value);
  const flagList = (flags: Flag[]) => <span className="obs-badges">{(flags.length ? flags : ['ok' as const]).map((flag) => <i key={flag} className="run-badge" data-status={badge[toneOf(flag === 'ok' ? [] : [flag])]}>{tr(flagNames[flag])}</i>)}</span>;
  const columns = reading ? [reading.latest, reading.previous].filter((item): item is Observation => item !== null) : [];
  const rows: Array<[string, (item: Observation) => React.ReactNode]> = [
    [tr({ ja: '値', en: 'Value', 'zh-CN': '数值' }), (item) => <b>{valueText(item)}</b>],
    [tr({ ja: '状態', en: 'State', 'zh-CN': '状态' }), (item) => flagList(item === reading?.latest ? reading.flags : equipment ? judge(equipment, item) : [])],
    [tr({ ja: '観測', en: 'Observed', 'zh-CN': '观测' }), (item) => item.clock === 'unknown' ? tr({ ja: '不明', en: 'Unknown', 'zh-CN': '未知' }) : time(item.capturedAt)],
    [tr({ ja: '受信', en: 'Received', 'zh-CN': '接收' }), (item) => time(item.receivedAt)],
    [tr({ ja: '画像の時刻', en: 'Picture taken', 'zh-CN': '图片时间' }), (item) => item.image ? time(item.image.capturedAt) : '—'],
    [tr({ ja: '読取方法', en: 'Read by', 'zh-CN': '读取方式' }), (item) => `${item.source === 'sensor' ? tr({ ja: 'センサー', en: 'Sensor', 'zh-CN': '传感器' }) : tr({ ja: '画像', en: 'Picture', 'zh-CN': '图片' })} · ${item.method}`],
    [tr({ ja: '校正', en: 'Calibration', 'zh-CN': '校准' }), (item) => item.calibration || '—'],
    [tr({ ja: '観測ID', en: 'Observation', 'zh-CN': '观测 ID' }), (item) => <code>{item.id}</code>],
  ];
  const limit = equipment && `${equipment.min === null && equipment.max === null ? '' : `${equipment.min === null ? `≤ ${equipment.max}` : equipment.max === null ? `≥ ${equipment.min}` : `${equipment.min} – ${equipment.max}`} ${equipment.unit} · `}${tr({ ja: '{n}分以内', en: 'within {n} min', 'zh-CN': '{n} 分钟内' }, { n: Math.round(equipment.staleAfterSeconds / 60) })}`;
  const draftBad = !draft || !draft.id.trim() || !draft.unit.trim() || !(draft.staleAfterSeconds > 0) || (draft.min !== null && draft.max !== null && draft.min > draft.max) || doc?.equipment.some(({ id }) => id === draft.id.trim());
  const limitValue = (value: string) => value === '' ? null : Number(value);

  return <div className="wst-shell" data-testid="observation-board">
    <header>
      <span className="brand-mark"><ScanLine size={16} /></span><h1>{doc?.name ?? tr({ ja: '設備の観測', en: 'Equipment observations', 'zh-CN': '设备观测' })}</h1>
      {view?.observations.some((item) => item.fake) && <i className="run-badge" data-status="partial">{tr({ ja: '模擬データ', en: 'Made-up data', 'zh-CN': '模拟数据' })}</i>}
      {snapshot ? <><i className="run-badge" data-testid="snapshot-time">{tr({ ja: 'スナップショット', en: 'Snapshot', 'zh-CN': '快照' })} {time(snapshot.now)}</i><button className="wst-primary" onClick={() => setShownId('')}>{tr({ ja: '現在へ戻る', en: 'Back to now', 'zh-CN': '返回当前' })}</button></>
        : doc && <>
          {source && <button onClick={() => setLive(!live)}>{live ? <Unplug size={15} /> : <Plug size={15} />}{live ? tr({ ja: '受信を切る', en: 'Disconnect', 'zh-CN': '断开接收' }) : tr({ ja: '再接続', en: 'Reconnect', 'zh-CN': '重新连接' })}</button>}
          <button onClick={() => file.current?.click()}><FolderOpen size={15} />{tr({ ja: '開く', en: 'Open', 'zh-CN': '打开' })}</button>
          <button onClick={() => save(writeRunFile(fileKind, doc, runs), `${doc.name}.observations.json`)}><Download size={15} />{tr({ ja: '保存', en: 'Save', 'zh-CN': '保存' })}</button>
          <button onClick={() => void freeze()}><Camera size={15} />{tr({ ja: 'スナップショット', en: 'Snapshot', 'zh-CN': '快照' })}</button>
        </>}
    </header>
    <input ref={file} className="visually-hidden" type="file" accept=".svg,.json,image/svg+xml,application/json" data-testid="observation-file" onChange={(event) => { const item = event.target.files?.[0]; event.target.value = ''; if (item) void item.text().then((text) => open(text, item.name)); }} />
    {error && <p className="wst-error" role="alert">{error}</p>}
    {!doc || !view ? <main className="wst-empty">
      <button className="wst-primary" onClick={() => file.current?.click()}><FolderOpen size={16} />{tr({ ja: '設備図を開く', en: 'Open a drawing', 'zh-CN': '打开设备图' })}</button>
      <button onClick={() => void openExample()}>{tr({ ja: '例を見る', en: 'See an example', 'zh-CN': '查看示例' })}</button>
    </main> : <main>
      <section className="wst-preview obs-main">
        <div className="obs-stage">
          <SvgStage key={svg} ref={stage} svg={svg} label={tr({ ja: '設備図', en: 'Equipment drawing', 'zh-CN': '设备图' })} selected={link?.elementId} onSelect={pick} />
          {drawing && view.links.filter((item) => drawing.elements.has(item.elementId)).map((item) => { const state = readingOf(view, item.equipmentId); const [x, y, width, height] = drawing.box as [number, number, number, number]; const flags = state.flags; return <button key={item.equipmentId} className="obs-tag" data-tone={toneOf(flags)} data-equipment={item.equipmentId} aria-pressed={item.equipmentId === current} style={{ left: `${(item.x - x) / width * 100}%`, top: `${(item.y - y) / height * 100}%` }} onClick={() => { setCurrent(item.equipmentId); setRelinking(false); }}>
            <span className="obs-extra">{item.equipmentId}</span><b>{valueText(state.latest)}</b><span className="obs-state">{tr(flagNames[flags[0] ?? 'ok'])}{flags.length > 1 && ` +${flags.length - 1}`}</span>{state.latest && <span className="obs-extra">{state.latest.clock === 'unknown' ? '' : new Intl.DateTimeFormat(language, { ...(view.now - state.latest.capturedAt > 43_200_000 ? { month: 'numeric', day: 'numeric' } : {}), hour: '2-digit', minute: '2-digit' }).format(state.latest.capturedAt)}</span>}
          </button>; })}
        </div>
        {equipment && reading && <div className="obs-evidence" data-testid="observation-evidence">
          <h2>{equipment.id} <span>{equipment.name} · {limit}</span></h2>
          {columns.length ? <table><thead><tr><th />{columns.map((item) => <th key={item.id}>{item === reading.latest ? tr({ ja: '最新', en: 'Latest', 'zh-CN': '最新' }) : tr({ ja: '前回', en: 'Previous', 'zh-CN': '上次' })}</th>)}</tr></thead><tbody>
            <tr><th>{tr({ ja: '根拠', en: 'Evidence', 'zh-CN': '依据' })}</th>{columns.map((item) => <td key={item.id}>{item.image ? <img src={item.image.data} alt={`${item.equipmentId} ${item.image.id}`} /> : tr({ ja: '画像なし', en: 'No picture', 'zh-CN': '无图片' })}</td>)}</tr>
            {rows.map(([label, cell]) => <tr key={label}><th>{label}</th>{columns.map((item) => <td key={item.id}>{cell(item)}</td>)}</tr>)}
          </tbody></table> : flagList(reading.flags)}
        </div>}
      </section>
      <aside>
        <h2>{tr({ ja: '設備', en: 'Equipment', 'zh-CN': '设备' })}</h2>
        <ul className="obs-list">{view.equipment.map((item) => { const { flags } = readingOf(view, item.id); const selected = item.id === current; return <li key={item.id} className={selected ? 'is-selected' : ''}>
          <button className="wst-row" aria-expanded={selected} onClick={() => { setCurrent(selected ? '' : item.id); setRelinking(false); }}><span><b>{item.id}</b><span>{item.name}</span></span>{flagList(flags.slice(0, 1))}</button>
          {selected && !snapshot && <div className="obs-fields">
            {!link || relinking ? <p role="status">{tr({ ja: '図で要素を選ぶ', en: 'Select a part of the drawing', 'zh-CN': '在图中选择元素' })}</p> : <div className="obs-line"><code>{link.elementId}</code><span className="obs-badges">
              {!link.confirmed && <button onClick={() => setDoc({ ...doc, links: doc.links.map((other) => other.equipmentId === current ? { ...other, confirmed: true } : other) })}>{tr({ ja: '対応を確定', en: 'Confirm link', 'zh-CN': '确认对应' })}</button>}
              <button onClick={() => setRelinking(true)}>{tr({ ja: '選び直す', en: 'Change', 'zh-CN': '重新选择' })}</button></span></div>}
            {link?.confirmed && !relinking && <>
              <div className="obs-pair">
                <label>{tr({ ja: '撮り方', en: 'Picture', 'zh-CN': '拍摄方式' })}<select value={purpose} onChange={(event) => setPurpose(event.target.value as Purpose)}>{purposes.map((key) => <option key={key} value={key} disabled={adapter.refuses(current, key) !== null}>{tr(purposeNames[key])}{adapter.refuses(current, key) === 'purpose' && ` (${tr({ ja: '未対応', en: 'not supported', 'zh-CN': '不支持' })})`}</option>)}</select></label>
                <label>{tr({ ja: '模擬の故障', en: 'Fake fault', 'zh-CN': '模拟故障' })}<select value={fault} onChange={(event) => setFault(event.target.value as RobotFault)}>{robotFaults.map((key) => <option key={key} value={key}>{tr(faultNames[key])}</option>)}</select></label>
              </div>
              {refusal && <p role="status">{refusal === 'place' ? tr({ ja: 'ロボットの地図にない設備', en: 'Not on the robot’s map', 'zh-CN': '机器人地图中没有此设备' }) : tr({ ja: 'このロボットは未対応', en: 'Not supported by this robot', 'zh-CN': '此机器人不支持' })}</p>}
              <button className="wst-primary" disabled={refusal !== null || Boolean(pending)} onClick={() => void ask()}><Send size={14} />{tr({ ja: '再撮影を依頼', en: 'Request a new picture', 'zh-CN': '请求重新拍摄' })}</button>
            </>}
            {ownRuns.length > 0 && <><h2>{tr({ ja: '依頼', en: 'Requests', 'zh-CN': '请求' })} <span>{tr(runnerKindNames[adapter.kind])}</span></h2><ul data-testid="observation-requests">{[...ownRuns].reverse().map((run) => { const phase = phaseOf(run); const id = run.manifest.runId; const same = run.manifest.versions.drawing === doc.drawing && run.manifest.versions.binding === String(link?.revision); return <li key={id} className="obs-line">
              <span>{tr(purposeNames[run.manifest.input.purpose])} <code>{id.slice(0, 8)}</code></span><span className="obs-badges"><i className="run-badge" data-status={phaseTone[phase]} title={run.reason || undefined}>{tr(phaseNames[phase])}</i>
                {phase === 'unconfirmed' ? same && <button onClick={() => book.resend(id)}><Send size={14} />{tr({ ja: '再送', en: 'Send again', 'zh-CN': '重新发送' })}</button> : (!isFinished(run) || run.missing.length > 0) && <RunActions record={run} onCancel={() => book.cancel(id)} onReconnect={() => book.reconnect(id)} />}</span>
            </li>; })}</ul></>}
          </div>}
          {selected && elsewhere.length > 0 && <div className="obs-fields" data-testid="observation-elsewhere"><h2>{tr({ ja: '現在値に使わない観測', en: 'Kept out of the current state', 'zh-CN': '未用于当前值的观测' })}</h2><ul>{elsewhere.map((entry) => { const place = placeOf(view, entry); return <li key={entry.id} className="obs-line"><span>{valueText(entry)} <span className="obs-time">{time(entry.capturedAt)}</span></span>{place !== 'current' && <i className="run-badge">{tr(placeNames[place])}</i>}</li>; })}</ul></div>}
        </li>; })}</ul>
        {!snapshot && (draft ? <form className="obs-fields" onSubmit={(event) => { event.preventDefault(); if (draftBad) return; const item = { ...draft, id: draft.id.trim(), unit: draft.unit.trim() }; setDoc({ ...doc, equipment: [...doc.equipment, item] }); setCurrent(item.id); setDraft(null); }}>
          <div className="obs-pair"><label>{tr({ ja: '設備ID', en: 'Equipment ID', 'zh-CN': '设备 ID' })}<input value={draft.id} maxLength={80} required onChange={(event) => setDraft({ ...draft, id: event.target.value })} /></label><label>{tr({ ja: '名前', en: 'Name', 'zh-CN': '名称' })}<input value={draft.name} maxLength={200} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
            <label>{tr({ ja: '種類', en: 'Kind', 'zh-CN': '种类' })}<select value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as Equipment['kind'] })}>{Object.entries(kindNames).map(([key, label]) => <option key={key} value={key}>{tr(label)}</option>)}</select></label><label>{tr({ ja: '単位', en: 'Unit', 'zh-CN': '单位' })}<input value={draft.unit} maxLength={40} required onChange={(event) => setDraft({ ...draft, unit: event.target.value })} /></label>
            <label>{tr({ ja: '下限', en: 'Lower limit', 'zh-CN': '下限' })}<input type="number" step="any" value={draft.min ?? ''} onChange={(event) => setDraft({ ...draft, min: limitValue(event.target.value) })} /></label><label>{tr({ ja: '上限', en: 'Upper limit', 'zh-CN': '上限' })}<input type="number" step="any" value={draft.max ?? ''} onChange={(event) => setDraft({ ...draft, max: limitValue(event.target.value) })} /></label>
            <label>{tr({ ja: '鮮度 (分)', en: 'Fresh for (min)', 'zh-CN': '有效期（分钟）' })}<input type="number" min={1} value={draft.staleAfterSeconds / 60 || ''} onChange={(event) => setDraft({ ...draft, staleAfterSeconds: Number(event.target.value) * 60 })} /></label></div>
          <div className="obs-line"><button type="button" onClick={() => setDraft(null)}>{tr({ ja: 'やめる', en: 'Cancel', 'zh-CN': '取消' })}</button><button type="submit" disabled={draftBad}>{tr({ ja: '追加', en: 'Add', 'zh-CN': '添加' })}</button></div>
        </form> : <div className="obs-pair"><button onClick={() => setDraft(newEquipment)}><Plus size={14} />{tr({ ja: '設備を追加', en: 'Add equipment', 'zh-CN': '添加设备' })}</button><button onClick={() => { replacing.current = true; file.current?.click(); }}><Images size={14} />{tr({ ja: '図面を差し替え', en: 'Replace drawing', 'zh-CN': '替换图纸' })}</button></div>)}
        {doc.snapshots.length > 0 && <><h2>{tr({ ja: 'スナップショット', en: 'Snapshots', 'zh-CN': '快照' })}</h2><ul data-testid="observation-snapshots">{[...doc.snapshots].reverse().map((item) => <li key={item.id} className={`obs-line${item.id === shownId ? ' is-selected' : ''}`}>
          <button onClick={() => setShownId(item.id)}>{time(item.now)}</button><button aria-label={tr({ ja: '{time}のスナップショットを保存', en: 'Save the snapshot of {time}', 'zh-CN': '保存 {time} 的快照' }, { time: time(item.now) })} onClick={() => save(writeRunFile(fileKind, snapshotDocument(doc.name, item), []), `${doc.name}.snapshot.json`)}><Download size={14} /></button>
        </li>)}</ul></>}
      </aside>
    </main>}
  </div>;
}
