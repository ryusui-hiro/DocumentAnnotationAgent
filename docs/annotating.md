# Annotating by hand

What the default workspace offers for drawing and editing. How an annotation is saved is described in the [annotation contract](annotation-contract.md).

## Shapes

The shapes menu in the toolbar holds these. Rectangle, Note and Text have their own buttons.

| Shape | How | Saved as |
|---|---|---|
| Point, arrow, line, polygon | Click or drag; Enter or *Done* ends a line | `PointSelector`, `PolylineSelector`, `PolygonSelector` |
| Freehand | Drag. Points that don't change the line are dropped, 500 at most are kept | `PolylineSelector` with `kind: freehand` |
| Highlight | Drag over text: the characters inside the drag are marked line by line and become the excerpt. Where the page has no text the dragged area is marked | `MultiRegionSelector` with one rectangle per line |
| Relation | Choose two annotations of one page | An annotation of its own with `body.relation: {from, to}` |

A relation's arrow is worked out from its ends, so it follows them when they move. Deleting an end deletes the relation in the same step. A new AI run keeps an answer that a relation points at. If an end is missing for another reason, such as an agent taking its own annotation back, the relation stays and asks for review. Older versions of the app show a relation as an arrow.

What a file can't hold is said next to the export:

| File | Left out or changed |
|---|---|
| JSON, JSON Lines, W3C | Every shape and relation is kept |
| CSV | The kind of shape and the ends of a relation are named; only the box is given |
| COCO | Points, arrows, lines, freehand and relations are left out |
| YOLO | The same; polygons and highlights of several lines become boxes |
| PDF, Word, PowerPoint | Shapes become boxes; relations are left out |
| PNG regions | Relations are left out |
| Training data limited to some annotations | A relation is left out when one of its ends is |

An agent connected through MCP and the check steps don't see relations.

## Undo, redo and history

Drawing, moving, typing, confirming and deleting can be undone with Ctrl/Cmd+Z and redone with Shift added, or from the *More actions* menu next to *Annotations*. Typing in one field within three seconds is one step. Up to 100 steps are kept per open document, in memory only. AI runs, check steps, agents and loaded files are not steps: undoing never removes what they added.

Every change also becomes a revision of its annotation. *History* on a card lists who changed what, with the value before and after, and an older version can be put back, which is itself a new revision. A model's first answer therefore stays readable after a person corrects it. The 50 latest revisions and the first state are kept, and they are saved with the annotation in the JSON export and in the shared record (`revisions`, `review.history`).

The embedded editor keeps the revisions it receives but adds none; its host holds the revisions there.
