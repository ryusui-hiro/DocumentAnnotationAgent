# Pen plotter (`?view=plotter`)

Puts the lines of an SVG in order, plans them in millimetres, runs the plan on a plotter adapter and compares what was reported with the plan. The only plotter in this page is a **fake** one that lives in the tab. No machine has been driven with it, and nothing here says how a real one would behave.

## The demo

1. Open `?view=plotter` and choose **See an example** (`public/demos/plotter-house.svg`, one colour, 120 × 80 mm).
2. **Plan**, then **Draw (fake)**. After a few seconds all five lines are completed, 375.4 mm.
3. Choose a **Fake fault** and draw again: planning fails, the connection drops, the plotter restarts, the pen jams, reports get lost, old reports arrive.

`public/demos/plotter-house.run.json` is a saved run of steps 1 and 2. Recorded environment: `fake-pen-plotter` version 1, headless Chromium 159 on macOS, 23 December 2026, no hardware, no server, no network beyond the page itself. `src/plotter.test.ts` runs its input again and gets the same reports.

## What the screen claims

- **Millimetres need a scale.** An SVG opens without one. Until the drawing width is entered, places are shown in drawing units only and there is no plan. The size written in an SVG is never taken as its size on paper.
- **Completed** means that the plotter reported the end of that line and no report is missing. A sent command, a lost connection or a run that merely ended leaves lines *Unknown*, *Partly drawn* or *Failed*.
- **Continue** keeps the job, the plan and the operation ids, and asks the plotter first what it has drawn. When it has no record of the job, nothing is sent. **Draw** always starts a new sheet.
- **Editing** never changes a plan or a run. Lines that were changed, moved, added or removed since the plan are marked, and the old plan stays visible under the new drawing. Lines drawn by a person are kept apart and never sent.
- **Largest offset** compares reported positions with the plan. It is not a measurement of ink on paper; there is no camera comparison yet.

The planner of the fake samples curves in the browser at about one drawing unit and rounds corners by less than that. Splitting curves and checking geometry properly belongs to document-svg. The fake ignores the speed except for its limit.

## Connecting a plotter

Implement `PlotterAdapter` in `src/plotter/plotter.ts` and pass it to `PlotterStudio` as `adapter`. It is the `Runner` of [runs.md](runs.md) plus `capabilities`, `plan` and `job` (what the machine knows about a job). Everything that crosses it is plain JSON, so the runtime can be a separate process; the page contains no driver. The adapter must not draw a stretch twice, and joint control, collision checks and force stay on its side.
