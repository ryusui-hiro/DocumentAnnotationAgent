// src/components/AnalysisDialog.tsx
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { ExtractionRow } from '../extractionFields';
import { checkReport, reportSchema, type Report, type RecordReportUsage } from '../evidenceReport';
import { analysisDocx } from '../analysisDocx';
import { apiFetch } from '../api';
import { tr as translate } from '../i18n';
const tr = (ja: string, en: string, zh: string) => translate({ ja, en, 'zh-CN': zh });
import './AnalysisDialog.css';

import { toSources, type AnalysisSource as Source } from '../analysisSources';
const LIMIT = 100;

const firstRows = (count: number) => new Set(Array.from({ length: Math.min(count, LIMIT) }, (_, i) => i));

export function AnalysisDialog({
  rows,
  disabled,
  apiServerUrl,
  onSource,
  onUsage,
}: {
  onUsage?: RecordReportUsage;
  onSource: (id: string, page: number, block: string) => void;
  rows: ExtractionRow[];
  disabled: boolean;
  apiServerUrl: string;
}) {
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
  const [result, setResult] = useState<{ report: Report; sources: Source[]; at: string; basis: string } | null>(null);
  const returnTo = useRef<HTMLButtonElement | null>(null);
  const cancel = () => {
    controller.current?.abort();
    controller.current = null;
    setBusy(false);
    setConsent(false);
  };
  // Changed source data or server invalidates the selection and any request in flight.
  // A finished report is a snapshot: keep it and mark it as stale.
  useEffect(() => {
    setIncludeNotes(false);
    setSelected(firstRows(eligible.length));
    setError('');
    setConsent(false);
    return cancel;
  }, [signature, apiServerUrl]);

  useEffect(() => {
    if (dialog.current?.open) dialog.current.querySelector<HTMLElement>(result ? 'article h3' : 'textarea')?.focus();
  }, [result]);
  useEffect(() => setConsent(false), [selected, instruction, includeNotes]);
  const count = (test: (r: ExtractionRow) => boolean) => rows.filter(test).length;
  const review = count((r) => r.record === 'value' && r.reviewStatus === 'needs_review');
  const missing = count((r) => r.record === 'field');
  const incomplete = count((r) => r.record === 'page' && r.pageStatus !== 'manual');
  const other = count((r) => r.record === 'value') - review - eligible.length;
  const auto = eligible.filter((s, i) => s.auto && selected.has(i)).length;
  const payloadSize = eligible.reduce(
    (sum, s, i) => sum + (selected.has(i) ? s.field.length + s.value.length + (includeNotes ? (s.note?.length ?? 0) : 0) : 0),
    instruction.trim().length,
  );
  const tooLarge =
    payloadSize > 50000 || (includeNotes && eligible.some((s, i) => selected.has(i) && (s.note?.length ?? 0) > 5000));
  const ready =
    !tooLarge && !disabled && !busy && consent && instruction.trim() !== '' && selected.size > 0 && selected.size <= LIMIT;
  const toggle = (i: number) =>
    setSelected((old) => {
      const next = new Set(old);
      if (!next.delete(i)) next.add(i);
      return next;
    });

  async function generate(event: FormEvent) {
    event.preventDefault();
    if (!ready || controller.current) return;
    const sources = eligible
      .filter((_, i) => selected.has(i))
      .map((s, i) => ({ ...s, id: i + 1, note: includeNotes ? s.note : undefined }));
    const docs = [...new Set(sources.map((s) => s.documentId))];
    const current = new AbortController();
    controller.current = current;
    setBusy(true);
    setError('');
    setConsent(false);
    try {
      const response = await apiFetch(
        '/api/ai/evidence-report',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: current.signal,
          body: JSON.stringify({
            instruction: instruction.trim(),
            evidence: sources.map(({ id, field, value, note, documentId, sourcePageNumber }) => ({
              id,
              field,
              value,
              note,
              document: docs.indexOf(documentId) + 1,
              page: sourcePageNumber,
            })),
          }),
        },
        apiServerUrl,
      );
      const data = await response.json().catch(() => null);
      if (current.signal.aborted) return;
      const result = reportSchema.safeParse(data);
      if (!response.ok || !result.success)
        throw new Error(
          typeof data?.error === 'string'
            ? data.error
            : tr('分析資料を作成できませんでした。', 'Could not create the report.', '无法生成分析资料。'),
        );
      if (result.data.usage) onUsage?.('anthropic', result.data.model, result.data.usage);
      try {
        setResult({ report: checkReport(result.data, sources), sources, at: new Date().toISOString(), basis: signature });
      } catch {
        setError(
          tr(
            '出典番号と送信した内容が一致しません。',
            'References do not match the submitted evidence.',
            '引用与发送的内容不匹配。',
          ),
        );
      }
    } catch (e) {
      if (!current.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (controller.current === current) {
        controller.current = null;
        setBusy(false);
      }
    }
  }
  async function download() {
    if (!result) return;
    try {
      const url = URL.createObjectURL(await analysisDocx(result.report, result.sources, result.at));
      const link = Object.assign(document.createElement('a'), {
        href: url,
        download: `${result.report.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 80) || 'report'}.docx`,
      });
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  const origin = (s: Source) =>
    `${s.fileName} · ${tr(`${s.sourcePageNumber}ページ`, `p. ${s.sourcePageNumber}`, `第${s.sourcePageNumber}页`)}`;

  const jump = (s: Source) => (
    <button
      type="button"
      disabled={
        !!result &&
        !eligible.some(
          (now) =>
            now.sourceHash === s.sourceHash &&
            now.documentId === s.documentId &&
            now.blockId === s.blockId &&
            now.page === s.page &&
            now.sourcePageNumber === s.sourcePageNumber &&
            now.x === s.x &&
            now.y === s.y &&
            now.width === s.width &&
            now.height === s.height,
        )
      }
      onClick={(e) => {
        returnTo.current = e.currentTarget;
        dialog.current?.close();
        onSource(s.documentId, s.page, s.blockId);
      }}
    >
      {tr('原文を確認', 'View source', '查看原文')}
    </button>
  );

  const open = () => {
    dialog.current?.showModal();
    returnTo.current?.focus(); // Also scrolls back to the source the user was checking.
    returnTo.current = null;
  };
  const show = (selector: string) => dialog.current?.querySelector<HTMLElement>(selector)?.focus();
  const cited = result ? [...new Set(result.report.sections.flatMap((s) => s.citations))].sort((a, b) => a - b) : [];
  const sourceOf = (id: number) => result?.sources.find((s) => s.id === id);
  const unreviewed = cited.filter((id) => sourceOf(id)?.auto).length;
  const stale = !!result && result.basis !== signature;
  const uiLang = typeof document === 'undefined' ? undefined : document.documentElement.lang || undefined;
  return (
    <>
      <button className="desktop-library-trigger" type="button" disabled={disabled} onClick={open}>
        {tr('分析資料', 'Analysis report', '分析资料')}
      </button>
      <dialog ref={dialog} className="analysis" aria-labelledby="analysis-title" onClose={cancel}>
        <header>
          <h2 id="analysis-title">{tr('分析資料', 'Analysis report', '分析资料')}</h2>
          <button type="button" onClick={() => dialog.current?.close()}>
            {busy ? tr('中止して閉じる', 'Cancel and close', '取消并关闭') : tr('閉じる', 'Close', '关闭')}
          </button>
        </header>
        {error && (
          <p className="analysis-error" role="alert">
            {error}
          </p>
        )}
        {result ? (
          <>
            <div className="analysis-body">
              {stale && (
                <p className="analysis-warn" role="status">
                  {tr(
                    '分析後に抽出データが変わりました。この画面とWordの内容は分析時点のものです。',
                    'The extracted data changed after this analysis. This view and the Word file show the data as analyzed.',
                    '分析后提取数据已更改。此页面和 Word 文件均为分析时的内容。',
                  )}
                </p>
              )}
              <article lang="ja">
                <h3 tabIndex={-1}>{result.report.title}</h3>
                {unreviewed > 0 && (
                  <p className="analysis-warn" lang={uiLang}>
                    {tr(
                      `引用した${cited.length}件のうち${unreviewed}件は、分析時点で人が確認していない自動抽出値です。`,
                      `${unreviewed} of ${cited.length} cited values had not been reviewed by a person at the time of analysis.`,
                      `引用的 ${cited.length} 项中，有 ${unreviewed} 项在分析时未经人工确认。`,
                    )}
                  </p>
                )}
                {result.report.sections.map((s, i) => (
                  <section key={i} tabIndex={-1} data-section={i + 1}>
                    <h4>{s.heading}</h4>
                    <p>{s.text}</p>
                    {s.citations.length > 0 && (
                      <div className="analysis-cites" role="group" lang={uiLang} aria-label={tr('出典', 'Sources', '来源')}>
                        {[...new Set(s.citations)].map((id) => {
                          const auto = sourceOf(id)?.auto;
                          return (
                            <button
                              key={id}
                              type="button"
                              className={auto ? 'is-auto' : undefined}
                              aria-label={
                                tr(`出典 ${id}`, `Source ${id}`, `来源 ${id}`) +
                                (auto ? tr('、未確認', ', unreviewed', '，未确认') : '')
                              }
                              onClick={() => show(`[data-evidence="${id}"]`)}
                            >
                              [{id}]
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </section>
                ))}
                {cited.length > 0 && (
                  <div className="analysis-evidence" lang={uiLang}>
                    <h4>
                      {tr(`引用した出典 ${cited.length}件`, `Cited sources (${cited.length})`, `引用来源 ${cited.length} 项`)}
                    </h4>
                    <ul>
                      {cited.map((id) => {
                        const source = sourceOf(id);
                        return (
                          <li key={id} tabIndex={-1} data-evidence={id}>
                            <b>[{id}]</b>
                            <div>
                              {source ? (
                                <>
                                  <strong>{source.field}</strong>
                                  {source.auto && <em>{tr('未確認', 'Unreviewed', '未确认')}</em>}
                                  <span>{source.value}</span>
                                  {source.note && <small>{source.note}</small>}
                                  <small>{origin(source)}</small>
                                </>
                              ) : (
                                tr('出典が見つかりません', 'Source not found', '未找到来源')
                              )}
                              <div className="analysis-cites">
                                {result.report.sections.map(
                                  (s, i) =>
                                    s.citations.includes(id) && (
                                      <button key={i} type="button" onClick={() => show(`[data-section="${i + 1}"]`)}>
                                        {tr(`本文${i + 1}へ`, `Section ${i + 1}`, `正文第${i + 1}节`)}
                                      </button>
                                    ),
                                )}
                              </div>
                            </div>
                            {source && jump(source)}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </article>
            </div>
            <footer>
              <small className="analysis-meta">
                {tr(
                  `送信 ${result.sources.length} / ${LIMIT}件 · 引用 ${cited.length}件`,
                  `Sent ${result.sources.length} / ${LIMIT} · cited ${cited.length}`,
                  `已发送 ${result.sources.length} / ${LIMIT} 项 · 引用 ${cited.length} 项`,
                )}
                {' · '}
                {result.report.model}
                {result.report.usage ? ` · ${result.report.usage.totalTokens.toLocaleString()} tokens` : ''}
              </small>
              <button type="button" onClick={() => setResult(null)}>
                {tr('条件を変更(結果は破棄)', 'Edit (discards result)', '修改条件(结果将丢弃)')}
              </button>
              <button type="button" className="analysis-primary" onClick={download}>
                {tr('Wordをダウンロード', 'Download Word', '下载 Word')}
              </button>
            </footer>
          </>
        ) : (
          <form onSubmit={generate}>
            <fieldset disabled={busy}>
              <label>
                {tr('分析の指示', 'Analysis instruction', '分析指示')}
                <textarea required rows={3} value={instruction} onChange={(e) => setInstruction(e.target.value)} />
              </label>
              <p className="analysis-note">
                <b>
                  {tr(
                    `除外 ${review + missing + incomplete + other}件`,
                    `${review + missing + incomplete + other} excluded`,
                    `已排除 ${review + missing + incomplete + other} 项`,
                  )}
                </b>{' '}
                {tr(
                  `要確認の値 ${review} / 未検出・不明の項目 ${missing} / 未完了ページ ${incomplete} / 空欄など ${other}`,
                  `Needs review ${review} / missing or unknown fields ${missing} / incomplete pages ${incomplete} / empty or unusable ${other}`,
                  `待确认的值 ${review} / 缺失或未知字段 ${missing} / 未完成页面 ${incomplete} / 空值等 ${other}`,
                )}
              </p>
              {auto > 0 && (
                <p className="analysis-warn">
                  {tr(
                    `選択中の${auto}件は、人が確認していない自動抽出値です。`,
                    `${auto} selected values were extracted automatically and not reviewed by a person.`,
                    `所选内容中有 ${auto} 项为未经人工确认的自动提取值。`,
                  )}
                </p>
              )}
              <div className="analysis-bar">
                <b>
                  {tr('選択', 'Selected', '已选')} {selected.size} / {LIMIT}
                </b>
                <button type="button" onClick={() => setSelected(firstRows(eligible.length))}>
                  {tr('先頭から最大100件', 'First 100', '选择前100项')}
                </button>
                <button type="button" onClick={() => setSelected(new Set())}>
                  {tr('選択解除', 'Clear', '清除选择')}
                </button>
              </div>
              {eligible.some((s) => s.note) && (
                <label>
                  <input
                    data-testid="include-notes"
                    type="checkbox"
                    checked={includeNotes}
                    onChange={(e) => setIncludeNotes(e.target.checked)}
                  />{' '}
                  {tr(
                    '単位や増減を補うメモも表示して分析に含める',
                    'Show and include notes for context such as units or direction',
                    '显示并纳入补充单位或增减方向的备注',
                  )}
                </label>
              )}
              <div className="analysis-list">
                {eligible.length === 0 && <p>{tr('使用できる値がありません。', 'No usable values.', '没有可用的值。')}</p>}
                {eligible.map((s, i) => (
                  <div className="analysis-item" key={i}>
                    <label>
                      <input
                        type="checkbox"
                        checked={selected.has(i)}
                        disabled={!selected.has(i) && selected.size >= LIMIT}
                        onChange={() => toggle(i)}
                      />
                      <span>
                        <b>{s.field}</b>
                        {s.auto && <em>{tr('未確認', 'Unreviewed', '未确认')}</em>}
                        <span>{s.value}</span>
                        {includeNotes && s.note && <small>{s.note}</small>}
                        <small>{origin(s)}</small>
                      </span>
                    </label>
                    {jump(s)}
                  </div>
                ))}
              </div>
              {tooLarge && (
                <p role="alert" className="analysis-error">
                  {tr(
                    '送信内容は合計5万文字、各メモは5千文字以内にしてください。',
                    'Select at most 50,000 characters in total and 5,000 per note.',
                    '总字数上限为 50000，每条备注上限为 5000。',
                  )}
                </p>
              )}
              <label className="analysis-consent">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                <span>
                  {tr(
                    `選択した${selected.size}件の項目名・値${includeNotes ? '・メモ' : ''}・匿名の文書番号・ページ番号と分析の指示をAnthropic(Opus 5.6)へ送信し、API利用料が発生することに同意します。ファイル名は送信しません。送信後に中止しても課金される場合があります。`,
                    `I agree to send only the field names, values,${includeNotes ? ' notes,' : ''} anonymous document numbers and page numbers of the ${selected.size} selected items and the analysis instruction to Anthropic (Opus 5.6), and that API charges apply. File names are not sent. Cancelling after sending may still incur charges.`,
                    `我同意仅将所选 ${selected.size} 项的字段名、值、${includeNotes ? '备注、' : ''}匿名文档编号、页码以及分析指示发送给 Anthropic(Opus 5.6),并承担由此产生的 API 费用。不会发送文件名。发送后取消仍可能产生费用。`,
                  )}
                </span>
              </label>
            </fieldset>
            <footer>
              <small className="analysis-meta">
                {tr(
                  `${selected.size} / ${LIMIT}件 · ${payloadSize.toLocaleString()} / 50,000文字 · API利用料あり`,
                  `${selected.size} / ${LIMIT} items · ${payloadSize.toLocaleString()} / 50,000 characters · API charges apply`,
                  `${selected.size} / ${LIMIT} 项 · ${payloadSize.toLocaleString()} / 50,000 字符 · 收取 API 费用`,
                )}
              </small>
              <button className="analysis-primary" disabled={!ready}>
                {busy
                  ? tr('作成中…', 'Creating…', '生成中…')
                  : tr('同意した内容で作成(有料)', 'Create report (paid)', '生成资料(收费)')}
              </button>
            </footer>
          </form>
        )}
      </dialog>
    </>
  );
}
