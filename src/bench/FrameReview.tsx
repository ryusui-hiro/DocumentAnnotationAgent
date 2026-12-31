import { timesAround } from './localFrames';
import { useLayoutEffect, useRef, useState } from 'react';
import { Camera, Plus, Send } from 'lucide-react';
import { z } from 'zod';
import { apiFetch } from '../api';
import { useI18n } from '../i18n';
import { sampleFrames } from '../videoPose';
import './frame-review.css';

type Props = {
  source: string;
  center: number;
  duration: number;
  apiServerUrl: string;
  onAdd: (note: string) => void;
};
type Frame = { t: number; imageDataUrl: string };
const reviewSchema = z.object({
  provider: z.literal('codex-app-server'),
  model: z.string().trim().min(1).max(180),
  observations: z.string().trim().min(1).max(1600),
  uncertainty: z.string().trim().min(1).max(800),
});
type Review = z.infer<typeof reviewSchema>;

const seconds = (time: number) => time.toFixed(3) + ' s';
const shorten = (text: string, limit: number) =>
  text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';

export default function FrameReview(props: Props) {
  const { language } = useI18n();
  if (
    !props.source.startsWith('blob:') ||
    !Number.isFinite(props.center) ||
    !Number.isFinite(props.duration) ||
    props.duration <= 0 ||
    props.center < 0 ||
    props.center > props.duration ||
    props.center > 86_400
  )
    return null;
  // A change of source, point, language or destination invalidates the entire preview.
  return (
    <ReviewPanel key={JSON.stringify([props.source, props.center, props.duration, props.apiServerUrl, language])} {...props} />
  );
}

function ReviewPanel({ source, center, duration, apiServerUrl, onAdd }: Props) {
  const { tr, language } = useI18n();
  const pending = useRef<AbortController | null>(null);
  const [stage, setStage] = useState<'sampling' | 'sending' | null>(null);
  const [frames, setFrames] = useState<Frame[]>([]);
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState('');
  const [added, setAdded] = useState(false);
  useLayoutEffect(() => () => pending.current?.abort(), []);

  function reset() {
    pending.current?.abort();
    pending.current = null;
    setFrames([]);
    setReview(null);
    setStage(null);
    setError('');
    setAdded(false);
  }

  async function run(step: 'sampling' | 'sending') {
    if (pending.current || review || (step === 'sending' && !frames.length)) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setStage(step);
    setError('');
    try {
      if (step === 'sampling') {
        const times = timesAround(center, duration);
        const stills = await sampleFrames(source, null, times, { maxSide: 768, signal });
        if (!signal.aborted) {
          if (
            stills.length !== times.length ||
            stills.some((f, i) => f.t !== times[i] || !f.imageDataUrl.startsWith('data:image/jpeg;base64,'))
          )
            throw new Error();
          setFrames(stills);
        }
      } else {
        // For an end-of-clip selection the last seekable frame precedes duration.
        // Keep the request center inside the preview, as the server requires.
        const sampledCenter = Math.min(frames[frames.length - 1].t, Math.max(frames[0].t, center));
        const response = await apiFetch(
          '/api/ai/bench-frames',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({ frames, center: sampledCenter, language }),
          },
          apiServerUrl,
        );
        if (!response.ok) throw new Error();
        const result = reviewSchema.parse(await response.json());
        if (!signal.aborted) setReview(result);
      }
    } catch {
      if (!signal.aborted)
        setError(
          step === 'sampling'
            ? tr({
                ja: '静止画を取り出せません。動画と再生位置を確認してください。',
                en: 'Could not extract stills. Check the video and playback position.',
                'zh-CN': '无法提取静帧，请检查视频与播放位置。',
              })
            : tr({
                ja: '画像の分析に失敗しました。Codex CLI の接続とログインを確認してください。',
                en: 'Could not analyze the stills. Check Codex CLI connectivity and sign-in.',
                'zh-CN': '静帧分析失败。请检查 Codex CLI 连接和登录状态。',
              }),
        );
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setStage(null);
      }
    }
  }

  function append() {
    if (!review || added) return;
    // Cite the stills actually reviewed, including the clamped clip end.
    const stills = frames.map(({ t }) => seconds(t)).join(' / ');
    const heading =
      '[AI · Codex CLI · ' + review.model + ' · ' + tr({ ja: '動画', en: 'Video', 'zh-CN': '视频' }) + ' ' + stills + '] ';
    const uncertainty = review.uncertainty
      ? '\n' + tr({ ja: '不確かな点', en: 'Uncertainty', 'zh-CN': '不确定之处' }) + ' · ' + shorten(review.uncertainty, 300)
      : '';
    onAdd(heading + shorten(review.observations, 1000 - heading.length - uncertainty.length) + uncertainty);
    setAdded(true);
  }

  return (
    <div className="bn-frame-review">
      {!frames.length && !stage && (
        <button type="button" data-testid="frame-preview" onClick={() => void run('sampling')}>
          <Camera size={15} />
          {tr({ ja: '前後の静止画をプレビュー', en: 'Preview nearby stills', 'zh-CN': '预览附近静帧' })}
        </button>
      )}
      {!!frames.length && (
        <div className="bn-stills">
          {frames.map(({ t, imageDataUrl }) => (
            <figure key={t}>
              <img src={imageDataUrl} alt={tr({ ja: '動画の静止画', en: 'Video still', 'zh-CN': '视频静帧' })} />
              <figcaption>{seconds(t)}</figcaption>
            </figure>
          ))}
        </div>
      )}
      {stage && (
        <p role="status">
          {stage === 'sampling'
            ? tr({ ja: '端末内で静止画を抽出中…', en: 'Extracting stills locally…', 'zh-CN': '正在本地提取静帧…' })
            : tr({ ja: 'Codex CLI で分析中…', en: 'Analyzing with Codex CLI…', 'zh-CN': '正在使用 Codex CLI 分析…' })}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {review ? (
        <div className="bn-frame-result">
          <strong>AI · Codex CLI · {review.model}</strong>
          <p>{review.observations}</p>
          {review.uncertainty && (
            <p>
              <strong>{tr({ ja: '不確かな点', en: 'Uncertainty', 'zh-CN': '不确定之处' })}</strong> · {review.uncertainty}
            </p>
          )}
        </div>
      ) : (
        !!frames.length &&
        !stage && (
          <p>
            {tr(
              {
                ja: '送信すると、表示中の静止画 {n} 枚と時刻・言語が Codex CLI 経由でモデルに渡ります。動画全体・音声・CSV は送信しません。',
                en: 'Sending shares the {n} stills shown, timestamps and language with the model via Codex CLI. The full video, audio and CSV stay local.',
                'zh-CN': '点击发送后，所示 {n} 张静帧、时间和语言将通过 Codex CLI 提交给模型。不会发送完整视频、音频或 CSV。',
              },
              { n: frames.length },
            )}
          </p>
        )
      )}
      {(stage || !!frames.length) && (
        <div className="bn-video-tools">
          {review ? (
            <button type="button" className="bn-primary" data-testid="frame-add" disabled={added} onClick={append}>
              <Plus size={14} />
              {added
                ? tr({ ja: 'メモに追加済み', en: 'Added', 'zh-CN': '已添加' })
                : tr({ ja: '測定行のメモに追加', en: 'Add to sample notes', 'zh-CN': '添加到测量行备注' })}
            </button>
          ) : (
            !stage && (
              <button type="button" className="bn-primary" data-testid="frame-send" onClick={() => void run('sending')}>
                <Send size={14} />
                {tr({ ja: 'Codex CLI に送信', en: 'Send to Codex CLI', 'zh-CN': '发送至 Codex CLI' })}
              </button>
            )
          )}
          <button type="button" onClick={reset}>
            {review ? tr({ ja: '閉じる', en: 'Close', 'zh-CN': '关闭' }) : tr({ ja: 'キャンセル', en: 'Cancel', 'zh-CN': '取消' })}
          </button>
        </div>
      )}
    </div>
  );
}
