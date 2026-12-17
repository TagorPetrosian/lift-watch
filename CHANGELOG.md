# Changelog

Lift Watch follows [semantic versioning](https://semver.org/). The start screen shows the version and the build (commit) it is running.

## 1.1.0 (2026-12-17)

- **Lifters on this device.** Save a lifter with a name and height. Tapping a lifter fills in their height and their last composition. Tap the selected lifter again to go back to no lifter. Edit or delete with ✎, a right-click or a long-press. Changing Lifter height on the start screen updates the selected lifter. The viewer shows the lifter's name.
- **Saved compositions.** Keep favourite complexes per lifter with ☆ Save this, apply one with a tap and remove one with ×. This works without a lifter too.
- Everything stays in the browser's local storage, with no account and nothing uploaded. The last composition remembered by 1.0.0 is kept.

## 1.0.0 (2026-12-17)

The first stable release.

- **Composition instead of auto-detection.** On the start screen you enter what you lifted: 1–3 movements done in a row, repeated 1–5 times. The app remembers your last entry.
  - Snatch movements: snatch, power snatch, snatch pull, overhead squat.
  - Clean movements: clean, power clean, clean pull, front squat, dip, split jerk, push / power jerk.
  - Snatches and cleans start from the floor, from the hang below the knee, from the hang above the knee, or from the hip.
  - Snatch and clean movements can't be mixed. A front squat, dip or jerk needs the bar on the shoulders, and an overhead squat needs it overhead.
- **Analysis follows the composition.** Each movement is found in order and graded as entered. Warnings appear when the video doesn't match the entry: start height, power vs squat catch, split vs push / power jerk, the bar going overhead during a dip, a movement not found, and hands barely visible to the pose model.
- **More robust tracking.**
  - The catch is the lowest hip point after the hips' highest point. The bar no longer has to read as overhead.
  - Lift-off is found by searching backward from the start of the fast drive.
  - Frames where torso + thigh + shin length jumps are dropped as tracking errors.
  - The start-height warning is skipped when the hands are barely visible.
- **Version shown on the start screen**, next to the build.

## Before 1.0.0

Development versions (0.x): in-browser pose analysis, bar path, speed, joint angles, phases and scored checks, automatic lift detection, the phone layout, the disclaimer and the `?debug` log.
