import { useEffect, useState } from 'react';
import { apiFetch } from '../api';
import { useI18n } from '../i18n';
import { usesBrowserRuntime } from '../runtime';
import { blenderStatus, createBlenderRunner } from './blenderRunner';
import { runnerKindNames } from './RunParts';
import { RunBook, type Runner } from './runs';
import { chooseRunner, createTabletopFake, toDrawing, type FakeTrouble, type PlacementResult, type TabletopInput, type TabletopSample } from './tabletop';
import './tabletop.css';

export const placementNames: Record<PlacementResult, { ja: string; en: string; 'zh-CN': string }> = {
  done: { ja: '完了', en: 'Done', 'zh-CN': '完成' }, 'off-target': { ja: '位置ずれ', en: 'Off target', 'zh-CN': '位置偏差' }, missed: { ja: 'つかめず', en: 'Nothing to grasp', 'zh-CN': '未抓到' }, dropped: { ja: '落下', en: 'Dropped', 'zh-CN': '掉落' },
  'wrong-object': { ja: '対象の取り違え', en: 'Wrong object', 'zh-CN': '抓错对象' }, 'not-run': { ja: '未実行', en: 'Not run', 'zh-CN': '未执行' }, unknown: { ja: '観測なし', en: 'Not observed', 'zh-CN': '无观测' },
};
const troubleNames: Record<FakeTrouble, { ja: string; en: string; 'zh-CN': string }> = {
  none: { ja: 'なし', en: 'None', 'zh-CN': '无' }, silent: { ja: '応答が止まる', en: 'Stops answering', 'zh-CN': '停止响应' }, lost: { ja: '接続が切れる', en: 'Connection drops', 'zh-CN': '连接中断' },
  gaps: { ja: 'ログが欠ける', en: 'Log has gaps', 'zh-CN': '日志缺失' }, repeats: { ja: '通知が重複する', en: 'Messages repeat', 'zh-CN': '通知重复' }, crash: { ja: '途中で落ちる', en: 'Breaks midway', 'zh-CN': '中途崩溃' },
};

/** One run book for the fake and, when the local API has it, Blender. */
export function useTabletop<Input extends { scene: TabletopInput; trouble?: FakeTrouble }>() {
  const [tabletop] = useState(() => {
    const runners: Array<Runner<Input, TabletopSample>> = [createTabletopFake<Input>()]; const runner = chooseRunner(runners); const options = { parallel: 2, silenceMs: 8000 };
    return { runners, runner, options, book: new RunBook<Input, TabletopSample>(runner, options) };
  });
  const [runnerId, setRunnerId] = useState('fake-tabletop'); const [blender, setBlender] = useState('');
  useEffect(() => {
    let active = true;
    if (!usesBrowserRuntime()) void blenderStatus(apiFetch).then(({ available, version }) => { if (active && available && tabletop.runners.length === 1) { tabletop.runners.push(createBlenderRunner<Input>(version, apiFetch)); setBlender(version); } });
    return () => { active = false; tabletop.book.dispose(); };
  }, [tabletop]);
  return { book: tabletop.book, runnerId, blender, choose: (id: string) => { tabletop.runner.use(id); setRunnerId(id); }, setParallel: (count: number) => { tabletop.options.parallel = count; } };
}

export function RunnerFields({ runnerId, blender, choose, trouble, onTrouble }: { runnerId: string; blender: string; choose: (id: string) => void; trouble: FakeTrouble; onTrouble: (trouble: FakeTrouble) => void }) {
  const { tr } = useI18n();
  return <><label>{tr({ ja: '実行先', en: 'Run on', 'zh-CN': '运行端' })}<select value={runnerId} onChange={(event) => choose(event.target.value)}>
    <option value="fake-tabletop">{tr(runnerKindNames.fake)}</option><option value="blender-bullet" disabled={!blender}>{blender ? `Blender ${blender}` : tr({ ja: 'Blender（未検出）', en: 'Blender (not found)', 'zh-CN': 'Blender（未检测到）' })}</option></select></label>
    {runnerId === 'fake-tabletop' && <label>{tr({ ja: '模擬する故障', en: 'Simulated fault', 'zh-CN': '模拟故障' })}<select value={trouble} onChange={(event) => onTrouble(event.target.value as FakeTrouble)}>{Object.entries(troubleNames).map(([key, name]) => <option key={key} value={key}>{tr(name)}</option>)}</select></label>}</>;
}

export function saveText(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' })); const anchor = document.createElement('a');
  anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Outline of a thing on the table, in the drawing's own units. */
export function Outline({ scene, id, at, mmPerUnit, color, dashed = false }: { scene: TabletopInput; id: string; at: { x: number; y: number; yaw: number }; mmPerUnit: number; color: string; dashed?: boolean }) {
  const item = scene.objects.find((other) => other.id === id); if (!item) return null;
  const { x, y } = toDrawing(at, mmPerUnit); const [width, height] = [item.width / mmPerUnit, item.depth / mmPerUnit];
  return <g transform={`translate(${x} ${y}) rotate(${-at.yaw})`} data-object={id}>{item.shape === 'cylinder' ? <ellipse rx={width / 2} ry={height / 2} fill={dashed ? 'none' : color} fillOpacity={0.18} stroke={color} strokeWidth={2} strokeDasharray={dashed ? '5 4' : undefined} /> : <rect x={-width / 2} y={-height / 2} width={width} height={height} fill={dashed ? 'none' : color} fillOpacity={0.18} stroke={color} strokeWidth={2} strokeDasharray={dashed ? '5 4' : undefined} />}</g>;
}
/** Where the held object really went. */
export function Track({ samples, mmPerUnit, color, until = Infinity }: { samples: ReadonlyArray<{ data: TabletopSample }>; mmPerUnit: number; color: string; until?: number }) {
  const points = samples.flatMap(({ data }) => { const pose = data.t <= until && data.objectId && data.objects.find(({ id }) => id === data.objectId); return pose ? [{ key: data.operationId, ...toDrawing(pose, mmPerUnit) }] : []; });
  return <>{[...new Set(points.map(({ key }) => key))].map((key) => <polyline key={key} points={points.filter((point) => point.key === key).map(({ x, y }) => `${x},${y}`).join(' ')} fill="none" stroke={color} strokeWidth={2} />)}</>;
}
export function Cross({ at, mmPerUnit, color = '#a33a2c' }: { at: { x: number; y: number }; mmPerUnit: number; color?: string }) {
  const { x, y } = toDrawing(at, mmPerUnit);
  return <path data-testid="failure-place" d={`M${x - 7} ${y - 7}l14 14m0 -14l-14 14`} stroke={color} strokeWidth={4} strokeLinecap="round" />;
}
