import { checkReport, reportSchema, type Report, type RecordReportUsage } from '../evidenceReport';
import { experimentDocx } from '../analysisDocx';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, FileText, LoaderCircle, X } from 'lucide-react';
import { apiFetch } from '../api';
import { tr, useI18n } from '../i18n';
import './bench-report.css';

type Fact = { field: string; value: string; source: string };
type Props = { evidence: Fact[]; apiServerUrl: string; opusAvailable: boolean; onUsage?: RecordReportUsage };
const maxItems = 100;
const maxChars = 50_000;
const label = () => tr({ ja: '分析資料', en: 'Analysis report', 'zh-CN': '分析资料' });
const title = () => tr({ ja: '実験レポート', en: 'Experiment report', 'zh-CN': '实验报告' });
const sources = () => tr({ ja: '測定結果・メモと出典', en: 'Measurements, notes and sources', 'zh-CN': '测量结果、备注和来源' });
const caution = () =>
  tr({
    ja: 'AI の解釈は仮説です。原因を判断する前に、出典と測定条件を確認してください。',
    en: 'AI interpretations are hypotheses. Check the sources and test conditions before attributing a cause.',
    'zh-CN': 'AI 解读仅为假设。判断原因前，请核对来源和测试条件。',
  });
const refs = (ids: number[]) => ids.map((id) => '[' + id + ']').join(' ');

// Keep free-form notes, labels and model output literal in the Markdown export.
const literal = (s: string) =>
  s
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .replace(/[\\`*_\[\]~<>|&]/g, '\\$&')
    .replace(/^([#+-])(?=\s|\1|$)/, '\\$1')
    .replace(/^(\d+)([.)])\s/, '$1\\$2 ');
/** Everything needed to read a result after the notebook has changed. */
type Snapshot = { report: Report; evidence: Fact[]; sent: number[]; instruction: string; at: string };

const firstRows = (evidence: Fact[]) => new Set(evidence.slice(0, maxItems).map((_, i) => i));
const defaultPrompt = () =>
  tr({
    ja: '測定値とメモを区別し、比較できる条件と差を説明してください。原因を断定せず、次に確かめる項目を挙げてください。',
    en: 'Distinguish measurements from notes. Compare like conditions, explain differences and suggest what to verify next without assuming a cause.',
    'zh-CN': '区分测量值和备注。对比相同条件下的差异，列出下一步需核对的事项，不要断言原因。',
  });
const notSent = () => tr({ ja: 'AI に未送信', en: 'Not sent to AI', 'zh-CN': '未发送给 AI' });
const coverage = (s: Snapshot) =>
  tr(
    {
      ja: 'AI が分析したのは{total}件中{sent}件です。',
      en: 'AI analyzed {sent} of {total} entries.',
      'zh-CN': 'AI 分析了 {total} 项中的 {sent} 项。',
    },
    { sent: s.sent.length, total: s.evidence.length },
  );
function download(current: Fact[], snapshot: Snapshot | null) {
  const evidence = snapshot?.evidence ?? current;
  const lines = ['# ' + title(), '', new Date().toISOString(), ''];
  if (snapshot) {
    const { report, instruction, at } = snapshot;
    lines.push('## ' + literal(report.title), '', literal(report.model) + ' · ' + at, '', caution(), '');
    lines.push(coverage(snapshot), '');
    lines.push('**' + tr({ ja: '分析の指示', en: 'Analysis prompt', 'zh-CN': '分析指令' }) + '**', '', literal(instruction), '');
    for (const section of report.sections) {
      lines.push('### ' + literal(section.heading), '', literal(section.text) + ' ' + refs(section.citations), '');
    }
  }
  lines.push('## ' + sources(), '');
  evidence.forEach(({ field, value, source }, i) => {
    lines.push('### [' + (i + 1) + '] ' + literal(field), '');
    if (snapshot && !snapshot.sent.includes(i)) lines.push('*' + notSent() + '*', '');
    lines.push(literal(value), '', '> ' + literal(source), '');
  });
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: 'experiment-report.md' });
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
export default function BenchReport(props: Props) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useI18n();
  return (
    <>
      <button
        className="bench-report-trigger"
        type="button"
        aria-haspopup="dialog"
        disabled={!props.evidence.length}
        onClick={() => dialog.current?.showModal()}
      >
        <FileText size={15} />
        {label()}
      </button>
      {typeof document !== 'undefined' &&
        createPortal(
          <dialog
            ref={dialog}
            className="bench-report"
            aria-labelledby={id}
            onCancel={(event) => event.stopPropagation()}
            onClose={(event) => event.stopPropagation()}
            onDragEnter={(event) => event.stopPropagation()}
            onDragOver={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onDrop={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <ReportBody {...props} titleId={id} />
          </dialog>,
          document.body,
        )}
    </>
  );
}

function ReportBody({ evidence, apiServerUrl, opusAvailable, onUsage, titleId }: Props & { titleId: string }) {
  const body = useRef<HTMLDivElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState(() => firstRows(evidence));
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [edited, setEdited] = useState<string | null>(null);
  const instruction = edited ?? defaultPrompt();
  const report = snapshot?.report ?? null;
  const rows = snapshot?.evidence ?? evidence;
  const stale = !!snapshot && JSON.stringify(snapshot.evidence) !== JSON.stringify(evidence);

  // New inputs need a new selection and consent. The prompt and paid result stay.
  const inputs = JSON.stringify([apiServerUrl, opusAvailable, evidence]);
  const [seenInputs, setSeenInputs] = useState(inputs);
  if (seenInputs !== inputs) {
    setSeenInputs(inputs);
    setSelected(firstRows(evidence));
    setConsent(false);
    setError(false);
  }
  useLayoutEffect(() => {
    const dialog = body.current?.closest('dialog');
    const cancel = () => {
      pending.current?.abort();
      pending.current = null;
      setBusy(false);
      setConsent(false);
      setError(false);
    };
    dialog?.addEventListener('close', cancel);
    dialog?.addEventListener('cancel', cancel);
    return () => {
      pending.current?.abort();
      dialog?.removeEventListener('close', cancel);
      dialog?.removeEventListener('cancel', cancel);
    };
  }, []);
  useLayoutEffect(() => {
    if (pending.current) {
      pending.current.abort();
      pending.current = null;
      setBusy(false);
    }
  }, [inputs]);
  const chosen = [...selected].filter((i) => i < evidence.length).sort((a, b) => a - b);

  const size = chosen.reduce((n, i) => n + evidence[i].field.length + evidence[i].value.length, instruction.trim().length);
  const ready =
    opusAvailable &&
    !busy &&
    consent &&
    !!instruction.trim() &&
    chosen.length > 0 &&
    chosen.length <= maxItems &&
    size <= maxChars &&
    chosen.every((i) => evidence[i].field.trim() && evidence[i].value.trim());

  const [wordBusy, setWordBusy] = useState(false);
  const [wordError, setWordError] = useState(false);
  async function downloadWord() {
    if (!snapshot || wordBusy) return;
    setWordBusy(true);
    setWordError(false);
    try {
      const file = await experimentDocx(
        snapshot.report,
        snapshot.evidence.map((r, i) => ({ ...r, id: i + 1 })),
        { at: snapshot.at, sent: snapshot.sent.length, total: snapshot.evidence.length },
      );
      const url = URL.createObjectURL(file);
      Object.assign(document.createElement('a'), { href: url, download: 'experiment-report.docx' }).click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch {
      setWordError(true);
    } finally {
      setWordBusy(false);
    }
  }
  async function generate() {
    if (!ready || pending.current) return;
    const captured = evidence.map((row) => ({ ...row }));
    const sent = chosen;
    const prompt = instruction.trim();
    const submitted = sent.map((i) => ({ id: i + 1, field: captured[i].field, value: captured[i].value }));
    const controller = new AbortController();
    pending.current = controller;
    setConsent(false);
    setBusy(true);
    setError(false);
    try {
      const response = await apiFetch(
        '/api/ai/evidence-report',
        {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ instruction: prompt, evidence: submitted }),
        },
        apiServerUrl,
      );
      if (!response.ok) throw new Error();
      const parsed = reportSchema.parse(await response.json());
      if (controller.signal.aborted) return;
      if (parsed.usage) onUsage?.('anthropic', parsed.model, parsed.usage);
      const checked = checkReport(parsed, submitted, captured.length);
      setSnapshot({ report: checked, evidence: captured, sent, instruction: prompt, at: new Date().toISOString() });
      body.current?.scrollTo(0, 0);
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <>
      <header>
        <h2 id={titleId}>{title()}</h2>
        <button type="button" onClick={() => body.current?.closest('dialog')?.close()}>
          <X size={15} />
          {busy
            ? tr({ ja: '中止して閉じる', en: 'Cancel and close', 'zh-CN': '取消并关闭' })
            : tr({ ja: '閉じる', en: 'Close', 'zh-CN': '关闭' })}
        </button>
      </header>
      <div className="bench-report-body" ref={body}>
        {snapshot && (
          <p className="bench-report-hint">
            {coverage(snapshot)} {new Date(snapshot.at).toLocaleString(document.documentElement.lang || undefined)}
          </p>
        )}
        {stale && (
          <p role="status">
            {tr({
              ja: '分析後に記録が変わりました。表示中の結果と項目は分析時点のもので、Markdown にもこの内容を保存します。現在の記録を使うには結果を破棄してください。',
              en: 'The notebook changed after this analysis. The result and entries shown are from the time of analysis, and Markdown saves these. Discard the result to use the current entries.',
              'zh-CN':
                '分析后记录已更改。当前显示的结果和条目均为分析时的内容，Markdown 也将保存这些内容。如需使用当前记录，请放弃结果。',
            })}
          </p>
        )}
        {report ? (
          <article lang="ja">
            <h3>{report.title}</h3>
            <small>
              {report.model}
              {report.usage ? ' · ' + report.usage.totalTokens.toLocaleString() + ' tokens' : ''}
            </small>
            <p lang={document.documentElement.lang}>{caution()}</p>
            {report.sections.map((section, i) => (
              <section key={i}>
                <h4>{section.heading}</h4>
                <p>
                  {section.text}{' '}
                  {section.citations.map((n) => (
                    <button
                      key={n}
                      type="button"
                      className="bench-cite"
                      aria-label={tr({ ja: '出典 {n}', en: 'Source {n}', 'zh-CN': '来源 {n}' }, { n })}
                      onClick={() => body.current?.querySelector<HTMLElement>('[data-evidence="' + n + '"]')?.focus()}
                    >
                      [{n}]
                    </button>
                  ))}
                </p>
              </section>
            ))}
          </article>
        ) : (
          opusAvailable && (
            <label className="bench-report-prompt">
              {tr({
                ja: '分析の指示（日本語で出力）',
                en: 'Analysis prompt (report in Japanese)',
                'zh-CN': '分析指令（日语报告）',
              })}
              <textarea
                rows={3}
                disabled={busy}
                value={instruction}
                maxLength={4000}
                onChange={(event) => {
                  setEdited(event.target.value);
                  setConsent(false);
                  setError(false);
                }}
              />
            </label>
          )
        )}
        <h3>{sources()}</h3>
        <p className="bench-report-hint">
          {tr({
            ja: 'Markdown は未送信分を含む全項目と分析時の指示を保存します。Word は分析結果と引用した出典を保存します。',
            en: 'Markdown includes every item, even unsent entries, and the analysis prompt. Word includes the result and cited evidence.',
            'zh-CN': 'Markdown 包含所有条目（含未发送的项）和分析指令。Word 保存分析结果和引用的来源。',
          })}
        </p>
        <ol>
          {rows.map(({ field, value, source }, i) => (
            <li tabIndex={-1} key={i} data-evidence={i + 1}>
              <label>
                {opusAvailable && !report && (
                  <input
                    type="checkbox"
                    checked={selected.has(i)}
                    disabled={busy || (!selected.has(i) && selected.size >= maxItems)}
                    onChange={() => {
                      const next = new Set(selected);
                      if (!next.delete(i)) next.add(i);
                      setSelected(next);
                      setConsent(false);
                      setError(false);
                    }}
                  />
                )}
                <b>[{i + 1}]</b>
                <span>
                  <strong>{field}</strong>
                  <span>{value}</span>
                  <small>{source}</small>
                  {snapshot && !snapshot.sent.includes(i) && <small>{notSent()}</small>}
                </span>
              </label>
            </li>
          ))}
        </ol>
      </div>
      <footer>
        {opusAvailable && !report && (
          <>
            {size > maxChars && (
              <p role="alert">
                {tr({
                  ja: '合計5万文字以内に絞ってください。',
                  en: 'Reduce the total to 50,000 characters.',
                  'zh-CN': '请将总长度减少到 5 万个字符以内。',
                })}
              </p>
            )}
            <label>
              <input
                type="checkbox"
                checked={consent}
                disabled={busy || !selected.size}
                onChange={(event) => setConsent(event.target.checked)}
              />
              <span>
                {tr(
                  {
                    ja: '選択した{n}件（上限100件）の項目名・値・メモと指示を Anthropic に送信することに同意します。出典欄は送信しません。API 利用料が発生します。',
                    en: 'I agree to send the selected {n} entries (up to 100), including field names, values, notes and the prompt, to Anthropic. Source lines stay local. API charges apply.',
                    'zh-CN':
                      '我同意将所选 {n} 项（最多 100 项）的字段名、值、备注和指令发送至 Anthropic。来源栏仅保留在本地。需支付 API 费用。',
                  },
                  { n: selected.size },
                )}
              </span>
            </label>
          </>
        )}
        {wordError && (
          <p role="alert">
            {tr({
              ja: 'Wordファイルを作成できませんでした。結果は保持しています。',
              en: 'Word export failed. The result is still available.',
              'zh-CN': 'Word 导出失败，结果仍保留。',
            })}
          </p>
        )}
        {error && (
          <p role="alert">
            {tr({
              ja: '分析結果または出典を確認できませんでした。測定結果は保存できます。',
              en: 'The analysis or its references could not be verified. You can still save the measurements.',
              'zh-CN': '无法核实分析结果或引用，仍可保存测量结果。',
            })}
          </p>
        )}
        <div>
          <button type="button" onClick={() => download(evidence, snapshot)}>
            <Download size={15} />
            {tr({ ja: 'Markdown を保存', en: 'Save Markdown', 'zh-CN': '保存 Markdown' })}
          </button>
          {snapshot && (
            <button disabled={wordBusy} type="button" data-testid="bench-word" onClick={() => void downloadWord()}>
              <Download size={15} />
              {tr({ ja: 'Word を保存', en: 'Save Word', 'zh-CN': '保存 Word' })}
            </button>
          )}
          {report ? (
            <button
              type="button"
              onClick={() => {
                setSnapshot(null);
                body.current?.scrollTo(0, 0);
              }}
            >
              {tr({ ja: '結果を破棄して編集', en: 'Discard result and edit', 'zh-CN': '放弃结果并编辑' })}
            </button>
          ) : (
            opusAvailable && (
              <button type="button" className="bench-report-send" disabled={!ready} onClick={generate}>
                {busy ? (
                  <>
                    <LoaderCircle size={15} />
                    {tr({ ja: '分析中…', en: 'Analyzing…', 'zh-CN': '分析中…' })}
                  </>
                ) : (
                  tr({ ja: 'Opus 5.6 で分析（有料）', en: 'Analyze with Opus 5.6 (paid)', 'zh-CN': '使用 Opus 5.6 分析（付费）' })
                )}
              </button>
            )
          )}
        </div>
      </footer>
    </>
  );
}
