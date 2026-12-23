# Data-driven SVG widgets

A widget ties parts of an SVG to values in JSON: a price board, a scoreboard, equipment status, a lower third. The drawing is made once; after that every update runs through fixed rules. No model and no annotation is involved.

## Make one

Open the app with `?view=widgets` (it also works on GitHub Pages). Open an SVG, select a part, choose the data key and what it changes, and try it against sample data. **Save widget** writes one `.widget.json` with the SVG and its bindings. **SVG** and **PNG** save the picture as it looks with the current data.

| Kind | Data | Effect |
| --- | --- | --- |
| `text` | text, number or boolean | Replaces the text, keeping its position and font |
| `number` | number, with optional `min`, `max`, `unit`, `format` | Formatted number |
| `color` | a CSS colour, or any value listed in `colors` | Fill or stroke |
| `visibility` | `true` / `false` | Shows or hides the part |
| `image` | a `data:` PNG, JPEG, WebP or GIF | Replaces the picture |
| `motion` | number | Moves, scales or fades the part, with an optional `transitionMs` |

Data can be a plain value or `{ "value": 12, "unit": "kPa" }`. A different unit is reported, not converted.

## Values that cannot be trusted

A value that is missing, of the wrong type, in the wrong unit, out of range or out of date is never shown as 0 or as the drawing's original text. Text shows `—`, `⚠ type`, `⚠ unit` or the value with `⚠`, and the part is dimmed. `getState()` gives the exact reason for each binding, including `unresolved-element` when the SVG no longer has that part. Use this to check a set of bindings a model proposed before you accept it.

## Embed it

```bash
npm run build:embed     # dist-embed/astra-widget.js, one ES module
```

```html
<astra-widget id="board" stale-after-ms="10000"></astra-widget>
<script type="module">
  import { defineWidgetElement } from './astra-widget.js';
  defineWidgetElement();
  const board = document.getElementById('board');
  board.scene = await (await fetch('board.widget.json')).json();
  board.update({ price: 1280 }, { sequence: 1, observedAt: Date.now() });
</script>
```

`createWidget(host, scene, options)` offers the same thing without a custom element: `update`, `setConnection`, `getState`, `toSvg` and `destroy`. In React, call it in an effect and return `destroy`.

- Updates are merged into at most 30 redraws a second (`maxFramesPerSecond`), and only the newest data is kept.
- An update with a `sequence` that is not newer than the last one is refused and counted in `outOfOrder`.
- `connectFeed(widget, feed)` wires up a source you write, such as a WebSocket. Reconnecting and authentication stay with the host.
- Each widget gets its own ids and shadow root, so several can share a page. `destroy()`, or removing the element, clears its timers and data.

`examples/widget-host/index.html` runs two widgets on a made-up feed outside the app. Build first, then serve the repository root with any static server.

## Limits

- Scripts, event handlers, embedded HTML, SVG animation and anything loaded from the network are removed from the SVG when it is opened, and the studio lists what was removed. Links (`<a>`) are removed with their contents.
- Showing equipment status is not controlling it: a widget has no way to send anything back.
