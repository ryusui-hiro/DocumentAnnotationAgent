# Annotation editor for other applications

The page view, box drawing, labels, notes and review of suggestions from Astra Annotator can run inside another web page. The page surface is the same component the app uses (`src/components/PageSurface.tsx`). It needs no model, API key or Astra server.

```bash
npm run build:annotator   # dist-annotator/: astra-annotator.js, astra-annotator.css, types/ and mcp-view.html
```

```js
import { mountAnnotationEditor } from './astra-annotator.js';

const editor = mountAnnotationEditor(element, {
  session,                                   // see AnnotationSession in types/embed/session.d.ts
  language: 'ja',
  onSave: (request) => postToYourServer(request),
  onDirtyChange: (unsaved) => { /* warn before leaving */ },
});
editor.update({ session: newerSession });
editor.destroy();
```

TypeScript hosts need `@types/react` and `skipLibCheck: true`, because the declarations mention the stylesheet.

React is included in the bundle, so any page can use it, and one page can hold several editors.

## Who owns what

The host owns the document, the saved annotations, the revision and permissions. The editor holds only unsaved changes and shows them as unsaved.

- `session.page.sourceHash` identifies the file. `session.page.layoutHash` identifies this rendering of the page: the same file can place text elsewhere after another conversion. Change it whenever the picture's layout changes, not for zoom or screen density.
- Each annotation remembers the `layoutHash` its box was placed on. On another layout it is shown as *Check position* until a person confirms or moves it. The earlier decision stays in the data.
- `capabilities`: `{ edit: true }`, `{ review: true }` (confirm or remove suggestions only), or `{}` for read-only. The server must enforce them too.
- `locked: true` on one annotation shows it without letting anyone change or remove it here.

## Saving

A `SaveRequest` carries `expectedRevision`, the hashes and a `requestId` that stays the same when the same save is sent again. Answer with:

| Result | When |
|---|---|
| `saved` with the new revision and annotations | The changes were applied, or this `requestId` was already applied. |
| `conflict` with the current session | `expectedRevision` is outdated. The editor keeps the person's work and asks only where both sides changed the same annotation. |
| `rejected` | Another document or layout, a change that isn't allowed, or invalid data. |

`applySave` implements these rules and can run on a JavaScript server. `mergeSuggestions` adds model suggestions without replacing anything a person made, edited or confirmed.

## MCP Apps

`startMcpAppView(element)` runs the editor as an [MCP Apps](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx) view. The tool result supplies `structuredContent: { session, saveTool }`, and saving calls that tool through the host. A host that doesn't offer server tools gets a read-only view. Use `clientShowsMcpApps(capabilities)` on the server and return only the ordinary text result when it is false.

Astra's own MCP server offers this view for `render_page`; see [agent integration](agent-integration.md#edit-annotations-inside-the-chat). It has been tested with stand-in clients, not with a published MCP client.

## Try it

After `npm run build:annotator`, serve the repository root with any static file server and open `examples/annotator-host/index.html` (two editors, a conflicting edit, a late suggestion, another layout) or `mcp-host.html` (a stand-in MCP client, with and without MCP Apps).

`npm run test:annotator-embed` runs these pages, and Astra's MCP server, in a browser. No model is called.

## Limits

One page per session, new annotations are rectangles only, and no undo inside the editor. Points, arrows, lines and polygons drawn in Astra are shown and move with their box.
