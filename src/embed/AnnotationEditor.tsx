import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Check, CircleAlert, MousePointer2, Square, Trash2, ZoomIn, ZoomOut } from 'lucide-react';
import { moveBox } from '../annotationEditing';
import PageSurface, { type SurfaceTool } from '../components/PageSurface';
import { kindNames, needsReview, paperBlockColors } from '../paperOcrTypes';
import { withBox } from '../shapes';
import type { NormalizedTextBox } from '../types';
import { confirmAnnotation, conflicts, edit, isSettled, needsPlacement, resolveConflict, saveRequest, sessionLimits, settleEdits, visibleAnnotations, type AnnotationSession, type Edits, type SaveRequest, type SaveResult, type SessionAnnotation } from './session';
import './annotation-editor.css';

type Language = 'ja' | 'en' | 'zh-CN';
const words = {
  select: { ja: '選択', en: 'Select', 'zh-CN': '选择' }, rectangle: { ja: '範囲', en: 'Rectangle', 'zh-CN': '矩形' },
  zoomIn: { ja: '拡大', en: 'Zoom in', 'zh-CN': '放大' }, zoomOut: { ja: '縮小', en: 'Zoom out', 'zh-CN': '缩小' },
  save: { ja: '保存', en: 'Save', 'zh-CN': '保存' }, saving: { ja: '保存中', en: 'Saving', 'zh-CN': '保存中' },
  label: { ja: 'ラベル', en: 'Label', 'zh-CN': '标签' }, note: { ja: 'メモ', en: 'Note', 'zh-CN': '备注' },
  confirm: { ja: '確定', en: 'Confirm', 'zh-CN': '确认' }, remove: { ja: '削除', en: 'Remove', 'zh-CN': '删除' },
  review: { ja: '要確認', en: 'Review', 'zh-CN': '待审核' }, placement: { ja: '位置を確認', en: 'Check position', 'zh-CN': '检查位置' },
  annotations: { ja: '注釈', en: 'Annotations', 'zh-CN': '注释' }, created: { ja: '新しい注釈', en: 'New annotation', 'zh-CN': '新注释' },
  conflict: { ja: '編集中に、保存済みの内容が変わりました', en: 'The saved version changed while you were editing', 'zh-CN': '编辑期间，已保存的内容发生了更改' },
  mine: { ja: '自分の編集を残す', en: 'Keep mine', 'zh-CN': '保留我的' }, theirs: { ja: '保存済みに戻す', en: 'Use the saved one', 'zh-CN': '使用已保存的' },
  layout: { ja: 'ページの表示が変わったため、保存しませんでした', en: 'Not saved: the page is displayed differently now', 'zh-CN': '未保存：页面显示已更改' },
  failed: { ja: '保存できませんでした。編集内容は残っています', en: 'Could not save. Your changes are still here', 'zh-CN': '无法保存，您的编辑仍然保留' },
} satisfies Record<string, Record<Language, string>>;

export type AnnotationEditorProps = {
  session: AnnotationSession;
  language?: Language;
  /** Stores the changes and answers with the saved state. The editor keeps unsaved work until the answer is `saved`. */
  onSave: (request: SaveRequest) => Promise<SaveResult>;
  onSelect?: (annotation: SessionAnnotation | null) => void;
  /** Number of unsaved changes, for example to warn before the host page closes. */
  onDirtyChange?: (unsaved: number) => void;
};

/** One page with its annotations, for use inside another application. It needs no model, no API key and no Astra server. */
export default function AnnotationEditor({ session: hostSession, language = 'en', onSave, onSelect, onDirtyChange }: AnnotationEditorProps) {
  const [local, setLocal] = useState({ session: hostSession, edits: {} as Edits });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [tool, setTool] = useState<SurfaceTool>('select');
  const [zoom, setZoom] = useState(1);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<'layout' | 'failed' | null>(null);
  const rootRef = useRef<HTMLElement>(null);
  const hasFocus = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const pending = useRef<{ key: string; id: string } | null>(null);
  const mounted = useRef(true);
  const say = (name: keyof typeof words) => words[name][language];

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // When the focused control disappears or is disabled, such as Remove or Save, the keyboard stays in the editor.
  useEffect(() => {
    const active = document.activeElement;
    if (hasFocus.current && (!active || active === document.body || active.matches(':disabled'))) rootRef.current?.focus({ preventScroll: true });
  });
  // A new revision from the host replaces the saved state; unsaved edits stay on top of it. An older one is ignored.
  useEffect(() => setLocal((current) => {
    const identity = (value: AnnotationSession) => `${value.documentId}\n${value.page.sourceHash}\n${value.page.pageNumber}\n${value.page.layoutHash}`;
    if (identity(current.session) !== identity(hostSession)) return { session: hostSession, edits: {} };
    if (hostSession.revision < current.session.revision) return current;
    return { session: hostSession, edits: settleEdits(hostSession, current.edits) };
  }), [hostSession]);

  const { session, edits } = local; const { page, capabilities } = session;
  const annotations = useMemo(() => visibleAnnotations(session, edits), [session, edits]);
  const shown = annotations.map((item) => needsPlacement(item, page) ? { ...item, uncertain: true } : item);
  const conflicting = conflicts(session, edits);
  const unsaved = Object.keys(edits).length;
  const editable = (item: SessionAnnotation) => Boolean(capabilities.edit && !item.locked);
  const selected = annotations.find((item) => item.id === selectedId) ?? null;
  useEffect(() => { onDirtyChange?.(unsaved); }, [unsaved]);

  const change = (id: string, annotation: SessionAnnotation | null) => { setProblem(null); setLocal((current) => ({ ...current, edits: edit(current.edits, current.session, id, annotation) })); };
  const update = (item: SessionAnnotation, patch: Partial<SessionAnnotation>) => change(item.id, { ...item, ...patch, editedByHuman: true });
  const select = (item: SessionAnnotation | null) => {
    setSelectedId(item?.id ?? null); onSelect?.(item);
    if (item) requestAnimationFrame(() => [...listRef.current?.children ?? []].find((node) => (node as HTMLElement).dataset.annotation === item.id)?.scrollIntoView({ block: 'nearest' }));
  };
  const remove = (item: SessionAnnotation) => { change(item.id, null); if (selectedId === item.id) select(null); };
  const create = (bbox: NormalizedTextBox) => {
    const item: SessionAnnotation = { id: `manual-${crypto.randomUUID()}`, type: 'region', bbox, label: say('created'), note: '', extractedText: '', latex: null, uncertain: false, uncertaintyReason: '', provisional: false, editedByHuman: true, source: 'manual', layoutHash: page.layoutHash };
    change(item.id, item); setTool('select'); select(item);
  };
  const save = async () => {
    if (saving || !unsaved || conflicting.length) return;
    // Pressing Save again after a lost answer sends the same request id, so the host can recognise the repeat.
    const key = JSON.stringify([session.revision, page.layoutHash, edits]);
    if (pending.current?.key !== key) pending.current = { key, id: crypto.randomUUID() };
    setSaving(true); setProblem(null);
    let result: SaveResult | null = null;
    try { result = await onSave(saveRequest(session, edits, pending.current.id)); } catch { /* shown below; the edits are kept */ }
    if (!mounted.current) return;
    setSaving(false);
    if (result?.status === 'saved') {
      const { revision, annotations: stored } = result;
      setLocal((current) => {
        if (current.session.page.layoutHash !== page.layoutHash || current.session.documentId !== session.documentId || revision < current.session.revision) return current;
        // Anything typed while the save was running starts from what was just stored.
        const next = { ...current.session, revision, annotations: stored };
        const later = Object.fromEntries(Object.entries(current.edits).filter(([id, mine]) => mine.annotation !== edits[id]?.annotation || !edits[id]).map(([id, mine]) => [id, edits[id] ? { ...mine, base: edits[id].annotation } : mine]));
        return { session: next, edits: settleEdits(next, later) };
      });
    } else if (result?.status === 'conflict') {
      const theirs = result.session;
      if (theirs.page.layoutHash !== page.layoutHash) setProblem('layout');
      else setLocal((current) => ({ session: theirs, edits: settleEdits(theirs, current.edits) }));
    } else setProblem(result?.reason === 'different_layout' ? 'layout' : 'failed');
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void save(); return; }
    if ((event.target as HTMLElement).closest('input, textarea') || event.metaKey || event.ctrlKey || event.altKey) return;
    const nudge = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (event.key === 'Escape') { if (tool !== 'select') setTool('select'); else select(null); }
    else if (selected && !selected.link && editable(selected) && event.shiftKey && nudge) update(withBox(selected, moveBox(selected.bbox, nudge[0]! * .005, nudge[1]! * .005)), {});
    else if (selected && editable(selected) && (event.key === 'Delete' || event.key === 'Backspace')) remove(selected);
    else if (event.key.toLowerCase() === 'j' || event.key.toLowerCase() === 'k') {
      if (!annotations.length) return;
      const at = annotations.findIndex((item) => item.id === selectedId); const by = event.key.toLowerCase() === 'j' ? 1 : -1;
      select(annotations[at < 0 ? 0 : (at + by + annotations.length) % annotations.length]!);
    } else return;
    event.preventDefault();
  };

  return <section ref={rootRef} tabIndex={-1} className="astra-editor" aria-label={session.title} onKeyDown={onKeyDown} onFocus={() => { hasFocus.current = true; }} onBlur={(event) => { hasFocus.current = event.currentTarget.contains(event.relatedTarget); }}>
    <div className="astra-editor-bar" role="toolbar" aria-label={say('annotations')}>
      {capabilities.edit && <>
        <button type="button" aria-pressed={tool === 'select'} aria-label={say('select')} title={say('select')} onClick={() => setTool('select')}><MousePointer2 size={15} /></button>
        <button type="button" aria-pressed={tool === 'rectangle'} aria-label={say('rectangle')} title={say('rectangle')} onClick={() => setTool('rectangle')}><Square size={15} /></button>
      </>}
      <button type="button" aria-label={say('zoomOut')} title={say('zoomOut')} onClick={() => setZoom((value) => Math.max(.6, value - .2))}><ZoomOut size={15} /></button>
      <button type="button" aria-label={say('zoomIn')} title={say('zoomIn')} onClick={() => setZoom((value) => Math.min(3, value + .2))}><ZoomIn size={15} /></button>
      <span className="astra-editor-status" role="status">{problem && <><CircleAlert size={14} />{say(problem)}</>}</span>
      {(capabilities.edit || capabilities.review) && <button type="button" className="is-primary" disabled={saving || !unsaved || conflicting.length > 0} onClick={() => void save()}>{saving ? say('saving') : say('save')}{unsaved > 0 && <b>{unsaved}</b>}</button>}
    </div>
    <div className="astra-editor-page">
      <PageSurface key={page.layoutHash} image={session.image} alt={`${session.title} ${page.pageNumber}`} width={page.width} height={page.height} blocks={shown} selectedId={selectedId} hoveredId={hoveredId} tool={tool} editable={tool === 'select' && selected ? editable(selected) : Boolean(capabilities.edit)} zoom={zoom} fit="width" language={language}
        onSelect={(block) => select(annotations.find((item) => item.id === block.id) ?? null)} onHover={setHoveredId} onDrawStart={() => select(null)} onCreate={create}
        onMove={(id, bbox) => { const item = annotations.find((candidate) => candidate.id === id); if (item) update(withBox(item, bbox), { ...(needsPlacement(item, page) ? { layoutHash: page.layoutHash } : {}) }); }} />
    </div>
    <div className="astra-editor-list" ref={listRef} aria-label={say('annotations')}>
      {annotations.map((item, index) => {
        const open = item.id === selectedId; const clash = conflicting.includes(item.id); const reposition = needsPlacement(item, page);
        return <article key={item.id} data-annotation={item.id} className={`${open ? 'is-open' : ''}${isSettled(item, page) ? '' : ' needs-review'}`} style={{ borderLeftColor: paperBlockColors[item.type] }} onMouseEnter={() => setHoveredId(item.id)} onMouseLeave={() => setHoveredId(null)}>
          <button type="button" className="astra-editor-title" aria-expanded={open} onClick={() => select(open ? null : item)}><b>{index + 1}</b><span>{item.label || kindNames[item.type][language]}</span>{!isSettled(item, page) && <em>{say(reposition ? 'placement' : 'review')}</em>}</button>
          {open && editable(item) ? <>
            <label>{say('label')}<input value={item.label ?? ''} maxLength={sessionLimits.label} onChange={(event) => update(item, { label: event.target.value })} /></label>
            <label>{say('note')}<textarea value={item.note ?? ''} maxLength={sessionLimits.note} rows={2} onChange={(event) => update(item, { note: event.target.value })} /></label>
          </> : item.note && <p>{item.note}</p>}
          {open && item.extractedText && <blockquote>{item.extractedText}</blockquote>}
          {(needsReview(item) || reposition) && item.uncertaintyReason && <p>{item.uncertaintyReason}</p>}
          {clash && <div role="alert" className="astra-editor-conflict"><p>{say('conflict')}</p><button type="button" onClick={() => setLocal((current) => ({ ...current, edits: resolveConflict(current.session, current.edits, item.id, 'mine') }))}>{say('mine')}</button><button type="button" onClick={() => setLocal((current) => ({ ...current, edits: resolveConflict(current.session, current.edits, item.id, 'theirs') }))}>{say('theirs')}</button></div>}
          {!clash && !item.locked && (capabilities.edit || capabilities.review) && (open || !isSettled(item, page)) && <div className="astra-editor-actions">
            {!isSettled(item, page) && <button type="button" onClick={() => change(item.id, confirmAnnotation(item, page))}><Check size={13} />{say('confirm')}</button>}
            {(capabilities.edit || !isSettled(item, page)) && <button type="button" onClick={() => remove(item)}><Trash2 size={13} />{say('remove')}</button>}
          </div>}
        </article>;
      })}
      {conflicting.filter((id) => !annotations.some((item) => item.id === id)).map((id) => <article key={id} data-annotation={id}><div role="alert" className="astra-editor-conflict"><p>{say('conflict')}</p><button type="button" onClick={() => setLocal((current) => ({ ...current, edits: resolveConflict(current.session, current.edits, id, 'mine') }))}>{say('mine')}</button><button type="button" onClick={() => setLocal((current) => ({ ...current, edits: resolveConflict(current.session, current.edits, id, 'theirs') }))}>{say('theirs')}</button></div></article>)}
    </div>
  </section>;
}
