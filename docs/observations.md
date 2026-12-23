# Equipment observations on a drawing (`?view=observations`)

The drawing shows the latest value, its time and its state beside each piece of equipment. Selecting one opens the picture the value was read from, next to the previous observation, and lets you ask for a new picture. It watches equipment; it has no control over valves or motors.

**See an example** opens `public/demos/observation-plant.svg` with made-up observations and pictures. The robot is a fake that runs in the tab, so its values are made up on your own drawing too; the header then says *Made-up data*. No robot, sensor or reading model is connected.

## Equipment and links

- Equipment is known by its ledger ID. Names may repeat.
- A link ties a part of the drawing to one ID. Replacing the drawing turns links into candidates, which show no value until someone confirms them.
- Each link has a revision, and each drawing a digest. An observation made under another one is listed under *Kept out of the current state* and never shown as the current value.

## States

A value is *Normal* only when it is readable, in the ledger's unit, within limits and fresh. Otherwise the reason is shown: no value, unreadable, wrong unit, below or above the limit, out of date, time unknown, picture from another time, two values at once, feed lost, not observed, or link not confirmed. Units are never converted. The unit and limit check is `evaluateBinding` from the [widgets](widgets.md).

The newest capture time wins, whatever the order of arrival. An observation whose clock can't be trusted is used only when there is no other.

## Requests

Requests are [runs](runs.md). *Not acknowledged* means nobody knows whether the request arrived: **Send again** uses the same ID, so a robot that has it does not take the picture twice. *Accepted, connection lost* means the result is still to come: **Reconnect** picks it up. *Not done* is the robot's own answer. While a request is open, the same picture can't be asked for again.

To connect a robot, implement `Robot` in `src/observations/observation.ts`: a `Runner` plus `refuses`, which says why an ID or a kind of picture is not possible. The adapter finds the equipment on its own map from the ID; positions in the drawing are not sent.

## Snapshots and files

**Snapshot** freezes the drawing, links, values, pictures and request states. New data does not change it, and a file whose snapshot was edited is refused. It can be saved alone for sharing. **Save** writes everything; nothing is kept in browser storage. The stream keeps the last 5,000 observations.

## Embed

`npm run build:embed` also writes `dist-embed/astra-observations.js`.

```js
import { mountObservations, parseObservationDocument } from './astra-observations.js';
const file = await (await fetch('plant.observations.json')).json();
const view = mountObservations(host, parseObservationDocument(file.document), ({ next, lost }) => {
  const feed = openYourFeed(next, lost);
  return () => feed.close();
}, { words: { ok: 'Normal', stale: 'Out of date' } });
view.destroy(); // unsubscribes, clears timers, removes the drawing
```

Each call has its own ids, data and subscription.

## Not included

Several robots, patrol planning, measuring how accurate a reading model is, and a server route: this screen works in the browser only.
