# document-svg 0.1.1 → 2.3.0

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

## What this means

- New conversions use 2.3.0 geometry. Sessions already stored keep the SVG they were converted with, so their annotations stay where they were.
- Page-box annotations made on an Excel **preview** under 0.1.1 can land in the wrong place if the same file is converted again under 2.3.0. Cell annotations (`sheet` targets) are not affected. Text-anchored annotations on PDFs keep their position because x and y did not change.
- Rolling back means pinning `document-svg@0.1.1` again; stored sessions and exported annotations stay readable either way.

## Telling renderings apart

Each converted document now carries `converter` (name and version), and each page a `layoutHash` (the first 32 hex digits of the page SVG's SHA-256). The browser importer reports itself as `astra-browser-preview` version 1 and hashes pages the same way. Annotation JSON exports include both under `document`, so a later import can see that an annotation was placed on a different rendering of the same file instead of assuming it lines up.

Re-binding annotations across renderings is still open in #53.
