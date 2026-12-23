import { Ban, Plug } from 'lucide-react';
import { useI18n } from '../i18n';
import { isFinished, type RunnerKind, type RunRecord, type RunStatus } from './runs';
import '../widgets/widget-studio.css';
import './runs.css';

export const runStatusNames: Record<RunStatus, { ja: string; en: string; 'zh-CN': string }> = {
  queued: { ja: '待機中', en: 'Queued', 'zh-CN': '排队中' }, sent: { ja: '送信済み', en: 'Sent', 'zh-CN': '已发送' }, running: { ja: '実行中', en: 'Running', 'zh-CN': '运行中' },
  cancelling: { ja: '停止を依頼中', en: 'Stopping', 'zh-CN': '正在停止' }, disconnected: { ja: '結果不明', en: 'Result unknown', 'zh-CN': '结果未知' }, passed: { ja: '達成', en: 'Passed', 'zh-CN': '达成' },
  failed: { ja: '未達', en: 'Not met', 'zh-CN': '未达成' }, error: { ja: '実行エラー', en: 'Run error', 'zh-CN': '运行错误' }, cancelled: { ja: '停止', en: 'Stopped', 'zh-CN': '已停止' },
};
export const runnerKindNames: Record<RunnerKind, { ja: string; en: string; 'zh-CN': string }> = {
  fake: { ja: '模擬', en: 'Fake', 'zh-CN': '模拟' }, simulation: { ja: 'シミュレーション', en: 'Simulation', 'zh-CN': '仿真' }, recorded: { ja: '記録', en: 'Recorded', 'zh-CN': '记录' },
};

export function RunBadge({ record }: { record: RunRecord<unknown, unknown> }) {
  const { tr } = useI18n();
  return <><i className="run-badge" data-status={record.status} title={record.reason || undefined}>{tr(runStatusNames[record.status])}</i>
    {record.missing.length > 0 && <i className="run-badge" data-status="partial">{tr({ ja: '欠落 {count}', en: '{count} missing', 'zh-CN': '缺失 {count}' }, { count: record.missing.length })}</i>}</>;
}

/** Stop while it can be stopped; reconnect when the result is unknown or incomplete. */
export function RunActions({ record, onCancel, onReconnect }: { record: RunRecord<unknown, unknown>; onCancel: () => void; onReconnect: () => void }) {
  const { tr } = useI18n();
  if (record.status === 'disconnected' || record.missing.length > 0) return <button onClick={onReconnect}><Plug size={14} />{tr({ ja: '再接続', en: 'Reconnect', 'zh-CN': '重新连接' })}</button>;
  return isFinished(record) ? null : <button disabled={record.status === 'cancelling'} onClick={onCancel}><Ban size={14} />{tr({ ja: '停止', en: 'Stop', 'zh-CN': '停止' })}</button>;
}
