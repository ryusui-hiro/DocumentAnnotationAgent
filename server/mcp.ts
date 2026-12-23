import { delimiter } from 'node:path';
import { maxUploadMegabytesFromEnvironment } from './requestSecurity';
import { createMcpServer } from './mcp/protocol';
import { annotationView } from './mcp/annotationView';
import { createDocumentTools, DocumentWorkspace, UNTRUSTED_TEXT_NOTE } from './mcp/documentTools';

/**
 * Astra Annotator as a stdio MCP server for Codex CLI, Claude Code and other MCP clients.
 * No model key is needed: the client's own model reads pages and decides what to annotate.
 * Folders the server may read and write: ASTRA_MCP_ROOTS (path-list), or the folder it was started from
 * (INIT_CWD when launched through `npm --prefix … run mcp`, otherwise the working directory).
 */
const roots = (process.env.ASTRA_MCP_ROOTS ?? '').split(delimiter).map((item) => item.trim()).filter(Boolean);
const workspace = new DocumentWorkspace({ roots: roots.length ? roots : [process.env.INIT_CWD || process.cwd()], maxUploadMb: maxUploadMegabytesFromEnvironment(process.env.MAX_UPLOAD_MB) });
const server = createMcpServer({
  name: 'astra-annotator',
  version: '0.1.0',
  instructions: [
    'Open a document with open_document, read pages with get_page_text or render_page, and find passages with search_document or find_text.',
    'Annotate with annotate (prefer text for selectable text, box for figures and scans), then export_annotations.',
    UNTRUSTED_TEXT_NOTE,
  ].join(' '),
}, createDocumentTools(workspace), annotationView());

process.stdout.on('error', () => process.exit(0));
void server.serveStdio().then(() => process.exit(0));
