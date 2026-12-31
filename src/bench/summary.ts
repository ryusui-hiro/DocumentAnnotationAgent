import { tr } from '../i18n';
import { convertedReference, channel, origin, type Book, type BenchNote } from './notebook';
import { measureRows, pixelSensitive } from './poseMeasurements';
import type { Trial, TrialAnalysis } from './measurements';
import { uciCredit } from './samples';

export const txt = (ja: string, en: string, zh: string) => tr({ ja, en, 'zh-CN': zh });
export const fmt = (v: number | null | undefined) =>
  v == null ? '—' : Number.isSafeInteger(v) ? String(v) : Number(v.toPrecision(12)).toString();
export const signal = (key: string) => {
  const names: Record<string, string> = {
    current_mA: txt('電流', 'Current', '电流'),
    angle_deg: txt('角度', 'Angle', '角度'),
    signed_error_deg: txt('角度 − 目標', 'Angle − target', '角度 − 目标'),
    'angular_speed_deg/s': txt('角速度', 'Angular velocity', '角速度'),
    'tip_speed [px/s]': txt('先端の速さ', 'Tip speed', '末端速度'),
    target_deg: txt('目標角度', 'Target', '目标角度'),
    error_deg: txt('角度差（絶対値）', 'Absolute error', '角度差（绝对值）'),
    'span [px]': txt('両端の間隔', 'Endpoint span', '端点间距'),
    rpm: txt('回転数', 'Speed', '转速'),
    temperature_C: txt('温度', 'Temperature', '温度'),
    voltage_V: txt('電圧', 'Voltage', '电压'),
  };
  return Object.hasOwn(names, key) ? names[key] : key;
};
export const tag = (label: BenchNote['label']) =>
  ({
    observation: txt('観察', 'Observation', '观察'),
    intervention: txt('人の介入', 'Intervention', '人工干预'),
    recovery: txt('回復', 'Recovery', '恢复'),
    issue: txt('問題あり', 'Issue', '问题'),
    unclear: txt('未確認', 'Unverified', '待确认'),
  })[label];
export const sourceKind = (csv: string) =>
  origin(csv) === 'simulation'
    ? txt('模擬データ', 'Simulated', '模拟数据')
    : origin(csv) === 'uci'
      ? txt('UCI 公開記録', 'UCI recording', 'UCI 公开记录')
      : txt('読込CSV', 'Imported CSV', '导入的 CSV');

const pointColumns = ['base_x', 'base_y', 'pivot_x', 'pivot_y', 'tip_x', 'tip_y'];
const poseColumns = [...pointColumns, 'source_manual', 'source_astra', 'source_track', 'width [px]', 'height [px]'];
const poseSignals = new Set(['angle_deg', 'signed_error_deg', 'error_deg', 'angular_speed_deg/s', 'tip_speed [px/s]', 'span [px]']);
const isPose = (trial: Trial, key: string) =>
  poseSignals.has(key) && poseColumns.every((column) => trial.metrics.some((m) => m.key === column));

/** Read from the CSV, so editing a condition or note cannot remove it. */
function poseOrigin(trial: Trial, key: string) {
  const n = { astra: 0, corrected: 0, manual: 0, track: 0, unknown: 0 };
  for (const { values: v } of trial.samples) {
    if (v[key] == null) continue;
    if (v.source_corrected === 1) n.corrected++;
    else if (v.source_astra === 1) n[v.source_manual === 1 ? 'corrected' : 'astra']++;
    else if (v.source_manual === 1) n.manual++;
    else if (v.source_track === 1) n.track++;
    else n.unknown++;
  }
  const parts: [string, number][] = [
    [txt('AI候補（未修正）', 'AI candidates (uncorrected)', 'AI 候选（未修正）'), n.astra],
    [txt('AI候補を手動修正', 'AI candidates corrected by hand', '人工修正的 AI 候选'), n.corrected],
    [txt('手動', 'Manual', '手动'), n.manual],
    [txt('骨格データ', 'Pose track', '骨架估计'), n.track],
    [txt('不明', 'Unknown', '未知'), n.unknown],
  ];
  return (
    txt('座標の出所', 'Coordinate source', '坐标来源') +
    ' · ' +
    (parts
      .filter(([, count]) => count)
      .map(([name, count]) => name + ' ' + count)
      .join(', ') || '—') +
    ' · ' +
    txt(
      '画像上の値。実機の軸角・実寸ではない。',
      'Projected values only. Actual angles and lengths are unknown.',
      '图像平面数值，并非实际轴角或实物尺寸。',
    )
  );
}

// Notes trigger a new summary on every keystroke. The trial object stays the same.
const flipCache = new WeakMap<Trial, { bounds: string; flips: Set<number>; tested: number }>();
function pixelFlips(trial: Trial, min?: number, max?: number) {
  const bounds = `${min}:${max}`;
  const cached = flipCache.get(trial);
  if (cached?.bounds === bounds) return cached;
  // Interior angles are 0–180, so an open bound can use that limit.
  const lo = Math.max(0, min ?? 0);
  const hi = Math.min(180, max ?? 180);
  const flips = new Set<number>();
  let tested = 0;
  trial.samples.forEach(({ values: v }, index) => {
    if (v.angle_deg == null) return;
    const p = pointColumns.map((key) => v[key]);
    const width = v['width [px]'];
    const height = v['height [px]'];
    if (width == null || height == null || !p.every((n): n is number => n != null)) return;
    const points = [
      { x: p[0], y: p[1] },
      { x: p[2], y: p[3] },
      { x: p[4], y: p[5] },
    ];
    const row = { t: 0, points, source: 'track' as const };
    const angle = measureRows([row], width, height, null, 0)[0].angle;
    if (angle === null || Math.abs(v.angle_deg - angle) > 1e-5) return;
    tested++;
    if (lo <= hi && pixelSensitive(row, width, height, (lo + hi) / 2, (hi - lo) / 2)) flips.add(index);
  });
  const result = { bounds, flips, tested };
  flipCache.set(trial, result);
  return result;
}
const flipText = (count: number, total: number) =>
  txt(
    '1 pxの座標変化で範囲判定が変わる点',
    'Points whose range status flips with a 1 px shift',
    '坐标偏移 1 px 即改变范围判断的点',
  ) + ` ${count}/${total}`;

const reviewText = (status: string) =>
  status === 'corrected'
    ? txt('人が修正済み', 'Corrected by a person', '已人工修正')
    : status === 'approved'
      ? txt('人が確認済み', 'Confirmed by a person', '已人工确认')
      : txt('自動抽出・人の確認なし', 'Extracted automatically, not reviewed by a person', '自动提取，未经人工确认');

export function summarize(book: Book, stats: TrialAnalysis[], referenceLive = false) {
  const items: { field: string; value: string; source: string }[] = [];
  const cfg = channel(book);
  const meta = book.runs[0].trial.metrics.find((m) => m.key === book.metric)!;
  const unit = meta.unit || txt('単位不明', 'unknown unit', '单位未知');
  const axis = book.runs[0].trial.axis === 'sample' ? txt('標本番号', 'sample index', '样本序号') : 'ms';
  const rule = txt(
    '指定した確認範囲。正常・故障の判定ではありません。',
    'User review range. No diagnosis.',
    '指定的检查范围，不是故障诊断。',
  );
  const title = signal(book.metric);
  if (book.runs.length === 2)
    items.push({
      field: txt('比較条件', 'Conditions', '对比条件'),
      value: book.compare
        ? txt('比較対象として選択。', 'Comparison requested.', '已选择对比。') + ' ' + book.purpose
        : txt(
            '条件未確認。優劣・因果関係を判断しない。',
            'Unverified conditions. Do not rank or infer causality.',
            '条件未确认，不作优劣或因果判断。',
          ),
      source: txt('利用者の設定', 'User settings', '用户设置'),
    });
  const ref = cfg.reference;
  const converted = convertedReference(cfg, unit);
  if (ref && referenceLive)
    items.push({
      field: txt('参照した仕様', 'Reference', '参考规格') + ' · ' + ref.field,
      value:
        ref.value +
        (cfg.headerUnit
          ? ' ' + cfg.headerUnit + ' (' + txt('列単位は手動指定', 'manually specified unit', '手动指定单位') + ')'
          : '') +
        (converted == null ? '' : ' = ' + converted + ' ' + unit) +
        ' · ' +
        txt('参考値。適用条件を確認。', 'Check applicability.', '请核对适用条件。') +
        ' ' +
        reviewText(ref.reviewStatus),
      source: `${ref.fileName} · p.${ref.sourcePageNumber} · (${ref.x}, ${ref.y}, ${ref.width}, ${ref.height}) · ${ref.sourceHash}`,
    });
  book.runs.forEach(({ name, hash, trial, condition, csv }, i) => {
    const s = stats[i];
    const pose = isPose(trial, book.metric);
    const assessment =
      pose && book.metric === 'angle_deg' && (cfg.min != null || cfg.max != null) ? pixelFlips(trial, cfg.min, cfg.max) : undefined;
    const flips = assessment?.flips;
    const sensitive = flips
      ? Array.from(flips)
          .slice(0, 8)
          .map((j) => trial.samples[j].timeMs + ' ' + axis)
          .join(', ')
      : '';
    const head = `${i ? 'B' : 'A'} · ${pose ? txt('動画の投影値', 'Video projection', '视频投影值') : sourceKind(csv)} · ${title} (${unit})`;
    const source = `${name} · SHA-256 ${hash}` + (origin(csv) === 'uci' ? ' · ' + uciCredit : '');
    const location = (a: number, b: number) => `${trial.samples[a].timeMs}–${trial.samples[b].timeMs} ${axis}`;
    const lines = (a: number, b: number) => `${source} · CSV L${trial.samples[a].line}–L${trial.samples[b].line}`;
    items.push({
      field: head,
      value: [
        ...(pose ? [poseOrigin(trial, book.metric)] : []),
        ...(assessment && flips && assessment.tested > 0
          ? [flipText(flips.size, assessment.tested) + (sensitive ? ' · ' + sensitive + (flips.size > 8 ? ' …' : '') : '')]
          : []),
        ...(assessment && assessment.tested < s.count
          ? [
              txt(
                '座標不足・不一致で感度を確認できない点',
                'Samples with missing or inconsistent geometry, sensitivity unknown',
                '因坐标缺失或不一致而无法检查敏感性的点',
              ) +
                ' ' +
                (s.count - assessment.tested),
            ]
          : []),
        condition || txt('条件未記入', 'Conditions unknown', '未记录条件'),
        txt('有効点', 'Valid', '有效') + ' ' + s.count,
        txt('欠測', 'Missing', '缺失') + ' ' + s.missing,
        txt('最小 / 標本平均 / 最大', 'Min / sample mean / max', '最小 / 样本平均 / 最大') +
          ' ' +
          [s.min, s.mean, s.max].map((n) => (n === null ? '—' : String(n))).join(' / '),
        txt('変動幅', 'Span', '极差') + ' ' + (s.max !== null && s.min !== null ? fmt(s.max - s.min) : '—'),
        cfg.gapMs
          ? txt('記録の空白', 'Gaps', '记录间隙') + ` (Δ > ${cfg.gapMs} ${axis}) × ${s.gaps.length}`
          : txt('記録間隔は未判定', 'Gaps not checked', '未检查间隔'),
        !s.count
          ? txt('有効点なし。未判定。', 'No valid readings. Not assessed.', '无有效数据，未判定。')
          : cfg.min !== undefined || cfg.max !== undefined
            ? `${rule} ${cfg.min ?? '−∞'}…${cfg.max ?? '+∞'} ${unit} · ${txt('範囲外の区間', 'Excursions', '超出范围的区间')} ${s.events.length}`
            : txt('範囲未設定', 'No bounds', '未设范围'),
      ].join(' · '),
      source: lines(0, trial.samples.length - 1),
    });
    for (const e of s.events.slice(0, 10))
      items.push({
        field: head + ' · ' + (e.kind === 'high' ? txt('上限超過', 'Above', '超过上限') : txt('下限未満', 'Below', '低于下限')),
        value:
          `${location(e.start, e.end)} · ${e.end - e.start + 1} ${txt('点', 'samples', '点')} · ${txt('極値', 'Peak', '极值')} ${e.peak} ${unit}` +
          (flips?.has(e.peakIndex)
            ? ' · ' +
              txt('極値は1 pxのずれで判定が変わります', 'One pixel can change the peak classification', '极值偏移 1 px 可改变判断')
            : ''),
        source: lines(e.start, e.end) + ' · L' + trial.samples[e.peakIndex].line,
      });
    if (s.events.length > 10)
      items.push({
        field: head,
        value: txt(
          '最初の10区間のみ。全件はCSVを参照。',
          'First 10 intervals only. See CSV for all.',
          '仅前10个区间，全部请查看 CSV。',
        ),
        source,
      });
    for (const note of book.notes.filter((n) => n.trial === i && n.key === book.metric))
      items.push({
        field: head + ' · ' + tag(note.label),
        value: location(note.start, note.end) + ' · ' + note.note,
        source: lines(note.start, note.end),
      });
  });
  return items;
}
