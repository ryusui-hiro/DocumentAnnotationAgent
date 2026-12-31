import { useRef, useState } from 'react';
import type { LibraryEntry } from '../desktopLibrary';
import { tr } from '../i18n';
import './DesktopLibrary.css';

interface Props {
  entries: LibraryEntry[];
  openIds: string[];
  disabled: boolean;
  instruction: string;
  provider: string;
  canRun: boolean;
  onOpen: (entry: LibraryEntry) => void;
  onDelete: (entry: LibraryEntry) => void;
  onCollect: (entries:LibraryEntry[]) => void;
  onRun: (entries: LibraryEntry[], resume:boolean) => void;
}
type Confirmation = { kind: 'run' } | { kind: 'delete'; entry: LibraryEntry };

const scopeText = (files: number, pages: number) => tr({
  ja: '{files}件 / {pages}ページ',
  en: `{files} ${files === 1 ? 'file' : 'files'} / {pages} ${pages === 1 ? 'page' : 'pages'}`,
  'zh-CN': '{files} 个文件 / {pages} 页',
}, { files, pages });
const annotationText = (entry: LibraryEntry) => {
  const count = entry.pages.reduce((sum, page) => sum + page.blocks.length, 0);
  return tr({ ja: '注釈{count}件', en: `{count} ${count === 1 ? 'annotation' : 'annotations'}`, 'zh-CN': '{count} 条标注' }, { count });
};
const dateText = (time: number) => new Date(time).toLocaleString(
  tr({ ja: 'ja-JP', en: 'en-US', 'zh-CN': 'zh-CN' }), { dateStyle: 'medium', timeStyle: 'short' });

export function DesktopLibrary({ entries, openIds, disabled, instruction, provider, canRun, onOpen, onDelete, onRun, onCollect }: Props) {
  const [resume, setResume] = useState(true);
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);

  const sorted = [...entries].sort((a, b) => b.updatedAt - a.updatedAt);
  const selected = sorted.filter((entry) => selectedIds.has(entry.id));
  const allSelected = sorted.length > 0 && selected.length === sorted.length;
  const scope = scopeText(selected.length, selected.reduce((sum, entry) => sum + entry.pageCount, 0));
  const runnable = canRun && !disabled && selected.length > 0;
  const deletable = (entry: LibraryEntry) => !disabled && !openIds.includes(entry.id);
  const confirmable = confirmation?.kind === 'delete' ? deletable(confirmation.entry) : runnable;

  // A selection and a decision to rerun completed pages apply to one visit only.
  const open = () => {
    setSelectedIds(new Set()); setResume(true); setConfirmation(null);
    dialog.current?.showModal();
  };
  const close = () => dialog.current?.close();
  const ask = (next: Confirmation, trigger: HTMLElement) => { returnFocus.current = trigger; setConfirmation(next); };
  const back = () => {
    setConfirmation(null);
    requestAnimationFrame(() => (returnFocus.current?.isConnected ? returnFocus.current : closeButton.current)?.focus());
  };
  const toggle = (id: string) => setSelectedIds((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const confirm = () => {
    if (!confirmation || !confirmable) return;
    if (confirmation.kind === 'delete') { onDelete(confirmation.entry); back(); return; }
    onRun(selected, resume);
    setSelectedIds(new Set());
    close();
  };

  return <>
    <button type="button" className="desktop-library-trigger" aria-haspopup="dialog" onClick={open}>
      {tr({ ja: '保存した文書', en: 'Saved documents', 'zh-CN': '已保存的文档' })}
    </button>
    <dialog ref={dialog} className="desktop-library" aria-labelledby="desktop-library-title" onClose={() => setConfirmation(null)} onKeyDown={event => event.stopPropagation()}
      onCancel={(event) => { if (confirmation) { event.preventDefault(); back(); } }}>
      <header>
        <h2 id="desktop-library-title">{tr({ ja: '保存した文書', en: 'Saved documents', 'zh-CN': '已保存的文档' })}</h2>
        <button ref={closeButton} type="button" onClick={close}>{tr({ ja: '閉じる', en: 'Close', 'zh-CN': '关闭' })}</button>
      </header>

      <div className="desktop-library-main" hidden={confirmation !== null}>
        {sorted.length === 0
          ? <p className="desktop-library-empty">{tr({ ja: '保存した文書はありません。', en: 'No saved documents.', 'zh-CN': '没有已保存的文档。' })}</p>
          : <>
            <label className="desktop-library-all">
              <input type="checkbox" checked={allSelected}
                ref={(input) => { if (input) input.indeterminate = selected.length > 0 && !allSelected; }}
                onChange={() => setSelectedIds(new Set(allSelected ? [] : sorted.map((entry) => entry.id)))} />
              {tr({ ja: 'すべて選択', en: 'Select all', 'zh-CN': '全选' })}
            </label>
            <ul>{sorted.map((entry) => <li key={entry.id}>
              <label>
                <input type="checkbox" checked={selectedIds.has(entry.id)} onChange={() => toggle(entry.id)} />
                <span>
                  <strong>{entry.fileName}</strong>
                  <small>{tr({ ja: '最終編集 {date}', en: 'Edited {date}', 'zh-CN': '最后编辑 {date}' }, { date: dateText(entry.updatedAt) })}
                    {' · '}{tr({ ja: '{n}ページ', en: entry.pageCount === 1 ? '{n} page' : '{n} pages', 'zh-CN': '{n} 页' }, { n: entry.pageCount })}
                    {' · '}{annotationText(entry)}</small>
                </span>
              </label>
              <button type="button" disabled={disabled} onClick={() => { onOpen(entry); close(); }}
                aria-label={tr({ ja: '{name}を開く', en: 'Open {name}', 'zh-CN': '打开 {name}' }, { name: entry.fileName })}>
                {tr({ ja: '開く', en: 'Open', 'zh-CN': '打开' })}
              </button>
              <button type="button" className="danger" disabled={!deletable(entry)}
                title={openIds.includes(entry.id) ? tr({ ja: '開いている文書は削除できません', en: 'Close this document before deleting it', 'zh-CN': '无法删除已打开的文档' }) : undefined}
                aria-label={tr({ ja: '{name}を削除', en: 'Delete {name}', 'zh-CN': '删除 {name}' }, { name: entry.fileName })}
                onClick={(event) => ask({ kind: 'delete', entry }, event.currentTarget)}>
                {tr({ ja: '削除', en: 'Delete', 'zh-CN': '删除' })}
              </button>
            </li>)}</ul>
          </>}
        <footer>
          <span aria-live="polite">{scope}
            {!canRun && <small>{tr({ ja: '一括処理は現在利用できません。', en: 'Batch processing is currently unavailable.', 'zh-CN': '批量处理当前不可用。' })}</small>}
          </span>
          <button type="button" disabled={disabled || !selected.length} onClick={() => { onCollect(selected); close(); }}>
            {tr({ja:'保存結果を集計',en:'Use saved results','zh-CN':'汇总已保存结果'})}
          </button>
          <button type="button" className="primary" disabled={!runnable} onClick={(event) => ask({ kind: 'run' }, event.currentTarget)}>
            {tr({ ja: '選択した文書を処理…', en: 'Process selected…', 'zh-CN': '处理所选文档…' })}
          </button>
        </footer>
      </div>

      {confirmation && <section className="desktop-library-confirm" aria-labelledby="desktop-library-confirm-title">
        {confirmation.kind === 'delete' ? <>
          <h3 id="desktop-library-confirm-title">{tr({ ja: 'この文書を削除しますか？', en: 'Delete this document?', 'zh-CN': '要删除此文档吗？' })}</h3>
          <p><strong>{confirmation.entry.fileName}</strong></p>
          <p>{tr({ ja: '保存した文書と注釈が削除されます。', en: 'The saved document and its annotations will be deleted.', 'zh-CN': '已保存的文档及其标注将被删除。' })}</p>
        </> : <>
          <h3 id="desktop-library-confirm-title">{tr({ ja: '一括処理を開始しますか？', en: 'Start batch processing?', 'zh-CN': '要开始批量处理吗？' })}</h3>
          <dl>
            <dt>{tr({ ja: '対象', en: 'Scope', 'zh-CN': '范围' })}</dt><dd>{scope}</dd>
            <dt>{tr({ ja: '文書名', en: 'Documents', 'zh-CN': '文档名称' })}</dt>
            <dd className="desktop-library-files">{selected.map(entry => <span key={entry.id}>
              {entry.fileName} · {tr({ ja: '{n}ページ', en: entry.pageCount === 1 ? '{n} page' : '{n} pages', 'zh-CN': '{n} 页' }, { n: entry.pageCount })}
              <small>{dateText(entry.updatedAt)} · {entry.sourceHash.slice(0, 12)}</small>
            </span>)}</dd>
            <dt>{tr({ ja: '送信先', en: 'Provider', 'zh-CN': '服务提供方' })}</dt><dd>{provider}</dd>
            <dt>{tr({ ja: '共通の指示', en: 'Shared instruction', 'zh-CN': '共用指令' })}</dt>
            <dd className="desktop-library-instruction">{instruction.trim() || tr({ ja: '指示なし', en: 'None', 'zh-CN': '无' })}</dd>
          </dl>
          <p>{tr({ ja: '現在の共通の指示とラベルルールを使い、1件ずつ順番に処理します。', en: 'Files are processed one at a time with the current shared instruction and label rules.', 'zh-CN': '将使用当前的共用指令和标签规则，逐个处理文件。' })}</p>
          <label><input type="checkbox" checked={resume} onChange={event=>setResume(event.target.checked)}/> {tr({ja:'同じ指示・項目で完了したページを省く',en:'Skip pages completed with the same instruction and fields','zh-CN':'跳过已按相同指令和字段处理的页面'})}</label>
          <p className="desktop-library-warning">{tr({ ja: '選択した文書の内容が送信され、利用料金が発生する場合があります。', en: 'Selected document content will be sent to the provider, and charges may apply.', 'zh-CN': '所选文档的内容将发送给服务提供方，并可能产生费用。' })}</p>
        </>}
        <footer>
          <button type="button" autoFocus onClick={back}>{tr({ ja: 'キャンセル', en: 'Cancel', 'zh-CN': '取消' })}</button>
          <button type="button" className={confirmation.kind === 'delete' ? 'danger' : 'primary'} disabled={!confirmable} onClick={event => { if (event.detail < 2) confirm(); }}>
            {confirmation.kind === 'delete' ? tr({ ja: '削除する', en: 'Delete', 'zh-CN': '删除' }) : tr({ ja: '処理を開始', en: 'Start processing', 'zh-CN': '开始处理' })}
          </button>
        </footer>
      </section>}
    </dialog>
  </>;
}
