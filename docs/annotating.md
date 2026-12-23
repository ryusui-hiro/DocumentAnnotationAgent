# Annotating by hand

What the default workspace offers for drawing and editing. How an annotation is saved is described in the [annotation contract](annotation-contract.md).

## Undo, redo and history

Drawing, moving, typing, confirming and deleting can be undone with Ctrl/Cmd+Z and redone with Shift added, or from the *More actions* menu next to *Annotations*. Typing in one field within three seconds is one step. Up to 100 steps are kept per open document, in memory only. AI runs, check steps, agents and loaded files are not steps: undoing never removes what they added.

Every change also becomes a revision of its annotation. *History* on a card lists who changed what, with the value before and after, and an older version can be put back, which is itself a new revision. A model's first answer therefore stays readable after a person corrects it. The 50 latest revisions and the first state are kept, and they are saved with the annotation in the JSON export and in the shared record (`revisions`, `review.history`).

The embedded editor keeps the revisions it receives but adds none; its host holds the revisions there.
