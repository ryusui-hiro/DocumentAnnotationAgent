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

## Selecting

| To choose | Do this |
|---|---|
| Several annotations | Shift+click them on the page or in the list, or drag a frame from an empty spot with the *Select* tool. Shift adds to the selection. Ctrl/Cmd+A takes all that the list shows |
| The same with the keyboard | Shift+Enter on a title in the list, or Shift+J and Shift+K |
| Several source texts as one annotation | With the *Text* tool drag a frame, or Shift+click, then *Done* or Enter |
| One of several things under the pointer | Click, then choose from the small menu (arrow keys and Enter work) |

The menu of the *Text* tool also offers the whole cell or shape when the source file names one that holds several texts, for example `Feedback!D2 (2)`. PDF and Word pages carry no such names, so nothing is offered there. With a finger, dragging scrolls the page instead of selecting.

While two or more annotations are selected, a small form gives them all one label or none, confirms, merges, relates (exactly two) or deletes them. Each of these is one undo step.

### Layers

The eye in the toolbar shows and hides what is drawn on the page, with the number of each:

| Layer | Holds |
|---|---|
| Source text | Outlines of the texts the file holds. Off at first |
| To review | Everything uncertain or not finished, whoever made it |
| Manual | Drawn or picked by a person |
| Approved | Made by AI or check steps, then confirmed or changed by a person |
| AI candidates | The rest: made by AI or check steps and seen by nobody |

Each annotation is on exactly one layer, and its tag has the layer's sign beside the number: exclamation mark, pencil, tick or sparkle. Screen readers hear the layer after the name, and boxes to review have a dashed edge. Hiding affects the page only: the list, the counts and all exports stay the same. A selected annotation is always drawn, and a relation is hidden with either of its ends. The choice is not saved.

### Duplicates

Two annotations are called duplicates when their boxes share at least 60% of their joint area, and neither their excerpts nor their labels disagree. Drawn shapes, relations and two decisions of a person are never called so. They carry a mark in the list, and *More actions → Merge duplicates* joins those of the page. Nothing is merged without being asked.

A merge keeps what a person decided, then an answer without doubt, then the longer excerpt; it fills empty fields and joins the notes. It does not confirm anything. Relations move to the annotation that is left. The annotation that went away is no longer in exports; undo brings it back.

## Undo, redo and history

Drawing, moving, typing, confirming and deleting can be undone with Ctrl/Cmd+Z and redone with Shift added, or from the *More actions* menu next to *Annotations*. Typing in one field within three seconds is one step. Up to 100 steps are kept per open document, in memory only. AI runs, check steps, agents and loaded files are not steps: undoing never removes what they added.

Every change also becomes a revision of its annotation. *History* on a card lists who changed what, with the value before and after, and an older version can be put back, which is itself a new revision. A model's first answer therefore stays readable after a person corrects it. The 50 latest revisions and the first state are kept, and they are saved with the annotation in the JSON export and in the shared record (`revisions`, `review.history`).

The embedded editor keeps the revisions it receives but adds none; its host holds the revisions there.

## Measured

`npm run test:workspace-e2e` draws a rectangle, an arrow, a polygon, a freehand line and a highlight around a frame printed on PDF pages with `/Rotate` 0, 90, 180 and 270, in headless Chromium. The frame is looked up in the page picture, not taken from the app. Then it compares where the browser draws each shape with where the frame is: after drawing, at 160% zoom, after scrolling, after resizing the window from 1440 to 1100 px, and back.

| Device pixel ratio | Comparisons | Largest gap |
|---|---|---|
| 1 | 20 | 0.03 CSS px |
| 2 | 20 | 0.03 CSS px |

A point placed while zoomed and scrolled was within 1.5 CSS px on every page. The app has no button to turn a page; the rotation tested is the one in the PDF. Other browsers and fingers have not been tested.
