import { useEffect, useRef, useState } from 'react';
import { resolveVideoDuration, trustedVideoSource } from '../videoPose';
import { useI18n } from '../i18n';
import type { Trial } from './measurements';
import { videoOffset, videoSample, videoSeek } from './videoTime';
import FrameReview from './FrameReview';
import { canReviewFrames } from './localFrames';
import './video-evidence.css';

type Props = {
  apiServerUrl: string;
  metric: string;
  onAdd?: (note: string) => void;
  trial: Trial;
  cursor: number;
  onPick: (index: number) => void;
  slot: 'A' | 'B';
};
const signed = (value: number, digits: number) => (value > 0 ? '+' : '') + value.toFixed(digits);

export default function VideoEvidence(props: Props) {
  return props.trial.axis === 'sample' ? null : <LocalVideo key={props.slot} {...props} />;
}

function LocalVideo({ trial, cursor, onPick, slot, apiServerUrl, metric, onAdd }: Props) {
  const { tr } = useI18n();
  const t = (ja: string, en: string, zh: string) => tr({ ja, en, 'zh-CN': zh });
  const video = useRef<HTMLVideoElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const probe = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState<'reading' | 'unknown' | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [clip, setClip] = useState<{ url: string; trial: Trial; file: File } | null>(null);
  const [offset, setOffset] = useState<number | null>(null);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFile(null);
  }, [trial]);
  useEffect(() => {
    setChecking(null);
    setOffset(null);
    setTime(0);
    setDuration(0);
    setReady(false);
    setFailed(false);
    if (!file) {
      setClip(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setClip({ url, file, trial });
    return () => {
      probe.current?.abort();
      probe.current = null;
      URL.revokeObjectURL(url);
    };
  }, [file, trial]);
  const update = () => {
    const player = video.current;
    if (!player || probe.current) return;
    setDuration(player.duration);
    setTime(player.currentTime);
    setReady(player.paused && !player.seeking && player.readyState >= 2 && player.videoWidth > 0);
  };
  const loaded = async (player: HTMLVideoElement) => {
    if (probe.current) return;
    if (player.duration !== Infinity) {
      update();
      return;
    }
    // MediaRecorder WebM files may need an end seek to reveal their duration.
    const pending = new AbortController();
    probe.current = pending;
    setChecking('reading');
    setReady(false);
    player.pause();
    try {
      await resolveVideoDuration(player, pending.signal);
      if (video.current === player && !pending.signal.aborted) setChecking(null);
    } catch {
      if (video.current === player && !pending.signal.aborted) setChecking('unknown');
    } finally {
      if (probe.current === pending) {
        probe.current = null;
        if (video.current === player) update();
      }
    }
  };
  const seek = videoSeek(trial, cursor, offset, duration);
  const match = videoSample(trial, time, offset, duration);
  const line = trial.samples[cursor]?.line;
  return (
    <details
      className="bn-video"
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (!e.currentTarget.open) video.current?.pause();
      }}
    >
      <summary>
        {t('動画と照合', 'Compare with video', '对照视频')} · {slot}
      </summary>
      <p>
        {t(
          '動画と音声は端末内に留まります。同期は一時的です。静止画の送信には確認が必要です。',
          'Video and audio stay local. Alignment is temporary. Stills are shared only on request.',
          '视频和音频留在本机。同步为临时设置，静帧仅在确认后发送。',
        )}
      </p>
      <input
        ref={input}
        hidden
        type="file"
        accept=".mp4,.m4v,.webm,.mov"
        onChange={(e) => {
          const next = e.currentTarget.files?.[0];
          if (next) setFile(next);
          e.currentTarget.value = '';
        }}
      />
      <div className="bn-video-tools">
        <button type="button" onClick={() => input.current?.click()}>
          {t('動画を選ぶ', 'Choose video', '选择视频')}
        </button>
        {file && (
          <>
            <span>{file.name}</span>
            <button type="button" onClick={() => setFile(null)}>
              {t('外す', 'Detach', '移除')}
            </button>
          </>
        )}
      </div>
      {clip && clip.trial === trial && clip.file === file && (
        <div className="bn-video-panel">
          <video
            ref={video}
            key={clip.url}
            controls={checking !== 'reading'}
            playsInline
            preload="auto"
            src={trustedVideoSource(clip.url)}
            onTimeUpdate={update}
            onPause={update}
            onLoadedData={(e) => void loaded(e.currentTarget)}
            onCanPlay={update}
            onSeeked={update}
            onPlay={() => setReady(false)}
            onSeeking={() => setReady(false)}
            onError={() => setFailed(true)}
          />
          {failed ? (
            <p role="alert">{t('この動画を再生できません。', 'Unable to play this video.', '无法播放此视频。')}</p>
          ) : checking === 'reading' ? (
            <p role="status">{t('動画の長さを確認中…', 'Checking video duration…', '正在检查视频时长…')}</p>
          ) : checking === 'unknown' ? (
            <p role="alert">
              {t(
                '動画の長さを確認できないため、測定点と同期できません。',
                'Could not read video duration. Alignment is unavailable.',
                '无法读取视频时长，不能与测量点对齐。',
              )}
            </p>
          ) : (
            <div>
              <p>
                {t(
                  '対応する場面で一時停止し、選択中の測定点と合わせます。同期は目安です。',
                  'Pause on a known moment and align it to the selected sample. Alignment is approximate.',
                  '暂停在已知时刻，与选中的测量点对齐。同步仅供参考。',
                )}
              </p>
              <div className="bn-video-tools">
                <button
                  type="button"
                  disabled={!ready || videoOffset(trial, cursor, time, duration) === null}
                  onClick={() => {
                    const player = video.current;
                    if (player?.paused && !player.seeking)
                      setOffset(videoOffset(trial, cursor, player.currentTime, player.duration));
                  }}
                >
                  {tr({ ja: '{line}行目と合わせる', en: 'Align to line {line}', 'zh-CN': '对齐到第{line}行' }, { line })}
                </button>
                <span>{time.toFixed(3)} s</span>
              </div>
              {offset !== null && (
                <>
                  <p>
                    {t('開始オフセット', 'Start offset', '起始偏移')} {signed(offset, 3)} s ·{' '}
                    {seek === null
                      ? t('動画の範囲外', 'Outside clip', '超出视频范围')
                      : t('動画 − 選択点', 'Video − selection', '视频 − 选中点') + ' ' + signed((time - seek) * 1000, 1) + ' ms'}
                  </p>
                  <div className="bn-video-tools">
                    <button
                      type="button"
                      disabled={!ready || seek === null}
                      onClick={() => {
                        if (video.current?.paused && seek !== null) video.current.currentTime = seek;
                      }}
                    >
                      {t('動画を移動', 'Seek video', '定位视频')}
                    </button>
                    <button
                      type="button"
                      disabled={!ready || !match}
                      onClick={() => {
                        // A rewind can precede the next render, so read the player now.
                        const player = video.current;
                        if (!player?.paused || player.seeking) return;
                        const live = videoSample(trial, player.currentTime, offset, player.duration);
                        if (live) onPick(live.index);
                      }}
                    >
                      {t('最寄りの測定点へ', 'Nearest sample', '最近测量点')}
                    </button>
                  </div>
                  <small>
                    {match
                      ? tr(
                          {
                            ja: '最寄りは{line}行目（差 {delta} ms）',
                            en: 'Nearest line {line} (Δ {delta} ms)',
                            'zh-CN': '最近第{line}行（相差 {delta} ms）',
                          },
                          { line: trial.samples[match.index].line, delta: signed(match.deltaMs, 1) },
                        )
                      : t('対応する測定点は範囲外です。', 'No matching sample in range.', '对应测量点超出范围。')}
                  </small>
                </>
              )}
            </div>
          )}
          {open && !failed && !checking && seek !== null && canReviewFrames(apiServerUrl) && onAdd && (
            <FrameReview
              key={metric + ':' + cursor}
              source={clip.url}
              center={seek}
              duration={duration}
              apiServerUrl={apiServerUrl}
              onAdd={onAdd}
            />
          )}
        </div>
      )}
    </details>
  );
}
