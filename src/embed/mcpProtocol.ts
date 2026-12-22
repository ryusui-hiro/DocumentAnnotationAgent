import { parseSession, SESSION_CONTRACT, type AnnotationSession, type SaveRequest, type SaveResult } from './session';

/** The view side of MCP Apps (SEP-1865, 2026-01-26): JSON-RPC 2.0 over postMessage with the host that embeds the page. */
export const MCP_UI_EXTENSION = 'io.modelcontextprotocol/ui';
export const MCP_UI_MIME = 'text/html;profile=mcp-app';
const PROTOCOL = '2026-01-26';
const maxMessage = 25_000_000;

type Message = { jsonrpc: '2.0'; id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { code?: number; message?: string } };
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export type McpViewEvents = {
  onSession: (session: AnnotationSession) => void;
  onLocale?: (locale: string) => void;
  onProblem?: (message: string) => void;
  onTeardown?: () => void;
};
type Port = { postMessage: (message: unknown, origin: string) => void };
type Receiver = Pick<Window, 'addEventListener' | 'removeEventListener'>;

/** Whether a client said it can show MCP Apps. When it can't, a tool returns its ordinary text result only. */
export function clientShowsMcpApps(capabilities: unknown): boolean {
  const extensions = isRecord(capabilities) && isRecord(capabilities.extensions) ? capabilities.extensions : {};
  const ui = extensions[MCP_UI_EXTENSION];
  return isRecord(ui) && Array.isArray(ui.mimeTypes) && ui.mimeTypes.includes(MCP_UI_MIME);
}

export class McpViewConnection {
  private next = 1;
  private origin = '*';
  private canCallTools = false;
  private saveTool = '';
  private readonly waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private readonly receiver: Receiver;
  private readonly host: Port;
  private readonly events: McpViewEvents;

  constructor(receiver: Receiver, host: Port, events: McpViewEvents) { this.receiver = receiver; this.host = host; this.events = events; }

  async start(): Promise<void> {
    this.receiver.addEventListener('message', this.receive as EventListener);
    const result = await this.request('ui/initialize', { protocolVersion: PROTOCOL, clientInfo: { name: 'astra-annotation-editor', version: '1' }, appInfo: { name: 'astra-annotation-editor', version: '1' }, capabilities: {}, appCapabilities: {} });
    if (!isRecord(result)) throw new Error('The host sent an invalid answer to ui/initialize.');
    this.canCallTools = isRecord(result.hostCapabilities) && Boolean(result.hostCapabilities.serverTools);
    this.locale(result.hostContext);
    this.send({ jsonrpc: '2.0', method: 'ui/notifications/initialized' });
  }

  stop() {
    this.receiver.removeEventListener('message', this.receive as EventListener);
    for (const { reject, timer } of this.waiting.values()) { clearTimeout(timer); reject(new Error('The editor was closed.')); }
    this.waiting.clear();
  }

  /** Saves through the tool the server named. Whether the call is allowed stays with the host. */
  async save(request: SaveRequest): Promise<SaveResult> {
    if (!this.canCallTools || !this.saveTool) throw new Error('This host does not let the editor save.');
    const result = await this.request('tools/call', { name: this.saveTool, arguments: request });
    const answer = isRecord(result) && result.isError !== true && isRecord(result.structuredContent) ? result.structuredContent : null;
    if (!answer) throw new Error('The save tool returned no usable result.');
    if (answer.status === 'saved' || answer.status === 'rejected') return answer as SaveResult;
    if (answer.status === 'conflict') return { status: 'conflict', session: parseSession(answer.session) };
    throw new Error('The save tool returned no usable result.');
  }

  resized(width: number, height: number) { this.send({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { width, height } }); }

  private send(message: Message) { this.host.postMessage(message, this.origin); }

  private request(method: string, params: unknown, timeoutMs = 60_000): Promise<unknown> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error(`The host did not answer ${method}.`)); }, timeoutMs);
      this.waiting.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  private locale(context: unknown) { if (isRecord(context) && typeof context.locale === 'string') this.events.onLocale?.(context.locale); }

  private readonly receive = (event: MessageEvent) => {
    // Only the embedding page may talk to the editor, and only from the origin that answered first.
    if (event.source !== this.host || (this.origin !== '*' && event.origin !== this.origin)) return;
    const message = event.data as Message;
    if (!isRecord(message) || message.jsonrpc !== '2.0') return;
    if (message.method === undefined) {
      const waiting = typeof message.id === 'number' ? this.waiting.get(message.id) : undefined;
      if (!waiting) return;
      // A sandboxed host page has the origin "null", which can't be used as a target.
      if (this.origin === '*' && event.origin && event.origin !== 'null') this.origin = event.origin;
      this.waiting.delete(message.id as number); clearTimeout(waiting.timer);
      if (message.error) waiting.reject(new Error(message.error.message || 'The host refused the request.')); else waiting.resolve(message.result);
      return;
    }
    if (message.method === 'ui/notifications/tool-result') {
      const content = isRecord(message.params) && isRecord(message.params.structuredContent) ? message.params.structuredContent : null;
      if (!isRecord(content?.session) || content.session.contract !== SESSION_CONTRACT) { this.events.onProblem?.('The tool result has no annotation session.'); return; }
      try {
        if (JSON.stringify(content).length > maxMessage) throw new Error('The annotation session is too large.');
        const session = parseSession(content.session);
        this.saveTool = typeof content.saveTool === 'string' && /^[\w.-]{1,128}$/u.test(content.saveTool) ? content.saveTool : '';
        this.events.onSession(this.canCallTools && this.saveTool ? session : { ...session, capabilities: {} });
      } catch (cause) { this.events.onProblem?.(cause instanceof Error ? cause.message : String(cause)); }
    } else if (message.method === 'ui/notifications/host-context-changed') this.locale(message.params);
    else if (message.method === 'ui/resource-teardown') {
      if (message.id !== undefined) this.send({ jsonrpc: '2.0', id: message.id, result: {} });
      this.stop(); this.events.onTeardown?.();
    } else if (message.method === 'ping' && message.id !== undefined) this.send({ jsonrpc: '2.0', id: message.id, result: {} });
    else if (message.id !== undefined) this.send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
  };
}
