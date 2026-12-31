import RecoveryBar from './RecoveryBar';
import { useRecovery } from './useRecovery';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FilePlus2,
  FolderOpen,
  PenLine,
  Wrench,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n';
import type { ExtractionRow } from '../extractionFields';
import { analyzeTrial, trialLimits, type TrialAnalysis } from './measurements';
import {
  blank,
  channel,
  example,
  exportRows,
  labels,
  matchesReference,
  origin,
  rangeOf,
  readBook,
  recording,
  referenceOf,
  sameMetric,
  scalar,
  convertedReference,
  addComparison,
  restoreSelection,
  snapshot,
  updateChannel,
  type Book,
  type Channel,
  type BenchNote,
} from './notebook';
import { fmt, signal, sourceKind, summarize, tag, txt as t } from './summary';
import { servo } from './samples';
import { StudyTransfer } from './poseNotebook';
import SignalChart from './SignalChart';
import VideoEvidence from './VideoEvidence';
import RobotTools from './RobotTools';
import BenchReport from './BenchReport';
import './bench.css';

interface Props {
  incoming: File[];
  consumed: () => void;
  open: boolean;
  onClose: () => void;
  rows: ExtractionRow[];
  apiServerUrl: string;
  opusAvailable: boolean;
  onUsage?: (provider: 'anthropic', model: string, usage: import('../types').TokenUsage) => void;
  onSource: (id: string, page: number, blockId: string) => void;
}
const save = (content: string, name: string, type: string) => {
  const a = document.createElement('a');
  a.download = name;
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
const nameFor = (index: number) => (index === 0 ? 'A' : 'B');
const display = (n?: number) => (n === undefined ? '' : String(n));

type RangeDraft = { min: string; max: string; gapMs: string };

function Bounds({
  cfg,
  unit,
  ordinal,
  draft,
  edit,
  apply,
}: {
  cfg: Channel;
  unit: string;
  ordinal: boolean;
  draft?: RangeDraft;
  edit: (next?: RangeDraft) => void;
  apply: (cfg: Channel) => void;
}) {
  const initial = { min: display(cfg.min), max: display(cfg.max), gapMs: display(cfg.gapMs) };
  const values = draft ?? initial;
  const range = rangeOf(values);
  return (
    <form
      className="bn-bounds"
      onSubmit={(e) => {
        e.preventDefault();
        if (range) apply({ ...cfg, ...range });
      }}
    >
      {(['min', 'max', 'gapMs'] as const).map((key, i) => (
        <label key={key}>
          {[t('下限', 'Lower', '下限'), t('上限', 'Upper', '上限'), t('空白の判定', 'Gap over', '间隙超过')][i]}
          <span>{i === 2 ? (ordinal ? t('標本', 'steps', '步') : 'ms') : unit}</span>
          <input
            data-testid={'bound-' + key}
            inputMode="decimal"
            value={values[key]}
            onChange={(e) => {
              const next = { ...values, [key]: e.target.value };
              edit(JSON.stringify(next) === JSON.stringify(initial) ? undefined : next);
            }}
            placeholder="—"
          />
        </label>
      ))}
      {draft && (
        <div className="bn-wide bn-row">
          <button className="bn-link" type="button" onClick={() => edit()}>
            {t('戻す', 'Reset', '还原')}
          </button>
          <button className="bn-primary" disabled={!range} type="submit">
            <Check size={14} />
            {t('範囲を適用', 'Apply range', '应用范围')}
          </button>
        </div>
      )}
      {!range && (
        <p className="bn-wide bn-error" role="alert">
          {t(
            '数値・上下限の順序・正の記録間隔を確認してください。',
            'Check numbers, order and a positive gap.',
            '请检查数字、上下限顺序及正间隔。',
          )}
        </p>
      )}
    </form>
  );
}

function Details({
  stats,
  book,
  active,
  cursor,
  select,
  change,
}: {
  stats: TrialAnalysis[];
  book: Book;
  active: number;
  cursor: number;
  select: (i: number, k: number) => void;
  change: (b: Book) => void;
}) {
  const run = book.runs[active];
  const { samples, metrics } = run.trial;
  const from = Math.max(0, Math.min(samples.length - 5, cursor - 2));
  const unit = run.trial.axis === 'sample' ? '#' : 'ms';
  const [start, mark] = useState<number | null>(null);
  const notes = book.notes.map((note, i) => ({ note, i })).filter(({ note }) => note.trial === active && note.key === book.metric);
  const add = (a: number, b: number) => {
    if (book.notes.length >= 1000) return;
    const note: BenchNote = {
      trial: active === 0 ? 0 : 1,
      key: book.metric,
      start: Math.min(a, b),
      end: Math.max(a, b),
      label: 'observation',
      note: '',
    };
    change({ ...book, notes: [...book.notes, note] });
    mark(null);
  };
  const edit = (index: number, patch: Partial<BenchNote>) =>
    change({ ...book, notes: book.notes.map((n, i) => (i === index ? { ...n, ...patch } : n)) });
  return (
    <>
      <section className="bn-card">
        <div className="bn-row">
          <h3>
            {nameFor(active)} · {t('元の測定行', 'Sample rows', '原始行')}
          </h3>
          <div className="bn-actions">
            <button
              aria-label={t('前の行', 'Previous row', '上一行')}
              disabled={!cursor}
              onClick={() => select(active, cursor - 1)}
            >
              <ChevronLeft size={15} />
            </button>
            <button
              aria-label={t('次の行', 'Next row', '下一行')}
              disabled={cursor >= samples.length - 1}
              onClick={() => select(active, cursor + 1)}
            >
              <ChevronRight size={15} />
            </button>
          </div>
        </div>
        <div className="bn-scroll bn-source-table">
          <table>
            <thead>
              <tr>
                <th>CSV</th>
                <th>{unit}</th>
                {metrics.map((m) => (
                  <th key={m.key} title={m.key} className={m.key === book.metric ? 'bn-key' : ''}>
                    {signal(m.key)} {m.unit}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {samples.slice(from, from + 5).map((s, j) => (
                <tr
                  key={s.line}
                  className={stats[active].gaps.includes(from + j) ? 'bn-after-gap' : ''}
                  data-active={from + j === cursor}
                  onClick={() => select(active, from + j)}
                >
                  <td>
                    <button className="bn-link">L{s.line}</button>
                  </td>
                  <td>
                    {s.timeMs}
                    {stats[active].gaps.includes(from + j) && <small>{t(' 空白後', ' After gap', ' 间隙后')}</small>}
                  </td>
                  {metrics.map((m) => (
                    <td key={m.key} className={m.key === book.metric ? 'bn-key' : ''}>
                      {m.key === 'error_deg' ? fmt(s.values[m.key]) : (s.values[m.key] ?? '—')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="bn-row bn-small">
          <span>
            {t('空欄', 'Missing', '空值')} {stats[active].missing} · {t('空白', 'Gaps', '间隙')}{' '}
            {channel(book).gapMs ? stats[active].gaps.length : '—'}
          </span>
          <div className="bn-actions">
            {start === null ? (
              <button onClick={() => mark(cursor)}>{t('区間の開始', 'Start span', '起点')}</button>
            ) : (
              <button onClick={() => mark(null)}>
                L{samples[start].line} <X size={12} />
              </button>
            )}
            <button disabled={book.notes.length >= 1000} onClick={() => add(start ?? cursor, cursor)}>
              <PenLine size={14} />
              {start === null ? t('この行にメモ', 'Note on row', '记录此行') : t('ここまで記録', 'End span', '记录至此')}
            </button>
          </div>
        </div>
      </section>
      {!!notes.length && (
        <section className="bn-card">
          <h3>
            {t('観察と介入の記録', 'Observations and interventions', '观察与干预')} · {notes.length}
          </h3>
          {notes
            .slice()
            .reverse()
            .map(({ note: n, i }) => (
              <div className="bn-note" key={i}>
                <div className="bn-row">
                  <button className="bn-link" onClick={() => select(active, n.start)}>
                    L{samples[n.start].line}
                    {n.start !== n.end && <> – L{samples[n.end].line}</>} · {samples[n.start].timeMs} {unit} ·{' '}
                    {fmt(samples[n.start].values[n.key])} {metrics.find((m) => m.key === n.key)?.unit}
                  </button>
                  <select
                    aria-label={t('分類', 'Tag', '分类')}
                    value={n.label}
                    onChange={(e) => edit(i, { label: e.target.value as BenchNote['label'] })}
                  >
                    {labels.map((l) => (
                      <option key={l} value={l}>
                        {tag(l)}
                      </option>
                    ))}
                  </select>
                  <button
                    aria-label={t('メモを削除', 'Delete note', '删除备注')}
                    onClick={() => change({ ...book, notes: book.notes.filter((_, k) => k !== i) })}
                  >
                    <X size={15} />
                  </button>
                </div>
                <textarea
                  aria-label={t('メモ', 'Notes', '备注')}
                  placeholder={t(
                    '観察した事実、変更したこと、次に試すこと',
                    'What happened, what changed, what to test next',
                    '现象、改动、下次计划',
                  )}
                  maxLength={1000}
                  value={n.note}
                  onChange={(e) => edit(i, { note: e.target.value })}
                />
              </div>
            ))}
        </section>
      )}
    </>
  );
}

function ReviewList({
  stats,
  active,
  cursor,
  select,
  book,
  unit,
}: {
  stats: TrialAnalysis;
  active: number;
  cursor: number;
  select: (i: number, k: number) => void;
  book: Book;
  unit: string;
}) {
  const run = book.runs[active].trial;
  const [page, show] = useState(0);
  const size = 6;
  const start = Math.min(page * size, Math.max(0, Math.floor((stats.events.length - 1) / size) * size));
  const bound = channel(book);
  return (
    <section className="bn-card bn-review">
      <div className="bn-row">
        <h3>
          {nameFor(active)} · {t('範囲外の区間', 'Outside range', '范围外区间')}
        </h3>
        <b>
          {(bound.min == null && bound.max == null) || !stats.count ? t('未判定', 'Not checked', '未检查') : stats.events.length}
        </b>
      </div>
      {stats.events.length === 0 && (
        <p>
          {bound.min === undefined && bound.max === undefined
            ? t(
                '確認したい下限・上限を設定してください。',
                'Set a lower or upper bound to review intervals.',
                '请先设置下限或上限。',
              )
            : !stats.count
              ? t('有効な測定値がありません。', 'No valid samples.', '无有效数据。')
              : t('記録された値は範囲内です。', 'Recorded values are within range.', '已记录的数值在范围内。')}
        </p>
      )}
      {stats.events.slice(start, start + size).map((e) => (
        <button
          className="bn-event"
          key={e.start}
          aria-pressed={cursor >= e.start && cursor <= e.end}
          onClick={() => select(active, e.peakIndex)}
        >
          <span>
            {run.samples[e.start].timeMs}
            {e.start !== e.end ? ' – ' + run.samples[e.end].timeMs : ''} {run.axis === 'sample' ? '#' : 'ms'}
            <small>
              CSV L{run.samples[e.peakIndex].line} · {e.end - e.start + 1} {t('点', 'pts', '点')}
            </small>
          </span>
          <b>
            {e.kind === 'high' ? '↑' : '↓'} {fmt(e.peak)} {unit}
          </b>
        </button>
      ))}
      {stats.events.length > size && (
        <div className="bn-row">
          <button disabled={!start} onClick={() => show(start / size - 1)}>
            ←
          </button>
          {start + 1}–{Math.min(stats.events.length, start + size)} / {stats.events.length}
          <button disabled={start + size >= stats.events.length} onClick={() => show(start / size + 1)}>
            →
          </button>
        </div>
      )}
      {!!stats.gaps.length && (
        <button className="bn-link" onClick={() => select(active, stats.gaps.find((i) => i > cursor) ?? stats.gaps[0])}>
          {t('次の記録の空白へ', 'Next gap', '下个间隙')} ({stats.gaps.length}) →
        </button>
      )}
      <p>
        {t(
          '判定は測定点のみ。故障原因や安全性は判定しません。',
          'Flags reflect recorded points only. No diagnosis or safety assessment.',
          '仅检查已记录的测量值，不判断故障原因或安全性。',
        )}
      </p>
    </section>
  );
}

export default function BenchWorkspace({
  incoming,
  consumed,
  open,
  onClose,
  rows,
  onSource,
  opusAvailable,
  apiServerUrl,
  onUsage,
}: Props) {
  const { language } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const mode = useRef<'open' | 'compare'>('open');
  const [book, set] = useState<Book>();
  const [active, activate] = useState(0);
  const [cursor, move] = useState(0);
  const [tools, showTools] = useState(false);
  // A slow File read must not revive a discarded prompt on the next visit.
  const operation = useRef(0);
  const [busy, lock] = useState(true);
  const [error, fail] = useState('');
  const [dirty, flag] = useState(false);
  const line = book?.runs[active]?.trial.samples[cursor]?.line;
  const recovery = useRecovery(
    open,
    book,
    dirty,
    book && (() => snapshot(book, line === undefined ? undefined : { trial: active === 0 ? 0 : 1, line })),
  );
  const [version, bump] = useState(0);
  const [hint, help] = useState(false);
  const [conditionsOpen, showConditions] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [drafts, setDrafts] = useState(new Map<string, RangeDraft>());
  const unsaved = dirty || drafts.size > 0;
  const editBounds = (key: string, next?: RangeDraft) => {
    setDrafts((previous) => {
      const result = new Map(previous);
      if (next) result.set(key, next);
      else result.delete(key);
      return result;
    });
  };
  const change = (next: Book) => {
    setDownloaded(false);
    set(next);
    flag(true);
  };
  const pick = (i: number, index: number) => {
    activate(i);
    move(index);
  };
  const load = (opened: Book, edited = false, sameNotebook = false) => {
    if (!sameNotebook) {
      recovery.leave();
      setPending(undefined);
    }

    // Consume the saved pointer once. active and cursor own live navigation.
    const { selection, ...next } = opened;
    dialog.current?.scrollTo(0, 0);
    set(next);
    showConditions(next.compare);
    setDownloaded(false);
    setDrafts(new Map());
    flag(edited);
    fail(
      selection === null
        ? t(
            '保存された選択行を復元できません。既定の行を表示しています。',
            'The saved row could not be restored. Showing the default row.',
            '无法恢复已保存的选中行，当前显示默认行。',
          )
        : '',
    );
    bump((v) => v + 1);
    const restored = restoreSelection(next, selection);
    if (restored) {
      pick(restored.trial, restored.index);
      return;
    }
    const i = next.runs.length - 1;
    pick(i, analyzeTrial(next.runs[i].trial, next.metric, channel(next)).events[0]?.peakIndex ?? 0);
  };
  useEffect(() => {
    const d = dialog.current!;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => {
    let live = true;
    example('simulation')
      .then((next) => {
        if (live) load(next);
      })
      .catch(() => {
        if (live) fail(t('サンプルを開けませんでした', 'Example unavailable', '示例不可用'));
      })
      .finally(() => {
        if (live) lock(false);
      });
    return () => {
      live = false;
    };
  }, []);
  const [pending, setPending] = useState<{ question: string; action: () => void; label?: string }>();
  const confirmAction = (question: string, action: () => void, label?: string) => {
    fail('');
    setPending({ question, action, label });
    dialog.current?.scrollTo(0, 0);
  };
  const replace = (action: () => void, destination: string) =>
    unsaved
      ? confirmAction(
          destination +
            ' · ' +
            t(
              '未保存の変更と未適用の範囲を破棄して開きますか？',
              'Discard unsaved edits and unapplied bounds to open this?',
              '要放弃未保存的更改和未应用的范围并打开吗？',
            ),
          action,
        )
      : action();
  const ingest = async (file: File, how: 'open' | 'compare', second?: File) => {
    if (busy) return;
    const request = ++operation.current;
    lock(true);
    fail('');
    try {
      if (/\.json$/i.test(file.name) && how === 'open') {
        if (file.size > 48 * 1024 * 1024) throw Error('size');
        const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
        const next = await readBook(text);
        if (request === operation.current) load(next, file instanceof StudyTransfer);
        return;
      }
      async function fromCsv(file: File) {
        if (file.size > trialLimits.bytes || !/\.csv$/i.test(file.name)) throw Error('csv');
        const csv = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
        return recording(file.name, csv);
      }
      const incoming = await fromCsv(file);
      if (request !== operation.current) return;
      if (second) {
        const other = await fromCsv(second);
        if (request === operation.current) load(blank([incoming, other]));
        return;
      }
      if (how === 'compare' && book) {
        const next = addComparison(book, incoming);
        const add = () => load(next, true, true);

        const cleared = book.settings.some((s) => !next.settings.includes(s));
        const lost = [
          drafts.size ? t('未適用の範囲', 'Unapplied bounds', '未应用的范围') : '',
          book.purpose.trim() ? t('比較目的', 'Comparison purpose', '对比目的') : '',
          cleared
            ? t(
                '異なる種類の記録を開くため、確認範囲と参照値',
                'Bounds and references from the other source type',
                '其他类型记录的检查范围和参考值',
              )
            : '',
        ].filter(Boolean);
        if (lost.length)
          confirmAction(
            file.name +
              ' · ' +
              lost.join(' / ') +
              ' · ' +
              t('これらを破棄して比較しますか？', 'Discard these to compare?', '放弃这些内容进行对比吗？'),
            add,
          );
        else add();
      } else load(blank([incoming]));
    } catch (cause) {
      if (request !== operation.current) return;
      const detail = cause instanceof Error && 'line' in cause ? cause.message : '';
      if (cause instanceof Error && cause.message === 'No shared channel') {
        fail(
          t(
            '横軸と列名・単位が一致する測定がありません。',
            'No common metric with matching axis and units.',
            '没有横轴和单位均匹配的列。',
          ),
        );
        return;
      }
      fail(
        detail ||
          t(
            '読込不可。UTF-8の計測CSV（10 MB以内）または保存したノートを指定してください。',
            'Use UTF-8 CSV (up to 10 MiB) or a valid saved notebook.',
            '请使用 UTF-8 CSV（最多10 MiB）或已保存的笔记。',
          ),
      );
    } finally {
      if (request === operation.current) lock(false);
    }
  };
  const openFiles = (files: File[]) => {
    if (busy || pending || recovery.checking) return;
    if (files.length !== 1 && !(files.length === 2 && files.every((f) => /\.csv$/i.test(f.name)))) {
      fail(
        t(
          'CSV 1〜2件、またはノート1件を選んでください。',
          'Choose one or two CSVs or a notebook.',
          '请选择一至两个 CSV 或一本笔记。',
        ),
      );
      return;
    }
    showTools(false);
    replace(() => void ingest(files[0], 'open', files[1]), files.map((f) => f.name).join(' / '));
  };
  const handled = useRef(new WeakSet<File[]>());
  useEffect(() => {
    if (!open || busy || pending || recovery.checking || !incoming.length || handled.current.has(incoming)) return;
    handled.current.add(incoming);
    consumed();
    openFiles(incoming);
  }, [open, busy, pending, incoming, recovery.checking]);
  useEffect(() => {
    if (!unsaved) return;
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [unsaved]);
  const cfg = book ? channel(book) : undefined;
  const trials = useMemo(() => book?.runs.map((r) => r.trial) ?? [], [book?.runs]);
  const stats = useMemo(
    () => (book && cfg ? trials.map((r) => analyzeTrial(r, book.metric, cfg)) : []),
    [trials, book?.metric, cfg?.min, cfg?.max, cfg?.gapMs],
  );

  const candidates = useMemo(
    () =>
      rows.flatMap((row) => {
        const ref = referenceOf(row);
        return ref ? [{ row, ref }] : [];
      }),
    [rows],
  );
  const ref = cfg?.reference;
  const linked = useMemo(() => (ref ? candidates.findIndex(({ row }) => matchesReference(ref, row)) : -1), [ref, candidates]);
  const original = candidates[linked]?.row;
  const facts = useMemo(() => (book ? summarize(book, stats, !!original) : []), [book, stats, original, language]);
  const run = book?.runs[active];
  const available = trials[0]?.metrics.filter((m) => trials.every((r) => sameMetric(r, trials[0], m.key))) ?? [];
  const unit = available.find((m) => m.key === book?.metric)?.unit ?? '';
  const applied = (r: Channel) => {
    if (book) change({ ...updateChannel(book, r), compare: false });
  };
  const converted = cfg && original ? convertedReference(cfg, unit) : undefined;
  const headerUnits =
    unit === 'mA' || unit === 'A'
      ? ['mA', 'A']
      : unit === 'V' || unit === 'mV'
        ? ['mV', 'V']
        : unit === 'deg' || unit === '°'
          ? ['deg', '°']
          : unit.length <= 24 && scalar('1 ' + unit, unit) !== undefined
            ? [unit]
            : [];
  const sampleValue = run?.trial.samples[cursor]?.values[book?.metric ?? ''];
  const ordinal = run?.trial.axis === 'sample';
  const selected = run?.trial.samples[cursor];
  const choose = (how: 'open' | 'compare') => {
    mode.current = how;
    const input = fileRef.current!;
    input.accept = how === 'compare' ? '.csv' : '.csv,.json';
    input.multiple = how === 'open';
    input.click();
  };
  const close = () => {
    operation.current++;
    if (book) lock(false);
    setPending(undefined);
    dialog.current?.close();
    onClose();
  };
  const dual = trials.length === 2;
  const sim = book?.runs.every((r) => origin(r.csv) === 'simulation');
  const uci = book?.runs.some((r) => origin(r.csv) === 'uci');
  const demo = (kind: 'uci' | 'simulation') =>
    replace(
      async () => {
        const request = ++operation.current;
        lock(true);
        try {
          const next = await example(kind);
          if (request === operation.current) load(next);
        } catch {
          if (request === operation.current) fail(t('サンプルを開けませんでした', 'Example unavailable', '示例不可用'));
        } finally {
          if (request === operation.current) lock(false);
        }
      },
      kind === 'uci'
        ? t('ロボット把持（UCI）', 'Grasp (UCI)', '抓取（UCI）')
        : t('サーボ（模擬）', 'Servo (simulated)', '舵机（模拟）'),
    );
  const restore = (version: string) =>
    replace(
      async () => {
        const request = ++operation.current;
        lock(true);
        try {
          const next = await readBook(await recovery.read(version));
          if (request === operation.current) load(next, true);
        } catch {
          if (request === operation.current)
            fail(t('復元用コピーを開けませんでした。', 'Could not open the recovery copy.', '无法打开恢复副本。'));
          void recovery.refresh().catch(() => undefined);
        } finally {
          if (request === operation.current) lock(false);
        }
      },
      t('復元用コピー', 'Recovery copy', '恢复副本'),
    );
  const download = (format: 'json' | 'csv') => {
    if (!book || busy || pending) return;
    fail('');
    try {
      if (format === 'csv') save(exportRows(book, stats, !!original), 'intervals.csv', 'text/csv;charset=utf-8');
      else {
        save(
          snapshot(book, selected && { trial: active === 0 ? 0 : 1, line: selected.line }),
          'experiment.astra.json',
          'application/json',
        );
        // A browser download can still be cancelled or blocked.
        setDownloaded(true);
      }
    } catch {
      fail(t('ノートを保存できません。', 'Could not save the notebook.', '笔记保存失败。'));
    }
  };

  return createPortal(
    <dialog
      ref={dialog}
      className="bn-dialog"
      aria-label={t('実験ノート', 'Experiment notebook', '实验笔记')}
      onCancel={(e) => {
        // File inputs also emit cancel when the operating system picker closes.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        if (pending) setPending(undefined);
        else close();
      }}
      onClose={(e) => {
        // Synchronize the parent even if the platform forced a close.
        if (e.target === e.currentTarget && !e.currentTarget.open && open) close();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onDragEnter={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onDragLeave={(e) => e.stopPropagation()}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        openFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <header className="bn-header">
        <button className="bn-back" onClick={close}>
          <ArrowLeft size={16} />
          {t('文書へ', 'Documents', '文档')}
        </button>
        <nav aria-label={t('実験メニュー', 'Experiment views', '实验菜单')}>
          <button aria-pressed={!tools} onClick={() => showTools(false)}>
            <Activity size={16} />
            {t('実験ノート', 'Experiment notebook', '实验笔记')}
          </button>
          <button disabled={busy || !!pending} aria-pressed={tools} onClick={() => showTools(true)}>
            <Wrench size={15} />
            {t('ロボットツール', 'Robot tools', '机器人工具')}
          </button>
        </nav>
        <div className="bn-actions" style={tools ? { display: 'none' } : undefined} inert={busy || !!pending}>
          {(unsaved || recovery.on) && (
            <span className="bn-state" aria-live="polite">
              {recovery.on && recovery.state.kind === 'failed'
                ? t('自動保存停止', 'Copy failed', '自动保存停止')
                : recovery.on && recovery.state.kind === 'pending'
                  ? t('自動保存中', 'Copying…', '自动保存中')
                  : recovery.on && recovery.state.kind === 'saved' && !drafts.size
                    ? t('自動保存済み', 'Copy saved', '已保存副本')
                    : t('未保存の変更あり', 'Unsaved changes', '有未保存的修改')}
            </span>
          )}
          <button
            disabled={busy || !book}
            onClick={() => download('json')}
            title={t(
              '元のCSVと設定・メモをJSONに保存',
              'Save CSV data, settings and notes as JSON',
              '将原始数据、设置和备注保存为 JSON',
            )}
          >
            <Download size={15} />
            {t('ノートを保存', 'Save notebook', '保存笔记')}
            {dirty ? ' *' : ''}
          </button>
          <BenchReport onUsage={onUsage} key={version} evidence={facts} apiServerUrl={apiServerUrl} opusAvailable={opusAvailable} />
        </div>
        {!tools && !pending && !busy && (drafts.size > 0 || (dirty && downloaded)) && (
          <div className="bn-save-status" role="status">
            {drafts.size > 0 && (
              <span className="bn-unapplied" data-testid="bench-unapplied">
                {t(
                  '未適用の範囲は保存・分析に含まれません。適用するか戻してください。',
                  'Apply or reset pending bounds. They are excluded from saves and reports.',
                  '未应用的范围不会保存或用于分析，请应用或还原。',
                )}{' '}
                {[...drafts.keys()].map(signal).join(', ')}
              </span>
            )}
            {dirty && downloaded && (
              <>
                <span>{t('ダウンロード先を確認してください。', 'Check the downloaded file.', '请检查下载的文件。')}</span>
                <button data-testid="bench-saved" onClick={() => flag(false)}>
                  <Check size={14} />
                  {t('保存を確認した', 'File is saved', '已确认保存')}
                </button>
              </>
            )}
          </div>
        )}
      </header>
      <input
        hidden
        multiple
        type="file"
        ref={fileRef}
        data-testid="bench-file"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          if (!files.length || busy || pending) return;
          const how = mode.current;
          mode.current = 'open';
          event.currentTarget.multiple = true;
          if (how === 'open') openFiles(files);
          else if (files.length === 1) void ingest(files[0], 'compare');
          else fail(t('比較用の CSV は1件を選んでください。', 'Choose one comparison CSV.', '请选择一个对比 CSV。'));
        }}
      />
      {pending && (
        <div className="bn-message bn-row" role="alert">
          <span>{pending.question}</span>
          <div className="bn-actions">
            <button autoFocus onClick={() => setPending(undefined)}>
              {t('キャンセル', 'Cancel', '取消')}
            </button>
            <button
              className="bn-discard"
              onClick={() => {
                setPending(undefined);
                pending.action();
              }}
            >
              {pending.label ?? t('変更を破棄して続ける', 'Discard and continue', '放弃更改并继续')}
            </button>
          </div>
        </div>
      )}
      {error && (
        <p className="bn-message" role="alert">
          {error}
        </p>
      )}
      {(!tools || recovery.state.kind === 'failed') && (
        <div inert={busy || !!pending}>
          <RecoveryBar
            recovery={recovery}
            offer={!!book && (dirty || book.runs.some((r) => origin(r.csv) === 'file'))}
            onRestore={restore}
            confirm={confirmAction}
          />
        </div>
      )}
      {tools ? (
        <RobotTools />
      ) : book && cfg && run && selected ? (
        <div className="bn-content" inert={busy || !!pending || recovery.checking}>
          <div className="bn-toolbar">
            <button className="bn-primary" disabled={busy} onClick={() => choose('open')}>
              <FolderOpen size={16} />
              {t('CSV・ノートを開く', 'Open CSV or notebook', '打开 CSV 或笔记')}
            </button>
            <button disabled={busy} onClick={() => help(!hint)} aria-expanded={hint}>
              <BookOpen size={15} />
              {t('CSVの書き方', 'CSV format', 'CSV 格式')}
            </button>
            <div className="bn-examples">
              <span>{t('例を開く', 'Examples', '示例')}</span>
              <button disabled={busy} onClick={() => demo('simulation')}>
                {t('サーボ（模擬）', 'Servo (simulated)', '舵机（模拟）')}
              </button>
              <button disabled={busy} onClick={() => demo('uci')}>
                {t('ロボット把持（UCI）', 'Grasp (UCI)', '抓取（UCI）')}
              </button>
            </div>
          </div>
          {hint && (
            <div className="bn-hint">
              <code>
                time_ms,current_mA,target_deg,angle_deg
                <br />
                0,120,0,0
                <br />
                20,180,30,2
              </code>
              <p>
                {t(
                  'UTF-8。横軸は time_ms・time_s・timestamp_ms または先頭の sample。数値列の空欄は欠測。current_A は mA に換算し、目標と実測があれば角度差も計算します。',
                  'UTF-8. Use time_ms, time_s, timestamp_ms or sample as first column. Blank cells are missing. current_A becomes mA. Target and actual angles add absolute error.',
                  'UTF-8。横轴为 time_ms、time_s、timestamp_ms 或首列 sample。空白为缺失值。current_A 转为 mA，有目标和实测角时计算角度差。',
                )}
              </p>
              <button onClick={() => save(servo[0], 'servo-example.csv', 'text/csv')}>
                {t('例を保存', 'Save example', '保存示例')}
              </button>
            </div>
          )}
          {sim && (
            <p className="bn-tip">
              {t(
                '模擬ログと練習用の範囲です。実測ログを開くと設定も切り替わります。',
                'Simulated readings and example bounds. Opening a recording replaces these settings.',
                '模拟数据及示例范围。导入日志后会替换设置。',
              )}
            </p>
          )}
          {book.runs.some((r) => origin(r.csv) !== origin(book.runs[0].csv)) && (
            <p className="bn-tip">
              {t(
                '異なる種類の記録を表示中です。例の範囲設定は引き継ぎません。',
                'Different sources. Example limits have not been carried over.',
                '记录来源不同，未沿用示例范围。',
              )}
            </p>
          )}
          {uci && (
            <p className="bn-tip">
              {t(
                '把持位置に近づく動作の記録。検知後の15点です。物理単位は不明です。',
                'Approach to grasp. 15 points after detection, physical units unspecified.',
                '接近抓取位置的记录。检测后15点，物理单位未知。',
              )}{' '}
              <a href="https://doi.org/10.24432/C5M89N" target="_blank" rel="noreferrer">
                Lopes &amp; Camarinha-Matos · UCI · LP1 #1 / #19
              </a>{' '}
              ·{' '}
              <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">
                CC BY 4.0
              </a>
            </p>
          )}
          <div className="bn-grid">
            <div className="bn-stack">
              <section className="bn-card">
                <div className="bn-row bn-heading">
                  <select
                    aria-label={t('測定項目', 'Signal', '测量项')}
                    data-testid="bench-metric"
                    value={book.metric}
                    onChange={(e) => {
                      change({ ...book, metric: e.target.value, compare: false });
                      pick(active, cursor);
                    }}
                  >
                    {available.map((m) => (
                      <option key={m.key} value={m.key}>
                        {signal(m.key)} {m.unit ? '· ' + m.unit : ''}
                      </option>
                    ))}
                  </select>
                  <span>
                    {ordinal
                      ? t('標本番号', 'Sample index', '样本序号')
                      : t('各試行の開始からの時間', 'Elapsed since each start', '各次开始后的时间')}{' '}
                    {unit ? '' : t('· 単位不明', '· Unknown unit', '· 单位未知')}
                  </span>
                </div>
                <div className="bn-series">
                  {book.runs.map((r, i) => (
                    <button
                      key={i}
                      aria-pressed={i === active}
                      onClick={() => pick(i, stats[i].events[0]?.peakIndex ?? 0)}
                      title={r.name}
                    >
                      <span className={'bn-dot bn-' + i}>{nameFor(i)}</span>
                      <span className="bn-series-name">{r.name}</span>
                      <small>
                        {r.trial.samples.length} {t('点', 'pts', '点')}
                      </small>
                    </button>
                  ))}
                  {!dual ? (
                    <button onClick={() => choose('compare')} disabled={busy}>
                      <FilePlus2 size={14} />
                      {t('比較用CSVを追加', 'Add comparison', '添加对比 CSV')}
                    </button>
                  ) : (
                    <button
                      className="bn-remove"
                      aria-label={t('Bを外す', 'Remove B', '移除 B')}
                      disabled={busy}
                      onClick={() => {
                        const remove = () => {
                          change({
                            ...book,
                            compare: false,
                            purpose: '',
                            runs: [book.runs[0]],
                            settings: book.settings.filter((s) => trials[0].metrics.some((m) => m.key === s.key)),
                            notes: book.notes.filter((n) => n.trial === 0),
                          });
                          pick(0, 0);
                        };
                        if (book.notes.some((n) => n.trial === 1) || book.runs[1].condition.trim() || book.purpose.trim())
                          confirmAction(
                            t(
                              'Bの測定条件とメモも削除されます。外しますか？',
                              'Also discard B conditions and notes?',
                              '同时移除 B 的条件和备注吗？',
                            ),
                            remove,
                          );
                        else remove();
                      }}
                    >
                      <X size={15} />
                    </button>
                  )}
                </div>
                <div className="bn-quick">
                  <b>
                    {nameFor(active)} · {ordinal ? '#' : ''}
                    {selected.timeMs}
                    {ordinal ? '' : ' ms'} · {fmt(selected.values[book.metric])} {unit} · CSV L{selected.line}
                    {converted !== undefined && sampleValue != null && (
                      <>
                        {' '}
                        · {t('参照との差', 'From reference', '与参考值之差')} {fmt(sampleValue - converted)} {unit}{' '}
                        {!run.condition.trim() && t('（条件未入力）', '(conditions unknown)', '（未记录条件）')}
                      </>
                    )}
                  </b>
                  <button
                    className="bn-link"
                    onClick={() => {
                      dialog.current?.querySelector('.bn-source-table')?.scrollIntoView({ block: 'center' });
                    }}
                  >
                    {t('この行の全項目とメモへ', 'View row and notes', '查看数据行与备注')} ↓
                  </button>
                </div>
                <SignalChart
                  reference={converted}
                  trials={trials}
                  metric={book.metric}
                  range={cfg}
                  analysis={stats}
                  active={active}
                  cursor={cursor}
                  onPick={pick}
                />
                <div className="bn-scroll">
                  <table className="bn-stats">
                    <thead>
                      <tr>
                        <th>{t('試行', 'Run', '试验')}</th>
                        <th>{t('最小', 'Min', '最小')}</th>
                        <th>{t('標本平均', 'Sample mean', '样本均值')}</th>
                        <th>{t('最大', 'Max', '最大')}</th>
                        <th>{t('変動幅', 'Span', '极差')}</th>
                        <th>{t('空欄', 'Missing', '空值')}</th>
                        <th>{t('記録の空白', 'Gaps', '间隙')}</th>
                        <th>{t('範囲外', 'Outside', '超范围')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stats.map((s, i) => (
                        <tr key={i} data-active={i === active} onClick={() => pick(i, s.events[0]?.peakIndex ?? 0)}>
                          <td>
                            <b>{nameFor(i)}</b>
                          </td>
                          <td>{fmt(s.min)}</td>
                          <td>{fmt(s.mean)}</td>
                          <td>{fmt(s.max)}</td>
                          <td>{s.max != null && s.min != null ? fmt(s.max - s.min) : '—'}</td>
                          <td>{s.missing}</td>
                          <td>{cfg.gapMs ? s.gaps.length : '—'}</td>
                          <td>
                            {(cfg.min == null && cfg.max == null) || !s.count
                              ? '—'
                              : s.events.length +
                                ' ' +
                                t('区間', 'intervals', '段') +
                                ' · ' +
                                s.events.reduce((n, e) => n + e.end - e.start + 1, 0) +
                                ' ' +
                                t('点', 'pts', '点')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="bn-axis-help">
                  <span>
                    {cfg.gapMs
                      ? t(
                          '平均は測定点のみ。空白部分は補間しません。',
                          'Only recorded samples contribute to the mean.',
                          '均值仅含实测点，不插值。',
                        )
                      : t(
                          '空白判定は未設定。線は記録点を結んでいます。',
                          'Gap check off. Lines connect recorded points.',
                          '未检查时间间隙，线条连接采样点。',
                        )}
                  </span>
                  {!!stats[active].gaps.length && (
                    <strong>
                      {t('最初の空白', 'First gap', '首次间隙')} · {run.trial.samples[stats[active].gaps[0] - 1].timeMs} →{' '}
                      {run.trial.samples[stats[active].gaps[0]].timeMs} {ordinal ? '#' : 'ms'}
                    </strong>
                  )}
                </div>
                {open && (
                  <VideoEvidence
                    metric={book.metric}
                    apiServerUrl={apiServerUrl}
                    onAdd={
                      book.notes.length >= 1000
                        ? undefined
                        : (note) => {
                            change({
                              ...book,
                              notes: [
                                ...book.notes,
                                {
                                  key: book.metric,
                                  trial: active === 0 ? 0 : 1,
                                  start: cursor,
                                  end: cursor,
                                  label: 'unclear',
                                  note,
                                },
                              ],
                            });
                            requestAnimationFrame(() =>
                              dialog.current?.querySelector<HTMLTextAreaElement>('.bn-note textarea')?.focus(),
                            );
                          }
                    }
                    slot={active === 0 ? 'A' : 'B'}
                    trial={run.trial}
                    cursor={cursor}
                    onPick={(index) => pick(active, index)}
                  />
                )}
                {dual && (
                  <details className="bn-conditions" open={conditionsOpen} onToggle={(e) => showConditions(e.currentTarget.open)}>
                    <summary>
                      {t('比較条件と標本平均の差', 'Conditions & difference in sample means', '对比条件与均值差')} ·{' '}
                      {book.compare && stats.every((s) => s.mean !== null)
                        ? `B − A = ${fmt(stats[1].mean! - stats[0].mean!)} ${unit}`
                        : t('未確認', 'Unverified', '未确认')}
                    </summary>
                    <input
                      placeholder={t(
                        '例：同じ負荷で部品だけ変更',
                        'Example: same load, different part',
                        '例如：相同负载，更换零件',
                      )}
                      aria-label={t('比較目的', 'Purpose', '对比目的')}
                      value={book.purpose}
                      maxLength={500}
                      onChange={(e) => change({ ...book, purpose: e.target.value, compare: false })}
                    />
                    <label>
                      <input
                        type="checkbox"
                        checked={book.compare}
                        onChange={(e) => change({ ...book, compare: e.target.checked })}
                      />{' '}
                      {unit
                        ? t(
                            '単位・測定条件・比較区間を確認した',
                            'I checked units, conditions and time spans',
                            '已核对单位、条件和区间',
                          )
                        : t(
                            '単位不明を了承し、測定条件と比較区間を確認した',
                            'Units unknown. I checked conditions and time spans.',
                            '单位未知。已核对条件和区间。',
                          )}
                    </label>
                  </details>
                )}
              </section>
              <Details
                key={version + ':' + active + ':' + book.metric}
                stats={stats}
                book={book}
                active={active}
                cursor={cursor}
                select={pick}
                change={change}
              />
            </div>
            <aside className="bn-stack">
              <section className="bn-card">
                <div className="bn-row">
                  <h3>{t('確認範囲', 'Review bounds', '检查范围')}</h3>
                  <small>{signal(book.metric)}</small>
                </div>
                <Bounds
                  cfg={cfg}
                  unit={unit}
                  ordinal={ordinal}
                  draft={drafts.get(cfg.key)}
                  edit={(next) => editBounds(cfg.key, next)}
                  apply={(next) => {
                    editBounds(cfg.key);
                    applied(next);
                  }}
                />
                <details open={ref ? true : undefined}>
                  <summary>{t('仕様書の値と照合', 'Link a specification', '关联规格值')}</summary>
                  {candidates.length ? (
                    <select
                      aria-label={t('出典', 'Source', '来源')}
                      value={String(linked)}
                      onChange={(e) =>
                        applied({ ...cfg, headerUnit: undefined, reference: candidates[Number(e.target.value)]?.ref })
                      }
                    >
                      <option value="-1">{t('参照値を選ぶ', 'Choose a value', '选择参考值')}</option>
                      {candidates.map(({ ref: r }, i) => (
                        <option key={i} value={i}>
                          {r.field} · {r.value.slice(0, 64)} · {r.fileName} p.{r.sourcePageNumber}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p>
                      {t(
                        '「文書へ」から仕様書を開き、抽出項目でモーター仕様書を選んで実行します。',
                        'Open a datasheet in Documents, apply the motor preset and run extraction.',
                        '请先打开规格书，选择电机模板并执行提取。',
                      )}
                    </p>
                  )}
                  {ref && (
                    <div className="bn-ref">
                      <b>
                        {ref.field} · {ref.value}
                      </b>
                      <small>
                        {ref.fileName} · p.{ref.sourcePageNumber}
                      </small>
                      {ref.note && <small>{ref.note}</small>}
                      {!original && (
                        <p role="status">
                          {t(
                            '現在の抽出結果では一致を確認できません。ノート保存時の参照値です。',
                            'Saved reference only. Not verified against current results.',
                            '仅显示已保存的参考值，未与当前结果匹配。',
                          )}
                        </p>
                      )}
                      {original && (
                        <button
                          className="bn-link"
                          onClick={() => {
                            close();
                            onSource(original.documentId, original.pageNumber!, original.blockId!);
                          }}
                        >
                          {t('原文を確認', 'View source', '查看原文')}
                          <ArrowUpRight size={14} />
                        </button>
                      )}
                      <p>
                        {t(
                          '型番・負荷・単位を原文で確認してください。',
                          'Confirm model, load and units before applying.',
                          '应用前请确认型号、负载和单位。',
                        )}
                      </p>
                      {original && headerUnits.length > 0 && /^[+-]?[0-9０-９.．]+$/u.test(ref.value.trim()) && (
                        <label>
                          {t('原文で確認した列の単位', 'Unit checked in source', '在原文中确认的单位')}
                          <select
                            data-testid="header-unit"
                            value={cfg.headerUnit ?? ''}
                            onChange={(e) => applied({ ...cfg, headerUnit: e.target.value || undefined })}
                          >
                            <option value="">{t('未設定', 'Unset', '未设置')}</option>
                            {headerUnits.map((u) => (
                              <option key={u}>{u}</option>
                            ))}
                          </select>
                        </label>
                      )}
                      {converted !== undefined && (
                        <b>
                          {t('参照線', 'Reference line', '参考线')} {converted} {unit} ·{' '}
                          {t('上限とは別です', 'Independent of bounds', '独立于上限')}
                        </b>
                      )}
                      <button className="bn-link" onClick={() => applied({ ...cfg, headerUnit: undefined, reference: undefined })}>
                        {t('解除', 'Unlink', '取消关联')}
                      </button>
                    </div>
                  )}
                </details>
              </section>
              <ReviewList
                key={JSON.stringify([active, book.metric, version, cfg])}
                stats={stats[active]}
                active={active}
                cursor={cursor}
                select={pick}
                book={book}
                unit={unit}
              />
              <section className="bn-card">
                <h3>
                  {nameFor(active)} · {t('測定条件', 'Conditions', '测量条件')}
                </h3>
                <textarea
                  maxLength={500}
                  placeholder={t(
                    'モーター、電圧、負荷、変更した部品など',
                    'Motor, voltage, load, changed part…',
                    '电机、电压、负载、零件…',
                  )}
                  value={run.condition}
                  aria-label={t('測定条件', 'Conditions', '测量条件')}
                  onChange={(e) =>
                    change({
                      ...book,
                      compare: false,
                      runs: book.runs.map((r, i) => (i === active ? { ...r, condition: e.target.value } : r)),
                    })
                  }
                />
                <small>
                  {sourceKind(run.csv)} · {run.name}
                </small>
                <button className="bn-link" onClick={() => download('csv')}>
                  <Download size={14} />
                  {t('この測定項目の区間CSV', 'Intervals CSV for this signal', '此项区间 CSV')}
                </button>
              </section>
            </aside>
          </div>
          <footer>
            {t(
              '作業を残すには、CSV・設定・メモを含むノートを保存してください。',
              'Save the notebook to keep CSVs, settings and notes.',
              '请保存含 CSV、设置和备注的笔记。',
            )}
          </footer>
        </div>
      ) : (
        <p>…</p>
      )}
    </dialog>,
    document.body,
  );
}
