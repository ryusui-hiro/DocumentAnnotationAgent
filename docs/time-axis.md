# Time axis (experiment)

Documents and drawings are still pictures in Astra. Time exists only in the video workspace.

| Source | Time | What can be marked |
|---|---|---|
| PDF, Word, PowerPoint, Excel, pictures | Still. Slide transitions and animation are not played. *About this view* says *Motion: Still* | Places on a page |
| SVG in the asset studio, widgets and partial edit | Still. Scripts and animation are removed on opening | Parts of the drawing |
| Video | Plays between 0 and the clip's length | Time ranges, with an action, a note and a review state |

Playback is safe in the sense that only the browser's own video player runs. Nothing inside a document or an SVG is executed.

In the video workspace a person can add a range, set its start and end, confirm or remove it, and export the confirmed ones as WebVTT chapters and an ffmpeg script. A model's ranges stay proposals until they are confirmed. Whether the clip itself is sent depends on the chosen provider and model; otherwise still frames and measurements are sent.

## Open

- A document element can't be marked *at a time*: document-svg 2.3.0 describes no layers or timing. Later versions define experimental `TimeRangeSelector` and `LayerSelector`; Astra does not read them.
- Subtitles can't be edited.
- Time ranges are not part of the [annotation contract](annotation-contract.md), so training data doesn't include them.
