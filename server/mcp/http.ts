import type { Request, Response } from 'express';
import { SUPPORTED_PROTOCOL_VERSIONS, type createMcpServer } from './protocol';

const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

/** A request is local only when it was addressed to a loopback name, which also stops DNS rebinding. */
export function isLoopbackHost(host: string | undefined) {
  if (!host) return false;
  try { return loopbackHosts.has(new URL(`http://${host}`).hostname.toLowerCase()); } catch { return false; }
}

/**
 * The Streamable HTTP transport of MCP, reduced to what tool calls need: one JSON-RPC message per POST,
 * answered with JSON. There is no session and no server-initiated stream.
 */
export function createMcpHttpHandler(server: ReturnType<typeof createMcpServer>) {
  return async (request: Request, response: Response) => {
    response.set('Cache-Control', 'no-store');
    if (!isLoopbackHost(request.get('host'))) { response.status(403).json({ error: 'MCP is available on this computer only.' }); return; }
    if (request.method !== 'POST') { response.set('Allow', 'POST').status(405).json({ error: 'Send MCP messages with POST.' }); return; }
    if (!request.is('application/json')) { response.status(415).json({ error: 'Send application/json.' }); return; }
    const version = request.get('mcp-protocol-version');
    if (version && !(SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(version)) { response.status(400).json({ error: `Unsupported MCP protocol version: ${version.slice(0, 40)}` }); return; }
    const result = await server.handle(request.body);
    if (result) response.json(result); else response.status(202).end();
  };
}
