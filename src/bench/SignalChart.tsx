import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { useI18n } from '../i18n';
import type { Trial, TrialAnalysis, TrialRange } from './measurements';
import { elapsedMs, hitIndex, tickLabels, nearestIndex, plotSegments } from './plotSegments';
import './signal-chart.css';

interface Props {
  trials: Trial[];
  metric: string;
  range: TrialRange;
  reference?: number;
  analysis: TrialAnalysis[];
  active: number;
  cursor: number;
  onPick: (trial: number, index: number) => void;
}

const colors = ['#3454cd', '#b84c12'];
const height = 245,
  top = 18,
  bottom = 201;
const charWidth = 7.5; // conservative for 12px tabular numerals
const fit = (text: string, room: number) =>
  text.length * charWidth > room ? { textLength: room, lengthAdjust: 'spacingAndGlyphs' } : {};

const origin = (trial: Trial) => (trial.axis === 'sample' ? 0 : trial.samples[0].timeMs);
const last = (trial: Trial) => trial.samples[trial.samples.length - 1].timeMs;

function ticks(low: number, high: number, count: number, integer = false) {
  if (low === high) return [low];
  const target = (high - low) / count;
  const power = 10 ** Math.floor(Math.log10(target));
  const raw = ([1, 2, 2.5, 5].find((n) => n * power >= target) ?? 10) * power;
  const step = integer ? Math.max(1, Math.ceil(raw)) : raw;
  if (!Number.isFinite(step) || step <= 0) return [low, high];
  const first = Math.ceil(low / step) * step;
  return Array.from({ length: count + 1 }, (_, i) => first + i * step).filter((n) => n <= high);
}

type Axis = { from: number; to: number; low: number; high: number; left: number; right: number };
function position(value: number, min: number, max: number) {
  if (min === max) return 0.5;
  return Number.isFinite(max - min) ? (value - min) / (max - min) : (value / 2 - min / 2) / (max / 2 - min / 2);
}
const xAt = (t: number, a: Axis) => a.left + position(t, a.from, a.to) * (a.right - a.left);
const yAt = (v: number, a: Axis) => bottom - position(v, a.low, a.high) * (bottom - top);

/** Keep one path per trial even when there are thousands of singleton segments. */
function Trace({ trial, metric, gaps, axis }: { trial: Trial; metric: string; gaps: number[]; axis: Axis }) {
  const { samples } = trial;
  const offset = origin(trial);
  const { from, to, low, high, left, right } = axis;
  const d = useMemo(() => {
    const scale = { from, to, low, high, left, right };
    const fraction = position(last(trial) - offset, from, to) - position(samples[0].timeMs - offset, from, to);
    const bins = Math.max(1, fraction * (right - left));
    const segments = plotSegments(samples, metric, gaps, bins);
    return segments
      .map((segment) => {
        const points = segment
          .map(({ timeMs, value }) => `${xAt(timeMs - offset, scale).toFixed(2)},${yAt(value, scale).toFixed(2)}`)
          .join(' ');
        // With a round line cap this zero-length stroke forms a dot.
        return `M${points}${segment.length === 1 ? 'h0' : ''}`;
      })
      .join('');
  }, [samples, metric, gaps, offset, from, to, low, high, left, right]);
  return <path d={d} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />;
}

export default function SignalChart({ trials, metric, range, analysis, active, cursor, onPick, reference }: Props) {
  const { tr } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(700);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(240, el.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [trials.length]);
  const trial = trials[active];
  if (!trial?.samples.length) return null;
  const index = Math.max(0, Math.min(cursor, trial.samples.length - 1));
  const sample = trial.samples[index];
  const value = sample.values[metric];
  const unit = trial.metrics.find((m) => m.key === metric)?.unit ?? '';
  const ordinal = trial.axis === 'sample';
  const from = ordinal ? Math.min(...trials.map((t) => t.samples[0].timeMs)) : 0;
  const to = Math.max(...trials.map((t) => last(t) - origin(t)));
  const limits = [...new Set([range.min, range.max].filter((v): v is number => v !== undefined && Number.isFinite(v)))];
  const bounds = [
    ...limits,
    ...(reference == null ? [] : [reference]),
    ...analysis.flatMap((a) => (a.min === null || a.max === null ? [] : [a.min, a.max])),
  ];
  const low = bounds.length ? Math.min(...bounds) : 0;
  const high = bounds.length ? Math.max(...bounds) : 1;
  const scale = !ordinal && to >= 1000 ? 1000 : 1;
  const yTicks = [...new Set(ticks(low, high, 5))];
  const yLabels = tickLabels(yTicks);
  const chars = (labels: string[]) => Math.max(0, ...labels.map((s) => s.length));
  const left = Math.min(width * 0.4, Math.max(62, 14 + chars(yLabels) * charWidth));
  const xChars = ordinal ? String(to).length : 7;
  const rightMargin = Math.min(
    width * 0.3,
    Math.max(limits.length ? 66 : 30, 4 + (xChars * charWidth) / 2, limits.length ? 10 + chars(limits.map(String)) * charWidth : 0),
  );
  const axis = { from, to, low, high, left, right: width - rightMargin };
  const xCount = Math.max(2, Math.floor((axis.right - left) / Math.max(80, xChars * charWidth + 12)));
  const xTicks = [...new Set(ticks(from, to, xCount, ordinal))];
  const xLabels = ordinal ? xTicks.map(String) : tickLabels(xTicks.map((t) => t / scale));
  const xRoom = (axis.right - left) / xCount - 6;
  const axisUnit = scale === 1000 ? 's' : 'ms';
  const axisText = ordinal
    ? tr({ ja: 'サンプル番号', en: 'Sample index', 'zh-CN': '样本序号' })
    : `${tr({ ja: '経過時間', en: 'Elapsed time', 'zh-CN': '经过时间' })} (${axisUnit})`;
  const elapsed = sample.timeMs - origin(trial);
  const x = xAt(elapsed, axis);
  const y = value == null ? (top + bottom) / 2 : yAt(value, axis);
  const shownElapsed = ordinal ? elapsed : elapsedMs(sample.timeMs, origin(trial));
  const time = ordinal
    ? `#${elapsed}`
    : `${scale === 1 ? shownElapsed : Number((shownElapsed / scale).toPrecision(15))} ${axisUnit}`;
  const recorded = ordinal ? '' : `${tr({ ja: '記録時刻', en: 'Recorded time', 'zh-CN': '记录时间' })} ${sample.timeMs} ms`;
  const timeLabel = ordinal ? axisText : tr({ ja: '開始からの経過', en: 'Elapsed from run start', 'zh-CN': '自本次开始经过' });
  const reading = value == null ? tr({ ja: '欠測', en: 'Missing', 'zh-CN': '缺失' }) : `${value} ${unit}`.trim();
  const row = tr({ ja: '{n}行目', en: 'Line {n}', 'zh-CN': '第{n}行' }, { n: sample.line });
  const help = tr({
    ja: '左右キーで測定点を移動、A・Bキーで記録を切替',
    en: 'Arrow keys move through samples. A and B switch recordings.',
    'zh-CN': '方向键切换样本，A、B 键切换记录',
  });

  function pick(event: MouseEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const px = event.clientX - rect.left,
      py = event.clientY - rect.top;
    const fraction = Math.min(1, Math.max(0, (px - left) / (axis.right - left)));
    const target = from + fraction * (to - from);
    // Search around the nearest time for compressed peaks, then fall back to
    // the nearest recorded row. Never turn an interpolated value into a reading.
    const choices = trials.map((t, i) => {
      const start = origin(t);
      const nearby = nearestIndex(t.samples, target, (ms) => ms - start);
      const hit = hitIndex(
        t.samples,
        metric,
        nearby,
        (ms) => xAt(ms - start, axis) - px,
        (v) => yAt(v, axis) - py,
      );
      const at = hit < 0 ? nearby : hit;
      const s = t.samples[at],
        v = s.values[metric];
      const dx = xAt(s.timeMs - start, axis) - px;
      const dy = v == null ? bottom - top : yAt(v, axis) - py;
      return { i, at, distance: Math.hypot(dx, dy) };
    });
    const chosen = choices.reduce((best, item) => (item.distance < best.distance ? item : best), choices[active]);
    onPick(chosen.i, chosen.at);
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const end = trial.samples.length - 1;
    const jump = Math.max(1, Math.round(end / 10));
    const moves: Record<string, number> = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      ArrowDown: index - 1,
      ArrowUp: index + 1,
      Home: 0,
      End: end,
      PageUp: index + jump,
      PageDown: index - jump,
    };
    if (Object.hasOwn(moves, event.key)) onPick(active, Math.max(0, Math.min(end, moves[event.key])));
    else if (/^[ab]$/i.test(event.key) && trials.length > 1) {
      const i = event.key.toLowerCase() === 'a' ? 0 : 1;
      onPick(
        i,
        nearestIndex(trials[i].samples, elapsed, (ms) => ms - origin(trials[i])),
      );
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <>
      <div
        ref={root}
        className="signal-chart"
        data-testid="bench-chart"
        role="slider"
        tabIndex={0}
        aria-label={`${metric} · ${axisText}. ${help}`}
        aria-valuemin={0}
        aria-valuemax={trial.samples.length - 1}
        aria-valuenow={index}
        aria-valuetext={`${active ? 'B' : 'A'} · ${time} · ${reading} · ${row}${recorded ? ' · ' + recorded : ''}`}
        onClick={pick}
        onKeyDown={navigate}
      >
        <svg viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
          <text x={left - 10} y={11} textAnchor="end" fontWeight={600}>
            {unit.length > 9 ? unit.slice(0, 8) + '…' : unit}
          </text>
          {yTicks.map((v, i) => (
            <g key={i} transform={`translate(0 ${yAt(v, axis)})`}>
              <path d={`M${left} 0H${axis.right}`} stroke="#e2e7f0" />
              <text x={left - 10} y={4} textAnchor="end" {...fit(yLabels[i], left - 14)}>
                {yLabels[i]}
              </text>
            </g>
          ))}
          {xTicks.map((t, i) => (
            <g key={i} transform={`translate(${xAt(t, axis)} 0)`}>
              <path d={`M0 ${top}V${bottom}`} stroke="#eff2f8" />
              <text y={bottom + 18} textAnchor="middle" {...fit(xLabels[i], xRoom)}>
                {xLabels[i]}
              </text>
            </g>
          ))}

          <text x={(left + axis.right) / 2} y={height - 5} textAnchor="middle">
            {axisText}
          </text>
          {reference != null && (
            <g transform={`translate(0 ${yAt(reference, axis)})`}>
              <path d={`M${left} 0H${axis.right}`} stroke="#8244b8" strokeDasharray="3 4" strokeWidth={1.5} />
              <text x={left + 6} y={-5} fill="#70389c" fontWeight={600}>
                {tr({ ja: '参照', en: 'Ref', 'zh-CN': '参考' })} {reference}
              </text>
            </g>
          )}
          {limits.map((limit, i) => (
            <g key={limit} transform={`translate(0 ${yAt(limit, axis)})`}>
              <path d={`M${left} 0H${axis.right}`} stroke="#b17619" strokeDasharray="5 4" />
              <text
                x={axis.right + 6}
                y={limits.length === 2 && Math.abs(yAt(limits[0], axis) - yAt(limits[1], axis)) < 14 ? (i ? -3 : 11) : 4}
                fill="#91590e"
                {...fit(String(limit), rightMargin - 10)}
              >
                {limit}
              </text>
            </g>
          ))}
          {trials
            .map((t, i) => ({ t, i }))
            .sort((a, b) => Number(a.i === active) - Number(b.i === active))
            .map(({ t, i }) => (
              <g key={i} stroke={colors[i]} opacity={i === active ? 1 : 0.72}>
                <Trace trial={t} metric={metric} gaps={analysis[i].gaps} axis={axis} />
              </g>
            ))}
          <path d={`M${x} ${top}V${bottom}`} stroke={colors[active]} strokeDasharray="3 3" />
          {value != null && <circle cx={x} cy={y} r={4.5} fill={colors[active]} stroke="white" strokeWidth={2} />}
        </svg>
      </div>
      {!ordinal && origin(trial) !== 0 && (
        <div className="signal-chart-time" data-testid="bench-chart-time" aria-hidden="true">
          <b style={{ color: colors[active] }}>{active ? 'B' : 'A'}</b>
          <span>
            {timeLabel} {time}
          </span>
          <span>{recorded}</span>
        </div>
      )}
    </>
  );
}
