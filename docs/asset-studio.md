# Asset studio

Open the app with `?view=assets` (it also works on GitHub Pages). It takes parts out of SVGs and documents, arranges them on a canvas and exports the result. The annotation workspace does not depend on it.

## Take a part out

Open an SVG, PDF, Word, PowerPoint, Excel or image file. An SVG on a web page can come through the [browser extension](svg-extension.md). Click a part to take its group, use **Enclosing group** to widen the choice, or drag a rectangle. With the keyboard, ← and → step through the parts, ↑ widens and Esc clears.

**Add to canvas** copies the part with the groups around it and everything it refers to: gradients, clips, masks, patterns, markers, filters, images and nested `use`. Style sheets are turned into the values the browser computed, so a part looks the same without them. It keeps the place and proportions it had on its page.

Files are converted either in this browser or by a connected document server. The choice is on the screen, and a server that does not answer cannot be chosen.

| Converted by | PDF | Word, PowerPoint, Excel |
| --- | --- | --- |
| This browser | Each page is one picture | Text only, laid out again |
| Server | Text, shapes and images. Text in some fonts becomes shapes | Original layout, as far as document-svg supports it |

The opened file is never changed. The project records its name, size, SHA-256 and converter, but not the file itself.

## Edit

Layers can be moved, resized, reordered, hidden, renamed and deleted. Text is rewritten run by run, so line positions and fonts stay. A colour is replaced everywhere it appears in the layer. Undo and redo cover the last 100 steps. **Save** writes one `.assets.json` with the layers, sources, output settings and which models were used. It never holds an API key.

## Export

| Format | Text |
| --- | --- |
| SVG | Stays text. The fonts are named, not embedded |
| PNG | Becomes part of the picture |
| PDF | Becomes part of the picture |

Enter one or more widths; several files come as a ZIP. Before you export, the screen lists layers that the frame cuts, that lie outside it, or that are hidden. PPTX output is not supported.

## AI proposals

The provider set in the workspace's connection settings suggests separate changes: new wording, colours, positions, hiding, order or an extra line of text. Compare **Now** and **After**, choose the ones you want and apply them as one undo step.

- What is sent: a picture of the canvas, the place and colours of up to 60 visible layers, and your goal. Text from files is not sent as words.
- With a document server the picture goes through it, like any page, and stays in its session memory for up to 30 minutes.
- Failing or cancelling changes nothing. A proposal for something you have edited since is skipped.
- Layers a model made or changed are marked **AI**.

In code, a model connection is one function, `ProposalAdapter` in `src/assets/proposals.ts`. Tests use a fixed answer.

## Limits

- Scripts, event handlers, embedded HTML, animation, links and anything loaded from the network are removed when a file is opened, and listed.
- CSS that SVG cannot hold, such as `mask-image` with a gradient, is listed instead of guessed.
- Splitting a flat picture into layers is not included; it stays one image.
- Up to 30 MB a file, 200 layers and 8000 px of output width.
