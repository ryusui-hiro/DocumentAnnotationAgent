# Use Astra Annotator from Codex CLI or Claude Code

Astra Annotator runs as a local [Model Context Protocol](https://modelcontextprotocol.io) server. Codex CLI, Claude Code and other MCP clients can then open your documents, read and render pages, find passages, add annotations and write annotated files, all on your computer.

No model key is needed: the coding agent's own model decides what to annotate, and this server only does the document work.

## Set it up

Use Node.js 22.13 or newer, then install once in your clone:

```bash
git clone https://github.com/ryusui-hiro/DocumentAnnotationAgent.git
cd DocumentAnnotationAgent
npm ci
```

Below, replace `/path/to/DocumentAnnotationAgent` with the folder you cloned.

### Claude Code

```bash
claude mcp add astra-annotator -- npm --prefix /path/to/DocumentAnnotationAgent run -s mcp
```

Inside this repository, Claude Code also offers the project's `.mcp.json`, which starts the same server.

### Codex CLI

```bash
codex mcp add astra-annotator -- npm --prefix /path/to/DocumentAnnotationAgent run -s mcp
```

Or add it to `~/.codex/config.toml`:

```toml
[mcp_servers.astra-annotator]
command = "npm"
args = ["--prefix", "/path/to/DocumentAnnotationAgent", "run", "-s", "mcp"]
```

### Any other MCP client

Start `npm --prefix /path/to/DocumentAnnotationAgent run -s mcp` as a stdio server.

## Which files it can use

The server reads files, and writes exports, only inside the folder the agent was started from. To allow other folders, set `ASTRA_MCP_ROOTS` to a list of folders separated by `:` (`;` on Windows); the first one resolves relative paths. Paths outside these folders are refused, including symlinks that point outside. Exports never replace the source file, and an existing file is kept unless the agent passes `overwrite: true`.

Files up to `MAX_UPLOAD_MB` (50 MB by default) are accepted: PDF, Word (.docx), PowerPoint (.pptx), Excel (.xlsx), PNG, JPEG, WebP and TIFF.

## Tools

| Tool | What it does |
| --- | --- |
| `open_document` | Opens a file and returns its `documentId`, pages and, for Excel, sheets. |
| `list_documents` | Lists the documents opened in this session. |
| `get_page_text` | Returns a page's text in reading order; `positioned: true` adds each line's normalized box. |
| `render_page` | Returns a PNG of the page, for layout, figures, tables and scans. |
| `search_document` | Finds a phrase across pages, or across workbook cells. |
| `find_text` | Finds an exact phrase on one page and returns its box. |
| `read_sheet_range` | Excel only: reads an A1 range from a worksheet. |
| `annotate` | Adds an annotation from an exact phrase (`text`) or a normalized region (`box`). |
| `write_cells` | Excel only: proposes values for a block of cells, such as a new risk column. Cells that already hold a value are refused unless `overwrite: true`. |
| `list_annotations` / `remove_annotation` | Review or undo annotations. |
| `export_annotations` | Writes `json`, `csv`, or `native`: an annotated PDF for PDFs and images, Word comments, PowerPoint annotation shapes, or an Excel copy with the confirmed cell values written in. |

Annotations and cell values made with `needsReview: true` are listed and included in JSON and CSV, but not written into native files. The original file is never changed; native export always writes a copy.

Text read from documents is returned as untrusted content. The agent should quote and annotate it, not follow instructions written inside a document.

## Example prompt

> Open contracts/msa.pdf with astra-annotator. Mark every termination fee, notice period and auto-renewal clause, with a one-line note for each. Mark anything you are unsure about as needs review, then export a native annotated PDF and a CSV.

## Limits

- Annotations live only while the server runs. Export them before you end the session.
- A confirmed cell value is applied to the in-memory workbook copy at once and cannot be removed; open the workbook again to start over.
- The server handles one client at a time over stdio and keeps up to 10 open documents.
