# Floor plans and robot routes

Open `?view=floor`, open an SVG floor plan and:

1. **Match points**: click a point in the drawing and enter where it is on the real floor. Two points give a scale, three or more give an error to check. The page names the usual mistakes: too few points, points in one place, a reversed axis, a unit that disagrees with a measured distance, points that contradict each other. Only *no third point* still allows planning.
2. **Areas**: click two corners for a wall, a keep-out area or an unknown area. Positions are stored in drawing units, so zoom, rotation and scrolling of the view never move them. A change to the calibration or to a layout that has been planned makes a new version.
3. **Plan routes** runs every layout with the same start, goal and robot. The result is one of *path found*, *no path*, *crosses an unknown area*, *collision at start or goal*, *drive not supported*. The robot's outline is drawn along the path. After an edit, older results stay visible as *before your changes*.

**Map** downloads `map` and `keepout_mask` as PGM + YAML for a Nav2 map server. The calibration's rotation goes into the cells and the YAML yaw is always 0, because a costmap ignores a rotated origin. Pixel values and thresholds are chosen so that unknown cells are read back as unknown.

**Save** writes the drawing, calibration, layouts and past results to one JSON file.

## Limits

- The planner in this page is a fake for trying the screen: a grid search that keeps a circle around the robot clear. It is not Nav2, and a path here does not mean a robot can drive it.
- Not connected yet: a Nav2 or MoveIt simulation. The exported files follow the rotated example in issue #74 and are read back in tests with map_server's rule, but no Nav2 installation has loaded them.
- Everything not marked is taken as free floor. Mark what you do not know as *Unknown*.
- AI does not propose areas.
