import { createRoot } from 'react-dom/client';
import RobotSketchWorkspace, { type RobotSketchWorkspaceProps } from './RobotSketchWorkspace';

export type MountOptions = RobotSketchWorkspaceProps & {
  /** Subscribes to the host's state and returns the unsubscribe. It is called once, and released on dispose. */
  connect?: (push: (next: Partial<RobotSketchWorkspaceProps>) => void) => () => void;
  onLifecycle?: (state: 'ready' | 'error' | 'disposed', detail?: unknown) => void;
};
export type MountedSketch = { update: (next: Partial<RobotSketchWorkspaceProps>) => void; dispose: () => void };

/**
 * The same workspace inside another page. Give the element a height; it follows the element's size. `dispose` drops the
 * subscription and image URLs and ignores anything that arrives later. It stops no run: those stay with the host.
 */
export function mountRobotSketch(element: HTMLElement, { connect, onLifecycle, ...options }: MountOptions): MountedSketch {
  let current: RobotSketchWorkspaceProps = options; let live = true;
  const root = createRoot(element, { onUncaughtError: (cause) => onLifecycle?.('error', cause) });
  const update = (next: Partial<RobotSketchWorkspaceProps>) => { if (!live) return; current = { ...current, ...next }; root.render(<RobotSketchWorkspace {...current} />); };
  update({});
  const release = connect?.(update);
  onLifecycle?.('ready');
  return { update, dispose() { if (!live) return; live = false; release?.(); root.unmount(); onLifecycle?.('disposed'); } };
}
