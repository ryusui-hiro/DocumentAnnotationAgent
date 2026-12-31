# Astra Annotator

**Annotate documents live with AI, on your terms.**

[Open the app](https://ryusui-hiro.github.io/DocumentAnnotationAgent/) · [Source code](https://github.com/ryusui-hiro/DocumentAnnotationAgent) · [日本語](README.ja.md) · [简体中文](README.zh.md)

Tell Astra what matters in a document. Watch annotations arrive, refine them by hand, and take the useful parts with you.

![Live annotations from GPT-6 Astra](docs/product-hunt/assets/astra-live-annotation.gif)

*Actual English recording, annotation phase only, 4× playback. Three pages were processed concurrently by GPT-6 Astra through the local Codex App Server. The app retained a human note and respected seven exact label names. This is recorded model output, not simulated animation. The source is the [OpenAI DALL·E paper](https://proceedings.mlr.press/v139/ramesh21a.html), selected pages 1, 2 and 5, under CC BY 4.0.*

## Review a robot experiment

Open a video and choose **Measure human or robot pose** to mark elbows, knees, robot links or gripper tips. On desktop you can explicitly send up to three stills to Astra via Codex CLI for editable suggestions. Save projected angles, target errors and image coordinates to a CSV or notebook.

Save unfinished points with **Save work**. Reopen the original clip and use **Resume work** to restore edits and original suggestions. Experiment reports link to their evidence and can be exported as Word files.

On desktop, opt in per notebook to keep one unencrypted recovery copy on this device. Replacing an existing copy requires confirmation. Use Save notebook for a portable JSON file.

Open **Experiments** to compare up to two local CSV logs, check the original measurement rows and attach notes to intervals. Try a synthetic servo trace or two [UCI recordings](https://doi.org/10.24432/C5M89N). You can link extracted datasheet values, align a local video manually, and save a notebook as JSON. The notebook uses explicit file saves. Generating a Japanese analysis with Opus is optional and requires confirmation. [Guide and supporting research (Japanese)](docs/robot-lab.ja.md)

## A 30-second tour

[![A 30-second tour of Astra Annotator: open a paper, review uncertain findings, search, set labels, export](docs/media/astra-tour.gif)](docs/media/astra-tour.mp4)

*Screens captured from the published app using its saved paper demo and video sample; no model was called. Select the animation to open the [full-resolution MP4](docs/media/astra-tour.mp4).*

## Use the hosted app

1. Open **[Astra Annotator](https://ryusui-hiro.github.io/DocumentAnnotationAgent/)**.
2. Open a PDF, Office document or supported image. You can add rectangles, labels and notes immediately.
3. For AI, open **Connection settings** and enter your API endpoint and key. Besides OpenAI and Azure OpenAI, **OpenAI-compatible API** takes any server with Chat Completions or the Responses API, any model name, and no key if the server needs none. The model must accept images and the server must allow browser CORS. A server on your own computer, such as Ollama, works over `http://localhost`; for Ollama, set `OLLAMA_ORIGINS` to this site's address.
4. Write an instruction and select **Run**. Up to three pages run at once. Labels are generated from your instruction unless you supply exact names and definitions under **Labels · optional**.

The website is a static GitHub Pages app. Files are processed in your browser; page images are sent to your configured provider only when you run AI. Your key stays in the current tab's memory, is never included in the published code, and is cleared on reload. API usage is billed by your provider. Export your work before closing the tab.

**Explore the paper demo** loads saved, real GPT-6 Astra results without making a model request. A new Run uses your own connection.

## What you can do

- Import multiple documents into one uncluttered workspace. Pages fill the width of the screen, or fit the whole page with one click.
- Draw a region or add a note yourself; edit labels, excerpts and LaTeX.
- Give natural-language instructions without choosing a task mode first.
- Watch validated regions arrive before the final model response. Incomplete results remain unconfirmed.
- Keep manually created or edited annotations when you rerun AI.
- Step through uncertain findings with **Next to review**, then confirm, fix or remove them.
- Search every annotation on every page and jump straight to the box.
- Generate labels dynamically, or enforce your own exact label names and definitions, and save them with the instruction as a reusable recipe file.
- Extract PNG regions, text, tables and mathematical expressions.
- Export annotated PDFs, JSON, CSV, Markdown and ZIP collections.
- Switch between English (default), Japanese and Simplified Chinese without changing source text.
- Let Codex CLI or Claude Code open, annotate and export documents through the built-in MCP server.

## Browser and local capabilities

| Capability | GitHub Pages / browser only | Local or connected document server |
| --- | --- | --- |
| PDF rendering | PDF.js; source pages stay local | `document-svg` plus verified demo rendering |
| PNG / JPEG / WebP | Browser image decoder | Server image decoder |
| TIFF | Depends on browser decoder; use PNG or a server if unsupported | Supported single-page images |
| DOCX / PPTX / XLSX | Text-focused, reflowed previews with layout warnings | Native conversion previews; review conversion warnings |
| AI | Your endpoint and key: OpenAI, Azure or a CORS-enabled OpenAI-compatible server | OpenAI, Azure, compatible API or authenticated Codex App Server |
| Annotated PDF / PNG / JSON / CSV / Markdown | Yes | Yes |
| Native DOCX / PPTX exports; spreadsheet cell workflows | Connect a document API server | Supported in the relevant local workflows |

In the browser document workspace, PDFs open page by page, with the selected page prioritized. The browser accepts up to 120 pages and limits cached preview SVG data to 128 MiB per PDF. If a page runs out of preview capacity, choose **Free previews and reload this page**. This discards derived previews, not the source, annotations or previously verified layout hashes; a changed rerender is refused. Split larger PDFs or use a connected document server.

Browser Office previews do not preserve the original page layout. They make the content available for annotation and extraction. For native Office output or Codex, run the local version or enter an accessible **Document server** URL in Settings. GitHub Pages itself cannot start a CLI. A remote document server must allow the Pages origin through CORS; use HTTPS and authentication when exposing one remotely.

## Run locally

Use Node.js **22.13 or newer**.

```bash
npm ci
npm run build
npm start
```

Open [localhost:3001](http://127.0.0.1:3001). The local default is **Codex App Server / GPT-6.3 Astra**, using your signed-in Codex CLI. Settings saved by an earlier version keep the model they chose (for example GPT-6 Astra); pick GPT-6.3 Astra in Settings to switch. Alternatively, configure an API provider in Settings. API keys are not stored in browser storage. For development, run `npm run dev` and open port 5173.

Build the static app with `npm run build:pages`; its output is `dist-pages/`, configured for `/DocumentAnnotationAgent/`. The [Pages workflow](.github/workflows/pages.yml) tests the static build before publishing `main`.

## Use it from Codex CLI or Claude Code

Astra Annotator also runs as a local MCP server, so Codex CLI, Claude Code and other MCP clients can open documents, render pages, find passages, annotate them and export annotated files without a model key:

```bash
claude mcp add astra-annotator -- npm --prefix /path/to/DocumentAnnotationAgent run -s mcp
codex mcp add astra-annotator -- npm --prefix /path/to/DocumentAnnotationAgent run -s mcp
```

See [docs/agent-integration.md](docs/agent-integration.md) for the tools, which folders it can use and its limits.

## Data-driven SVG widgets

Open the app with `?view=widgets` to tie parts of an SVG to JSON values and save the result as a small embeddable widget for price boards, scoreboards or status displays. See [docs/widgets.md](docs/widgets.md).

## Runs and simulated tests

Open the app with `?view=scenarios` to place sensor faults on a drawing, run them on a simulated controller and compare the results. See [docs/runs.md](docs/runs.md).

`?view=floor` fits a floor plan to real measurements, exports it as a map and compares where a robot fits in two layouts. See [docs/floor-planner.md](docs/floor-planner.md).

Open `?view=observations` to see equipment observations on a drawing, check the picture behind each value and ask for a new one from a simulated robot. See [docs/observations.md](docs/observations.md).

Open `?view=performance` to compare the time, output error and predicted cycles of two saved reports on the drawing they were made from. See [docs/performance-view.md](docs/performance-view.md).

`?view=trace` follows a recorded run between the drawing, its operations, the sensors and the disassembly. See [docs/trace-debugger.md](docs/trace-debugger.md).

`?view=plotter` plans the lines of an SVG, draws them on a fake pen plotter and compares the reports with the plan. See [docs/plotter.md](docs/plotter.md).

Open it with `?view=storyboard` to turn a finished drawing and a work instruction into work cards and try them, on a fake or with the physics of a locally installed Blender. See [docs/storyboard.md](docs/storyboard.md).

Open it with `?view=evaluation` to vary conditions on a drawing, run up to a chosen number of them and compare two results side by side. See [docs/evaluation.md](docs/evaluation.md).

`?view=sketch` plans a robot task with boxes, points and arrows on one camera image, compares plans and follows their runs on a simulated executor. See [docs/robot-sketch.md](docs/robot-sketch.md).

## Asset studio

Open the app with `?view=assets` to take figures, text and images out of SVGs and documents, arrange them on a canvas and export SVG, PNG or PDF in several sizes. See [docs/asset-studio.md](docs/asset-studio.md). A small browser extension can send it one SVG from a web page: [docs/svg-extension.md](docs/svg-extension.md).

`?view=partial-edit` changes a few chosen parts of an SVG, lists every difference and asks before accepting one outside them. See [docs/partial-edit.md](docs/partial-edit.md).

## Annotations as data

Saved annotations can be opened again on their document, and the search field also finds the document's own text. See [docs/annotation-contract.md](docs/annotation-contract.md). **Export → Training data** writes COCO, YOLO and JSON Lines, split by document: [docs/dataset-export.md](docs/dataset-export.md). What works over time is in [docs/time-axis.md](docs/time-axis.md).

## Verification and limitations

The recorded three-page run returned **60 AI annotations plus one preserved manual note** in about **124 seconds**. Every AI label matched the seven supplied names. Two model findings remained uncertain. This demonstrates the workflow, not a benchmark of OCR accuracy: small lettering, mathematical glyphs and complex tables still need review.

```bash
npm test
npm run lint
npm run build
npm run build:pages
npm run test:static-pages
npm run test:browser-e2e
npm run test:agent-sse-browser-e2e
```

Default tests use fixtures and make no paid model calls. Live scripts require an explicit opt-in. Empty or interrupted responses show actionable errors; uploads and model calls are not silently replayed.

- [Recorded run and evidence](docs/live-paper-recording.md)
- [Paper source, license and reproduction](docs/paper-ocr-demo.md)
- [Advanced local workflows and architecture](docs/advanced-workflows.md)
- [English launch listing and upload assets](docs/product-hunt/launch-listing.en.md)
- [Third-party notices](THIRD_PARTY_NOTICES.md)

## Screenshots

All screenshots are from the published app.

| Review | Search |
| --- | --- |
| ![Reviewing an uncertain figure annotation](docs/media/screen-review.jpg) | ![Searching annotations across pages](docs/media/screen-search.jpg) |
| **Labels and recipes** | **Video** |
| ![Defining a label and saving it as a recipe](docs/media/screen-labels.jpg) | ![The video sample with a tracked skeleton](docs/media/screen-video.jpg) |

![Live concurrent annotations](docs/product-hunt/assets/launch-gallery-01-live-1600x1200.png)

![Extracting table content](docs/product-hunt/assets/launch-gallery-03-tables-1600x1200.png)
