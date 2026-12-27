import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Activity, RotateCcw, Send, X } from 'lucide-react';
import { z } from 'zod';
import { apiFetch } from '../api';
import { useI18n } from '../i18n';
import { sampleFrames } from '../videoPose';
import type { VideoSession } from '../components/VideoWorkspace';
import { txt as t } from './summary';
import { canReviewFrames, timesAround } from './localFrames';
import { pixelSensitive, span, measureRows, trackRows, type Point, type Joint, type PoseRow } from './poseMeasurements';
import { matchesVideo, poseGap, studyCsv, studyFile } from './poseNotebook';
import { postureStats } from './postureStats';
import './pose-studio.css';

type Props = {
  session: VideoSession;
  center: number;
  apiServerUrl: string;
  onClose: () => void;
  onOpen: (file: File) => void;
  onSeek: (time: number) => void;
};
type Frame = { t: number; imageDataUrl: string };
const norm = z.number().min(0).max(1);
const proposal = z.object({
  provider: z.literal('codex-app-server'),
  model: z.string().min(1).max(180),
  observations: z.string().min(1).max(1600),
  uncertainty: z.string().min(1).max(800),
  proposals: z
    .array(
      z.object({
        points: z
          .array(z.object({ x: norm, y: norm }))
          .length(3)
          .nullable(),
      }),
    )
    .min(1)
    .max(3),
});
const fmt = (n: number | null, suffix = '°') => (n === null ? '—' : Number(n.toFixed(2)) + suffix);
const degrees = (raw: string) => (raw.trim() !== '' && Number.isFinite(+raw) && +raw >= 0 && +raw <= 180 ? +raw : null);

function FrameEditor({
  frames,
  rows,
  labels,
  onChange,
}: {
  frames: Frame[];
  rows: PoseRow[];
  labels: string[];
  onChange: (i: number, points: Point[]) => void;
}) {
  const [active, setActive] = useState(0);
  const [change, setChange] = useState<number | null>(null);
  const points = rows[active].points ?? [];
  const slot = change ?? points.length;
  const add = (point: Point) => {
    if (slot >= 3) return;
    const next = points.slice();
    next[slot] = point;
    onChange(active, next);
    setChange(null);
  };
  const selected = points[slot];
  return (
    <>
      <div className="ps-previews">
        {frames.map(({ t: time, imageDataUrl }, i) => (
          <button
            key={time}
            type="button"
            aria-pressed={active === i}
            onClick={() => {
              setActive(i);
              setChange(null);
            }}
          >
            <img src={imageDataUrl} alt="" />
            <span>
              {time.toFixed(3)} s · {rows[i].points?.length ?? 0}/3
            </span>
          </button>
        ))}
      </div>
      <div
        className="ps-editor"
        data-testid="pose-points"
        role="button"
        tabIndex={0}
        aria-label={t(
          '画像上に点を置く。矢印で調整、Enterで中央に追加',
          'Place points. Adjust with arrows, Enter to add at center',
          '放置点。方向键调整，回车在中央添加',
        )}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (!selected) add({ x: 0.5, y: 0.5 });
            return;
          }
          if (!selected || !e.key.startsWith('Arrow')) return;
          e.preventDefault();
          const step = e.shiftKey ? 0.01 : 0.001;
          const clamp = (v: number) => Math.max(0, Math.min(1, v));
          const next = points.slice();
          next[slot] = {
            x: clamp(selected.x + (e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0)),
            y: clamp(selected.y + (e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0)),
          };
          onChange(active, next);
        }}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const point = { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height };
          if (slot === 3) {
            const i = points.findIndex((p) => Math.hypot((p.x - point.x) * rect.width, (p.y - point.y) * rect.height) < 18);
            if (i >= 0) setChange(i);
            return;
          }
          add(point);
        }}
      >
        <img draggable={false} src={frames[active].imageDataUrl} alt="" />
        <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
          <polyline
            vectorEffect="non-scaling-stroke"
            points={points.map((p) => [p.x, p.y].join(',')).join(' ')}
            fill="none"
            stroke="#ffcf48"
            strokeWidth="3"
          />
        </svg>
        {points.map((p, i) => (
          <b key={i} style={{ left: p.x * 100 + '%', top: p.y * 100 + '%' }}>
            {i + 1}
          </b>
        ))}
      </div>
      <div className="ps-row">
        {labels.map((label, i) => (
          <button key={i} aria-pressed={i === slot} disabled={i > points.length} onClick={() => setChange(change === i ? null : i)}>
            {i + 1} · {label}
          </button>
        ))}
        <button
          disabled={!points.length}
          onClick={() => {
            setChange(null);
            onChange(active, []);
          }}
        >
          <RotateCcw size={14} />
          {t('この画像を消去', 'Clear points', '清除当前点')}
        </button>
      </div>
      <p>
        {slot >= 3
          ? t('番号を選ぶと点を置き直せます。', 'Pick a number to reposition a point.', '选择编号可重新放置。')
          : t('画像をクリックして指定', 'Click to place', '单击图像标记') + ' · ' + labels[slot]}{' '}
        {points.map((p, i) => ' ' + (i + 1) + ' (' + p.x.toFixed(3) + ', ' + p.y.toFixed(3) + ')').join('  ')}
      </p>
    </>
  );
}

export default function PoseStudio({ session, center, apiServerUrl, onClose, onOpen, onSeek }: Props) {
  const { language } = useI18n();
  const { width, height, durationS: duration, track, url } = session;
  const aligned = useMemo(() => matchesVideo(track, width, height, duration), [track, width, height, duration]);
  const [joint, choose] = useState<Joint>(aligned ? 'rightElbow' : 'robot');
  const [all, setAll] = useState(aligned);
  const [linked, link] = useState(false);
  const needsLink = all && track?.source === 'imported' && !linked;
  const [goal, setGoal] = useState('');
  const [band, setBand] = useState('');
  const [error, fail] = useState('');
  const [loading, wait] = useState(true);
  const [sending, setSending] = useState(false);
  const [frames, view] = useState<Frame[]>([]);
  const [drafts, update] = useState<PoseRow[]>([]);
  const [result, setResult] = useState<z.infer<typeof proposal>>();
  const [dirty, flag] = useState(false);
  const [pending, confirm] = useState<{ go: () => void }>();
  const dialog = useRef<HTMLDialogElement>(null);
  const controller = useRef<AbortController | null>(null);
  const [anchor] = useState(center);
  const replace = (go: () => void) => (dirty ? confirm({ go }) : go());
  const target = degrees(goal),
    tolerance = target === null ? null : degrees(band);
  const invalid = !!((goal && target === null) || (target !== null && band && tolerance === null));
  const joints: Record<Joint, string> = {
    gripper: t('グリッパーの開き', 'Gripper opening', '夹爪张开度'),
    robot: t('ロボットの関節', 'Robot joint', '机器人关节'),
    leftElbow: t('左肘', 'Left elbow', '左肘'),
    rightElbow: t('右肘', 'Right elbow', '右肘'),
    leftKnee: t('左膝', 'Left knee', '左膝'),
    rightKnee: t('右膝', 'Right knee', '右膝'),
  };
  const labels =
    joint === 'gripper'
      ? [t('左の爪先', 'Left tip', '左爪尖'), t('支点', 'Hinge', '支点'), t('右の爪先', 'Right tip', '右爪尖')]
      : joint === 'robot'
        ? [t('根元', 'Base', '根部'), t('関節', 'Pivot', '关节'), t('先端', 'Tip', '末端')]
        : joint.endsWith('Knee')
          ? [t('股関節', 'Hip', '髋'), t('膝', 'Knee', '膝'), t('足首', 'Ankle', '踝')]
          : [t('肩', 'Shoulder', '肩'), t('肘', 'Elbow', '肘'), t('手首', 'Wrist', '腕')];
  const tracked = useMemo(
    () => (aligned && track && joint !== 'robot' && joint !== 'gripper' ? trackRows(track, joint) : []),
    [aligned, track, joint],
  );
  const rows = all ? tracked : drafts;
  const metrics = useMemo(() => measureRows(rows, width, height, target, poseGap), [rows, width, height, target]);
  const summary = useMemo(() => postureStats(rows, metrics, target, tolerance, poseGap), [rows, metrics, target, tolerance]);
  const origin = all
    ? track?.source + ' · ' + track?.model
    : result && rows.some((r) => (r.source === 'astra' && r.points) || r.source === 'corrected')
      ? 'Codex CLI · ' + result.model + ' · ' + t('候補を含む', 'proposals', '含候选')
      : 'manual';
  const partial = rows.some((r) => r.points && r.points.length !== 3);
  const blocked = needsLink || invalid || !summary.count || partial || sending;
  const close = () => replace(onClose);
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => {
      controller.current?.abort();
      d.close();
    };
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => {
    const abort = new AbortController();
    const times = timesAround(anchor, duration);
    sampleFrames(url, null, times, { maxSide: 960, quality: 0.87, signal: abort.signal })
      .then((stills) => {
        if (abort.signal.aborted) return;
        view(stills);
        update(stills.map(({ t }) => ({ t, points: null, source: 'manual' })));
        wait(false);
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          wait(false);
          fail(t('静止画を取得できません。', 'Could not load stills.', '无法提取静帧。'));
        }
      });
    return () => abort.abort();
  }, [anchor, duration, url]);
  const send = async () => {
    if (sending || !frames.length || !canReviewFrames(apiServerUrl)) return;
    const abort = new AbortController();
    controller.current = abort;
    if (drafts.some((r) => r.points?.length)) flag(true);
    setSending(true);
    fail('');
    try {
      const res = await apiFetch(
        '/api/ai/bench-frames',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: abort.signal,
          body: JSON.stringify({ frames, language, joint, center: Math.min(frames.at(-1)!.t, Math.max(frames[0].t, anchor)) }),
        },
        apiServerUrl,
      );
      if (!res.ok) throw Error();
      const body = proposal.parse(await res.json());
      if (body.proposals.length !== frames.length) throw Error();
      if (!abort.signal.aborted) {
        setResult(body);
        update(body.proposals.map(({ points }, i) => ({ t: frames[i].t, points, source: 'astra' })));
        flag(body.proposals.some((p) => !!p.points));
      }
    } catch {
      if (!abort.signal.aborted)
        fail(
          t(
            '候補を取得できませんでした。Codex CLI のログインと接続を確認してください。手動で点を指定できます。',
            'Could not get proposals. Check Codex CLI sign-in and connectivity. You can place points manually.',
            '无法获取候选点。请检查 Codex CLI 登录和连接。可以手动标记。',
          ),
        );
    } finally {
      if (controller.current === abort) setSending(false);
    }
  };
  const exportStudy = async (open: boolean) => {
    if (blocked) return;
    const study = { fileName: session.fileName, width, height, duration, joint, rows, target, tolerance, origin };
    try {
      if (open) {
        const file = await studyFile(study);
        onOpen(file);
      } else {
        const a = document.createElement('a');
        a.download = session.fileName.slice(0, 140) + '-' + joint + '-2D.csv';
        a.href = URL.createObjectURL(new Blob([studyCsv(study)], { type: 'text/csv;charset=utf-8' }));
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        if (!all) flag(false);
      }
    } catch {
      fail(
        t('書き出せません。時刻とファイル容量を確認してください。', 'Check timestamps and file size.', '请检查时间和文件大小。'),
      );
    }
  };
  const worst = summary.worstIndex;
  const nearest = tracked.reduce((best, row, i) => (Math.abs(row.t - anchor) < Math.abs(tracked[best].t - anchor) ? i : best), 0);
  const [index, select] = useState<number | null>(null);
  const shown = all ? Math.min(index ?? nearest, Math.max(0, rows.length - 1)) : 0;
  const unstable = rows.slice(shown, shown + 3).filter((r) => pixelSensitive(r, width, height, target, tolerance));
  const features = [
    [t('有効な点数', 'Valid samples', '有效样本'), summary.count + ' / ' + rows.length],
    [t('角度の範囲', 'Angle range', '角度范围'), fmt(summary.min) + ' – ' + fmt(summary.max)],
    [t('最大角速度の絶対値', 'Peak |angular velocity|', '最大绝对角速度'), fmt(summary.peakSpeed, ' °/s')],
    [t('平均絶対誤差', 'Mean absolute error', '平均绝对误差'), fmt(summary.mae)],
    ['RMSE', fmt(summary.rmse)],
    [
      t('許容内の点数', 'In tolerance', '容差内样本'),
      !summary.count || summary.within === null ? '—' : summary.within + ' / ' + summary.count,
    ],
    [t('許容内の最長連続時間', 'Longest in-band run', '容差内最长时间'), summary.count ? fmt(summary.longest, ' s') : '—'],
  ];
  return createPortal(
    <dialog
      ref={dialog}
      className="ps-dialog"
      aria-labelledby="ps-title"
      onCancel={(e) => {
        e.preventDefault();
        if (pending) confirm(undefined);
        else close();
      }}
      onClose={() => {
        const d = dialog.current;
        if (d?.isConnected && !d.open) d.showModal();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onDragOver={(e) => e.preventDefault()}
    >
      <header>
        <div>
          <h2 id="ps-title">{t('姿勢を計測', 'Measure posture', '测量姿态')}</h2>
          <p>
            {session.fileName} · {width} × {height} px
          </p>
        </div>
        <button aria-label={t('閉じる', 'Close', '关闭')} onClick={close}>
          <X size={18} />
        </button>
      </header>
      {pending && (
        <div role="alert" className="ps-row ps-warn">
          {t('保存していない候補や修正を破棄しますか？', 'Discard unsaved proposals and edits?', '放弃未保存的候选点和修改？')}
          <button onClick={() => confirm(undefined)} autoFocus>
            {t('戻る', 'Back', '返回')}
          </button>
          <button
            onClick={() => {
              flag(false);
              confirm(undefined);
              pending.go();
            }}
          >
            {t('破棄する', 'Discard', '放弃')}
          </button>
        </div>
      )}
      <section inert={!!pending}>
        <div className="ps-panel">
          <div className="ps-row">
            <select
              data-testid="pose-joint"
              aria-label={t('測定部位', 'Joint', '测量关节')}
              value={joint}
              disabled={sending}
              onChange={(e) => {
                const next = e.target.value as Joint;
                replace(() => {
                  choose(next);
                  setAll(aligned && next !== 'robot' && next !== 'gripper');
                  select(null);
                  setResult(undefined);
                  update(frames.map(({ t }) => ({ t, points: null, source: 'manual' })));
                  setGoal('');
                  setBand('');
                  fail('');
                });
              }}
            >
              {Object.entries(joints).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
            {aligned && joint !== 'robot' && joint !== 'gripper' && (
              <button
                aria-pressed={all}
                disabled={sending}
                onClick={() => {
                  setAll(true);
                  select(null);
                }}
              >
                {track?.source === 'imported'
                  ? t('読込骨格', 'Imported track', '导入的骨架')
                  : t('全編の骨格', 'Full track', '全程骨架')}
              </button>
            )}
            <button aria-pressed={!all} disabled={sending} onClick={() => setAll(false)}>
              {t('前後の画像で指定', 'Annotate stills', '标记静帧')}
            </button>
          </div>
          {all ? (
            <>
              <p>
                {origin} ·{' '}
                {t(
                  '骨格の可視性 0.6 以上の3点を使用します。',
                  'Three landmarks with visibility ≥ 0.6.',
                  '使用可见性 ≥ 0.6 的三个关键点。',
                )}
              </p>
              {track?.source === 'imported' && (
                <label className="ps-track-check">
                  <input type="checkbox" checked={linked} onChange={(e) => link(e.target.checked)} />
                  {t(
                    '同じ動画・時間軸の骨格であることを確認しました',
                    'I checked this track belongs to the same clip and timebase.',
                    '已确认骨架来自同一视频与时间轴。',
                  )}{' '}
                  · {rows[0].t.toFixed(3)}–{rows.at(-1)!.t.toFixed(3)} s
                </label>
              )}
              <TrackView session={session} row={rows[shown]} />
              <input
                className="ps-slider"
                type="range"
                min={0}
                max={rows.length - 1}
                value={shown}
                aria-label={t('測定時刻', 'Sample time', '测量时间')}
                onChange={(e) => select(+e.target.value)}
              />
              <div className="ps-row">
                <b>
                  {rows[shown].t.toFixed(3)} s · {fmt(metrics[shown].angle)}
                </b>
                <button
                  onClick={() => {
                    onSeek(rows[shown].t);
                    close();
                  }}
                >
                  {t('動画で確認', 'Show in video', '在视频中查看')}
                </button>
                {worst !== null && (
                  <button data-testid="pose-worst" onClick={() => select(worst)}>
                    {t('最大誤差へ', 'Largest error', '最大误差')} · {rows[worst].t.toFixed(3)} s
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              {track && !aligned && (
                <p>
                  {t(
                    '骨格のサイズまたは時刻が動画と一致しません。',
                    'Track dimensions or times do not match this video.',
                    '骨架尺寸或时间与视频不符。',
                  )}
                </p>
              )}
              {loading && <p role="status">{t('画像を準備中…', 'Preparing frames…', '正在准备静帧…')}</p>}
              {!!frames.length && (
                <>
                  <div inert={sending}>
                    <FrameEditor
                      key={joint + String(!!result)}
                      frames={frames}
                      rows={drafts}
                      labels={labels}
                      onChange={(i, points) => {
                        update(
                          drafts.map((r, j) =>
                            j === i
                              ? {
                                  t: r.t,
                                  points: points.length ? points : null,
                                  source: result?.proposals[i]?.points && points.length ? 'corrected' : 'manual',
                                }
                              : r,
                          ),
                        );
                        flag(true);
                      }}
                    />
                  </div>
                  {canReviewFrames(apiServerUrl) && !result && (
                    <div className="ps-ask">
                      <p>
                        {t(
                          '送信するのは上の静止画・時刻・部位・言語です。動画全体と音声は端末に残ります。',
                          'Only the stills above, times, joint and language are sent. Full video and audio stay local.',
                          '只发送所示静帧、时间、部位和语言。完整视频和音频保留在本地。',
                        )}
                      </p>
                      {sending ? (
                        <button onClick={() => controller.current?.abort()}>
                          {t('解析を中止', 'Cancel analysis', '取消分析')}
                        </button>
                      ) : (
                        <button data-testid="pose-send" onClick={() => replace(() => void send())}>
                          <Send size={15} />
                          {t('Astra に送信して点を提案', 'Send to Astra for points', '发送给 Astra 获取候选点')} · Codex CLI
                        </button>
                      )}
                    </div>
                  )}
                  {result && (
                    <div className="ps-ask" data-testid="pose-proposals">
                      <b>
                        {result.model} · {t('未検証の候補', 'Unverified suggestions', '未验证的候选')}
                      </b>
                      <p>{result.observations}</p>
                      <p>{result.uncertainty}</p>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
        <div className="ps-panel">
          <h3>{t('目標姿勢との差', 'Compare with a target', '与目标姿态比较')}</h3>
          <div className="ps-row">
            {[t('目標角度', 'Target', '目标角度'), t('許容幅 ±', 'Tolerance ±', '容差 ±')].map((label, i) => (
              <label key={i}>
                {label}{' '}
                <input
                  type="number"
                  data-testid={i ? 'pose-band' : 'pose-goal'}
                  disabled={!!i && target === null}
                  inputMode="decimal"
                  min={0}
                  max={180}
                  step="any"
                  placeholder="—"
                  value={i ? band : goal}
                  onChange={(e) => (i ? setBand : setGoal)(e.target.value)}
                />{' '}
                °
              </label>
            ))}
          </div>
          {invalid && <p role="alert">{t('0〜180°で指定してください。', 'Enter 0 to 180°.', '请输入 0 至 180°。')}</p>}
          <dl data-testid="pose-stats">
            {features.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <div className="ps-scroll">
            <table>
              <thead>
                <tr>
                  <th>s</th>
                  <th>{t('内角', 'Angle', '内角')} °</th>
                  <th>°/s</th>
                  <th>px/s</th>
                  {joint === 'gripper' && <th>{t('爪幅', 'Span', '爪距')} px</th>}
                  <th>Δ °</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(shown, shown + 3).map((r, i) => {
                  const m = metrics[shown + i];
                  return (
                    <tr key={r.t}>
                      <td>{r.t.toFixed(3)}</td>
                      {[m.angle, m.speed, m.tipSpeed, ...(joint === 'gripper' ? [span(r, width, height)] : []), m.error].map(
                        (n, j) => (
                          <td key={j}>{fmt(n, '')}</td>
                        ),
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {!!unstable.length && (
            <p className="ps-caution" data-testid="pose-sensitive">
              {unstable.map((r) => r.t.toFixed(3) + ' s').join(' / ')} ·{' '}
              {t(
                '1点を上下左右に1 px動かすと、許容範囲の内外が変わる場合があります。画像の点を確認してください。',
                'Shifting one point by 1 px along one axis can change the result. Check the landmarks.',
                '移动任意一点 1 px 有可能改变容差判断，请复核关键点。',
              )}
            </p>
          )}
          <p>
            {t(
              '画面上の内角と先端の速さです。Δ は内角 − 目標。欠測・0.5秒超の間隔は連続扱いせず、間の動きは推定しません。',
              'Image-plane angle and tip speed. Δ = angle − target. Missing or >0.5 s gaps break runs. No interpolation.',
              '图像平面内角和末端速度。Δ 为内角减目标值。缺失或超过 0.5 秒时中断，不插值。',
            )}
          </p>
          <p>
            {t(
              '奥行き・実機の軸角・安全性は判断できません。',
              'Depth, shaft angle and safety cannot be determined.',
              '无法判断深度、实际轴角或安全性。',
            )}
          </p>
          {!!result && !all && !summary.count && !partial && (
            <p role="status">
              {t(
                '3点を特定できません。見えている画像だけ手動で指定してください。',
                'No usable triple. Mark only visible points manually.',
                '无法确定三点，请仅在可见时手动标记。',
              )}
            </p>
          )}
          {partial && (
            <p role="alert">
              {t(
                '各画像に3点置くか、その画像の点を消去してください。',
                'Complete each triple or clear its points.',
                '请补齐三个点或清除当前帧的点。',
              )}
            </p>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="ps-row">
            <button disabled={blocked} data-testid="pose-csv" onClick={() => void exportStudy(false)}>
              <Download size={15} />
              CSV
            </button>
            <button
              className="ps-primary"
              data-testid="pose-open"
              disabled={blocked || (dirty && all)}
              onClick={() => void exportStudy(true)}
            >
              <Activity size={16} />
              {t('実験ノートで開く', 'Open in notebook', '在实验笔记中打开')}
            </button>
          </div>
        </div>
      </section>
    </dialog>,
    document.body,
  );
}

function TrackView({ session, row }: { session: VideoSession; row: PoseRow }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const player = ref.current!;
    const seek = () => {
      player.currentTime = row.t;
    };
    if (player.readyState) seek();
    else player.addEventListener('loadedmetadata', seek);
    return () => player.removeEventListener('loadedmetadata', seek);
  }, [row.t]);
  return (
    <div className="ps-editor ps-track">
      <video ref={ref} src={session.url} muted playsInline preload="auto" />
      {row.points && (
        <>
          <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
            <polyline
              vectorEffect="non-scaling-stroke"
              points={row.points.map((p) => [p.x, p.y].join(',')).join(' ')}
              fill="none"
              stroke="#ffcf48"
              strokeWidth="3"
            />
          </svg>
          {row.points.map((p, i) => (
            <b key={i} style={{ left: p.x * 100 + '%', top: p.y * 100 + '%' }}>
              {i + 1}
            </b>
          ))}
        </>
      )}
    </div>
  );
}
