import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Activity, FolderOpen, Send, X } from 'lucide-react';
import PoseEditor, { noEdits } from './PoseEditor';
import { archivePose, restorePose, reviewSchema, samePoints, type PoseReview } from './poseArchive';
import { readBook, restoreSelection } from './notebook';
import { apiFetch } from '../api';
import { useI18n } from '../i18n';
import { readVideoBlob,sampleFrames,trustedVideoSource } from '../videoPose';
import type { VideoSession } from '../components/VideoWorkspace';
import { txt as t } from './summary';
import { canReviewFrames, timesAround } from './localFrames';
import { pixelSensitive, span, measureRows, trackRows, type Joint, type PoseRow } from './poseMeasurements';
import { matchesVideo, poseGap, studyCsv, studyFile } from './poseNotebook';
import { postureStats } from './postureStats';
import './pose-studio.css';

function download(data: Blob, name: string) {
  const a = document.createElement('a');
  a.download = name;
  a.href = URL.createObjectURL(data);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

type Props = {
  session: VideoSession;
  center: number;
  apiServerUrl: string;
  onClose: () => void;
  onOpen: (file: File) => void;
  onSeek: (time: number) => void;
};
type Frame = { t: number; imageDataUrl: string };
const fmt = (n: number | null, suffix = '°') => (n === null ? '—' : Number(n.toFixed(2)) + suffix);
const degrees = (raw: string) => (raw.trim() !== '' && Number.isFinite(+raw) && +raw >= 0 && +raw <= 180 ? +raw : null);

export default function PoseStudio({ session, center, apiServerUrl, onClose, onOpen, onSeek }: Props) {
  const { language } = useI18n();
  const { width, height, durationS: duration, track, url } = session;
  const aligned = useMemo(() => matchesVideo(track, width, height, duration), [track, width, height, duration]);
  const [joint, choose] = useState<Joint>(aligned ? 'rightElbow' : 'robot');
  const [all, setAll] = useState(aligned);
  const [linked, link] = useState(false);
  const needsLink = all && track?.source === 'imported' && !linked;
  const [goal, setGoal] = useState('');
  const [bad, setBad] = useState([false, false]);
  const [band, setBand] = useState('');
  const [error, fail] = useState('');
  const [loading, wait] = useState(true);
  const [sending, setSending] = useState(false);
  const [frames, view] = useState<Frame[]>([]);
  const [drafts, update] = useState<PoseRow[]>([]);
  const [result, setResult] = useState<PoseReview>();
  const [history, setHistory] = useState(noEdits);
  const [revision, bump] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const [notice, tell] = useState('');
  const [downloaded, markDownloaded] = useState(false);
  const [working, setWorking] = useState(false);
  const [active, activate] = useState(0);
  const [dirty, setDirty] = useState(false);
  function flag(state: boolean) {
    setDirty(state);
    markDownloaded(false);
    tell('');
  }
  const [pending, confirm] = useState<{ go: () => void; previous: Element | null }>();
  const keep = () => {
    const previous = pending?.previous;
    confirm(undefined);
    if (previous instanceof HTMLElement)
      requestAnimationFrame(() => previous.isConnected && previous.focus({ preventScroll: true }));
  };
  const dialog = useRef<HTMLDialogElement>(null);
  const controller = useRef<AbortController | null>(null);
  const [anchor] = useState(center);
  const replace = (go: () => void) => (dirty ? confirm({ go, previous: document.activeElement }) : go());
  const target = degrees(goal),
    tolerance = target === null ? null : degrees(band);
  const invalid =
    bad[0] || (target !== null && bad[1]) || !!((goal && target === null) || (target !== null && band && tolerance === null));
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
  const close = () => {
    if (pending) {
      confirm(undefined);
      return;
    }
    if (working || sending) {
      controller.current?.abort();
      return;
    }
    replace(onClose);
  };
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
        activate(stills.reduce((best, f, i) => (Math.abs(f.t - anchor) < Math.abs(stills[best].t - anchor) ? i : best), 0));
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
          body: JSON.stringify({ frames, language, joint, center: frames[active].t }),
        },
        apiServerUrl,
      );
      if (!res.ok) throw Error();
      const body = reviewSchema.strip().parse(await res.json());
      if (body.proposals.length !== frames.length) throw Error();
      if (!abort.signal.aborted) {
        setResult(body);
        setHistory(noEdits);
        bump((v) => v + 1);
        update(body.proposals.map(({ points }, i) => ({ t: frames[i].t, points, source: 'astra' })));
        flag(true);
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
  const sourceBlob = async (signal: AbortSignal) => {
    if (session.file) return session.file;
    if (!session.demo) throw Error();
    return readVideoBlob(url,'The video could not be read.',signal);
  };
  const withData = async (action: (signal: AbortSignal) => Promise<void>) => {
    if (working || sending || loading) return;
    const abort = new AbortController();
    controller.current = abort;
    setWorking(true);
    fail('');
    tell('');
    try {
      await action(abort.signal);
    } catch {
      if (!abort.signal.aborted)
        fail(
          t(
            'データを処理できません。ノートの形式と元の動画を確認してください。',
            'Cannot process data. Check the notebook and original video.',
            '无法处理数据。请检查笔记格式与原始视频。',
          ),
        );
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        setWorking(false);
      }
    }
  };
  const resume = (file: File) =>
    withData(async (signal) => {
      if (file.size > 48 * 1024 * 1024) throw Error();
      const book = await readBook(await file.text());
      const records = book.runs.filter((r) => !!r.pose);
      if (!records.length) {
        fail(
          t(
            'このノートに編集用の動画座標はありません。静止画の「作業を保存」で保存したノートを選んでください。',
            'No editable stills found. Choose a notebook from Save work.',
            '没有可编辑的静帧。请选择由“保存工作”生成的笔记。',
          ),
        );
        return;
      }
      const source = await sourceBlob(signal);
      const found = [];
      for (const r of records) {
        try {
          found.push({
            pose: await restorePose(r.pose, r.trial, source, { width, height, duration }, signal),
            run: book.runs.indexOf(r),
          });
        } catch {
          signal.throwIfAborted();
        }
      }
      if (found.length !== 1) {
        fail(
          t(
            'この動画と一致する計測を1件に特定できません。元の動画とノートの組み合わせを確認してください。',
            'Cannot match a single study to this clip. Check the original video and notebook.',
            '无法匹配唯一记录。请核对原始视频与笔记。',
          ),
        );
        return;
      }
      const saved = found[0].pose;
      const selection = restoreSelection(book, book.selection);
      const savedIndex = selection?.trial === found[0].run ? selection.index : saved.rows.findIndex((r) => !!r.points);
      const stills = await sampleFrames(
        url,
        null,
        saved.rows.map((r) => r.t),
        { maxSide: 960, quality: 0.87, signal },
      );
      if (stills.length !== saved.rows.length || stills.some((f, i) => Math.abs(f.t - saved.rows[i].t) > 0.00051)) throw Error();
      signal.throwIfAborted();
      const apply = () => {
        choose(saved.joint);
        setAll(false);
        setBad([false, false]);
        setGoal(saved.target?.toString() ?? '');
        setBand(saved.tolerance?.toString() ?? '');
        setResult(saved.review ?? undefined);
        update(saved.rows);
        view(stills);
        activate(savedIndex >= 0 ? savedIndex : Math.floor(stills.length / 2));
        setHistory(noEdits);
        bump((v) => v + 1);
        flag(false);
        fail('');
        tell(
          t(
            '元動画を照合しました。計測点と目標を復元しました。ノートのメモは元ファイルに残ります。',
            'Clip matched. Measurements restored. Other notebook notes stay in the original file.',
            '视频匹配，已恢复测量点和目标。笔记中的其他备注保留在原文件中。',
          ),
        );
      };
      replace(apply);
    });
  const exportStudy = (how: 'open' | 'save' | 'csv') =>
    withData(async (signal) => {
      const study = {
        fileName: session.fileName,
        width,
        height,
        duration,
        joint,
        rows,
        target,
        tolerance,
        origin,
        selected: all ? shown : active,
      };
      const stem = session.fileName.slice(0, 140) + '-' + joint;
      if (how === 'csv') {
        if (!blocked) download(new Blob([studyCsv(study)], { type: 'text/csv;charset=utf-8' }), stem + '-2D.csv');
        return;
      }
      const pose = all ? undefined : await archivePose(await sourceBlob(signal), { ...study, review: result ?? null }, signal);
      const file = await studyFile({ ...study, pose });
      signal.throwIfAborted();
      if (how === 'save') {
        download(file, stem + '-' + Math.round(rows[0].t * 1000) + '.astra.json');
        markDownloaded(true);
        tell(
          t(
            '保存先に .astra.json があれば、この動画と「作業を再開」で続けられます。',
            'Check that the .astra.json was saved. Resume work with the same video.',
            '请确认已保存 .astra.json。可使用相同视频继续工作。',
          ),
        );
      } else onOpen(file);
    });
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
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        if (pending) keep();
        else close();
      }}
      onClose={(e) => {
        if (e.target !== e.currentTarget) return;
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
      <header inert={!!pending}>
        <div>
          <h2 id="ps-title">{t('姿勢を計測', 'Measure posture', '测量姿态')}</h2>
          <p>
            {session.fileName} · {width} × {height} px
          </p>
        </div>
        <div className="ps-resume">
          <input
            type="file"
            accept=".json"
            hidden
            ref={input}
            data-testid="pose-resume-file"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (file) void resume(file);
            }}
          />
          <button data-testid="pose-resume" disabled={loading || sending || working} onClick={() => input.current?.click()}>
            <FolderOpen size={15} />
            {t('作業を再開', 'Resume work', '继续工作')}
          </button>
          {!all && (
            <button
              data-testid="pose-save"
              disabled={working || sending || loading || invalid || (!result && !drafts.some((r) => r.points))}
              onClick={() => void exportStudy('save')}
            >
              <Download size={15} />
              {t('作業を保存', 'Save work', '保存工作')}
              {dirty ? ' *' : ''}
            </button>
          )}
        </div>
        <button disabled={working || sending} aria-label={t('閉じる', 'Close', '关闭')} onClick={close}>
          <X size={18} />
        </button>
      </header>
      {working && (
        <div className="ps-progress ps-row" role="status">
          {t('動画と計測データを照合中…', 'Checking video and measurement data…', '正在核对视频与测量数据…')}
          <button onClick={() => controller.current?.abort()}>{t('中止', 'Cancel', '取消')}</button>
        </div>
      )}
      {notice && (
        <div className="ps-progress ps-row" role="status">
          {notice}
          {dirty && downloaded && (
            <button data-testid="pose-saved" onClick={() => flag(false)}>
              {t('保存を確認しました', 'I verified the save', '已确认保存')}
            </button>
          )}
        </div>
      )}
      {pending && (
        <div role="alert" className="ps-row ps-warn">
          {t('保存していない候補や修正を破棄しますか？', 'Discard unsaved proposals and edits?', '放弃未保存的候选点和修改？')}
          <button onClick={keep} autoFocus>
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
      <section inert={!!pending || working}>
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
                  activate(0);
                  flag(false);
                  setHistory(noEdits);
                  setResult(undefined);
                  update(frames.map(({ t }) => ({ t, points: null, source: 'manual' })));
                  setBad([false, false]);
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
                    replace(() => {
                      onSeek(rows[shown].t);
                      onClose();
                    });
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
                    <PoseEditor
                      width={width}
                      height={height}
                      history={history}
                      onHistory={setHistory}
                      original={result?.proposals[active]?.points}
                      key={joint + revision}
                      active={active}
                      onActive={activate}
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
                                  source:
                                    result && samePoints(points.length ? points : null, result.proposals[i].points)
                                      ? 'astra'
                                      : result?.proposals[i]?.points && points.length
                                        ? 'corrected'
                                        : 'manual',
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
          {all && dirty && (
            <p className="ps-status">
              {t(
                '静止画に未保存の修正があります。「前後の画像で指定」に戻ると保存できます。',
                'Unsaved changes in the stills. Return to Annotate stills to save them.',
                '静帧有未保存的修改。请返回“标记静帧”保存。',
              )}
            </p>
          )}
          <h3>{t('目標姿勢との差', 'Compare with a target', '与目标姿态比较')}</h3>
          <div className="ps-row">
            {[t('目標角度', 'Target', '目标角度'), t('許容幅 ±', 'Tolerance ±', '容差 ±')].map((label, i) => (
              <label key={i}>
                {label}{' '}
                <input
                  type="number"
                  key={joint + ':' + revision + ':' + i}
                  aria-invalid={bad[i] || undefined}
                  onInput={(e) => {
                    const invalid = e.currentTarget.validity.badInput;
                    setBad((prev) => prev.map((b, j) => (i === j ? invalid : b)));
                  }}
                  data-testid={i ? 'pose-band' : 'pose-goal'}
                  disabled={!!i && target === null}
                  inputMode="decimal"
                  min={0}
                  max={180}
                  step="any"
                  placeholder="—"
                  value={i ? band : goal}
                  onChange={(e) => {
                    if (result || drafts.some((r) => r.points)) flag(true);
                    (i ? setBand : setGoal)(e.target.value);
                  }}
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
                  <th>{t('点3', 'Point 3', '点3')} px/s</th>
                  {joint === 'gripper' && <th>{t('爪幅', 'Span', '爪距')} px</th>}
                  <th>Δ °</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(shown, shown + 3).map((r, i) => {
                  const m = metrics[shown + i];
                  return (
                    <tr key={r.t} className={(all ? i === 0 : i === active) ? 'ps-highlight' : ''}>
                      <td>
                        <button
                          className="ps-time"
                          disabled={sending}
                          aria-pressed={all ? i === 0 : i === active}
                          data-testid="pose-time"
                          onClick={() => (all ? select(shown + i) : activate(i))}
                        >
                          {r.t.toFixed(3)}
                        </button>
                      </td>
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
              {unstable.map((r) => (
                <button
                  key={r.t}
                  className="ps-time"
                  type="button"
                  disabled={sending}
                  onClick={() => (all ? select(rows.indexOf(r)) : activate(rows.indexOf(r)))}
                >
                  {r.t.toFixed(3)} s
                </button>
              ))}{' '}
              ·{' '}
              {t(
                '1点を上下左右に1 px動かすと、許容範囲の内外が変わる場合があります。画像の点を確認してください。',
                'Shifting one point by 1 px along one axis can change the result. Check the landmarks.',
                '移动任意一点 1 px 有可能改变容差判断，请复核关键点。',
              )}
            </p>
          )}
          <p>
            {t(
              '画像上の内角と点3の速さです。Δ は内角 − 目標。欠測・0.5秒超の間隔は連続扱いせず、間の動きは推定しません。',
              'Image-plane angle and speed of point 3. Δ = angle − target. Missing or >0.5 s gaps break runs. No interpolation.',
              '图像平面内角和点3的速度。Δ 为内角减目标值。缺失或超过 0.5 秒时中断，不插值。',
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
            <button disabled={blocked} data-testid="pose-csv" onClick={() => void exportStudy('csv')}>
              <Download size={15} />
              CSV
            </button>
            <button
              className="ps-primary"
              data-testid="pose-open"
              disabled={blocked || (dirty && all)}
              onClick={() => void exportStudy('open')}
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
  const [ready, decoded] = useState<number | null>(null);
  const [failed, broke] = useState(false);
  useEffect(() => {
    const player = ref.current!;
    decoded(null);
    broke(false);
    const settle = () => {
      if (!player.seeking && player.readyState >= 2 && Math.abs(player.currentTime - row.t) < 0.001) decoded(row.t);
    };
    const seek = () => {
      try {
        player.currentTime = row.t;
        settle();
      } catch {
        broke(true);
      }
    };
    player.addEventListener('seeked', settle);
    player.addEventListener('loadeddata', settle);
    if (player.readyState) seek();
    else player.addEventListener('loadedmetadata', seek);
    return () => {
      player.removeEventListener('loadedmetadata', seek);
      player.removeEventListener('loadeddata', settle);
      player.removeEventListener('seeked', settle);
    };
  }, [row.t, session.url]);
  return (
    <div className="ps-editor ps-track">
      <video ref={ref} src={trustedVideoSource(session.url)} muted playsInline preload="auto" onError={() => broke(true)} />
      {failed && <p role="alert">{t('動画を表示できません。', 'Cannot show video.', '无法显示视频。')}</p>}
      {!failed && ready === row.t && row.points && (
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
