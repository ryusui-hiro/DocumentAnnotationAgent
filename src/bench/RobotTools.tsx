import { Component, lazy, Suspense, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  ArrowLeft,
  ChevronRight,
  ClipboardList,
  DraftingCompass,
  Gauge,
  Move3D,
  Route,
  ScanLine,
  Timer,
  TriangleAlert,
} from 'lucide-react';
import { useI18n, type UiLanguage } from '../i18n';
import { usesBrowserRuntime } from '../runtime';
import './robot-tools.css';

const words = (ja: string, en: string, zh: string): Record<UiLanguage, string> => ({ ja, en, 'zh-CN': zh });
const modes = {
  file: words('記録ファイル', 'Recorded files', '记录文件'),
  fake: words('模擬動作', 'Simulated', '模拟运行'),
  local: words('経路計算', 'Route planning', '路径规划'),
  tabletop: words('模擬・Blender 任意', 'Simulated · optional Blender', '模拟 · 可选 Blender'),
};
const tools = {
  trace: {
    view: lazy(() => import('../trace/TraceDebugger')),
    icon: Activity,
    mode: 'file',
    title: words('動作ログ', 'Motion logs', '运动日志'),
    description: words(
      '2回の動作を並べ、停止前後の位置とセンサー値を照合します。',
      'Compare two runs and inspect position and readings around a stop.',
      '对比两次运行，检查停止前后的位置与传感器读数。',
    ),
  },
  performance: {
    view: lazy(() => import('../performance/PerformanceView')),
    icon: Timer,
    mode: 'file',
    title: words('処理時間と誤差', 'Timing and error', '耗时与误差'),
    description: words(
      '図面の部位ごとに、処理時間や計算誤差をレポート間で比較します。',
      'Compare timing and numerical errors by part across reports.',
      '按图中部件对比各份报告的耗时和计算误差。',
    ),
  },
  observations: {
    view: lazy(() => import('../observations/ObservationBoard')),
    icon: Gauge,
    mode: 'fake',
    title: words('設備の点検', 'Equipment readings', '设备巡检'),
    description: words(
      '図面と計器を結び、欠測や範囲外の値を見つけます。再撮影は模擬です。',
      'Link instruments to a drawing and spot missing or out-of-range readings. Retakes are simulated.',
      '将仪表对应到图纸，查找缺失或超限读数。重新拍摄为模拟操作。',
    ),
  },
  sketch: {
    view: lazy(() => import('../sketch/RobotSketchStudio')),
    icon: ScanLine,
    mode: 'fake',
    title: words('画像で動作を指定', 'Sketch on an image', '在图像上标注动作'),
    description: words(
      '画像に点や範囲を描き、動作案と模擬結果を見比べます。',
      'Mark points or regions and compare the plan with a simulated run.',
      '在图像上标记点或区域，对比计划和模拟结果。',
    ),
  },
  floor: {
    view: lazy(() => import('../floor/FloorPlanner')),
    icon: Route,
    mode: 'local',
    title: words('移動経路', 'Floor routes', '移动路径'),
    description: words(
      '平面図に壁や進入禁止区域を置き、通れる経路を比較します。',
      'Mark walls and keep-out areas on a floor plan and compare routes.',
      '在平面图上标注墙和禁入区，比较可行路径。',
    ),
  },
  plotter: {
    view: lazy(() => import('../plotter/PlotterStudio')),
    icon: DraftingCompass,
    mode: 'fake',
    title: words('ペンプロッター', 'Pen plotter', '笔式绘图仪'),
    description: words(
      'SVGの線を描く順に並べ、軌跡のずれや中断後の再開を試します。',
      'Order SVG strokes, check path offsets and try resuming a stopped job.',
      '安排 SVG 笔画顺序，检查轨迹偏差并模拟断点续绘。',
    ),
  },
  scenarios: {
    view: lazy(() => import('../scenarios/ScenarioLab')),
    icon: TriangleAlert,
    mode: 'fake',
    title: words('センサー異常のテスト', 'Sensor fault tests', '传感器故障测试'),
    description: words(
      '経路上で欠測や遅延を再現し、仮想制御器がどこで停止するか調べます。',
      'Simulate missing or delayed readings along a path and locate virtual controller stops.',
      '在路径上模拟读数缺失或延迟，查看虚拟控制器的停止位置。',
    ),
  },
  storyboard: {
    view: lazy(() => import('../storyboard/StoryWorkspace')),
    icon: ClipboardList,
    mode: 'tabletop',
    title: words('組み立て手順', 'Assembly steps', '装配步骤'),
    description: words(
      '作業前と完成後の図から、部品を移す手順を組み立てます。',
      'Use before and after drawings to plan how to move parts.',
      '根据作业前后的图纸规划部件移动步骤。',
    ),
  },
  evaluation: {
    view: lazy(() => import('../evaluation/EvaluationLab')),
    icon: Move3D,
    mode: 'tabletop',
    title: words('条件別の評価', 'Compare conditions', '按条件评估'),
    description: words(
      '部品の位置・角度・高さを変え、配置の成否と目標からのずれを比較します。',
      'Vary part positions, angles and heights to compare placement outcomes and errors.',
      '改变部件位置、角度和高度，对比放置结果与目标偏差。',
    ),
  },
} as const;

type Tool = keyof typeof tools;
const groups = [
  { heading: words('記録を調べる', 'Review records', '查看记录'), items: ['trace', 'performance', 'observations'] },
  { heading: words('動きを設計する', 'Plan motion', '规划动作'), items: ['sketch', 'floor', 'plotter'] },
  { heading: words('条件を変えて試す', 'Test variations', '改变条件并测试'), items: ['scenarios', 'storyboard', 'evaluation'] },
] as const;

// A lazy chunk failure must not unmount the document workspace.
class ToolBoundary extends Component<{ fallback: ReactNode; children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export default function RobotTools() {
  const { tr } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const stay = useRef<HTMLButtonElement>(null);
  const interacted = useRef(false);
  const [active, setActive] = useState<Tool | null>(null);
  const [leaving, setLeaving] = useState(false);
  const View = active && tools[active].view;
  const mode = (id: Tool) => tr(modes[tools[id].mode === 'tabletop' && usesBrowserRuntime() ? 'fake' : tools[id].mode]);

  useLayoutEffect(() => {
    if (!active) return;
    if (!dialog.current?.open) dialog.current?.showModal();
    (leaving ? stay : back).current?.focus();
  }, [active, leaving]);

  const close = () => {
    dialog.current?.close();
    setActive(null);
    setLeaving(false);
    interacted.current = false;
  };
  const requestBack = () => {
    if (interacted.current) setLeaving(true);
    else close();
  };
  const markUsed = () => {
    interacted.current = true;
  };

  return (
    <>
      <div className="astra-tool-picker">
        <p>
          {tr(
            words(
              '実機は動きません。各ツールでファイルを開くか、サンプルから始められます。',
              'These tools do not control hardware. Open a file or start with an example.',
              '这些工具不会控制实机。可打开文件或从示例开始。',
            ),
          )}
        </p>
        {groups.map(({ heading, items }) => (
          <section key={items[0]}>
            <h3>{tr(heading)}</h3>
            <div className="astra-tool-options">
              {items.map((id) => {
                const { title, description, icon: Icon } = tools[id];
                return (
                  <button type="button" data-robot-tool={id} key={id} aria-haspopup="dialog" onClick={() => setActive(id)}>
                    <Icon size={18} aria-hidden="true" />
                    <strong>{tr(title)}</strong>
                    <ChevronRight size={16} aria-hidden="true" />
                    <span>{tr(description)}</span>
                    <small>{mode(id)}</small>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      {active &&
        View &&
        createPortal(
          <dialog
            ref={dialog}
            className="astra-tool-view"
            aria-labelledby={titleId}
            onKeyDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onDragEnter={(event) => event.stopPropagation()}
            onDragOver={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onDrop={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onCancel={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (leaving) setLeaving(false);
              else requestBack();
            }}
            onClose={(event) => event.stopPropagation()}
          >
            <div className="astra-tool-strip">
              <button ref={back} type="button" className="astra-tool-back" disabled={leaving} onClick={requestBack}>
                <ArrowLeft size={16} aria-hidden="true" />
                {tr(words('ツール一覧', 'Back to tools', '返回工具列表'))}
              </button>
              <strong id={titleId}>{tr(tools[active].title)}</strong>
              <small>{mode(active)}</small>
              {leaving ? (
                <div className="astra-tool-confirm">
                  <span role="alert">
                    {tr(words('保存していない編集内容は失われます。', 'Unsaved edits will be lost.', '未保存的更改将丢失。'))}
                  </span>
                  <button ref={stay} type="button" onClick={() => setLeaving(false)}>
                    {tr(words('作業を続ける', 'Keep working', '继续编辑'))}
                  </button>
                  <button type="button" className="astra-tool-leave" onClick={close}>
                    {tr(words('閉じて戻る', 'Close and return', '关闭并返回'))}
                  </button>
                </div>
              ) : (
                <span>
                  {tr(words('編集内容は閉じる前に保存してください。', 'Save your edits before closing.', '关闭前请保存更改。'))}
                </span>
              )}
            </div>
            <div
              className="astra-tool-content"
              inert={leaving}
              onClickCapture={markUsed}
              onInputCapture={markUsed}
              onChangeCapture={markUsed}
            >
              <ToolBoundary
                fallback={
                  <p role="alert">
                    {tr(
                      words(
                        'ツールを表示できません。閉じてから、もう一度お試しください。',
                        'Unable to display this tool. Close it and try again.',
                        '无法显示工具，请关闭后重试。',
                      ),
                    )}
                  </p>
                }
              >
                <Suspense fallback={<p role="status">{tr(words('ツールを開いています…', 'Opening tool…', '正在打开工具…'))}</p>}>
                  <View />
                </Suspense>
              </ToolBoundary>
            </div>
          </dialog>,
          document.body,
        )}
    </>
  );
}
