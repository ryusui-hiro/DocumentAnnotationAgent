import { createRoot } from 'react-dom/client';
import AnnotationEditor, { type AnnotationEditorProps } from './AnnotationEditor';
import { parseSession } from './session';

export type MountedEditor = { update: (options: Partial<AnnotationEditorProps>) => void; destroy: () => void };

/** For host pages without React. Every call is independent, so one page can hold several editors. */
export function mountAnnotationEditor(element: HTMLElement, options: AnnotationEditorProps): MountedEditor {
  let current = { ...options, session: parseSession(options.session) };
  let open = true;
  const root = createRoot(element);
  root.render(<AnnotationEditor {...current} />);
  return {
    // A host may still have an update on its way when it closes the editor.
    update(next) { if (!open) return; current = { ...current, ...next, session: next.session ? parseSession(next.session) : current.session }; root.render(<AnnotationEditor {...current} />); },
    destroy() { open = false; root.unmount(); },
  };
}
