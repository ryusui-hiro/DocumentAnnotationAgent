import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Download, Eye, EyeOff, FolderOpen, Image as ImageIcon, LayoutTemplate, Plus, Redo2, Save, ScanLine, Shapes, Sparkles, Trash2, Type, Undo2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { usesBrowserRuntime } from '../runtime';
import { loadSettings, missingApiKey, requestModel } from '../settings';
import { saveBlob } from '../svgRaster';
import CanvasView from './CanvasView';
import SourceView, { type Picked } from './SourceView';
import { blobToDataUrl, exportProject, projectPng } from './output';
import { addLayer, placeLike, commit, emptyProject, maxOutputWidth, outputReport, parseProject, patchLayer, redo, reorder, startHistory, textAsset, undo, type AssetLayer, type AssetProject } from './project';
import { applyProposals, proposalLimits, requestProposals, type Proposal } from './proposals';
import { openSource, providerAdapter, receivePackage, serverAvailable, type Converter, type OpenSource } from './sources';
import { assetLimits, browserDom, describeAsset, recolour, replaceText, type AssetContent, type Box } from './svgAsset';
import './asset-studio.css';

const accepted = '.svg,.pdf,.pptx,.docx,.xlsx,.png,.jpg,.jpeg,.webp,.tif,.tiff';
const documentTypes = /\.(pdf|pptx|docx|xlsx)$/iu;
type Suggested = { proposals: Proposal[]; unusable: number; provider: string; model: string; chosen: Set<string>; after: boolean };

/** Takes parts out of drawings and documents, arranges them on a canvas and exports the result. */
export default function AssetStudio() {
  const { tr, t, language } = useI18n();
  const [history, setHistory] = useState(() => startHistory(emptyProject()));
  const project = history.present;
  /** Always the newest state, also inside callbacks that started before the last edit. */
  const latest = useRef(history);
  const put = (next: typeof history) => { latest.current = next; setHistory(next); };
  const [saved, setSaved] = useState(project); const savedNow = useRef(saved); savedNow.current = saved;
  const [sources, setSources] = useState<OpenSource[]>([]);
  const [open, setOpen] = useState(''); const [page, setPage] = useState(0); const [pageSvg, setPageSvg] = useState('');
  const [picked, setPicked] = useState<Picked | null>(null); const [removed, setRemoved] = useState<string[]>([]); const [pageContent, setPageContent] = useState<AssetContent | null>(null);
  const [selected, setSelected] = useState('');
  const [settings, setSettings] = useState(loadSettings); const [server, setServer] = useState(false); const [converter, setConverter] = useState<Converter>('browser');
  const [apiKey, setApiKey] = useState(''); const [instruction, setInstruction] = useState(''); const [aiOpen, setAiOpen] = useState(false);
  const [run, setRun] = useState<AbortController | null>(null); const [suggested, setSuggested] = useState<Suggested | null>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [drawn, setDrawn] = useState<ReadonlyMap<string, Box>>(new Map());
  const [widths, setWidths] = useState('1200');
  const file = useRef<HTMLInputElement>(null);
  const source = sources.find((item) => item.id === open);
  const layer = project.layers.find((item) => item.id === selected);
  const dom = useMemo(browserDom, []);

  /** Edits with the same key in quick succession, such as typing a name, become one undo step. */
  const typing = useRef({ key: '', at: 0 });
  const change = (next: (value: AssetProject) => AssetProject, key = '') => {
    try {
      setError(''); setNotice(''); const merge = Boolean(key) && typing.current.key === key && Date.now() - typing.current.at < 1000;
      typing.current = { key, at: Date.now() }; put(commit(latest.current, next(latest.current.present), merge));
    } catch (cause) { fail(cause); }
  };
  const edit = (id: string, patch: Partial<AssetLayer>, key = '') => change((value) => patchLayer(value, id, patch), key && `${id} ${key}`);
  const fail = (cause: unknown) => setError(cause instanceof Error ? t(cause.message) : String(cause));
  const step = (move: typeof undo) => { put(move(latest.current)); typing.current.key = ''; setWidths(latest.current.present.output.widths.join(', ')); };

  useEffect(() => { document.title = tr({ ja: '素材工房', en: 'Asset studio', 'zh-CN': '素材工坊' }); }, [language]);
  useEffect(() => {
    const check = () => { const next = loadSettings(); setSettings(next); void serverAvailable(next).then((ready) => { setServer((before) => { if (ready !== before) setConverter(ready ? 'server' : 'browser'); return ready; }); }); };
    check(); window.addEventListener('focus', check); return () => window.removeEventListener('focus', check);
  }, []);
  useEffect(() => receivePackage((next) => { setSources((current) => [...current, next]); setOpen(next.id); setPage(0); }, fail), []);
  useEffect(() => {
    if (project === saved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn);
  }, [project, saved]);
  useEffect(() => {
    if (!source) return;
    let live = true; setPageSvg(''); setPicked(null); setRemoved([]); setPageContent(null);
    source.page(page).then((svg) => { if (live) setPageSvg(svg); }, (cause) => { if (live) fail(cause); });
    return () => { live = false; };
  }, [source, page]);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z' || /^(INPUT|TEXTAREA)$/u.test((event.target as Element).tagName)) return;
      event.preventDefault(); step(event.shiftKey ? redo : undo);
    };
    window.addEventListener('keydown', keys); return () => window.removeEventListener('keydown', keys);
  }, []);

  const openFiles = async (files: File[]) => {
    setBusy(true); setError(''); setNotice('');
    for (const item of files) {
      try {
        if (/\.json$/iu.test(item.name)) {
          if (latest.current.present !== savedNow.current && !window.confirm(tr({ ja: '保存していない変更を破棄して開きますか？', en: 'Open it and discard unsaved changes?', 'zh-CN': '要放弃未保存的更改并打开吗？' }))) continue;
          const next = parseProject(await item.text(), dom);
          run?.abort(); put(startHistory(next)); setSaved(next); setWidths(next.output.widths.join(', ')); setSuggested(null); setSelected(''); setOpen('');
        } else {
          const next = await openSource(item, converter, settings);
          setSources((current) => [...current, next]); setOpen(next.id); setPage(0);
        }
      } catch (cause) { setError(`${item.name}: ${cause instanceof Error ? t(cause.message) : String(cause)}`); }
    }
    setBusy(false);
  };
  const add = () => {
    if (!picked || !source) return;
    const id = `layer-${crypto.randomUUID().slice(0, 8)}`;
    const { file: _file, page: _page, pageCount: _count, notes: _notes, ...record } = source;
    change((value) => addLayer({ ...value, sources: value.sources.some((item) => item.id === source.id) ? value.sources : [...value.sources, record] }, { id, name: picked.name, svg: picked.svg, visible: true, origin: 'source', sourceId: source.id, page: page + 1 }, dom, placeLike(value, picked.box, picked.page)));
    setSelected(id); setNotice(tr({ ja: '「{name}」をキャンバスに追加しました', en: 'Added “{name}” to the canvas', 'zh-CN': '已将“{name}”添加到画布' }, { name: picked.name }));
  };
  const addText = () => {
    const id = `layer-${crypto.randomUUID().slice(0, 8)}`; const words = tr({ ja: 'テキスト', en: 'Text', 'zh-CN': '文字' });
    change((value) => addLayer(value, { id, name: words, svg: textAsset(words, 48), visible: true, origin: 'person' }, dom)); setSelected(id);
  };
  const removeLayer = (id: string) => { change((value) => ({ ...value, layers: value.layers.filter((item) => item.id !== id) })); setSelected(''); };
  const saveProject = () => { saveBlob(new Blob([JSON.stringify(project)], { type: 'application/json' }), `${project.name || 'design'}.assets.json`); setSaved(project); };

  const localServer = !usesBrowserRuntime(settings.apiServerUrl);
  const aiProblem = settings.provider === 'codex-app-server' && !localServer || localServer && !server
    ? tr({ ja: 'サーバー未接続', en: 'No server connected', 'zh-CN': '未连接服务器' }) : '';
  const destination = settings.provider === 'codex-app-server' ? 'Codex' : (() => { try { return new URL(settings.endpoint).host; } catch { return settings.endpoint; } })();
  const propose = async () => {
    const abort = new AbortController(); const base = latest.current.present; setRun(abort); setError(''); setNotice(''); setSuggested(null);
    try {
      const answer = await requestProposals({ project: base, instruction, dom, signal: abort.signal, adapter: providerAdapter(settings, apiKey), image: async () => blobToDataUrl(await projectPng(base, Math.min(1600, base.width * 2), dom)) });
      if (answer.proposals.length) setSuggested({ ...answer, chosen: new Set(answer.proposals.map((item) => item.id)), after: true });
      else setNotice(tr({ ja: '使える提案がありませんでした', en: 'No usable proposals', 'zh-CN': '没有可用的建议' }));
    } catch (cause) { if (!abort.signal.aborted) fail(cause); } finally { setRun((current) => current === abort ? null : current); }
  };
  const chosen = suggested?.proposals.filter((item) => suggested.chosen.has(item.id)) ?? [];
  const preview = useMemo(() => suggested ? applyProposals(project, suggested.proposals.filter((item) => suggested.chosen.has(item.id)), dom) : null, [project, suggested, dom]);
  const accept = () => {
    if (!suggested) return;
    const { project: next, skipped } = applyProposals(latest.current.present, chosen, dom); const count = chosen.length - skipped.length;
    if (count) change(() => ({ ...next, aiRuns: [...next.aiRuns, { provider: suggested.provider, model: suggested.model, at: new Date().toISOString(), accepted: count }] }));
    setSuggested(null); setNotice(tr({ ja: '{count}件を反映しました', en: 'Applied {count}', 'zh-CN': '已应用 {count} 项' }, { count }));
  };
  const layerName = (id: string) => project.layers.find((item) => item.id === id)?.name ?? '—';
  const describe = (item: Proposal): [string, string] => {
    switch (item.action) {
      case 'text': return [tr({ ja: '文字', en: 'Text', 'zh-CN': '文字' }), `${item.before} → ${item.value}`];
      case 'recolour': return [tr({ ja: '色', en: 'Colour', 'zh-CN': '颜色' }), `${layerName(item.layerId)} ${item.before} → ${item.value}`];
      case 'move': return [tr({ ja: '移動', en: 'Move', 'zh-CN': '移动' }), `${layerName(item.layerId)} ${item.before.x}, ${item.before.y} → ${item.value.x}, ${item.value.y}`];
      case 'hide': return [tr({ ja: '隠す', en: 'Hide', 'zh-CN': '隐藏' }), layerName(item.layerId)];
      case 'front': return [tr({ ja: '最前面', en: 'To front', 'zh-CN': '置于顶层' }), layerName(item.layerId)];
      case 'add-text': return [tr({ ja: '追加', en: 'Add', 'zh-CN': '添加' }), item.value];
    }
  };

  const shown = suggested?.after && preview ? preview.project : project;
  const content = useMemo(() => layer ? describeAsset(layer.svg, dom) : null, [layer?.svg]);
  const kinds = useMemo(() => new Map(project.layers.map((item) => { const { texts, hasImage, hasVector } = describeAsset(item.svg, dom); return [item.id, hasVector ? Shapes : hasImage ? ImageIcon : texts.length ? Type : Shapes] as const; })), [project.layers]);
  const report = useMemo(() => outputReport(project, dom, suggested ? undefined : drawn), [project.layers, project.width, project.height, drawn, suggested]);
  const setSizes = (text: string) => { setWidths(text); const next = [...new Set(text.split(/[,、，\s]+/u).map(Number).filter((width) => Number.isInteger(width) && width >= 16 && width <= maxOutputWidth))].slice(0, 10); if (next.join() !== project.output.widths.join()) change((value) => ({ ...value, output: { ...value.output, widths: next } }), 'widths'); };
  const save = async () => { setBusy(true); setError(''); try { await exportProject({ ...project, name: project.name || 'design' }, dom); } catch (cause) { fail(cause); } setBusy(false); };
  const number = (label: string, value: number, set: (value: number) => void, min = 1) => <label>{label}<input type="number" value={Math.round(value * 10) / 10} min={min} onChange={(event) => { const next = Number(event.target.value); if (event.target.value !== '' && next >= min && Math.abs(next) <= 100_000) set(next); }} /></label>;

  const converterName = (value: string) => value === 'svg' ? tr({ ja: 'なし（SVG）', en: 'None (SVG)', 'zh-CN': '无（SVG）' }) : value.startsWith('server') ? tr({ ja: 'サーバー', en: 'Server', 'zh-CN': '服务器' }) : value.startsWith('extension') ? tr({ ja: '拡張機能', en: 'Extension', 'zh-CN': '扩展程序' }) : tr({ ja: 'ブラウザ', en: 'Browser', 'zh-CN': '浏览器' });
  const limits = !source || !pageContent || !documentTypes.test(source.name) ? ''
    : source.converter.startsWith('browser') && !/\.pdf$/iu.test(source.name) ? tr({ ja: '文字のみ。図・画像・元の配置はありません', en: 'Text only; no figures, images or original layout', 'zh-CN': '仅文字，不含图形、图片和原始版式' })
      : pageContent.texts.length ? '' : pageContent.hasImage && pageContent.colours.length < 2 ? tr({ ja: 'ページは画像。文字と図形は取り出せません', en: 'Pages are pictures; text and shapes are not separate', 'zh-CN': '页面为图片，无法提取文字和图形' })
        : pageContent.hasVector ? tr({ ja: '文字は図形になっています。書き換えられません', en: 'Text is drawn as shapes and cannot be rewritten', 'zh-CN': '文字已转为图形，无法改写' }) : '';
  const converting = <div className="ast-field">{tr({ ja: '文書の変換', en: 'Convert documents with', 'zh-CN': '文档转换' })}<div className="ast-segment" role="group" data-testid="asset-converter">
    <button aria-pressed={converter === 'browser'} onClick={() => setConverter('browser')}>{tr({ ja: 'このブラウザ', en: 'This browser', 'zh-CN': '此浏览器' })}</button>
    <button aria-pressed={converter === 'server'} disabled={!server} onClick={() => setConverter('server')}>{server ? tr({ ja: 'サーバー', en: 'Server', 'zh-CN': '服务器' }) : tr({ ja: 'サーバー未接続', en: 'No server connected', 'zh-CN': '未连接服务器' })}</button>
  </div></div>;
  const openButton = (primary = false) => <button className={primary ? 'ast-primary' : ''} disabled={busy} onClick={() => file.current?.click()}><FolderOpen size={15} />{tr({ ja: 'ファイルを開く', en: 'Open files', 'zh-CN': '打开文件' })}</button>;
  const started = sources.length > 0 || project.layers.length > 0 || project !== saved;

  return <div className="ast-shell" data-testid="asset-studio" aria-busy={busy}>
    <header>
      <span className="brand-mark"><ScanLine size={16} /></span><h1>{tr({ ja: '素材工房', en: 'Asset studio', 'zh-CN': '素材工坊' })}</h1>
      {started && <>
        <button className="ast-icon" aria-label={tr({ ja: '元に戻す', en: 'Undo', 'zh-CN': '撤销' })} disabled={!history.past.length} onClick={() => step(undo)}><Undo2 size={16} /></button>
        <button className="ast-icon" aria-label={tr({ ja: 'やり直す', en: 'Redo', 'zh-CN': '重做' })} disabled={!history.future.length} onClick={() => step(redo)}><Redo2 size={16} /></button>
        {openButton()}
        <button disabled={project === saved} onClick={saveProject}><Save size={15} />{tr({ ja: '保存', en: 'Save', 'zh-CN': '保存' })}</button>
      </>}
    </header>
    <input ref={file} className="visually-hidden" type="file" multiple accept={`${accepted},.json`} data-testid="asset-file" onChange={(event) => { const files = [...event.target.files ?? []]; event.target.value = ''; if (files.length) void openFiles(files); }} />
    {error && <p className="ast-note" role="alert">{error}</p>}
    {notice && <p className="ast-note is-ok" role="status">{notice}</p>}
    {!started ? <main className="ast-empty">{openButton(true)}{converting}</main> : <main className={source ? 'is-source' : ''}>
      <nav>
        <ul>
          <li><button aria-current={!source} onClick={() => { if (!source) setSelected(''); setOpen(''); }}><LayoutTemplate size={15} /><span>{tr({ ja: 'キャンバス', en: 'Canvas', 'zh-CN': '画布' })}</span></button></li>
          {sources.map((item) => <li key={item.id}><button aria-current={open === item.id} onClick={() => { setOpen(item.id); setPage(0); }}><FolderOpen size={15} /><span title={item.name}>{item.name}</span>{item.converter !== 'svg' && <i>{converterName(item.converter)}</i>}</button></li>)}
          {project.sources.filter((item) => !sources.some((opened) => opened.sha256 === item.sha256)).map((item) => <li key={item.id}><button disabled><FolderOpen size={15} /><span title={item.url ?? item.sha256}>{item.name}</span><i>{tr({ ja: '未読込', en: 'Not open', 'zh-CN': '未打开' })}</i></button></li>)}
        </ul>
        <h2>{tr({ ja: 'レイヤー', en: 'Layers', 'zh-CN': '图层' })} <span>{project.layers.length}</span></h2>
        <ul data-testid="asset-layers">{[...project.layers].reverse().map((item) => { const Kind = kinds.get(item.id)!; const at = project.layers.indexOf(item); return <li key={item.id} className={selected === item.id ? 'is-selected' : ''}>
          <button className="ast-icon" aria-label={`${item.name}: ${item.visible ? tr({ ja: '隠す', en: 'Hide', 'zh-CN': '隐藏' }) : tr({ ja: '表示する', en: 'Show', 'zh-CN': '显示' })}`} onClick={() => edit(item.id, { visible: !item.visible })}>{item.visible ? <Eye size={15} /> : <EyeOff size={15} />}</button>
          <button aria-pressed={selected === item.id} onClick={() => { setSelected(item.id); setOpen(''); }}><Kind size={14} /><span>{item.name}</span>{(item.origin === 'ai' || item.aiEdited) && <i>AI</i>}</button>
          {selected === item.id && <><button className="ast-icon" aria-label={tr({ ja: '前面へ', en: 'Bring forward', 'zh-CN': '上移一层' })} disabled={at === project.layers.length - 1} onClick={() => change((value) => reorder(value, item.id, at + 1))}><ArrowUp size={15} /></button>
            <button className="ast-icon" aria-label={tr({ ja: '背面へ', en: 'Send backward', 'zh-CN': '下移一层' })} disabled={at === 0} onClick={() => change((value) => reorder(value, item.id, at - 1))}><ArrowDown size={15} /></button></>}
        </li>; })}</ul>
        <button onClick={() => { addText(); setOpen(''); }}><Plus size={14} />{tr({ ja: '文字を追加', en: 'Add text', 'zh-CN': '添加文字' })}</button>
      </nav>
      <section className="ast-view" onPointerDown={(event) => { if (event.target === event.currentTarget) setSelected(''); }}>
        {source ? pageSvg && <SourceView svg={pageSvg} onReady={(items, found) => { setRemoved(items); setPageContent(found); }} onPick={setPicked} onError={fail} />
          : <CanvasView project={shown} selected={selected} onSelect={setSelected} onMeasure={setDrawn} onRemove={removeLayer} onMove={(id, x, y) => edit(id, { x, y }, 'move')} />}
      </section>
      {source ? <aside>
        <h2>{source.name}</h2>
        {source.pageCount > 1 && <label className="ast-field">{tr({ ja: 'ページ', en: 'Page', 'zh-CN': '页' })}<select value={page} onChange={(event) => setPage(Number(event.target.value))}>{Array.from({ length: source.pageCount }, (_, index) => <option key={index} value={index}>{index + 1} / {source.pageCount}</option>)}</select></label>}
        <dl><dt>{tr({ ja: '変換', en: 'Conversion', 'zh-CN': '转换' })}</dt><dd data-testid="asset-converted-by">{converterName(source.converter)}</dd>{picked && <><dt>{tr({ ja: '選択', en: 'Selected', 'zh-CN': '已选' })}</dt><dd>{picked.name}</dd></>}</dl>
        {source.url && <dl><dt>{tr({ ja: 'ページ', en: 'Page', 'zh-CN': '页面' })}</dt><dd>{source.url}</dd><dt>{tr({ ja: '取得', en: 'Taken', 'zh-CN': '获取时间' })}</dt><dd>{new Date(source.capturedAt!).toLocaleString(language)}</dd></dl>}
        {source.missing && source.missing.length > 0 && <p className="ast-note" data-testid="asset-missing">{tr({ ja: '足りないもの', en: 'Missing', 'zh-CN': '缺少的内容' })}: {source.missing.join(', ')}</p>}
        {limits && <p className="ast-note" data-testid="asset-limits">{limits}</p>}
        {removed.length > 0 && <p className="ast-note">{tr({ ja: '外した要素', en: 'Removed', 'zh-CN': '已移除' })}: {removed.join(', ')}</p>}
        {source.notes.length > 0 && <details><summary>{tr({ ja: '変換の注意', en: 'Conversion notes', 'zh-CN': '转换说明' })} {source.notes.length}</summary>{source.notes.slice(0, 20).map((note) => <p key={note}>{t(note)}</p>)}</details>}
        <button className="ast-primary" disabled={!picked} onClick={add}><Plus size={15} />{tr({ ja: 'キャンバスに追加', en: 'Add to canvas', 'zh-CN': '添加到画布' })}</button>
        {converting}
      </aside> : <aside>
        {layer && content ? <section>
          <h2><input aria-label={tr({ ja: 'レイヤー名', en: 'Layer name', 'zh-CN': '图层名称' })} value={layer.name} maxLength={200} onChange={(event) => edit(layer.id, { name: event.target.value }, 'name')} /><button className="ast-icon" aria-label={tr({ ja: 'レイヤーを削除', en: 'Delete layer', 'zh-CN': '删除图层' })} onClick={() => removeLayer(layer.id)}><Trash2 size={15} /></button></h2>
          <div className="ast-grid">{number('X', layer.x, (x) => edit(layer.id, { x }, 'x'), -100_000)}{number('Y', layer.y, (y) => edit(layer.id, { y }, 'y'), -100_000)}{number(tr({ ja: '幅', en: 'Width', 'zh-CN': '宽' }), layer.width, (width) => edit(layer.id, { width, height: layer.height * width / layer.width }, 'width'))}</div>
          {content.texts.length > 0 && <div className="ast-texts">{content.texts.slice(0, 100).map((words, index) => <label className="ast-field" key={index}>{tr({ ja: '文字', en: 'Text', 'zh-CN': '文字' })}{content.texts.length > 1 ? ` ${index + 1}` : ''}<input defaultValue={words} key={words} maxLength={assetLimits.textCharacters} onBlur={(event) => { const value = event.target.value; if (value.trim() && value !== words) change((current) => patchLayer(current, layer.id, { svg: replaceText(layer.svg, index, value, dom), ...(layer.name === words ? { name: value.slice(0, 200) } : {}) })); else event.target.value = words; }} onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur(); }} /></label>)}</div>}
          {content.colours.length > 0 && <div className="ast-field">{tr({ ja: '色', en: 'Colours', 'zh-CN': '颜色' })}<div className="ast-swatches">{content.colours.slice(0, 24).map((colour) => <Swatch key={colour} value={colour} label={colour} onChange={(to) => edit(layer.id, { svg: recolour(layer.svg, colour, to, dom) })} />)}</div></div>}
        </section> : <section>
          <h2>{tr({ ja: 'キャンバス', en: 'Canvas', 'zh-CN': '画布' })}</h2>
          <div className="ast-grid">{number(tr({ ja: '幅', en: 'Width', 'zh-CN': '宽' }), project.width, (width) => { if (width <= maxOutputWidth) change((value) => ({ ...value, width }), 'canvas width'); })}{number(tr({ ja: '高さ', en: 'Height', 'zh-CN': '高' }), project.height, (height) => { if (height <= maxOutputWidth) change((value) => ({ ...value, height }), 'canvas height'); })}<div className="ast-field">{tr({ ja: '背景', en: 'Background', 'zh-CN': '背景' })}<Swatch value={project.background || '#ffffff'} label={tr({ ja: '背景', en: 'Background', 'zh-CN': '背景' })} onChange={(background) => change((value) => ({ ...value, background }))} /></div></div>
        </section>}
        <details open={aiOpen} onToggle={(event) => setAiOpen(event.currentTarget.open)} data-testid="asset-ai">
          <summary><Sparkles size={14} />{tr({ ja: 'AIの提案', en: 'AI proposals', 'zh-CN': 'AI 建议' })}{aiProblem && <i>{aiProblem}</i>}</summary>
          {!aiProblem && !suggested && <>
            <label className="ast-field">{tr({ ja: '目的', en: 'Goal', 'zh-CN': '目标' })}<textarea value={instruction} maxLength={proposalLimits.instruction} rows={3} onChange={(event) => setInstruction(event.target.value)} /></label>
            {settings.provider !== 'codex-app-server' && <label className="ast-field">{tr({ ja: 'APIキー（保存しません）', en: 'API key (not stored)', 'zh-CN': 'API 密钥（不保存）' })}<input type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} /></label>}
            <dl><dt>{tr({ ja: '送信先', en: 'Sent to', 'zh-CN': '发送至' })}</dt><dd>{destination} · {requestModel(settings)}</dd><dt>{tr({ ja: '送る内容', en: 'What is sent', 'zh-CN': '发送内容' })}</dt><dd>{tr({ ja: 'キャンバスの画像、レイヤーの位置と色、目的', en: 'Canvas picture, layer places and colours, goal', 'zh-CN': '画布图片、图层位置和颜色、目标' })}{project.layers.length > proposalLimits.layers ? ` (${proposalLimits.layers}/${project.layers.length})` : ''}</dd></dl>
            {run ? <button onClick={() => { run.abort(); setRun(null); }}>{tr({ ja: 'やめる', en: 'Cancel', 'zh-CN': '取消' })}</button> : <button disabled={instruction.trim().length < 2 || !project.layers.length || missingApiKey(settings, apiKey)} onClick={() => void propose()}><Sparkles size={14} />{tr({ ja: '提案をもらう', en: 'Get proposals', 'zh-CN': '获取建议' })}</button>}
          </>}
          {suggested && <>
            <div className="ast-segment" role="group">{([false, true] as const).map((after) => <button key={String(after)} aria-pressed={suggested.after === after} onClick={() => setSuggested({ ...suggested, after })}>{after ? tr({ ja: '適用後', en: 'After', 'zh-CN': '应用后' }) : tr({ ja: '今', en: 'Now', 'zh-CN': '当前' })}</button>)}</div>
            <ul data-testid="asset-proposals">{suggested.proposals.map((item) => { const [what, detail] = describe(item); return <li key={item.id}><label><input type="checkbox" checked={suggested.chosen.has(item.id)} onChange={(event) => { const next = new Set(suggested.chosen); if (event.target.checked) next.add(item.id); else next.delete(item.id); setSuggested({ ...suggested, chosen: next }); }} /><b>{what}</b><span>{detail}</span></label>{preview?.skipped.includes(item.id) && <i>{tr({ ja: '編集済みのため対象外', en: 'Skipped: edited since', 'zh-CN': '已编辑，跳过' })}</i>}</li>; })}</ul>
            {suggested.unusable > 0 && <p className="ast-note">{tr({ ja: '使えない提案 {count}件', en: '{count} unusable', 'zh-CN': '{count} 项不可用' }, { count: suggested.unusable })}</p>}
            <div className="ast-tools"><button disabled={!chosen.length} onClick={accept}>{tr({ ja: '{count}件を反映', en: 'Apply {count}', 'zh-CN': '应用 {count} 项' }, { count: chosen.length })}</button><button onClick={() => setSuggested(null)}>{tr({ ja: 'すべて見送る', en: 'Discard all', 'zh-CN': '全部放弃' })}</button></div>
          </>}
        </details>
        <section>
          <h2>{tr({ ja: '書き出し', en: 'Export', 'zh-CN': '导出' })}</h2>
          <label className="ast-field">{tr({ ja: 'ファイル名', en: 'File name', 'zh-CN': '文件名' })}<input value={project.name} maxLength={100} onChange={(event) => change((value) => ({ ...value, name: event.target.value.replace(/[\\/:*?"<>|]/gu, '-') }), 'file name')} /></label>
          <div className="ast-grid">
            <label>{tr({ ja: '形式', en: 'Format', 'zh-CN': '格式' })}<select value={project.output.format} onChange={(event) => change((value) => ({ ...value, output: { ...value.output, format: event.target.value as 'svg' } }))} data-testid="asset-format"><option value="svg">SVG</option><option value="png">PNG</option><option value="pdf">PDF</option><option disabled>{tr({ ja: 'PPTX（未対応）', en: 'PPTX (not supported)', 'zh-CN': 'PPTX（不支持）' })}</option></select></label>
            <label>{tr({ ja: '幅（px）', en: 'Widths (px)', 'zh-CN': '宽度（px）' })}<input value={widths} inputMode="numeric" placeholder="1200, 600" aria-invalid={!project.output.widths.length} onChange={(event) => setSizes(event.target.value)} data-testid="asset-widths" /></label>
          </div>
          <dl data-testid="asset-report">
            <dt>{tr({ ja: 'サイズ', en: 'Sizes', 'zh-CN': '尺寸' })}</dt><dd>{project.output.widths.map((width) => `${width}×${Math.round(width * project.height / project.width)}`).join(', ') || '—'}</dd>
            <dt>{tr({ ja: '文字', en: 'Text', 'zh-CN': '文字' })}</dt><dd>{!report.texts ? tr({ ja: 'なし', en: 'None', 'zh-CN': '无' }) : project.output.format === 'svg' ? tr({ ja: '編集できる（{count}か所）', en: 'Editable ({count})', 'zh-CN': '可编辑（{count} 处）' }, { count: report.texts }) : tr({ ja: '画像になる（編集不可）', en: 'Becomes a picture (not editable)', 'zh-CN': '转为图片（不可编辑）' })}</dd>
            {report.cut.length > 0 && <><dt>{tr({ ja: '枠で切れる', en: 'Cut by frame', 'zh-CN': '被边框裁切' })}</dt><dd>{report.cut.join(', ')}</dd></>}
            {report.outside.length > 0 && <><dt>{tr({ ja: '枠の外', en: 'Outside frame', 'zh-CN': '画框外' })}</dt><dd>{report.outside.join(', ')}</dd></>}
            {report.hidden.length > 0 && <><dt>{tr({ ja: '非表示', en: 'Hidden', 'zh-CN': '隐藏' })}</dt><dd>{report.hidden.join(', ')}</dd></>}
          </dl>
          <button className="ast-primary" disabled={busy || !project.layers.length || !project.output.widths.length} onClick={() => void save()}><Download size={15} />{tr({ ja: '書き出す', en: 'Export', 'zh-CN': '导出' })}</button>
        </section>
      </aside>}
    </main>}
  </div>;
}

/** A colour well that commits once, when the picker closes, so one choice is one undo step. */
function Swatch({ value, label, onChange }: { value: string; label: string; onChange: (value: string) => void }) {
  const input = useRef<HTMLInputElement>(null); const latest = useRef(onChange); latest.current = onChange;
  useEffect(() => { const element = input.current!; const done = () => { if (element.value !== value) latest.current(element.value); }; element.value = value; element.addEventListener('change', done); return () => element.removeEventListener('change', done); }, [value]);
  return <input ref={input} type="color" defaultValue={value} aria-label={label} title={label} />;
}
