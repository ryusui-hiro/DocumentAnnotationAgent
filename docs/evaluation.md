# Robot condition tests (`?view=evaluation`)

Open an SVG, say which parts are objects, obstacles and targets, and choose which conditions vary: position, turn and height. The combinations become variants, a limited number of them runs at a time, and two results can be compared.

- **Conditions.** One `spec` object holds the fixed conditions (drawing, scale, robot, policy, tolerance, position noise, seed, parts) and the changed ones. The same object is shown, saved and sent in the run manifest.
- **Results stay apart.** *Can't be set up* (overlap, off the table, target taken, unknown height; never run), *Run error*, *Not met*, *Passed* and *Unfinished* (not run, running, stopped, result unknown, log with gaps). Every count is out of all variants, whatever the list is filtered to.
- **Changing the drawing or a fixed condition** starts a new count. Past runs move to *Earlier runs* and open with the drawing and values they were made with.
- **Limits.** Up to 100 variants, 5–50 runs per start and 1–4 at the same time; a request for more variants is refused, not cut short. *Stop all* keeps the finished results, and the rest can be started again. The number of records per second sets how much is stored.
- **Reconnect and run again.** Reconnecting continues the same run. *Run again* makes a new one.
- **Comparison.** Changed conditions, reason, distance from the target and observed events are listed side by side. Selecting a reason or an event moves both drawings to that moment; a cross marks where it failed.
- **Suggestions** are half way between a passed and a failed variant that differ in one value. This is a rule, not a model; no model is connected. An added suggestion keeps the two run ids it came from.
- **Generated video quality** and **real robot result** are listed separately with no value. Nothing here measures them.

The robot is the point gripper described in [storyboard.md](storyboard.md): rigid-body physics with a simplified gripper, not a validated robot model. *Goes to taught places* returns to where objects stood in the drawing, so it can miss or take the wrong object. *Follows the object* uses the position of each object by id.

## Measured with Blender 5.2.2 LTS

The example (20 variants, taught places, carried 60 mm high, tolerance 8 mm). Distance of `cup-a` from the target at the end:

| `cup-a` down (mm) | `post-bottom` 0 | −10 | −20 | −30 |
| --- | --- | --- | --- | --- |
| 0 | passed, 0.03 | passed, 0.03 | dropped, 178.74 | dropped, 177.24 |
| −5 | passed, 5.01 | passed, 5.01 | passed, 5.01 | dropped, 175.53 |
| −10 | off target, 10.01 | off target, 10.01 | off target, 10.01 | dropped, 180.13 |
| −15 | missed | missed | missed | missed |
| −20 | can't be set up: overlaps `bin` | | | |

The fake gives the same categories for this example, but not the same resting places after a drop: only Bullet computes how a cup falls. CI uses the fake; the test against Blender is reported as skipped where Blender is missing.
