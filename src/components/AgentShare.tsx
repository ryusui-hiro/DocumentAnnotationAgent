import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { annotationsForAgent, type AgentChange } from '../agentShare';
import { apiFetch } from '../api';
import { useI18n } from '../i18n';
import type { PaperOcrDemo } from '../paperOcrTypes';
import { readResponseJson } from '../responseJson';

const syncIntervalMs = 2000;
type SyncResponse = { cursor: number; changes: AgentChange[]; mcpUrl: string; error?: string };

export type AgentShareState = { mcpUrl: string; error: string };

/** Keeps one shared document in step with the local API for as long as it is mounted, including while another file is on screen. */
export function AgentSync({ session, apiServerUrl, onChanges, onState, onEnded }: {
  session: PaperOcrDemo; apiServerUrl: string;
  onChanges: (documentId: string, changes: AgentChange[]) => void;
  onState: (documentId: string, state: AgentShareState) => void;
  /** The API no longer accepts this share, for example because the document session expired. */
  onEnded: (documentId: string, error: string) => void;
}) {
  const documentId = session.document.documentId;
  const latest = useRef({ session, onChanges, onState, onEnded });
  latest.current = { session, onChanges, onState, onEnded };
  const cursor = useRef(0);
  const url = useRef('');

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let syncing = false;
    const sync = async () => {
      if (syncing || abort.signal.aborted) return;
      syncing = true; clearTimeout(timer);
      try {
        const response = await apiFetch(`/api/documents/${documentId}/agent-share/sync`, {
          method: 'POST', signal: abort.signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cursor: cursor.current, annotations: annotationsForAgent(latest.current.session) }),
        }, apiServerUrl);
        const result = await readResponseJson<SyncResponse>(response);
        if (abort.signal.aborted) return;
        if (response.status === 403 || response.status === 410) { latest.current.onEnded(documentId, result.error || `HTTP ${response.status}`); return; }
        if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
        url.current = result.mcpUrl;
        latest.current.onState(documentId, { mcpUrl: result.mcpUrl, error: '' });
        if (result.changes.length) latest.current.onChanges(documentId, result.changes);
        cursor.current = Math.max(cursor.current, result.cursor);
      } catch (cause) { if (!abort.signal.aborted) latest.current.onState(documentId, { mcpUrl: url.current, error: cause instanceof Error ? cause.message : String(cause) }); }
      finally { syncing = false; if (!abort.signal.aborted) timer = setTimeout(() => void sync(), syncIntervalMs); }
    };
    const onVisible = () => { if (document.visibilityState === 'visible') void sync(); };
    document.addEventListener('visibilitychange', onVisible);
    void sync();
    return () => {
      abort.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible);
      void apiFetch(`/api/documents/${documentId}/agent-share/stop`, { method: 'POST' }, apiServerUrl).catch(() => undefined);
    };
  }, [documentId, apiServerUrl]);
  return null;
}

/** Switch and connection commands for Codex CLI, Claude Code and other MCP clients on this computer. Off until the person turns it on. */
export default function AgentShare({ state, error, onToggle }: { state?: AgentShareState; error?: string; onToggle: (shared: boolean) => void }) {
  const { tr } = useI18n();
  const [copied, setCopied] = useState('');
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(''), 2000); return () => clearTimeout(timer); }, [copied]);

  const mcpUrl = state?.mcpUrl;
  const problem = state?.error || error;
  const commands = mcpUrl ? [
    { name: 'Claude Code', command: `claude mcp add --transport http astra-app ${mcpUrl}` },
    { name: 'Codex CLI', command: `codex mcp add astra-app --url ${mcpUrl}` },
  ] : [];
  const copy = async (command: string) => { try { await navigator.clipboard.writeText(command); setCopied(command); } catch { /* the command stays selectable */ } };

  return <section className="ocr-agent-share" data-testid="agent-share">
    <label><input type="checkbox" role="switch" checked={Boolean(state)} onChange={(event) => onToggle(event.target.checked)} />{tr({ ja: 'エージェントと共有', en: 'Share with an agent', 'zh-CN': '与代理共享' })}</label>
    {problem && <p role="alert">{problem}</p>}
    {commands.map(({ name, command }) => <div className="ocr-agent-command" key={name}>
      <span>{name}</span>
      <button className="ocr-icon-button" onClick={() => void copy(command)} aria-label={tr({ ja: '{name}の追加コマンドをコピー', en: 'Copy the {name} command', 'zh-CN': '复制 {name} 命令' }, { name })}>{copied === command ? <Check size={13} /> : <Copy size={13} />}</button>
      <code title={command}>{command}</code>
    </div>)}
  </section>;
}
