# Runs and scenario tests

`src/runs/` is the shared part of every screen that sends a plan to something outside the page (a fake, a simulator, a recording).

- `runs.ts`: `RunBook` starts, stops and reattaches runs through a `Runner` adapter. A run keeps a copy of its input, a SHA-256 digest of it and the versions it was made from. Events are filed by run id and sequence number: repeats, other runs' events and anything after the end change nothing, a late event fills its gap, and gaps make the result partial. A lost connection or silence is *Result unknown*, neither success nor failure. Reattaching never starts a second run. `resend` sends a run that may never have arrived again under its own id.
- `readRunFile` / `writeRunFile`: one JSON file with the document and its runs. A run whose input no longer matches its digest is refused. Nothing is kept in browser storage.
- `SvgStage.tsx`: a cleaned SVG (the sanitizer from `src/widgets/`) with selectable parts and an overlay in drawing units.
- `createFakeRunner`: a deterministic runner in the tab, with faults for tests: lost messages, repeats, a cut connection, silence.

To connect a real runner, implement `Runner`. `start` with a known run id must reattach, and `cancel` is only a request: the run counts as stopped when the runner says so.

## Scenario tests (`?view=scenarios`)

Open an SVG, choose the tool path and enter the scale, then add cases. Selecting a part of the drawing makes it the place where a fault starts; when the path crosses it more than once, the pass has to be chosen. Each case has its own expected result. Two runs are compared at the same virtual time: position, input, state and function/PC.

The runner in this page is a small deterministic model of a tool on a path, one distance sensor and a control loop. It is **not** a CPU emulator: function names and addresses are fixture values, and virtual time says nothing about real execution time. Renode is not connected.
