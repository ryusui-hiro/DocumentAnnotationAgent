# Robot storyboard (`?view=storyboard`)

Three drawings go in: what is on the table now, the finished state and, when there is one, the work instruction. Work cards come out, can be edited, and are tried on a fake or in Blender. Planned and observed positions are compared by part id.

- **Candidates.** A part is an element with the same id in both drawings that has moved. A numbered line of the instruction that names it becomes the card's evidence; sizes and masses are read only from lines that state them. The provider in this page follows fixed rules. No model is connected, and the card quality of a real model has not been measured.
- **Unknown stays unknown.** Every height and mass shows where it came from: document, estimate, entered or unknown. A card whose part has no height can't run. Mass without a source is an estimate from the volume at 0.6 g/cm³.
- **Dry run.** The table names what stops a card: part used twice, not found, circular order, no completion condition, target taken, action not supported. Start conditions and open questions in words are shown as needing a person; no runner checks them.
- **Results.** *Can't run* (never sent), *Run, not confirmed* (moved as planned, but the completion condition needs a person's eyes, or the log has gaps), *Done* and *Failed* are separate.
- **Versions.** An edit after a run makes the next plan version. A result is marked as belonging to earlier conditions when the plan, a drawing, the observation or the scale differs. Candidates that arrive after such a change are not used, and new candidates never replace fields a person set.
- **Run and operation ids.** Each operation id starts with its run id. Sending or reconnecting uses the same run id and never repeats the movement; *Try* always makes a new one.
- **Saving** writes one JSON file with drawings, cards and runs, after checking that it opens again.

Drawings are SVG. Convert a PDF instruction to SVG first.

## Tabletop simulation with Blender

`src/runs/tabletop.ts` is the contract: objects, obstacles, a point gripper and up to 10 pick-and-place operations, in millimetres. Two runners take it:

- **Fake** (in the page, used in CI): the same movements without physics. A bump is a drop.
- **Blender** (local API only): `server/blenderSimulation.ts` starts the installed Blender headless with the fixed script `server/blender/tabletop.py`, which reads the positions back from Bullet after every step.

This is rigid-body physics with a simplified gripper: a breakable joint at one point that takes the nearest object within reach. There are no fingers, no arm, no arm collisions and no control loop, and friction is a fixed 0.5. **It is not a validated model of any robot, and passing here says nothing about a real one.**

The scene is checked field by field and unknown fields are refused; it holds numbers and ids, never code. The API answers only requests addressed to this computer, runs at most 4 simulations at once, stops one after 60 seconds, keeps results in memory for 30 minutes, gives Blender no API keys, and removes its temporary files. Set `BLENDER_BIN` to choose the program or `SIMULATION_DISABLED=true` to turn it off. Without Blender the choice is disabled. Nothing is downloaded or installed.

Measured with Blender 5.2.2 LTS on an Apple silicon Mac, with the example (three parts, tray wall 8 mm):

| Part | Planned x, y (mm) | Observed x, y (mm) | Off by |
| --- | --- | --- | --- |
| A-101 | 325, −105 | 324.997, −105.001 | 0.003 mm |
| B-202 | 405, −105 | 405.007, −105.007 | 0.010 mm |
| C-303 | 365, −185 | 364.990, −185.000 | 0.010 mm |

14.5 simulated seconds took 0.6 s, and two runs of the same scene gave identical output on this machine. The small errors only show that the ideal gripper lets go cleanly. In `server/blenderSimulation.test.ts` a 100 mm wall in the way breaks the hold and the part comes to rest at x = 18.7 mm instead of 150 mm.

`npm test` runs the physics only where Blender is installed; elsewhere that one test is reported as skipped, and a stand-in program covers the limits and failures.
