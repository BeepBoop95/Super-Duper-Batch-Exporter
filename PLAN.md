# Plan

Work through these in order. After each task, summarise what you found or built for the
user and wait for their go-ahead before starting the next one.

---

## Task 1: Make the no-subtitle version without temporary timelines

Do this first, because the answer shapes the plugin's architecture and UI (for example,
whether "Add to queue" can include no-subtitle exports at all).

### Test setup
In a scratch project, make a short timeline (10 seconds is plenty) with:
- a video clip or a solid generator on V1
- a top video track named `subs` holding a Text+ title that reads `SUBTITLE TEST`

To check a render, grab a frame (if `ffmpeg` is available:
`ffmpeg -ss 2 -i <file> -frames:v 1 frame.png`) and look at the image. If you can't
inspect it, ask the user to check.

### Experiments
**E1. Does a queued job capture track state when it's queued?**
Disable `subs`, call `AddRenderJob()`, then immediately re-enable `subs`. Render the job.
If `SUBTITLE TEST` is absent, the job captured the state at queue time. That's the best
outcome: switch the track, queue the job, restore right away. No temp timelines, no
waiting, and "Add to queue" works for everything.

**E2. If not, switch tracks only while that job renders.**
Disable `subs`, call `AddRenderJob()`, then `StartRendering([jobId])`. Poll
`GetRenderJobStatus(jobId)` until `JobStatus` is `Complete`, `Failed` or `Cancelled`.
Don't rely on `IsRenderingInProgress()`; that's the likely v1.2 bug. Restore the track in
`finally`. Confirm the output has no subtitle. In Electron this can run asynchronously, so
the UI keeps working and shows progress. The catch is that no-subtitle exports can't sit
in Resolve's queue waiting for later.

**E3. Look for a per-track option on the render itself.**
Check `Scripting/README.txt` and `GetRenderJobList()` output for any render setting or job
field that excludes a video track without touching the timeline. Unlikely, but check.

**E4. Workflow alternative (ask the user, don't decide).**
If the user's subtitle plugin can output to Resolve's built-in subtitle track, or export
an SRT that can be imported there, the "built-in" subtitle mode needs no track switching
at all: `ExportSubtitle` on or off. Put this to the user as an option with its tradeoffs,
such as the styling differences between built-in subtitles and their plugin's look.

**Also verify while you're set up:** the marker frame maths and the `GetMarkInOut` frame
base (render a marker range and an In/Out range from a timeline that starts at
01:00:00:00, and check the durations and start frames match), plus `ExportSubtitle` and
`SubtitleFormat`.

**Decision order:** E1 → E3 → E2 → temporary timeline (last resort only).
Write findings to `NOTES.md`, then recommend an approach to the user before moving on.

---

## Task 2: Plugin skeleton

1. Copy Blackmagic's sample Workflow Integration plugin from the Developer folder into
   `plugin/`. Prefer the sandboxed / context-isolated sample if there's a choice.
2. Adapt `manifest.xml`: id `com.batchexport.resolve`, name `Batch Export`, version `2.0.0`.
3. Get a minimal window running that lists the current project's timelines through the JS API.
4. For development, ask the user before symlinking `plugin/` into the
   `Workflow Integration Plugins` folder. Work out the fastest reload loop (restart Resolve,
   or reopen the plugin) and record it in `NOTES.md`, along with how to open Electron
   dev tools for errors.

---

## Task 3: Fresh UI

Design reference: Apple's pro apps (Final Cut Pro, Logic). Dark, calm, dense but readable.
It should sit naturally next to Resolve. The user saw and liked a mockup of this layout.

### Layout
- **Toolbar:** "Batch export" title, render preset dropdown, reload button (re-reads bins,
  timelines, track names and markers from Resolve).
- **Left sidebar:** batches, styled like Finder's sidebar, with `+` and `−` at the bottom.
  Selecting a batch shows its bin (dropdown, plus an include-sub-bins toggle) and destination
  (path plus a `Choose` button using the native folder dialog) above the timeline list.
- **Main list:** one row per timeline: tick box, timeline name, editable output filename,
  a pill showing the detected subtitle track (e.g. `V4`, a warning colour if none), and
  the marker count. Select-all tick box in the header. Each row shows its render status
  while exporting.
- **Right inspector** for the selected timeline, with a segmented control `Tracks | Markers`:
  - Tracks: one row per track, with `On` and `Subs` tick boxes.
  - Markers: one row per marker, with a tick box, colour dot, name, position and duration,
    plus select all.
  Replaces v1.4's two pop-up windows.
- **Export bar:** segmented controls for `Versions: No subs | Subs | Both`,
  `Subtitles: Built-in | Video track` (with a track-name field, or the built-in format
  dropdown, depending on the choice), and `Range: Whole | In to out | Markers`. Less-used
  options (match resolution, match frame rate, subfolders, filename suffixes) go behind
  an `Options` disclosure.
- **Bottom bar:** collapsible `Activity` log on the left, a summary in the middle
  ("4 exports from 2 timelines"), and on the right `Add to queue` (secondary) and `Render`
  (the only accent-coloured button).

### Style
- System font stack: `-apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif`.
- 8px spacing grid, hairline separators, about 6px corner radius on controls.
- One accent colour (macOS blue) for the primary button and selected states, everything
  else neutral grey.
- Sentence case everywhere, short labels, no emoji, no explanatory paragraphs in the UI.
- Keyboard: arrow keys move through timelines, Space toggles a row's tick box.
- The window must be resizable without breaking the layout.

Show the user the UI early (once it's laid out with dummy data) for feedback before
wiring everything up.

---

## Task 4: Wire up the logic

Port the behaviour of `reference/batch_export_v1.4.py` (feature list in `CLAUDE.md`), using
the no-subtitle approach chosen in Task 1. Store settings as JSON in the plugin's own data
folder, and migrate from `~/.resolve_batch_export.json` on first run.

## Task 5: Test pass with the user

Write a short checklist covering each feature and every combination of versions × subtitle
source × range. Go through it with the user, fix what fails, then update `CHANGELOG.md`
and tag 2.0.0.
