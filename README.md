# Lift Watch

Local video analysis for the Olympic lifts: **snatch and clean & jerk**. The analysis code also supports push press and strict press, but those are hidden from the exercise menu for now; add their `<option>`s back in `index.html` to show them. Import a side-view video and get bar path, bar speed, joint angles, rep and phase detection, and scored form checks, all overlaid on the video.

**Why Olympic lifting?** The app focuses on the snatch and clean & jerk because that's where my own training background is, so those are the lifts I can judge the checks for. Other lifts and sports are very welcome: if you want to improve the existing checks or add new exercises, open an issue or a pull request.

Everything runs in your browser on your machine. MediaPipe Pose runs through WebAssembly/WebGPU, and the model files are served from `public/`, so nothing is uploaded.

**Live:** https://tagorpetrosian.github.io/lift-watch/ (deployed by GitHub Actions on every push to `main`).

> **Disclaimer:** Lift Watch is for personal, non-commercial, informational and educational use only. It is a training aid that supports a qualified weightlifting coach. It does not replace one. It is not medical, physiotherapy or professional coaching advice. Its measurements, scores and cues are automated estimates from a single video. They can be inaccurate or incomplete, and many limits are the app's own estimates rather than established standards (see [Technique checks and sources](#technique-checks-and-sources)). Have a coach review your technique before you change your training based on its output. Weightlifting carries a risk of injury: consult a medical professional before starting or changing a training programme, and stop if you feel pain. The software is provided "as is", without warranty of any kind (see [LICENSE](LICENSE)). You use it at your own risk, and to the fullest extent permitted by law the authors are not liable for any injury, loss or damage arising from its use or from reliance on its output.

## Run

```bash
npm install      # also copies the MediaPipe wasm and downloads the pose models (~46 MB, one time)
npm run dev      # open the printed http://localhost:5173
```

If the model download failed, run `npm run setup` again.

**On a phone:** run `npm run dev -- --host` and open the printed Network address on a phone on the same Wi-Fi. On phones the video takes the top half (⤢ makes it bigger). Score, phases and the cue stay pinned underneath, and you swipe sideways between the Bar, Checks, Live and Numbers cards. Phones default to the Full pose model because Heavy is slow there.

## Filming tips
- Film from the side (90°) with the camera at hip height and held still.
- The whole body, the feet and the bar at lockout must stay in frame.
- Enter the lifter's height. It sets the pixel-to-cm scale for distances and speed.
- For snatch and clean & jerk, keep the floor and the plates in frame. Use 60 fps footage if you have it.

## How it works
1. **Pose tracking** ([src/pose.ts](src/pose.ts)): seeks through the video at the chosen rate and runs MediaPipe Pose Landmarker on every frame.
2. **Analysis** ([src/analysis.ts](src/analysis.ts)):
   - Picks the body side nearest the camera and the direction the lifter faces.
   - Fills gaps and smooths each joint over time (Gaussian smoothing).
   - Estimates the bar position from the wrist and knuckles.
   - Gets the scale from heel-to-nose ≈ 88% of height.
   - Finds reps from when the bar goes overhead, then runs the detector for the chosen exercise (`detectPress`, `detectSnatch`, `detectCleanJerk`).
   - Computes metrics and pass/warn/fail checks per rep. Each check's thresholds are next to it in its detector.
   - Phases per exercise:
     - Press: dip → press → lockout → lower.
     - Snatch: pull 1 → pull 2 → turnover → recover → lower.
     - Clean & jerk: pull 1 → pull 2 → catch → stand → dip → drive → receive → recover → lower.
     - If a clean & jerk clip starts with the bar already in the rack, only the jerk is analysed.
   - Variants are detected per rep, with no extra menu items. Each rep gets its own title and phases:
     - Hang: the bar starts above the floor (below the hips). The rep shows hang → pull 2 → …, with no pull 1 unless the hang starts below the knee. The hang level (below the knee, the knee, mid-thigh, the hip) comes from where the bar is when the upward pull starts.
     - Power: the hip joint is at least 6 cm above the knee joint at the bottom of the catch, which approximates "hip crease above the top of the knee". Otherwise the rep is a squat catch.
     - With Clean & jerk selected, a rep can be a clean & jerk, a clean only (pull 1 → pull 2 → catch → stand → lower) or a jerk only.
     - Grading follows the variant:
       - Hang starts skip the floor-only checks (bar over the balls of the feet, arms vertical, bar moving toward you). They are graded on the hang position instead: shoulders over the bar, balance over the feet, and arms long until full extension.
       - Power catches add "sit into the catch" (no stiff-legged landing) and, for the snatch, "torso upright in the catch". Catch depth itself is never failed, because it is what makes the lift a power lift.
       - Elite reference numbers (bar height, drop, bar shift) come from competition snatches, so they are shown only for floor squat snatches.
       - The motionless finish is at most a warning. It is skipped when the clip doesn't show the lifter standing.
   - Handheld footage: the floor line and the scale are measured per frame, from the feet and from torso, thigh and shin lengths. That way detection survives a phone that follows the lifter or zooms. Horizontal checks (bar path, balance) are still most reliable from a tripod, side-on, at hip height.
   - `npm test` also runs any pose tracks saved in `tests/tracks/` (git-ignored, for your own clips).
   - The phase markers come from bar height, hip height and hip/knee extension:
     - Lift-off: last frame where the bar is at its lowest point.
     - Knee pass: bar rises above the knee.
     - Full extension: hip plus knee angle peaks.
     - Catch: lowest hip position.
     - Standing: hips back near standing height.
3. **Render** ([src/render.ts](src/render.ts), [src/main.ts](src/main.ts)): draws the overlay and the dashboard in sync with playback. A check shows "waiting" until its phase has happened.

Keys: `Space` play/pause, `←/→` step one frame. Click the chart to seek, or click a rep card or phase tab to jump to it. You can export per-rep JSON or per-frame CSV.

`npm test` runs every exercise on synthetic lifts made by a small 2D body model ([scripts/selftest.ts](scripts/selftest.ts)).

## Technique checks and sources
Tap any check in the app to see why it matters, its pass/warn limits and its sources. All references are in [src/sources.ts](src/sources.ts).

**Show this moment** jumps the video to the frame the check was measured on and pauses there:
- For a single-moment check, that is the moment itself, such as lift-off for "bar over balls of the feet" or the bottom of the dip for dip depth.
- For a check across a stretch of time, it is the worst frame, such as the furthest bar drift or the deepest torso lean.

The rep numbers work the same way: tap one to jump to its moment. The JSON export includes `measured_at_s` for each check.

Each check is labelled with where its **limit** comes from:
- **Research:** derived from measured data, such as Lake 2014 for push-press dip depth, and Garhammer/Musser 2014 for the bar moving back off the floor.
- **Competition rule:** from the IWF rules, such as no press-out and a motionless finish.
- **Coaching guideline:** a number stated by a coaching authority, such as the jerk dip of about 10% of height (Catalyst Athletics).
- **App estimate:** the principle is sourced, but the exact number is ours. Most limits fall here. Have a qualified coach review them before you rely on the scores.

Where elite reference values exist, they are shown under the rep numbers: Nagao et al. 2019 for peak speed, bar height, drop into the catch and the bar's travel back, and Musser et al. 2014 for the bar shift off the floor.

## Limitations
- The bar position is estimated from the hand (wrist and knuckles), not from detecting the barbell itself.
- "Low back arch" is a proxy: it measures how far the hips move forward of the shoulder–ankle line.
- Absolute distances depend on the height you enter and on how square to the side the camera is.

## TODO
- [ ] After testing, delete `public/dev-tracks/`. It holds local copies of personal test videos and pose tracks, used only by the dev server. It is not in git, but `npm run build` copies it into `dist/`. The originals stay in `tests/videos/` and `tests/tracks/`.
- [ ] Hosting: GitHub Pages' free tier has a soft limit of about 100 GB of traffic a month, roughly 4,000 first-time visitors at about 25 MB each. Before real traffic, either serve the model and WASM files from public CDNs or move to Cloudflare Pages (no bandwidth cap, 25 MB file limit).
- [ ] Domain: to drop the account name from the address, buy a custom domain or use a GitHub organisation, e.g. `liftwatch.github.io`. A custom domain also means building with `--base=/` instead of `--base=/lift-watch/`.

## License
The code is [MIT](LICENSE).

The deployed site also serves files that `npm install` downloads. These are not part of this repository and keep their own Apache 2.0 license:
- the MediaPipe pose models
- the MediaPipe WASM runtime from `@mediapipe/tasks-vision`

The technique sources linked in the app belong to their authors. The app only links to them.
