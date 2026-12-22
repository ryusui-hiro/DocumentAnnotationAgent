import { McpViewConnection } from './mcpProtocol';
import { mountAnnotationEditor, type MountedEditor } from './mount';

/** Runs the editor as an MCP Apps view: the tool result supplies the session and a server tool saves it. */
export function startMcpAppView(element: HTMLElement): () => void {
  let editor: MountedEditor | null = null;
  let language: 'ja' | 'en' | 'zh-CN' = 'en';
  const problem = (message: string) => { if (!editor) element.textContent = message; };
  const observer = new ResizeObserver(() => connection.resized(Math.round(element.offsetWidth), Math.round(element.offsetHeight)));
  const close = () => { observer.disconnect(); connection.stop(); editor?.destroy(); editor = null; };
  const connection = new McpViewConnection(window, window.parent, {
    onLocale: (locale) => { language = locale.startsWith('ja') ? 'ja' : locale.startsWith('zh') ? 'zh-CN' : 'en'; editor?.update({ language }); },
    onSession: (session) => { if (editor) editor.update({ session }); else { element.textContent = ''; editor = mountAnnotationEditor(element, { session, language, onSave: (request) => connection.save(request) }); } },
    onProblem: problem, onTeardown: close,
  });
  connection.start().then(() => observer.observe(element), (cause: unknown) => problem(cause instanceof Error ? cause.message : String(cause)));
  return close;
}
