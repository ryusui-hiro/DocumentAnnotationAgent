import { poseGap, type PoseArchive } from './poseArchive';
import type { PoseTrack } from '../types';
import { blank, recording, snapshot } from './notebook';
import { postureStats } from './postureStats';
import { txt as t } from './summary';
import { pixelSensitive, measureRows, span, metricsCsv, type PoseRow, type Joint } from './poseMeasurements';

// A freshly measured study has no copy on disk yet.
export class StudyTransfer extends File {}
export { poseGap };
export type MotionStudy = {
  fileName: string;
  width: number;
  height: number;
  duration: number;
  joint: Joint;
  rows: PoseRow[];
  target: number | null;
  tolerance: number | null;
  origin: string;
  pose?: PoseArchive;
  selected?: number;
};

export function matchesVideo(track: PoseTrack | null, width: number, height: number, duration: number) {
  return (
    !!track &&
    track.frameWidth === width &&
    track.frameHeight === height &&
    !!track.frames.length &&
    track.frames.every(({ t }, i) => Number.isFinite(t) && t >= 0 && t < duration && (!i || t > track.frames[i - 1].t))
  );
}

export function studyCsv(s: MotionStudy) {
  return metricsCsv(s.rows, s.width, s.height, s.target, poseGap);
}

export async function studyFile(s: MotionStudy) {
  const name = s.fileName.slice(0, 380) + ' · ' + s.joint + ' · 2D.csv';
  const record = await recording(name, studyCsv(s));
  if (s.pose) record.pose = s.pose;
  record.condition = [
    s.origin.slice(0, 180),
    s.joint,
    s.width + '×' + s.height,
    s.duration.toFixed(3) + ' s',
    '2D · px · Δt ≤ 500 ms',
  ].join(' · ');
  const book = blank([record]);
  book.metric = 'angle_deg';
  const bounded = s.target !== null && s.tolerance !== null;
  book.settings = [
    {
      key: book.metric,
      gapMs: poseGap * 1000,
      ...(bounded ? { min: s.target! - s.tolerance!, max: s.target! + s.tolerance! } : {}),
    },
  ];
  const ms = measureRows(s.rows, s.width, s.height, s.target, poseGap);
  const stats = postureStats(s.rows, ms, s.target, s.tolerance, poseGap);
  const note = [
    record.condition,
    t('計測時の設定での記録', 'Original measurement settings', '测量时的设置'),
    t('画像内の投影角。実機の軸角は不明。', 'Image-plane angle. Shaft angle unknown.', '图像平面投影角，实际轴角未知。'),
  ];
  if (stats.mae !== null && stats.rmse !== null)
    note.push(
      t('目標', 'Target', '目标') + ' ' + s.target + '°',
      'MAE ' + stats.mae.toFixed(3) + '°',
      'RMSE ' + stats.rmse.toFixed(3) + '°',
    );
  if (stats.count && stats.within !== null && stats.longest !== null)
    note.push(
      '±' + s.tolerance + '° · ' + stats.within + '/' + stats.count,
      t('最長連続', 'Longest run', '最长连续') + ' ' + stats.longest.toFixed(3) + ' s',
    );
  if (s.rows.length <= 3)
    s.rows.forEach((r, i) => {
      const px = span(r, s.width, s.height);
      const angle = ms[i].angle;
      const values = [r.t.toFixed(3) + ' s', r.source, angle === null ? '—' : angle.toFixed(3) + '°'];
      if (s.joint === 'gripper' && px !== null)
        values.push(t('爪先間隔', 'Tip separation', '爪尖间距') + ' ' + px.toFixed(2) + ' px');
      if (pixelSensitive(r, s.width, s.height, s.target, s.tolerance))
        values.push(
          t('1点を1 pxずらすと範囲判定が変わる', 'A 1 px change can flip in-band status', '一个点偏移 1 px 会改变容差判断'),
        );
      note.push(values.join(' '));
    });
  book.notes = [
    { trial: 0, start: 0, end: s.rows.length - 1, key: book.metric, label: 'unclear', note: note.join(' · ').slice(0, 1000) },
  ];
  const selected = s.selected ?? s.rows.findIndex((r) => !!r.points);
  const sample = record.trial.samples[selected];
  return new StudyTransfer([snapshot(book, sample ? { trial: 0, line: sample.line } : undefined)], s.joint + '.astra.json', {
    type: 'application/json',
  });
}
