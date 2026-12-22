import { createRoot } from 'react-dom/client';
import AnnotationEditor, { type AnnotationEditorProps } from './AnnotationEditor';
import { parseSession } from './session';

export type MountedEditor = { update: (options: Partial<AnnotationEditorProps>) => void; destroy: () => void };

/** For host pages without React. Every call is independent, so one page can hold several editors. */
export function mountAnnotationEditor(element: HTMLElement, options: AnnotationEditorProps): MountedEditor {
  let current = { ...options, session: parseSession(options.session) };
  const root = createRoot(element);
  root.render(<AnnotationEditor {...current} />);
  return {
    update(next) { current = { ...current, ...next, session: next.session ? parseSession(next.session) : current.session }; root.render(<AnnotationEditor {...current} />); },
    destroy() { root.unmount(); },
  };
}
