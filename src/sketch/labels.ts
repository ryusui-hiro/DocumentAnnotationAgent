import type { UiLanguage } from '../settings';
import type { ExecutionState, Fault, Mismatch, ProblemCode, Role, SourceKind } from './sketch';

export type Label = Record<UiLanguage, string>;
const l = (ja: string, en: string, zh: string): Label => ({ ja, en, 'zh-CN': zh });
export const roleNames: Record<Role, Label> = { target: l('対象', 'Target', '对象'), goal: l('置く場所', 'Goal', '目标位置'), grasp: l('持つ場所', 'Grasp', '抓取处'), inspect: l('検査', 'Inspect', '检查') };
export const sourceNames: Record<SourceKind, Label> = { live: l('ライブ', 'Live', '实时'), recorded: l('記録', 'Recorded', '记录'), fake: l('模擬', 'Fake', '模拟'), simulation: l('シミュレーション', 'Simulation', '仿真'), real: l('実機', 'Real robot', '真机') };
export const stateNames: Record<ExecutionState, Label> = {
  queued: l('待機中', 'Queued', '排队中'), submitted: l('送信済み', 'Sent', '已发送'), running: l('実行中', 'Running', '运行中'), 'cancel-requested': l('停止を依頼中', 'Stop requested', '已请求停止'), stopping: l('停止処理中', 'Stopping', '正在停止'),
  stopped: l('停止を確認', 'Stopped', '已确认停止'), completed: l('完了', 'Completed', '已完成'), failed: l('失敗', 'Failed', '失败'), rejected: l('拒否', 'Rejected', '被拒绝'), 'outcome-unknown': l('結果不明', 'Result unknown', '结果未知'),
};
/** Which colour of badge a state gets. The words carry the meaning. */
export const stateTone: Record<ExecutionState, string> = { queued: 'queued', submitted: 'sent', running: 'running', 'cancel-requested': 'cancelling', stopping: 'cancelling', stopped: 'cancelled', completed: 'passed', failed: 'failed', rejected: 'error', 'outcome-unknown': 'disconnected' };
export const problemNames: Record<ProblemCode, Label> = {
  'no-target': l('対象がありません', 'No target', '没有对象'), 'no-move': l('矢印がありません', 'No arrow', '没有箭头'), 'many-targets': l('検査する場所が2つ以上あります', 'More than one place to inspect', '检查位置多于一处'),
  'unknown-primitive': l('未対応の形', 'Shape not supported', '不支持的形状'), 'unknown-relation': l('未対応の関係', 'Relation not supported', '不支持的关系'), 'outside-image': l('画像の外にあります', 'Outside the image', '超出图像范围'),
  'image-missing': l('画像がありません', 'Image missing', '缺少图像'), 'image-changed': l('画像の中身が変わりました', 'The image changed', '图像内容已更改'), 'calibration-changed': l('カメラの校正が変わりました', 'Camera calibration changed', '相机校准已更改'), 'image-old': l('計画の画像が古くなりました', 'The plan’s image is old', '计划图像已过时'), 'display-changed': l('背景の配置が変わりました', 'The background was laid out again', '背景布局已更改'),
  depth: l('奥行きがありません', 'No depth', '缺少深度'), intrinsics: l('カメラの内部値がありません', 'No camera intrinsics', '缺少相机内参'), extrinsic: l('カメラの位置がありません', 'No camera pose', '缺少相机外参'), frame: l('ロボットの座標系がありません', 'No robot frame', '缺少机器人坐标系'),
  profile: l('モデルの仕様がありません', 'No model profile', '缺少模型配置'), 'profile-mismatch': l('モデルと実行先が合いません', 'Model and executor differ', '模型与执行端不符'), state: l('ロボットの状態の数が合いません', 'Robot state size differs', '机器人状态维度不符'), 'image-shape': l('画像の大きさが合いません', 'Image size differs', '图像尺寸不符'), 'action-shape': l('行動の形が合いません', 'Action shape differs', '动作形状不符'),
};
export const mismatchNames: Record<Mismatch, Label> = {
  session: l('別の作業', 'Another session', '其他会话'), task: l('別の手順', 'Another step', '其他步骤'), sketch: l('案がありません', 'Plan is gone', '方案不存在'), image: l('別の画像への候補', 'Made for another image', '针对其他图像'), revision: l('古い版への候補', 'Made for an older version', '针对旧版本'), 'human-edit': l('手で直した所と重なる', 'Overlaps your edits', '与手动修改重叠'), invalid: l('当てはめられません', 'Doesn’t fit the plan', '无法应用'),
};
export const faultNames: Record<Fault, Label> = {
  none: l('なし', 'None', '无'), 'late-ack': l('受付が遅い', 'Late acknowledgement', '确认延迟'), lost: l('通信断', 'Connection lost', '连接中断'), partial: l('途中が届かない', 'Events missing', '部分事件丢失'), duplicate: l('同じ通知が2回', 'Repeated events', '重复事件'), silent: l('応答なし', 'No answer', '无响应'), 'cancel-race': l('停止より先に完了', 'Finishes before the stop', '先于停止完成'), rejected: l('拒否', 'Rejects', '拒绝'),
};
export const errorNames: Record<string, Label> = {
  'key-conflict': l('同じ番号で違う内容の依頼です', 'This key belongs to another request', '该编号已用于其他请求'), 'plan-moved': l('計画が変わりました。もう一度実行してください', 'The plan changed. Run it again', '计划已更改，请重新运行'), 'not-ready': l('足りないものがあります', 'Something is missing', '尚缺条件'), 'not-allowed': l('ここでは実行できません', 'Not allowed here', '此处不允许'),
  'image-differs': l('ファイルの画像が記録と違います', 'An image in this file is not the recorded one', '文件中的图像与记录不符'), 'plan-differs': l('ファイルの計画が履歴と違います', 'The plans in this file don’t match its history', '文件中的计划与历史不符'), 'not-a-sketch': l('このファイルは開けません', 'This file can’t be opened here', '无法打开此文件'), unreadable: l('ファイルを読めません', 'This file can’t be read', '无法读取文件'), 'too-many': l('これ以上は増やせません', 'No more fit', '无法再添加'), 'image-missing': l('画像がありません', 'Image missing', '缺少图像'),
};
