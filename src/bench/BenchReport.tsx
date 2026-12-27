import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, FileText, LoaderCircle, X } from 'lucide-react';
import { z } from 'zod';
import { apiFetch } from '../api';
import { tr, useI18n } from '../i18n';
import './bench-report.css';

type Fact = { field: string; value: string; source: string };
type Props = { evidence: Fact[]; apiServerUrl: string; opusAvailable: boolean };
const maxItems = 100;
const maxChars = 50_000;
const reportSchema = z.object({
  model: z.string().trim().min(1),
  title: z.string().trim().min(1),
  sections: z
    .array(
      z.object({
        heading: z.string().trim().min(1),
        text: z.string().trim().min(1),
        citations: z.array(z.number().int().positive()).min(1),
      }),
    )
    .min(1),
});
type Report = z.infer<typeof reportSchema>;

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
function download(evidence: Fact[], report: Report | null) {
  const lines = ['# ' + title(), '', new Date().toISOString(), ''];
  if (report) {
    lines.push('## ' + literal(report.title), '', literal(report.model), '', caution(), '');
    for (const section of report.sections) {
      lines.push('### ' + literal(section.heading), '', literal(section.text) + ' ' + refs(section.citations), '');
    }
  }
  lines.push('## ' + sources(), '');
  evidence.forEach(({ field, value, source }, i) => {
    lines.push('### [' + (i + 1) + '] ' + literal(field), '', literal(value), '', '> ' + literal(source), '');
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
  // Fresh selection, consent and results whenever the evidence or destination changes.
  const revision = JSON.stringify([props.apiServerUrl, props.opusAvailable, props.evidence]);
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
            <ReportBody key={revision} {...props} titleId={id} />
          </dialog>,
          document.body,
        )}
    </>
  );
}

function ReportBody({ evidence, apiServerUrl, opusAvailable, titleId }: Props & { titleId: string }) {
  const body = useRef<HTMLDivElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [selected, setSelected] = useState(() => new Set(evidence.slice(0, maxItems).map((_, i) => i)));
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const [instruction, setInstruction] = useState(() =>
    tr({
      ja: '測定値とメモを区別し、比較できる条件と差を説明してください。原因を断定せず、次に確かめる項目を挙げてください。',
      en: 'Distinguish measurements from notes. Compare like conditions, explain differences and suggest what to verify next without assuming a cause.',
      'zh-CN': '区分测量值和备注。对比相同条件下的差异，列出下一步需核对的事项，不要断言原因。',
    }),
  );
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
  const chosen = [...selected].sort((a, b) => a - b);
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

  async function generate() {
    if (!ready || pending.current) return;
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
          body: JSON.stringify({
            instruction: instruction.trim(),
            evidence: chosen.map((i, index) => ({ id: index + 1, field: evidence[i].field, value: evidence[i].value })),
          }),
        },
        apiServerUrl,
      );
      if (!response.ok) throw new Error();
      const data = reportSchema.parse(await response.json());
      if (controller.signal.aborted) return;
      // The server numbers only submitted rows. The local report always numbers all rows.
      for (const section of data.sections) {
        section.citations = [...new Set(section.citations)].map((id) => {
          if (id > chosen.length) throw new Error();
          return chosen[id - 1] + 1;
        });
      }
      setReport(data);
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
        {report ? (
          <article lang="ja">
            <h3>{report.title}</h3>
            <small>{report.model}</small>
            <p lang={document.documentElement.lang}>{caution()}</p>
            {report.sections.map((section, i) => (
              <section key={i}>
                <h4>{section.heading}</h4>
                <p>
                  {section.text} <b>{refs(section.citations)}</b>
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
                  setInstruction(event.target.value);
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
            ja: 'Markdown には全項目と出典が入ります。端末内だけで保存できます。',
            en: 'Save all entries and sources locally in Markdown, even without AI.',
            'zh-CN': '无需 AI 即可将所有条目与来源保存为本地 Markdown 文件。',
          })}
        </p>
        <ol>
          {evidence.map(({ field, value, source }, i) => (
            <li key={i}>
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
          <button type="button" onClick={() => download(evidence, report)}>
            <Download size={15} />
            {tr({ ja: 'Markdown を保存', en: 'Save Markdown', 'zh-CN': '保存 Markdown' })}
          </button>
          {report ? (
            <button
              type="button"
              onClick={() => {
                setReport(null);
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
