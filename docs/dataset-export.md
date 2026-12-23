# Training data

**Export → Training data** writes the annotations of all open documents as `dataset.zip`. It is made in the browser; nothing is uploaded.

| Choice | Effect |
|---|---|
| Reviewed by a person / All | *Reviewed* leaves out answers that only the model was sure of |
| Labels | Only the checked ones. An annotation that nobody has named yet uses its category |
| Formats | JSON Lines, COCO, YOLO, W3C Web Annotation |
| Split | Whole documents go to train, validation or test. The same file opened twice counts as one document |

The split depends on the documents' SHA-256, so the same documents always land in the same place. With few documents the shares are rounded, and the counts under the fields show the result.

## Files

| Path | Holds |
|---|---|
| `images/{split}/…png` | Each page that has annotations, on white |
| `annotations.jsonl` | One [annotation record](annotation-contract.md) per line, with origin and review state |
| `annotations.w3c.jsonl` | The same in the W3C model |
| `coco/{split}.json` | Boxes in pixels, polygons and highlights as segmentation, and origin, model and review state under `attributes` |
| `labels/{split}/…txt`, `data.yaml` | YOLO boxes, from 0 to 1 |
| `dataset.json` | The choices, the documents with their SHA-256 and split, page and picture sizes, and the warnings |

A pixel position is `points × picture width ÷ page width`. Both sizes are in `dataset.json`.

## Warnings

They show before the export and are repeated in `dataset.json`.

- Points, arrows, lines, freehand and relations do not fit COCO or YOLO and are left out there. Polygons and highlights of several lines become boxes in YOLO. JSON Lines and W3C keep them all.
- A relation is left out everywhere when one of the two annotations it joins is not exported.
- A page that still holds unreviewed annotations: a detector would learn those places as background.
- Pages with conversion warnings, demo documents, and a single document, which can't be split.

## Measured

`npm run measure:workspace`, splitting 1 to 200 documents 80/10/10:

| Document | Measured | Result |
| --- | --- | --- |
| 1 to 200 generated documents | Document in two splits | 0 / 20100 |

In `npm run test:workspace-e2e`, two documents exported with 14 annotations gave 4 pictures whose size matched COCO's, 11 COCO annotations (the other 3 are a point, an arrow and a line) and no document in two splits. The files have not been loaded into a training tool.
