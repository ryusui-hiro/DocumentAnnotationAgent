import type { HumanLabelRule } from './documentLabelRules';
import type { UiLanguage } from './i18n';

type Text = Record<UiLanguage, string>;
type Pair = [name: string, description: string];
type Field = { name: Text; description: Text };

const text = (ja: string, en: string, zh: string): Text => ({ ja, en, 'zh-CN': zh });
const field = (ja: Pair, en: Pair, zh: Pair): Field => ({
  name: text(ja[0], en[0], zh[0]),
  description: text(ja[1], en[1], zh[1]),
});

// A template supplies editable labels only. Values and limits must come from the document.
export const fieldPresets = [
  {
    id: 'motor',
    label: text('モーター仕様書', 'Motor datasheet', '电机规格书'),
    fields: [
      field(
        ['型番', '末尾の仕様記号を含む型番。複数機種は別々に記録。'],
        ['Model number', 'Full model number including suffix. Keep variants separate.'],
        ['型号', '保留型号后缀，不同型号分别记录。'],
      ),
      field(
        ['定格電圧', '定格または公称電圧。単位を含め、該当型番をメモに記載。'],
        ['Rated voltage', 'Rated or nominal voltage with unit. Note the model.'],
        ['额定电压', '额定或标称电压，保留单位，备注型号。'],
      ),
      field(
        ['使用電圧範囲', '動作範囲の下限・上限と単位。定格電圧から推定しない。'],
        ['Operating voltage range', 'Both endpoints and unit. Do not infer from nominal voltage.'],
        ['工作电压范围', '上下限及单位，不从额定值推算。'],
      ),
      field(
        ['無負荷回転数', '無負荷時の回転数と単位。型番と試験電圧をメモに記載。'],
        ['No-load speed', 'No-load speed with unit. Note model and test voltage.'],
        ['空载转速', '空载转速及单位，备注型号及测试电压。'],
      ),
      field(
        ['無負荷電流', '無負荷時の電流と単位。型番と試験電圧をメモに記載。'],
        ['No-load current', 'No-load current with unit. Note model and test voltage.'],
        ['空载电流', '空载电流及单位，备注型号及测试电压。'],
      ),
      field(
        ['定格トルク', '定格時のトルクと単位。最大効率点や停動時と区別。'],
        ['Rated torque', 'Torque at rated load with unit. Exclude peak efficiency and stall.'],
        ['额定转矩', '额定负载下的转矩及单位，区分最高效率点及堵转。'],
      ),
      field(
        ['定格電流', '定格負荷での電流と単位。無負荷時や停動時と区別。'],
        ['Rated current', 'Current at rated load with unit. Exclude no-load and stall.'],
        ['额定电流', '额定负载下的电流及单位，区分空载及堵转。'],
      ),
      field(
        ['停動トルク', '回転を拘束したときのトルクと単位。型番と電圧をメモに記載。'],
        ['Stall torque', 'Locked-rotor torque with unit. Note model and voltage.'],
        ['堵转转矩', '堵转时的转矩及单位，备注型号及电压。'],
      ),
      field(
        ['停動電流', '回転を拘束したときの電流と単位。型番と電圧をメモに記載。'],
        ['Stall current', 'Locked-rotor current with unit. Note model and voltage.'],
        ['堵转电流', '堵转时的电流及单位，备注型号及电压。'],
      ),
    ],
  },
  {
    id: 'robot',
    label: text('ロボット試験手順', 'Robot test procedure', '机器人测试步骤'),
    fields: [
      field(
        ['試験対象', 'ロボットの型式、対象軸、工具や制御ソフトの版。'],
        ['Test configuration', 'Robot model, axis, tool or controller software version.'],
        ['测试对象', '机器人型号、轴、工具或控制软件版本。'],
      ),
      field(
        ['試験目的', '確認する動作や評価する性能。'],
        ['Test objective', 'Behavior or performance under evaluation.'],
        ['测试目的', '待验证的动作或性能。'],
      ),
      field(
        ['開始条件', '初期姿勢、座標系、荷重などの指定条件。単位も保持。'],
        ['Initial conditions', 'Specified pose, reference frame and payload with units.'],
        ['初始条件', '指定姿态、坐标系及负载，保留单位。'],
      ),
      field(
        ['試験手順', '手順番号と操作を1段階ずつ原文どおりに記録。'],
        ['Test step', 'One step at a time with its original number and action.'],
        ['测试步骤', '按原文逐步记录步骤编号和操作。'],
      ),
      field(
        ['合格基準', '評価項目と許容値。単位と不等号を保持し、実測値とは区別。'],
        ['Acceptance criterion', 'Metric and tolerance, including units and inequalities. Exclude measured values.'],
        ['合格标准', '指标和允许值，包括单位及不等号，区分实测值。'],
      ),
      field(
        ['中止条件', '試験を中止する条件として明記された箇所のみ。'],
        ['Stop condition', 'Only conditions explicitly stated for stopping the test.'],
        ['中止条件', '仅提取明确写出的中止测试条件。'],
      ),
    ],
  },
  {
    id: 'experiment',
    label: text('実験条件と測定結果', 'Experiment conditions and results', '实验条件与测量结果'),
    fields: [
      field(
        ['試験ID', '試行番号や記録名。以降の値にも対応するIDをメモ。'],
        ['Run ID', 'Trial identifier or log name. Note the matching ID on other values.'],
        ['试验编号', '试次编号或记录名，其他数值也备注对应编号。'],
      ),
      field(
        ['機材と設定', '機器型番、センサー、制御設定、ファームウェアの版。'],
        ['Equipment and settings', 'Device model, sensors, control settings and firmware version.'],
        ['设备与设置', '设备型号、传感器、控制设置及固件版本。'],
      ),
      field(
        ['測定条件', '印加電圧、荷重、温度、測定時間などの実験条件と単位。'],
        ['Test conditions', 'Applied voltage, load, temperature or duration, including units.'],
        ['测试条件', '施加电压、负载、温度、测量时间等条件及单位。'],
      ),
      field(
        ['実測値', '実測した値と単位。測定項目、時刻、平均・最大などの区別をメモ。'],
        ['Measured value', 'Measured value with unit. Note metric, time and whether mean, maximum or other statistic.'],
        ['实测值', '实测值及单位，备注指标、时间和统计方式（均值或最大值等）。'],
      ),
      field(
        ['試行結果', '成功数、試行数、失敗や中断の記録。分母は推測しない。'],
        ['Trial outcome', 'Documented successes, attempts, failures and interruptions. Do not infer counts.'],
        ['试验结果', '记录成功次数、试验次数、失败及中断，不猜测分母。'],
      ),
      field(
        ['異常と対応', '観測された異常や修正内容。原因の仮説はメモで区別。'],
        ['Anomaly and response', 'Observed issue and adjustment. Mark any suspected cause as a hypothesis in the note.'],
        ['异常与处理', '观察到的异常和调整，在备注中单独标明推测原因。'],
      ),
    ],
  },
  {
    id: 'paper',
    label: text('論文の手法と評価', 'Paper methods and evaluation', '论文方法与评估'),
    fields: [
      field(
        ['論文名', '対象論文の正式な表題。参考文献の論文名は除く。'],
        ['Paper title', 'Title of the paper being read. Exclude references.'],
        ['论文标题', '本文的正式标题，不含参考文献。'],
      ),
      field(
        ['提案手法', '著者が提案または検証した手法の名称と説明。'],
        ['Method', 'Name and description of the method proposed or tested.'],
        ['研究方法', '作者提出或验证的方法名称及说明。'],
      ),
      field(
        ['評価条件', 'タスク、データセット、試行数。実機とシミュレーションを区別。'],
        ['Evaluation setup', 'Task, dataset and trial count. Distinguish hardware from simulation.'],
        ['评估条件', '任务、数据集和试验次数，区分实机和仿真。'],
      ),
      field(
        ['比較対象', 'ベースラインの名称と評価条件。'],
        ['Baseline', 'Name and evaluation conditions of the comparison method.'],
        ['对比基线', '对比方法名称及评估条件。'],
      ),
      field(
        ['評価結果', '数値、単位、ばらつき。指標名、手法、条件をメモに記載。'],
        ['Evaluation result', 'Value, unit and variability. Note metric, method and conditions.'],
        ['评估结果', '数值、单位及波动范围，备注指标、方法和条件。'],
      ),
      field(
        ['限界と失敗例', '著者が明記した制約、失敗例、未検証の条件。'],
        ['Limitations and failures', 'Constraints, failures and untested conditions explicitly reported by the authors.'],
        ['局限与失败案例', '作者明确说明的限制、失败案例及未经验证的条件。'],
      ),
    ],
  },
  {
    id: 'invoice',
    label: text('請求書', 'Invoice', '发票'),
    fields: [
      field(
        ['請求書番号', '請求書を識別する番号'],
        ['Invoice number', 'Identifier printed on the invoice'],
        ['发票号码', '发票上的识别编号'],
      ),
      field(
        ['発行日', '請求書の発行日。支払期限は除く'],
        ['Issue date', 'Date issued, not the due date'],
        ['开票日期', '开票日期，不是付款截止日期'],
      ),
      field(['合計金額', '税込の請求総額'], ['Total amount', 'Final amount including tax'], ['总金额', '含税总金额']),
    ],
  },
] as const;

export type FieldPreset = (typeof fieldPresets)[number];

export function presetRules(preset: FieldPreset, tr: (words: Text) => string): HumanLabelRule[] {
  return preset.fields.map(({ name, description }) => ({ name: tr(name), description: tr(description) }));
}
