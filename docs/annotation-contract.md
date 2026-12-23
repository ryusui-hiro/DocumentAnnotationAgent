# Annotation contract

One record describes every annotation, whether a person drew it, a model or a rule proposed it, or an agent sent it. The code is `src/annotationContract.ts`; the tests next to it hold the fixtures. Making a record needs no model, server or API key.

## Record

`schemaVersion` is `1.1`. One record is one JSON object, and `annotations.jsonl` in a [training data export](dataset-export.md) holds one per line. Files written as 1.0 still open.

| Part | Holds |
|---|---|
| `target` | Document ID, file name, SHA-256 of the file, page ID and number, page size in points, `layoutHash` of this rendering, and the selectors |
| `target.selectors` | Alternatives for one place, the most exact first: `PolygonSelector`, `PolylineSelector`, `PointSelector` or `MultiRegionSelector` when a [shape](annotating.md#shapes) was drawn, `RectSelector` (always), `ElementSelector` (the converter's element ID, and the cell or shape in the original when known), `TextQuoteSelector` |
| `body` | `kind` (`label`, `comment` or `relation`), the IDs a relation joins, label, comment, category, LaTeX |
| `origin` | `manual`, `ai`, `rule` or `imported`, with the route, provider and model, or the recipe and its revision. `agent` marks an answer sent through MCP, `demo` a recorded one |
| `review` | `proposed`, `needs_review`, `accepted` or `corrected`. `human` is true only when a person drew, changed or confirmed it. `history` lists the states before |
| `revision`, `created`, `modified`, `revisions` | The number of states so far, their times, and what each change replaced. See [history](annotating.md#undo-redo-and-history) |

Coordinates in a record are page points from the top-left corner. Inside the app they run from 0 to 1.

## Decisions

- **The rectangle is always there.** Shapes, elements and quotes add to it, so a reader that knows only rectangles can still place every annotation.
- **Element links are worked out, not stored in the workspace.** They follow from the box and the elements of the page when a record is made. An ID that the converter did not write is never made up; such an annotation says *Position only*.
- **`proposed` is not `accepted`.** A model that reports no doubt has not been checked by a person. Training data can be limited to `human: true`.
- **document-svg converts, Astra annotates.** Page geometry, element IDs and `data-source-id` come from document-svg 2.3.0. Astra reads them and does not recalculate them.

## The same words as document-svg

document-svg closed issue #120 and publishes an annotation schema 1.0. It came after release 2.3.0, which Astra uses, so Astra reads and writes the format itself and calls none of the SDK's functions. Compared with commit `f2edacd`:

| | document-svg 1.0 | Astra 1.1 |
|---|---|---|
| File | A sidecar with one `annotations` list per document | One record per line, each a valid `annotation` of that schema. Astra also opens a sidecar |
| Position | `page-pt`, `normalized`, `svg-user`, `pixel`, `source` | Writes `page-pt`. Reads `page-pt`, `normalized` and `pixel`. The others need a matrix that is not in the file, so those annotations are counted as not placed |
| Target without a position | An element ID or a quote is enough | Placed at a quote that is printed once. With an element ID alone it is placed and waits for review, because another release may number elements differently |
| Several elements | `MultiRegionSelector` | The same |
| Origin | `manual`, `ai`, `imported`, `rule` | The same, with `agent` and `demo` as extra fields |
| Review | `proposed`, `needs_review`, `accepted`, `corrected`, `rejected` | The same. Rejected annotations are not loaded |
| Rendering | `renditionId` | `target.page.layoutHash`. The two are calculated differently and are not compared |
| Revision | A number per annotation | The same, counted from the `revisions` in the file. A higher number from another tool that lists no revisions starts again at 1 |
| Only there | `taxonomy`, `confidence`, `evidence`, `runId`, `promptVersion`, quote `prefix` and `suffix`, `conflictsWith`, time and layer selectors | Dropped on opening |
| Only here | | `origin.route`, `body.relation`, shape names (`kind`), file name, page number and size, category, LaTeX, `review.human`, `review.reason`, `review.partial`, `revisions` |

`src/annotationContract.fixture.json` is `report-v1` from that project's own anchor fixtures (synthetic; MIT or Apache-2.0). A test opens it, writes it and opens the result again.

## Is a model's box right?

After a run, the quoted text is compared with the text elements under the box.

| Found | Result |
|---|---|
| The quote is under the box | Linked to those elements |
| The page has no text there, as on a scan, a figure or a formula | Position only. Nothing is claimed about the quote |
| The quote is printed elsewhere, printed several times but not here, or not printed | Sent to review with the reason |

Coordinates outside the page, answers for another page, repeated IDs and streams that stop early are refused before this step. A later run replaces only a model's own untouched answers: whatever a person drew, changed or confirmed stays.

## Which route made it

| Route | What it reads | Where it is used | Recorded as |
|---|---|---|---|
| Rule | The positioned text of the page. No model is called | *Check steps* | `origin.type: rule`, `origin.route: rule`, recipe and revision |
| Text | A model gets text without a picture | *Suggest with AI* in the check steps only. It sends labels, notes, values and nearby text of chosen annotations and gets back steps, never annotations. A person accepts each step, which then runs as a rule | Nothing yet carries `origin.route: text` |
| Picture | A model gets a PNG of the page (within 1800 × 2400 pixels on the server, 2200 on the longer side in the browser) and the instruction. The page's text is not sent; it is only used afterwards to check the answer | *Run* | `origin.type: ai`, `origin.route: picture`, provider and model |

`origin.route` is written by the code that called the model, not by the model. An agent connected through MCP can read text and pictures, and Astra can't see which one an answer came from, so those records have `agent` and no route. Results saved before the route existed have none either. The advanced workspace sends its agent a picture together with the page's text and does not record a route.

## Opening saved annotations

The folder button next to *Annotations* reads a `.json` or `.jsonl` file onto the open document; dropping the file on the page does the same. It accepts this record, a document-svg sidecar, the app's JSON export from before the record existed, and the JSON export of the advanced workspace (page annotations only, not cell ranges).

| The open document | What happens |
|---|---|
| Same file, same rendering | Every annotation returns to its place with its review state |
| Same file, other rendering, or a changed file with the same name or quotes | Each one moves to its quote if that is printed exactly once, else keeps its box. All of them wait for review |
| Another document | Nothing is loaded |

An annotation that is already in the document is never replaced. A file with one damaged record is refused as a whole, with its line number.

## Searching a document

The search field looks through annotations and through the text of every page: words across line breaks, or a whole element ID such as `Feedback!B2`. Each result shows the page and a crop of the place, and opens it there. Everything stays in the browser. Pages that are pictures have no text to search, and in the browser version that includes PDFs. The search says so. It matches words, not meaning.

## Measured

`npm run measure:workspace` repeats this. It uses the two synthetic documents in `public/demos` and calls no model. The quotes are copied from the pages themselves, so this shows that the check works on clean text, not how often a real model is right.

| Document | Measured | Result |
| --- | --- | --- |
| product-hunt-termination-contract.pdf | Correct quote, correct box: sent to review | 0 / 403 |
| product-hunt-termination-contract.pdf | Correct quote, box on another line: sent to review | 402 / 402 |
| product-hunt-termination-contract.pdf | Invented quote: sent to review | 403 / 403 |
| product-hunt-termination-contract.pdf | Search finds the line on its page | 403 / 403 |
| product-hunt-termination-contract.pdf | Slowest search | 2.2 ms |
| customer-feedback-demo.xlsx | Correct quote, correct box: sent to review | 0 / 85 |
| customer-feedback-demo.xlsx | Correct quote, box on another line: sent to review | 85 / 85 |
| customer-feedback-demo.xlsx | Invented quote: sent to review | 85 / 85 |
| customer-feedback-demo.xlsx | Search finds the line on its page | 85 / 85 |
| customer-feedback-demo.xlsx | Slowest search | 0.4 ms |

In `npm run test:workspace-e2e`, a real browser with a recorded model answer, 6 of 6 human annotations were unchanged after a second run, 10 of 10 annotations came back after saving and reopening, and the source files kept their SHA-256. The build without a server returned 2 of 2 and made no server call.

Not measured: how the same model does with a picture alone, with text, with coordinates or with an enlarged region. That comparison needs paid calls.

## Limits

- Text boxes of a PDF are estimated from font size, so an element's box can end a few points before or after its last letter.
- The PDF export draws shapes as their surrounding box, leaves relations out, and says so. JSON, JSON Lines and W3C keep the shape.
- No layers or selecting several at once.
- The default workspace needs a width of 740 px and scrolls sideways on a phone.
