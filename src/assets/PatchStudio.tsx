import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { Check, CircleAlert, Download, FolderOpen, ScanLine, Sparkles, Trash2, Undo2, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { usesBrowserRuntime } from '../runtime';
import { loadSettings, missingApiKey, requestModel } from '../settings';
import { saveBlob, svgToPng } from '../svgRaster';
import { inlineStyles } from './liveStyles';
import { blobToDataUrl } from './output';
import { applyPatch, diffSvg, newProblems, patchRequest, pixelsOutside, readPatch, revisionOf, staleEdit, type ElementChange, type LayoutProblem, type PatchOp, type Refusal, type SvgPatch } from './partialEdit';
import { fitDrawing } from './SourceView';
import { providerAdapter, serverAvailable } from './sources';
import { AssetError, assetLimits, browserDom, drawn, elementsIn, paintedElements, readSvg, svgBox, type Box } from './svgAsset';
import './asset-studio.css';
import './patch-studio.css';

type Version = { svg: string; revision: string };
type Proposal = { by: 'person' | 'ai' | 'file'; svg: string; revision: string; refused: Refusal[]; unusable: number; changes: ElementChange[]; problems: LayoutProblem[]; pixels: number; frames: { before: Frame[]; after: Frame[] } };
type Frame = { box: Box; outside?: boolean };

/** Puts a drawing on the page just long enough to read what only a browser can compute. */
function mounted<T>(svg: string, read: (root: Element, page: Box) => T): T {
  const host = document.createElement('div'); host.style.cssText = 'position:fixed;left:-9999px;top:0;width:1000px;pointer-events:none'; document.body.append(host);
  try { const root = document.importNode(readSvg(svg, browserDom()).root, true); const page = svgBox(root); root.setAttribute('viewBox', `${page.x} ${page.y} ${page.width} ${page.height}`); fitDrawing(host.attachShadow({ mode: 'open' }), root); return read(root, page); } finally { host.remove(); }
}
/** One written form for every drawing, whether its colours came from attributes, a style sheet or inheritance, so two of them can be compared. */
const settle = (svg: string) => mounted(svg, (root, page) => { inlineStyles(root); root.setAttribute('width', String(page.width)); root.setAttribute('height', String(page.height)); return new XMLSerializer().serializeToString(root); });
const boxIn = (element: Element, root: Element, page: Box): Box => { const whole = root.getBoundingClientRect(); const rect = element.getBoundingClientRect(); const scale = page.width / whole.width; return { x: page.x + (rect.x - whole.x) * scale, y: page.y + (rect.y - whole.y) * scale, width: rect.width * scale, height: rect.height * scale }; };
const measure = (svg: string) => mounted(svg, (root, page) => new Map([...drawn(root)].filter((element) => element !== root && element.id).map((element) => [element.id, boxIn(element, root, page)] as const)));
async function pixelsOf(svg: string, width: number) {
  const { blob, height } = await svgToPng(svg, (w, h) => ({ width, height: width * h / w })); const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height; const context = canvas.getContext('2d', { willReadFrequently: true })!; context.drawImage(bitmap, 0, 0);
  return context.getImageData(0, 0, width, height).data;
}

function Drawing({ svg, frames, onHit, onStep, label, testId }: { svg: string; frames: Frame[]; label: string; testId: string; onHit?: (id: string | null) => void; onStep?: (by: 1 | -1) => void }) {
  const host = useRef<HTMLDivElement>(null); const page = useMemo(() => svgBox(readSvg(svg, browserDom()).root), [svg]);
  useEffect(() => { fitDrawing(host.current!.shadowRoot ?? host.current!.attachShadow({ mode: 'open' }), document.importNode(readSvg(svg, browserDom()).root, true)); }, [svg]);
  const hit = (event: PointerEvent) => {
    const part = host.current!.shadowRoot!.elementFromPoint(event.clientX, event.clientY); const element = part?.closest('text') ?? part;
    onHit?.(element && paintedElements.has(element.localName) ? element.id : null);
  };
  const keys = (event: KeyboardEvent) => { if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return; event.preventDefault(); onStep?.(event.key === 'ArrowRight' ? 1 : -1); };
  return <div className={`ast-stage${onHit ? '' : ' is-still'}`} role="group" aria-label={label} data-testid={testId} {...(onHit ? { tabIndex: 0, onKeyDown: keys, onPointerUp: hit } : {})}>
    <div ref={host} className="ast-drawing" />
    {frames.map(({ box, outside }, index) => <span key={index} className={`ast-frame${outside ? ' is-outside' : ''}`} style={{ left: `${(box.x - page.x) / page.width * 100}%`, top: `${(box.y - page.y) / page.height * 100}%`, width: `${box.width / page.width * 100}%`, height: `${box.height / page.height * 100}%` } as CSSProperties} />)}
  </div>;
}

/** Changes a few chosen elements of an SVG. Every difference is listed before it is accepted, and the opened file stays as it is. */
export default function PatchStudio() {
  const { tr, t, language } = useI18n(); const dom = useMemo(browserDom, []);
  const [name, setName] = useState(''); const [versions, setVersions] = useState<Version[]>([]); const current = versions.at(-1);
  const latest = useRef(current); latest.current = current;
  const [scope, setScope] = useState<string[]>([]); const [proposal, setProposal] = useState<Proposal | null>(null); const [accepted, setAccepted] = useState(false);
  const [draft, setDraft] = useState<{ fill?: string; stroke?: string; text?: string; dx?: number; dy?: number; remove?: boolean }>({});
  const [settings, setSettings] = useState(loadSettings); const [server, setServer] = useState(false); const [apiKey, setApiKey] = useState(''); const [instruction, setInstruction] = useState('');
  const [run, setRun] = useState<AbortController | null>(null); const [busy, setBusy] = useState(false); const [saved, setSaved] = useState(''); const [removed, setRemoved] = useState<string[]>([]);
  const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const file = useRef<HTMLInputElement>(null); const other = useRef<HTMLInputElement>(null);
  const fail = (cause: unknown) => setError(!(cause instanceof Error) ? String(cause) : /valid SVG/u.test(cause.message) ? tr({ ja: 'SVGとして読めません。', en: 'The file is not a valid SVG.', 'zh-CN': '文件不是有效的 SVG。' }) : t(cause.message));

  useEffect(() => { document.title = tr({ ja: '部分修正', en: 'Partial edit', 'zh-CN': '局部修改' }); }, [language]);
  useEffect(() => { const check = () => { const next = loadSettings(); setSettings(next); void serverAvailable(next).then(setServer); }; check(); window.addEventListener('focus', check); return () => window.removeEventListener('focus', check); }, []);
  const unsaved = versions.length > 1 && current?.revision !== saved;
  useEffect(() => { if (!unsaved) return; const warn = (event: BeforeUnloadEvent) => event.preventDefault(); window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn); }, [unsaved]);

  const boxes = useMemo(() => current ? measure(current.svg) : new Map<string, Box>(), [current]);
  const elements = useMemo(() => new Map(current ? [...drawn(readSvg(current.svg, dom).root)].slice(1).map((element) => [element.getAttribute('id') ?? '', element] as const) : []), [current, dom]);
  const page = useMemo(() => current ? svgBox(readSvg(current.svg, dom).root) : null, [current, dom]);
  const kindOf = (element?: Element) => element?.localName === 'text' ? tr({ ja: '文字', en: 'Text', 'zh-CN': '文字' }) : element?.localName === 'g' ? tr({ ja: 'グループ', en: 'Group', 'zh-CN': '分组' }) : element?.localName === 'image' ? tr({ ja: '画像', en: 'Image', 'zh-CN': '图像' }) : tr({ ja: '図形', en: 'Shape', 'zh-CN': '图形' });
  const nameOf = (id: string) => { const element = elements.get(id); return element?.getAttribute('aria-label') || element?.textContent?.trim().replace(/\s+/gu, ' ').slice(0, 40) || `${kindOf(element)} ${id}`; };
  const words = scope.length === 1 && elements.get(scope[0]!)?.localName === 'text' ? elements.get(scope[0]!)!.textContent ?? '' : null;
  const choose = (ids: string[]) => { setScope(ids); setDraft({}); setNotice(''); };
  const toggle = (id: string | null) => { if (id && !scope.some((item) => item !== id && elements.get(item)?.contains?.(elements.get(id)!))) choose(scope.includes(id) ? scope.filter((item) => item !== id) : [...scope, id]); };
  const step = (by: 1 | -1) => { const ids = [...elements].filter(([, element]) => paintedElements.has(element.localName)).map(([id]) => id); if (ids.length) choose([ids[(ids.indexOf(scope.at(-1) ?? '') + by + ids.length) % ids.length]!]); };
  const parent = (() => { const node = elements.get(scope.at(-1) ?? '')?.parentNode as Element | null; const id = node?.nodeType === 1 && node.localName === 'g' ? node.getAttribute('id') : null; return id && elements.has(id) ? id : null; })();
  const widen = () => { if (!parent) return; const inner = new Set([...elementsIn(elements.get(parent)!)].map((element) => element.getAttribute('id'))); choose([...scope.filter((id) => !inner.has(id)), parent]); };

  const open = async (item: File) => {
    setBusy(true); setError(''); setNotice('');
    try {
      if (item.size > assetLimits.svgCharacters) throw new AssetError(tr({ ja: 'SVGが大きすぎます。', en: 'The SVG is too large.', 'zh-CN': 'SVG 过大。' }));
      const text = await item.text(); const lost = readSvg(text, dom).removed; const svg = settle(text); const revision = await revisionOf(svg);
      run?.abort(); setVersions([{ svg, revision }]); setSaved(revision); setName(item.name.replace(/\.svg$/iu, '')); setRemoved(lost); setProposal(null); choose([]);
    } catch (cause) { fail(cause); } finally { setBusy(false); }
  };
  /** Compares by looking at both drawings, so an edit made anywhere is held to the same rule. */
  const compare = async (after: string, by: Proposal['by'], base: Version, refused: Refusal[] = [], unusable = 0) => {
    const chosen = new Set(scope); const changes = diffSvg(base.svg, after, chosen, dom); const [before, next] = [measure(base.svg), measure(after)]; const whole = svgBox(readSvg(base.svg, dom).root);
    const inside = new Set(scope.flatMap((id) => elements.has(id) ? [...elementsIn(elements.get(id)!)].map((element) => element.getAttribute('id') ?? '') : []));
    const leaves = (map: ReadonlyMap<string, Box>, svg: string) => { const painted = new Set([...drawn(readSvg(svg, dom).root)].filter((element) => paintedElements.has(element.localName)).map((element) => element.getAttribute('id'))); return new Map([...map].filter(([id]) => chosen.has(id) || painted.has(id) && !inside.has(id))); };
    const same = JSON.stringify(whole) === JSON.stringify(svgBox(readSvg(after, dom).root)); const width = Math.min(1200, Math.max(400, Math.round(whole.width)));
    const allowed = scope.flatMap((id) => [before.get(id), next.get(id)].filter((box): box is Box => Boolean(box)));
    let pixels = same ? 0 : 1;
    if (same) { const [left, right] = await Promise.all([pixelsOf(base.svg, width), pixelsOf(after, width)]); pixels = pixelsOutside(left, right, width, allowed, whole, width / whole.width).count / (left.length / 4); }
    if (latest.current?.revision !== base.revision) throw staleEdit();
    const frames = (map: ReadonlyMap<string, Box>) => changes.flatMap(({ id, inside: ok }) => map.has(id) ? [{ box: map.get(id)!, outside: !ok }] : []);
    setAccepted(false); setProposal({ by, svg: after, revision: base.revision, refused, unusable, changes: [...changes].sort((a, b) => Number(a.inside) - Number(b.inside)), problems: newProblems(leaves(before, base.svg), leaves(next, after), chosen, whole), pixels, frames: { before: frames(before), after: frames(next) } });
  };
  const propose = async (patch: SvgPatch, by: 'person' | 'ai', unusable = 0) => {
    const base = latest.current; if (!base) return; const { svg, applied, refused } = applyPatch(base.svg, base.revision, patch, new Set(scope), dom);
    if (!applied.length && !refused.length) { setNotice(tr({ ja: '使える提案がありませんでした', en: 'No usable proposals', 'zh-CN': '没有可用的建议' })); return; }
    await compare(svg, by, base, refused, unusable);
  };
  const guard = async (work: () => Promise<void>) => { setBusy(true); setError(''); setNotice(''); try { await work(); } catch (cause) { fail(cause); } finally { setBusy(false); } };
  const ops: PatchOp[] = scope.flatMap((id): PatchOp[] => draft.remove ? [{ id, op: 'remove' }] : [
    ...(draft.fill ? [{ id, op: 'fill' as const, value: draft.fill }] : []), ...(draft.stroke ? [{ id, op: 'stroke' as const, value: draft.stroke }] : []),
    ...(draft.text !== undefined && draft.text !== words ? [{ id, op: 'text' as const, value: draft.text }] : []), ...(draft.dx || draft.dy ? [{ id, op: 'move' as const, dx: draft.dx ?? 0, dy: draft.dy ?? 0 }] : []),
  ]);
  const ask = async () => {
    const base = current!; const abort = new AbortController(); setRun(abort); setError(''); setNotice('');
    try {
      const listed = scope.map((id) => ({ id, kind: elements.get(id)!.localName, box: boxes.get(id)! })); const { blob } = await svgToPng(base.svg, (w, h) => { const scale = Math.min(4, 1600 / Math.max(w, h)); return { width: w * scale, height: h * scale }; });
      const answer = await providerAdapter(settings, apiKey)({ imageDataUrl: await blobToDataUrl(blob), ...patchRequest(listed, page!, instruction), signal: abort.signal });
      const { patch, unusable } = readPatch(answer.blocks, listed, page!, base.revision);
      if (!abort.signal.aborted) await propose(patch, 'ai', unusable);
    } catch (cause) { if (!abort.signal.aborted) fail(cause); } finally { setRun((value) => value === abort ? null : value); }
  };
  const approve = async () => {
    if (!proposal || !current) return;
    if (proposal.revision !== current.revision) { fail(staleEdit()); return; }
    const next = { svg: proposal.svg, revision: await revisionOf(proposal.svg) }; const left = new Set([...elementsIn(readSvg(next.svg, dom).root)].map((element) => element.getAttribute('id')));
    setVersions([...versions, next]); setProposal(null); choose(scope.filter((id) => left.has(id))); setNotice(tr({ ja: '反映しました', en: 'Applied', 'zh-CN': '已应用' }));
  };

  const localServer = !usesBrowserRuntime(settings.apiServerUrl);
  const aiProblem = settings.provider === 'codex-app-server' && !localServer || localServer && !server ? tr({ ja: 'サーバー未接続', en: 'No server connected', 'zh-CN': '未连接服务器' }) : '';
  const destination = settings.provider === 'codex-app-server' ? 'Codex' : (() => { try { return new URL(settings.endpoint).host; } catch { return settings.endpoint; } })();
  const outside = proposal?.changes.filter((item) => !item.inside).length ?? 0; const flagged = Boolean(proposal && (outside || proposal.pixels > 0));
  const what: Record<string, string> = { fill: tr({ ja: '塗り', en: 'Fill', 'zh-CN': '填充' }), stroke: tr({ ja: '線', en: 'Line', 'zh-CN': '线条' }), text: tr({ ja: '文字', en: 'Text', 'zh-CN': '文字' }), transform: tr({ ja: '位置', en: 'Position', 'zh-CN': '位置' }), order: tr({ ja: '重なり順', en: 'Order', 'zh-CN': '层叠顺序' }), move: tr({ ja: '移動', en: 'Move', 'zh-CN': '移动' }), remove: tr({ ja: '削除', en: 'Remove', 'zh-CN': '删除' }) };
  const kinds = { changed: tr({ ja: '変更', en: 'Changed', 'zh-CN': '更改' }), added: tr({ ja: '追加', en: 'Added', 'zh-CN': '新增' }), removed: tr({ ja: '削除', en: 'Removed', 'zh-CN': '删除' }) };
  const refusals = { outside_scope: tr({ ja: '選択範囲の外', en: 'Outside the selection', 'zh-CN': '在选择范围外' }), unknown_element: tr({ ja: '要素がありません', en: 'No such element', 'zh-CN': '元素不存在' }), invalid: tr({ ja: 'この要素には使えません', en: 'Not possible here', 'zh-CN': '不适用于此元素' }) };
  const colour = (key: 'fill' | 'stroke') => <label className="ast-field">{what[key]}<input type="color" data-testid={`partial-${key}`} value={draft[key] ?? '#ffffff'} className={draft[key] ? '' : 'is-unset'} onChange={(event) => setDraft({ ...draft, [key]: event.target.value, remove: false })} /></label>;
  const shift = (key: 'dx' | 'dy', text: string) => <label className="ast-field">{text}<input type="number" value={draft[key] ?? 0} onChange={(event) => setDraft({ ...draft, [key]: Number(event.target.value) || 0, remove: false })} /></label>;
  const openButton = (primary = false) => <button className={primary ? 'ast-primary' : ''} disabled={busy} onClick={() => file.current?.click()}><FolderOpen size={15} />{tr({ ja: 'SVGを開く', en: 'Open an SVG', 'zh-CN': '打开 SVG' })}</button>;

  return <div className="ast-shell pe-shell" data-testid="partial-edit" aria-busy={busy}>
    <header>
      <span className="brand-mark"><ScanLine size={16} /></span><h1>{name || tr({ ja: '部分修正', en: 'Partial edit', 'zh-CN': '局部修改' })}</h1>
      {current && <>
        <button className="ast-icon" aria-label={tr({ ja: '元に戻す', en: 'Undo', 'zh-CN': '撤销' })} disabled={versions.length < 2 || Boolean(proposal || run)} onClick={() => { setVersions(versions.slice(0, -1)); choose([]); }}><Undo2 size={16} /></button>
        {openButton()}
        <button disabled={!unsaved || Boolean(proposal)} onClick={() => { saveBlob(new Blob([current.svg], { type: 'image/svg+xml' }), `${name}-edited.svg`); setSaved(current.revision); }}><Download size={15} />{tr({ ja: '保存', en: 'Save', 'zh-CN': '保存' })}</button>
      </>}
    </header>
    <input ref={file} className="visually-hidden" type="file" accept=".svg" data-testid="partial-file" onChange={(event) => { const item = event.target.files?.[0]; event.target.value = ''; if (item && (!unsaved || window.confirm(tr({ ja: '保存していない変更を破棄して開きますか？', en: 'Open it and discard unsaved changes?', 'zh-CN': '要放弃未保存的更改并打开吗？' })))) void open(item); }} />
    <input ref={other} className="visually-hidden" type="file" accept=".svg" data-testid="partial-compare" onChange={(event) => { const item = event.target.files?.[0]; event.target.value = ''; if (item && current) void guard(async () => compare(settle(await item.text()), 'file', current)); }} />
    {error && <p className="ast-note" role="alert">{error}</p>}
    {notice && <p className="ast-note is-ok" role="status">{notice}</p>}
    {removed.length > 0 && current && !proposal && <p className="ast-note">{tr({ ja: '外した要素', en: 'Removed', 'zh-CN': '已移除' })}: {removed.join(', ')}</p>}
    {!current ? <main className="ast-empty">{openButton(true)}</main> : <main>
      <section className={`ast-view${proposal ? ' is-comparing' : ''}`}>
        {proposal ? <>
          <figure><figcaption>{tr({ ja: '前', en: 'Before', 'zh-CN': '修改前' })}</figcaption><Drawing svg={current.svg} frames={proposal.frames.before} label={tr({ ja: '前', en: 'Before', 'zh-CN': '修改前' })} testId="partial-before" /></figure>
          <figure><figcaption>{tr({ ja: '後', en: 'After', 'zh-CN': '修改后' })}</figcaption><Drawing svg={proposal.svg} frames={proposal.frames.after} label={tr({ ja: '後', en: 'After', 'zh-CN': '修改后' })} testId="partial-after" /></figure>
        </> : <Drawing svg={current.svg} frames={scope.flatMap((id) => boxes.has(id) ? [{ box: boxes.get(id)! }] : [])} onHit={run ? undefined : toggle} onStep={step} label={tr({ ja: '図', en: 'Drawing', 'zh-CN': '图' })} testId="partial-drawing" />}
      </section>
      {proposal ? <aside>
        <h2>{tr({ ja: '変更', en: 'Changes', 'zh-CN': '更改' })} <span>{proposal.changes.length}</span>{proposal.by === 'ai' && <i>AI</i>}</h2>
        <ul className="pe-changes" data-testid="partial-changes">{proposal.changes.slice(0, 200).map((item, index) => <li key={index} className={item.inside ? '' : 'is-outside'}>
          <b>{item.name}</b><i>{item.inside ? kinds[item.kind] : <><CircleAlert size={12} />{tr({ ja: '範囲外', en: 'Outside', 'zh-CN': '范围外' })}</>}</i>
          {item.details.slice(0, 6).map((detail) => <p key={detail.what}><span>{what[detail.what] ?? detail.what}</span>{[detail.before, detail.after].map((value, at) => <span key={at}>{at > 0 && '→ '}{/^(#|rgb)/u.test(value) && <span className="pe-swatch" style={{ background: value }} />}{value.slice(0, 80) || '—'}</span>)}</p>)}
        </li>)}</ul>
        {proposal.refused.length > 0 && <section data-testid="partial-refused"><h2>{tr({ ja: '断った変更', en: 'Refused', 'zh-CN': '已拒绝的更改' })} <span>{proposal.refused.length}</span></h2><ul className="pe-changes">{proposal.refused.map(({ op, reason }, index) => <li key={index}><b>{what[op.op]} · {elements.has(op.id) ? nameOf(op.id) : op.id.slice(0, 40)}</b><i>{refusals[reason]}</i></li>)}</ul></section>}
        {proposal.unusable > 0 && <p className="ast-note">{tr({ ja: '使えない提案 {count}件', en: '{count} unusable', 'zh-CN': '{count} 项不可用' }, { count: proposal.unusable })}</p>}
        {proposal.problems.length > 0 && <p className="ast-note" data-testid="partial-problems">{proposal.problems.map((item) => item.kind === 'off_page' ? tr({ ja: '{name}: ページからはみ出し', en: '{name}: leaves the page', 'zh-CN': '{name}：超出页面' }, { name: nameOf(item.id) }) : tr({ ja: '{name}: {other}と重なり', en: '{name}: overlaps {other}', 'zh-CN': '{name}：与{other}重叠' }, { name: nameOf(item.id), other: nameOf(item.other!) })).map((line, index) => <span key={index} className="pe-line">{line}</span>)}</p>}
        {proposal.pixels > 0 && <p className="ast-note" data-testid="partial-pixels">{tr({ ja: '範囲外の見た目の変化 {share}%', en: '{share}% of the picture changed outside', 'zh-CN': '范围外画面变化 {share}%' }, { share: Math.max(0.01, proposal.pixels * 100).toFixed(2) })}</p>}
        {flagged && <label className="pe-accept"><input type="checkbox" checked={accepted} onChange={(event) => setAccepted(event.target.checked)} />{tr({ ja: '範囲外の変更も受け入れる', en: 'Accept the outside changes too', 'zh-CN': '同时接受范围外的更改' })}</label>}
        <div className="ast-tools"><button className="ast-primary" data-testid="partial-approve" disabled={!proposal.changes.length || flagged && !accepted} onClick={() => void approve()}><Check size={15} />{tr({ ja: '承認', en: 'Approve', 'zh-CN': '批准' })}</button><button data-testid="partial-reject" onClick={() => setProposal(null)}><X size={15} />{tr({ ja: '却下', en: 'Reject', 'zh-CN': '拒绝' })}</button></div>
      </aside> : <aside>
        <h2>{tr({ ja: '直す部分', en: 'Parts to change', 'zh-CN': '要修改的部分' })} <span>{scope.length}</span></h2>
        {!scope.length && <p className="pe-hint">{tr({ ja: '図の中をクリックして選ぶ', en: 'Click parts of the drawing', 'zh-CN': '点击图中的部分' })}</p>}
        {scope.length > 0 && <><ul className="pe-scope" data-testid="partial-scope">{scope.map((id) => <li key={id}><span>{nameOf(id)}</span><button className="ast-icon" disabled={Boolean(run)} aria-label={`${nameOf(id)}: ${tr({ ja: '外す', en: 'Remove from selection', 'zh-CN': '移出选择' })}`} onClick={() => choose(scope.filter((item) => item !== id))}><X size={14} /></button></li>)}</ul>
          {parent && <div className="ast-tools"><button disabled={Boolean(run)} onClick={widen}>{tr({ ja: 'ひとつ外側の範囲', en: 'Enclosing group', 'zh-CN': '外层分组' })}</button></div>}
          <div className="ast-grid">{colour('fill')}{colour('stroke')}{shift('dx', tr({ ja: '右へ', en: 'Right', 'zh-CN': '向右' }))}{shift('dy', tr({ ja: '下へ', en: 'Down', 'zh-CN': '向下' }))}</div>
          {words !== null && <label className="ast-field">{what.text}<input data-testid="partial-text" maxLength={assetLimits.textCharacters} value={draft.text ?? words} onChange={(event) => setDraft({ ...draft, text: event.target.value, remove: false })} /></label>}
          <label className="pe-accept"><input type="checkbox" checked={Boolean(draft.remove)} onChange={(event) => setDraft({ remove: event.target.checked })} /><Trash2 size={14} />{what.remove}</label>
          <button className="ast-primary" data-testid="partial-preview" disabled={!ops.length || busy || Boolean(run)} onClick={() => void guard(() => propose({ expectedRevision: current.revision, ops }, 'person'))}>{tr({ ja: '変更を見比べる', en: 'Compare changes', 'zh-CN': '对比更改' })}</button>
          <details data-testid="partial-ai"><summary><Sparkles size={14} />{tr({ ja: 'AIの提案', en: 'AI proposals', 'zh-CN': 'AI 建议' })}{aiProblem && <i>{aiProblem}</i>}</summary>
            {!aiProblem && <>
              <label className="ast-field">{tr({ ja: '目的', en: 'Goal', 'zh-CN': '目标' })}<textarea value={instruction} maxLength={1000} rows={3} onChange={(event) => setInstruction(event.target.value)} /></label>
              {settings.provider !== 'codex-app-server' && <label className="ast-field">{tr({ ja: 'APIキー（保存しません）', en: 'API key (not stored)', 'zh-CN': 'API 密钥（不保存）' })}<input type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} /></label>}
              <dl><dt>{tr({ ja: '送信先', en: 'Sent to', 'zh-CN': '发送至' })}</dt><dd>{destination} · {requestModel(settings)}</dd><dt>{tr({ ja: '送る内容', en: 'What is sent', 'zh-CN': '发送内容' })}</dt><dd>{tr({ ja: '図全体の画像、選んだ部分の位置、目的', en: 'Picture of the whole drawing, places of the chosen parts, goal', 'zh-CN': '整张图的图片、所选部分的位置、目标' })}</dd></dl>
              {run ? <button onClick={() => { run.abort(); setRun(null); }}>{tr({ ja: 'やめる', en: 'Cancel', 'zh-CN': '取消' })}</button> : <button data-testid="partial-ask" disabled={busy || instruction.trim().length < 2 || missingApiKey(settings, apiKey)} onClick={() => void ask()}><Sparkles size={14} />{tr({ ja: '提案をもらう', en: 'Get proposals', 'zh-CN': '获取建议' })}</button>}
            </>}
          </details>
          <button disabled={busy || Boolean(run)} onClick={() => other.current?.click()}>{tr({ ja: '別で直したSVGと比べる', en: 'Compare an SVG edited elsewhere', 'zh-CN': '与其他工具修改的 SVG 对比' })}</button></>}
      </aside>}
    </main>}
  </div>;
}
