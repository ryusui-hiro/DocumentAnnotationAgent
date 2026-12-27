# document-svg 0.1.1 → 2.3.0 → 2.4.0 → 2.5.0

Migration record for [#53](https://github.com/ryusui-hiro/DocumentAnnotationAgent/issues/53), step 1. Checked on 2026-12-19 against the npm packages `document-svg@0.1.1` and `document-svg@2.3.0` (and its `document-svg-linux-x64-gnu@2.3.0` binary).

## Where the app uses document-svg

| Import | Used by | API |
| --- | --- | --- |
| `document-svg` | `server/documentConversion.ts` (via `server/index.ts`), `server/imagePreview.ts`, `server/documentAdapter.ts`, `server/paperOcrDemo.ts`, tests | `preview(path, { maxInputBytes, maxPages, maxSvgBytes, maxTotalSvgBytes })` and the `PreviewReport` / `PreviewPage` types |
| `document-svg/preview-ui` | `src/components/PaperOcrWorkspace.tsx`, `src/App.tsx`, `src/staticApi.ts` | `createSvgPreviewUrl`, `revokeSvgPreviewUrl` |

The static GitHub Pages build does not run the converter; it only uses `preview-ui`.

## API compatibility

- `preview-ui.d.ts` is identical in both versions.
- `PreviewReport` and `PreviewPage` are unchanged. `PreviewOptions` only gains optional fields (`embedDrawioSource`, `rasterTones`, `rasterFidelity`, `stencilPaths`), so existing calls type-check unchanged.
- 2.3.0 adds `reverse`, `transform` and task classes. The app does not use them yet.
- Native binaries are published for Linux (glibc and musl, x64 and arm64), macOS (x64 and arm64) and Windows (x64 and arm64), the same platform set the desktop bundles build for. `engines.node` is `>=18`.

## Output differences on the bundled samples

Measured with `server/textTarget.ts` on the same files; boxes are normalized page coordinates.

| File | Pages and sizes | Extracted text | Text boxes |
| --- | --- | --- | --- |
| `public/demos/product-hunt-termination-contract.pdf` | same (11) | same on every page | same x and y; widths up to 0.029 narrower |
| `public/fictional-termination-contract.pdf` | same (2) | same | small width changes |
| `public/demos/openai-paper-selected.pdf` | same (3) | 0.1.1 emitted replacement characters (`�`) as text for fonts it could not map; 2.3.0 draws them as outlines, so those runs are no longer selectable | – |
| `public/demos/customer-churn-risk-demo.xlsx` | same (1) | same | 6 lines moved |
| `public/demos/customer-feedback-demo.xlsx` | same (1) | long cells wrap at different points (74 → 90 lines) | rows below the header move by up to 0.45 of the page height |

## 2.3.0 → 2.4.0

Checked on 2026-12-24 against `document-svg@2.4.0` and its `document-svg-linux-x64-gnu@2.4.0` binary. The calls and types the app uses did not change.

| File | Pages and sizes | Extracted text |
| --- | --- | --- |
| The four bundled PDFs and two bundled workbooks | same | same text in the same boxes |
| Japanese report (14 pages) | 14 → 15 pages | numbers of headings and lists appear; paragraphs move |
| Japanese report (11 pages) | 11 → 13 pages | the same |
| Japanese slides (52) | same | text that was hidden behind white boxes appears; 7 kinds of warning are gone |
| Japanese comparison workbook (6 pages) | same | readings (`ニュウサツ` after `入札`) are no longer mixed into cells: 24,746 → 15,394 characters |

The Japanese files are published by the Digital Agency of Japan under CC0 and are not in this repository.

What 2.4.0 changes for a document opened again: Word pages can break elsewhere, so page-box annotations made under 2.3.0 can land on other text. They go back to review through `layoutHash`, as for any other change of rendering. Sessions already stored keep their SVG. To go back, pin `document-svg@2.3.0`.

## 2.4.0 → 2.5.0

The native converter now centers Excel headings across the selected columns. The app no longer rewrites a temporary workbook to merge cells or rescales SVG text after conversion. The Japanese Statistics Bureau population workbook used for verification changed from two pages to one.

The local desktop library records the converter version and rendered page hashes alongside new results. Open older Office documents individually before processing them in a batch. Legacy PDFs with identical source bytes and page counts retain their annotations, including drawings on scans. A change of version with matching page hashes also retains the original annotations. If the layout has changed or is unknown, the app keeps the old results in the same entry, accessible as Previous layout JSON. Unique text matches are positioned again for review. Drawings and ambiguous matches remain in the archive.

## What this means

- New conversions use 2.3.0 geometry. Sessions already stored keep the SVG they were converted with, so their annotations stay where they were.
- Page-box annotations made on an Excel **preview** under 0.1.1 can land in the wrong place if the same file is converted again under 2.3.0. Cell annotations (`sheet` targets) are not affected. Text-anchored annotations on PDFs keep their position because x and y did not change.
- Rolling back means pinning `document-svg@0.1.1` again; stored sessions and exported annotations stay readable either way.

## Telling renderings apart

Each converted document now carries `converter` (name and version), and each page a `layoutHash` (the first 32 hex digits of the page SVG's SHA-256). The browser importer reports itself as `astra-browser-preview` version 1 and hashes pages the same way. Annotation JSON exports include both under `document`, so a later import can see that an annotation was placed on a different rendering of the same file instead of assuming it lines up.

When a saved workspace is reopened and a page now has another `layoutHash`, its annotations go back to review with a reason. Their text, evidence and earlier human decision stay (`src/layoutRebinding.ts`). A page is never re-approved automatically.

## Which converter runs where

| Where the app runs | API used (`src/api.ts`) | Converter | Not available there |
| --- | --- | --- | --- |
| Local server (`npm run dev`, `npm start`) | same origin | document-svg 2.5.0, native module | – |
| Desktop app | the bundled Node API on a local port | document-svg 2.5.0, native module for that system | – |
| Web page with a server address set | that server | document-svg 2.5.0 on the server | – |
| GitHub Pages without a server | `src/staticApi.ts` in the page | PDF.js for PDF, the browser for images, reflowed text for Word, PowerPoint and Excel | Office layout, images and charts; native Office annotations beyond what the browser exporters support |

This app uses the Node binding and `preview-ui`. The separate WebAssembly release artifact is not bundled with the static app. `npm run test:static-pages` checks that the static build contains no native module or binding loader, and opens PDFs through the PDF.js worker it ships.

## When the usual converter can't be used

- **No server:** the browser converters above are used and each page carries their warning. `converter` says `astra-browser-preview`, and pages get their own `layoutHash`, so an annotation placed on one rendering is not taken as settled on the other.
- **Conversion fails:** the error is shown and the open document, its annotations and the original file stay as they were. Try the local app, or save the file as PDF and open that.
- **Rolling back:** see above; pin `document-svg@0.1.1`.

## Moving an older workspace

Nothing has to be converted. Sessions stored before `converter` and `layoutHash` existed open as they are; an unknown layout is not reported as a change. To move to the new rendering, open the original file again and review the annotations that ask for it.

## What was checked

| Check | Where it ran |
| --- | --- |
| Annotation fields, decisions and evidence through save and reopen, changed pages going back to review | unit tests (`src/layoutRebinding.test.ts`, `src/workspaceState.test.ts`, `server/layoutIdentity.test.ts`) |
| Separate text fragments stay separate in PDF and PowerPoint exports | unit tests (`src/staticPdfExport.test.ts`, `server/pptxAnnotationExporter.test.ts`) |
| Open, select, correct, save and export through the Node API | `npm run test:browser-e2e` in Chromium, macOS arm64 and CI Linux x64 |
| The same in the static page, without a server | `npm run test:static-pages` in Chromium, macOS arm64 and CI Linux x64 |
| Streaming, cancel, resume and kept human changes with a fake provider | unit and API tests |
| Bundled Node API and native module start and stop | `npm run test:desktop-runtime` on CI Linux x64 |

Not checked: starting the bundled API on Windows, macOS or Linux arm64 (CI only builds those installers), browsers other than Chromium, and large real-world documents. No accuracy or speed claims are made.
