# Robot sketches

Open `?view=sketch` and pick a recording or open an image. Nothing here needs an API key, a GPU or a robot.

- **Draw** a box, a point or an arrow. An arrow says what moves where. Positions are stored in the pixels of the image, so zoom, mirroring and rotation never change them.
- **Suggest** adds proposals beside the plan. *Apply* works only while the proposal fits the plan and image it was made for and does not touch your own edits; *Make another plan* turns it into plan B on the same image.
- **Try and compare** runs every plan that lacks nothing. **Run** sends one plan to the executor.
- **Send to inspection** hands one marked place to another application. There is no action.
- **History** goes through everything that happened and shows the plan as it was.

The two recordings are drawings made by `scripts/create-sketch-demos.mjs`, not camera footage. One of their images is missing on purpose: the page names it and shows no other image in its place.

## What belongs together

A plan stays on its own image. A newer image is announced and changes nothing until you choose *Plan on this image*. A result belongs to a plan only while the SHA-256 of everything it ran with is the same: image, calibration, background layout, plan version, way of running and executor. Zoom, scrolling and screen resolution are not part of it. Laying out the background again (`displayAssetRevision`) asks you to check the positions.

A patch (`sketch.patch.request`) is applied when session, plan, image id and hash, and plan version match. Otherwise it is kept as an old proposal. Undo returns to the earlier version with its number; a new edit gets a new number.

What a plan lacks depends on how it runs. *Robot coordinates* (`cartesian-intent`) needs depth, camera intrinsics, camera pose and robot frame; a missing depth is never guessed. *Model actions* (`policy-native-action`) needs a matching robot, environment, image size, state size, units, normalization and action shape instead. Frames with `is_action: false` are dropped, including their zero action.

## Runs

Runs use the shared `RunBook` (see [runs.md](runs.md)). *Stop requested*, *Stopping* (accepted by the executor), *Stopped* (confirmed) and *Result unknown* are separate. Stop is a request, not a safety function. A result that arrives before the stop is kept. Reconnecting asks about the same run and never sends it again; the same key with other content is refused. *Details* has a list of executor faults to try.

The executor is a fake that moves along a straight line and reports a violation when the line enters a marked area. Its times are virtual. *Reachability* always says *Not evaluated*.

## Files

*Save* writes one JSON file: a list of images with hashes and whether each one is included, the images, the event log, the plans and the runs. Opening it works the plans out from the log again and refuses a file whose images or plans say something else. *SVG* saves one plan on its image; it opens here again without history and runs. Changes made to its shapes in a drawing program are not read back.

## In another page

`RobotSketchWorkspace` (`src/sketch/RobotSketchWorkspace.tsx`) is controlled: `session`, `observation`, `sketch`, `capabilities` and `executionSnapshot` go in; `onPatchRequest`, `onPlanRequest`, `onSimulationRequest`, `onExecuteRequest`, `onCancelRequest` and `onExportRequest` come out. The host decides what is stored, allowed and connected. `SketchHost` (`src/sketch/host.ts`) is the host the standalone page uses.

`mountRobotSketch(element, options)` (`src/sketch/mount.tsx`) mounts the same component without React in the host page. `connect(push)` subscribes to the host's state. `dispose()` releases the subscription and image URLs and stops no run. The mount is source in this repository, not a published package, and it follows the app's language setting.

## Not connected

- M1: a simulator, and rerunning it as a recipe with a fixed task, seed and versions.
- M2: PI0-LIBERO or any other model. The policy profile here is made up, and no model, dataset or licence of theirs was checked or used.
- M3: ROS, MoveIt, a controller or a real robot. A run that completes here says nothing about a real one.
- Live cameras: a host can push images, but this page opens no camera or stream.
- Rotation primitives, and measured usability or latency figures.
