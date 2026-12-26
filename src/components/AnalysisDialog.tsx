// src/components/AnalysisDialog.tsx
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { ExtractionRow } from '../extractionFields';
import { analysisDocx } from '../analysisDocx';
import { apiFetch } from '../api';
import { tr as translate } from '../i18n';
const tr = (ja:string, en:string, zh:string) => translate({ja,en,'zh-CN':zh});
import './AnalysisDialog.css';

type Report = Parameters<typeof analysisDocx>[0];
type Source = Parameters<typeof analysisDocx>[1][number] & { auto: boolean; documentId:string; page:number; blockId:string };
const LIMIT = 100;

function toSources(rows: ExtractionRow[]): Source[] {
  return rows.flatMap((r) => {
    const { field, value, sourcePageNumber, x, y, width, height } = r;
    if (r.record !== 'value' || r.fieldStatus !== 'found' || r.reviewStatus === 'needs_review' || r.error) return [];
    if (r.pageStatus !== 'complete' && r.pageStatus !== 'manual') return [];
    if (field === null || !value?.trim() || sourcePageNumber === null || x === null || y === null || width === null || height === null) return [];
    return [{ id: 0, documentId:r.documentId, page:r.pageNumber ?? sourcePageNumber, blockId:r.blockId ?? "", fileName: r.fileName, sourceHash: r.sourceHash, sourcePageNumber, field, value, note: r.note || undefined, x, y, width, height, auto: r.reviewStatus === 'auto' }];
  });
}
function isReport(v: any): v is Report {
  return typeof v?.title === 'string' && typeof v.model === 'string' && Array.isArray(v.sections) && v.sections.every((s: any) =>
    typeof s?.heading === 'string' && typeof s.text === 'string' && Array.isArray(s.citations) && s.citations.every(Number.isInteger));
}
const firstRows = (count: number) => new Set(Array.from({ length: Math.min(count, LIMIT) }, (_, i) => i));

export function AnalysisDialog({ rows, disabled, apiServerUrl, onSource }: { onSource:(id:string,page:number,block:string)=>void; rows: ExtractionRow[]; disabled: boolean; apiServerUrl: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const controller = useRef<AbortController | null>(null);
  const eligible = useMemo(() => toSources(rows), [rows]);
  const signature = useMemo(() => JSON.stringify(eligible), [eligible]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [instruction, setInstruction] = useState('');
  const [includeNotes, setIncludeNotes] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ report: Report; sources: Source[] } | null>(null);

  const cancel = () => { controller.current?.abort(); controller.current = null; setBusy(false); setConsent(false); };
  // Changed source data or server invalidates the selection, any request in flight and the shown result.
  useEffect(() => {
    setIncludeNotes(false); setSelected(firstRows(eligible.length)); setResult(null); setError(''); setConsent(false);
    return cancel;
  }, [signature, apiServerUrl]);

  useEffect(() => setConsent(false), [selected, instruction, includeNotes]);
  const count = (test: (r: ExtractionRow) => boolean) => rows.filter(test).length;
  const review = count((r) => r.record === 'value' && r.reviewStatus === 'needs_review');
  const missing = count((r) => r.record === 'field');
  const incomplete = count((r) => r.record === 'page' && r.pageStatus !== 'manual');
  const other = count((r) => r.record === 'value') - review - eligible.length;
  const auto = eligible.filter((s, i) => s.auto && selected.has(i)).length;
  const ready = !disabled && !busy && consent && instruction.trim() !== '' && selected.size > 0 && selected.size <= LIMIT;
  const toggle = (i: number) => setSelected((old) => { const next = new Set(old); if (!next.delete(i)) next.add(i); return next; });

  async function generate(event: FormEvent) {
    event.preventDefault();
    if (!ready || controller.current) return;
    const sources = eligible.filter((_, i) => selected.has(i)).map((s, i) => ({ ...s, id: i + 1, note: includeNotes ? s.note : undefined }));
    const docs = [...new Set(sources.map(s=>s.documentId))];
    const current = new AbortController();
    controller.current = current;
    setBusy(true); setError(''); setConsent(false);
    try {
      const response = await apiFetch('/api/ai/evidence-report', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: current.signal,
        body: JSON.stringify({ instruction: instruction.trim(), evidence: sources.map(({ id, field, value, note, documentId, page }) => ({ id, field, value, note, document: docs.indexOf(documentId)+1, page })) }),
      }, apiServerUrl);
      const data = await response.json().catch(() => null);
      if (current.signal.aborted) return;
      if (!response.ok || !isReport(data)) throw new Error(typeof data?.error === 'string' ? data.error : tr('分析資料を作成できませんでした。', 'Could not create the report.', '无法生成分析资料。'));
      setResult({ report: data, sources });
    } catch (e) {
      if (!current.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (controller.current === current) { controller.current = null; setBusy(false); }
    }
  }
  async function download() {
    if (!result) return;
    try {
      const url = URL.createObjectURL(await analysisDocx(result.report, result.sources));
      const link = Object.assign(document.createElement('a'), { href: url, download: `${result.report.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 80) || 'report'}.docx` });
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  const jump = (s: Source) => <button type="button" onClick={() => {dialog.current?.close();onSource(s.documentId,s.page,s.blockId);}}>{tr('原文を確認','View source','查看原文')}</button>;
  const origin = (s: Source) => `${s.fileName} · ${tr(`${s.sourcePageNumber}ページ`, `p. ${s.sourcePageNumber}`, `第${s.sourcePageNumber}页`)}`;

  return <>
    <button className="desktop-library-trigger" type="button" disabled={disabled} onClick={() => dialog.current?.showModal()}>{tr('分析資料', 'Analysis report', '分析资料')}</button>
    <dialog ref={dialog} className="analysis" aria-labelledby="analysis-title" onClose={cancel}>
      <header><h2 id="analysis-title">{tr('分析資料', 'Analysis report', '分析资料')}</h2>
        <button type="button" onClick={() => dialog.current?.close()}>{busy ? tr('中止して閉じる', 'Cancel and close', '取消并关闭') : tr('閉じる', 'Close', '关闭')}</button></header>
      {error && <p className="analysis-error" role="alert">{error}</p>}
      {result ? <>
        <article lang="ja"><h3>{result.report.title}</h3>
          {result.report.sections.map((s, i) => <section key={i}><h4>{s.heading}</h4><p>{s.text}</p>
            <ul>{[...new Set(s.citations)].map((id) => { const source = result.sources.find((x) => x.id === id); return <li key={id}><b>[{id}]</b> {source
              ? <><small>{origin(source)} · {source.field}</small><span>{source.value}</span>{jump(source)}</> : tr('出典が見つかりません', 'Source not found', '未找到来源')}</li>; })}</ul></section>)}</article>
        <footer><small>{result.report.model}</small><button type="button" onClick={() => setResult(null)}>{tr('条件を変更(結果は破棄)', 'Edit (discards result)', '修改条件(结果将丢弃)')}</button>
          <button type="button" className="analysis-primary" onClick={download}>{tr('Wordをダウンロード', 'Download Word', '下载 Word')}</button></footer>
      </> : <form onSubmit={generate}><fieldset disabled={busy}>
        <label>{tr('分析の指示', 'Analysis instruction', '分析指示')}<textarea required rows={3} value={instruction} onChange={(e) => setInstruction(e.target.value)} /></label>
        <p className="analysis-note"><b>{tr(`除外 ${review + missing + incomplete + other}件`, `${review + missing + incomplete + other} excluded`, `已排除 ${review + missing + incomplete + other} 项`)}</b>{' '}
          {tr(`要確認の値 ${review} / 未検出・不明の項目 ${missing} / 未完了ページ ${incomplete} / 空欄など ${other}`, `Needs review ${review} / missing or unknown fields ${missing} / incomplete pages ${incomplete} / empty or unusable ${other}`, `待确认的值 ${review} / 缺失或未知字段 ${missing} / 未完成页面 ${incomplete} / 空值等 ${other}`)}</p>
        {auto > 0 && <p className="analysis-warn">{tr(`選択中の${auto}件は、人が確認していない自動抽出値です。`, `${auto} selected values were extracted automatically and not reviewed by a person.`, `所选内容中有 ${auto} 项为未经人工确认的自动提取值。`)}</p>}
        <div className="analysis-bar"><b>{tr('選択', 'Selected', '已选')} {selected.size} / {LIMIT}</b>
          <button type="button" onClick={() => setSelected(firstRows(eligible.length))}>{tr('先頭から最大100件', 'First 100', '选择前100项')}</button>
          <button type="button" onClick={() => setSelected(new Set())}>{tr('選択解除', 'Clear', '清除选择')}</button></div>
        {eligible.some(s => s.note) && <label><input data-testid="include-notes" type="checkbox" checked={includeNotes} onChange={e=>setIncludeNotes(e.target.checked)} /> {tr('単位や増減を補うメモも表示して分析に含める', 'Show and include notes for context such as units or direction', '显示并纳入补充单位或增减方向的备注')}</label>}
        <div className="analysis-list">{eligible.length === 0 && <p>{tr('使用できる値がありません。', 'No usable values.', '没有可用的值。')}</p>}
          {eligible.map((s, i) => <div className="analysis-item" key={i}><label><input type="checkbox" checked={selected.has(i)} disabled={!selected.has(i) && selected.size >= LIMIT} onChange={() => toggle(i)} />
            <span><b>{s.field}</b>{s.auto && <em>{tr('未確認', 'Unreviewed', '未确认')}</em>}<span>{s.value}</span>{includeNotes && s.note && <small>{s.note}</small>}<small>{origin(s)}</small></span></label>{jump(s)}</div>)}</div>
        <label className="analysis-consent"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>{tr(`選択した${selected.size}件の項目名・値${includeNotes ? "・メモ" : ""}・匿名の文書番号・ページ番号と分析の指示をAnthropic(Opus 5.6)へ送信し、API利用料が発生することに同意します。ファイル名は送信しません。送信後に中止しても課金される場合があります。`,
            `I agree to send only the field names, values,${includeNotes ? " notes," : ""} anonymous document numbers and page numbers of the ${selected.size} selected items and the analysis instruction to Anthropic (Opus 5.6), and that API charges apply. File names are not sent. Cancelling after sending may still incur charges.`,
            `我同意仅将所选 ${selected.size} 项的字段名、值、${includeNotes ? "备注、" : ""}匿名文档编号、页码以及分析指示发送给 Anthropic(Opus 5.6),并承担由此产生的 API 费用。不会发送文件名。发送后取消仍可能产生费用。`)}</span></label>
        </fieldset><footer><button className="analysis-primary" disabled={!ready}>{busy ? tr('作成中…', 'Creating…', '生成中…') : tr('同意した内容で作成(有料)', 'Create report (paid)', '生成资料(收费)')}</button></footer></form>}
    </dialog>
  </>;
}
