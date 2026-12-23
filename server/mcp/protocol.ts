import { createInterface } from 'node:readline';
import { z } from 'zod';
import { clientShowsMcpApps, MCP_UI_MIME } from '../../src/embed/mcpProtocol';

/**
 * A small Model Context Protocol server over stdio (newline-delimited JSON-RPC 2.0).
 * It implements only what tool-calling clients such as Codex CLI and Claude Code need:
 * initialize, ping, tools/list and tools/call, plus one MCP Apps view for clients that can show it.
 */
export type McpContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };
export type McpToolResult = { content: McpContent[]; structuredContent?: Record<string, unknown>; isError?: boolean };

/** What one client said about itself when it connected. */
export type McpClient = { showsUi: boolean };
/** A page shown next to a tool's result. `html` rejects with the reason when it can't be served. */
export type McpView = { uri: string; name: string; description: string; html: () => Promise<string> };

export interface McpTool<Schema extends z.ZodType = z.ZodType> {
  name: string;
  title?: string;
  description: string;
  input: Schema;
  readOnly?: boolean;
  /** `resourceUri` shows the result in the view; `visibility: ['app']` offers the tool to the view only. */
  ui?: { resourceUri?: string; visibility?: Array<'model' | 'app'> };
  /** `showsUi` is true when the client will show this result in the view. */
  run: (input: z.infer<Schema>, client: McpClient) => Promise<McpToolResult> | McpToolResult;
}

/** Keeps each tool's input type while storing tools of different shapes in one list. */
export const defineTool = <Schema extends z.ZodType>(tool: McpTool<Schema>) => tool as unknown as McpTool;

type JsonRpcId = string | number;
type JsonRpcRequest = { jsonrpc: '2.0'; id?: JsonRpcId | null; method: string; params?: unknown };
export type JsonRpcResponse =
  | { jsonrpc: '2.0'; id: JsonRpcId | null; result: unknown }
  | { jsonrpc: '2.0'; id: JsonRpcId | null; error: { code: number; message: string } };

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

const errorResponse = (id: JsonRpcId | null, code: number, message: string): JsonRpcResponse => ({ jsonrpc: '2.0', id, error: { code, message } });

export function toolErrorResult(error: unknown): McpToolResult {
  const message = error instanceof z.ZodError
    ? `Invalid arguments: ${error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ')}`
    : error instanceof Error ? error.message : String(error);
  return { content: [{ type: 'text', text: message }], isError: true };
}

export function createMcpServer(info: { name: string; version: string; instructions?: string }, tools: McpTool[], view?: McpView) {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  if (byName.size !== tools.length) throw new Error('MCP tool names must be unique.');

  const onlyClient: McpClient = { showsUi: false };
  const appOnly = (tool: McpTool) => Boolean(tool.ui?.visibility && !tool.ui.visibility.includes('model'));
  const describeView = ({ uri, name, description }: McpView) => ({ uri, name, description, mimeType: MCP_UI_MIME });

  /**
   * Handles one parsed message. Notifications return null; requests always get a response.
   * A transport with several clients passes its own `client`; `initialize` fills it in.
   */
  async function handle(message: unknown, client: McpClient = onlyClient): Promise<JsonRpcResponse | null> {
    if (!message || typeof message !== 'object' || (message as JsonRpcRequest).jsonrpc !== '2.0' || typeof (message as JsonRpcRequest).method !== 'string') {
      const id = (message as JsonRpcRequest | null)?.id;
      return errorResponse(typeof id === 'string' || typeof id === 'number' ? id : null, -32600, 'Invalid request');
    }
    const request = message as JsonRpcRequest;
    const isNotification = request.id === undefined;
    const id = request.id ?? null;
    const params = (request.params ?? {}) as Record<string, unknown>;
    if (isNotification) return null;
    switch (request.method) {
      case 'initialize': {
        const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested) ? requested : LATEST_PROTOCOL_VERSION;
        client.showsUi = Boolean(view) && clientShowsMcpApps(params.capabilities);
        return { jsonrpc: '2.0', id, result: { protocolVersion, capabilities: { tools: { listChanged: false }, ...(client.showsUi ? { resources: { listChanged: false } } : {}) }, serverInfo: { name: info.name, version: info.version }, ...(info.instructions ? { instructions: info.instructions } : {}) } };
      }
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list': {
        const showsUi = client.showsUi && await view!.html().then(() => true, () => false);
        return {
          jsonrpc: '2.0', id, result: {
            tools: tools.filter((tool) => showsUi || !appOnly(tool)).map((tool) => ({
              name: tool.name,
              ...(tool.title ? { title: tool.title } : {}),
              description: tool.description,
              inputSchema: z.toJSONSchema(tool.input, { target: 'draft-7', io: 'input' }),
              annotations: { readOnlyHint: Boolean(tool.readOnly), destructiveHint: false, openWorldHint: false },
              ...(showsUi && tool.ui ? { _meta: { ui: tool.ui } } : {}),
            })),
          },
        };
      }
      case 'tools/call': {
        const tool = typeof params.name === 'string' ? byName.get(params.name) : undefined;
        if (!tool || (appOnly(tool) && !client.showsUi)) return errorResponse(id, -32602, `Unknown tool: ${String(params.name)}`);
        try {
          const input = tool.input.parse(params.arguments ?? {});
          const missing = client.showsUi && tool.ui?.resourceUri ? await view!.html().then(() => '', (error: Error) => error.message) : '';
          const result = await tool.run(input, { showsUi: client.showsUi && !missing });
          return { jsonrpc: '2.0', id, result: missing ? { ...result, content: [...result.content, { type: 'text', text: missing }] } : result };
        } catch (error) {
          return { jsonrpc: '2.0', id, result: toolErrorResult(error) };
        }
      }
      case 'resources/list':
        if (client.showsUi) return { jsonrpc: '2.0', id, result: { resources: [describeView(view!)] } };
        break;
      case 'resources/read':
        if (!client.showsUi) break;
        if (params.uri !== view!.uri) return errorResponse(id, -32002, `Resource not found: ${String(params.uri)}`);
        try {
          return { jsonrpc: '2.0', id, result: { contents: [{ uri: view!.uri, mimeType: MCP_UI_MIME, text: await view!.html(), _meta: { ui: { csp: {}, prefersBorder: false } } }] } };
        } catch (error) { return errorResponse(id, -32002, error instanceof Error ? error.message : String(error)); }
    }
    return errorResponse(id, -32601, `Method not found: ${request.method}`);
  }

  /** Reads requests from stdin and writes one JSON response per line to stdout; logs go to stderr. */
  function serveStdio(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout) {
    const lines = createInterface({ input, crlfDelay: Infinity });
    let queue = Promise.resolve();
    lines.on('line', (line) => {
      if (!line.trim()) return;
      queue = queue.then(async () => {
        let response: JsonRpcResponse | null;
        try {
          response = await handle(JSON.parse(line));
        } catch {
          response = errorResponse(null, -32700, 'Parse error');
        }
        if (response) output.write(`${JSON.stringify(response)}\n`);
      });
    });
    return new Promise<void>((resolve) => lines.on('close', () => { void queue.then(resolve); }));
  }

  return { handle, serveStdio };
}
