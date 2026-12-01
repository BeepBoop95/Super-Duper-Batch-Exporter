# Changelog

## 2.3.0 (2026-12-01)

- **Stop:** while rendering, Render turns into Stop (⌘.). Stops Resolve's render, skips what hasn't
  started, removes this run's unrendered jobs from Resolve's queue, restores tracks; rows say Stopped.
- **Full output names:** the Filename column shows what's added in grey (`+ _Subs`, `_Hero + 3 more`);
  hover lists every file the row writes.
- **Subtitles column** (was Subs) says Off, On or On + clean instead of a track number; No track and
  Empty in orange. The track it found is in the tooltip.
- **Update notice:** on launch the plugin checks GitHub's latest release; if it's newer, "Update to x.y.z"
  appears by the version with what's new and the exact install command (install.sh now records where
  the repo lives).
- Run summary in the bottom bar after a render ("12 rendered · 4 min 12 s"), orange if anything needs a look.
- Shortcuts: ⌘R render, ⌘. stop, ⌘F search, Esc skips the splash.
- Contrast: muted text raised to at least 5.5:1; Render/Choose buttons a shade deeper so white labels
  pass WCAG AA (4.9:1). Checked with axe-core: no contrast failures.
- Reduce motion: progress bars no longer slide and the splash no longer fades.
- The Status column only takes room once something is rendering.

## 2.2.2 (2026-12-01)

- Version number shown next to the title, in the corner of the splash screen, and at the top of Activity.

## 2.2.1 (2026-12-01)

- The splash screen shows on every launch again (the saved bin list from 2.1.0 had been skipping it). It
  stays at least about 2 seconds, fades out, and can be clicked to skip. With a saved bin list it steps
  aside after 6 seconds at most while the check for changes carries on in the bottom bar.

## 2.2.0 (2026-12-01)

- Render preset per timeline: a Preset column in the timeline list. Each timeline uses its own preset if
  set (shown in pink), else the Bin preset, else the Master preset (shown in grey). Saved per
  project and in setups; undo covers it; `{preset}` in filename templates follows it.
- The toolbar preset is now labelled "Master preset" and the per-bin one "Bin preset".
- Subtitles are now a single tick box, off by default. Off: one clean file per timeline, named without a
  suffix (no more `_NoSubs`), and the subtitle options are hidden. On: the source, track names and
  "Also export clean" appear, and subtitled files get `_Subs`. Replaces the Versions row and the
  No-subs suffix. Saved settings and setups carry over (Both = ticked with Also export clean).

## 2.1.0 (2026-12-01)

Fixes
- Marker exports no longer start a frame early on 23.976 / 29.97 / 59.94 timelines (Resolve reports the
  start frame one low there; the first marker also lost a frame). Raw values go to `batch-export.log`.
- Reload keeps marker picks, hand-edited track settings, row ticks and renamed filenames.
- A timeline whose subtitle track is empty (e.g. a 1X1 cut) exports one file instead of two identical ones,
  with a note in the issues list and "V3 empty" on its row.
- `install.sh` uses `rsync --delete`, so files removed from the plugin are removed from the installed copy.

Polish
- Render progress: a bar and percentage per row, plus "Rendering 3 of 10 · 42% · about 3 min left".
- Undo / redo for ticks (bins, timelines, markers, track tweaks) with ⌘Z / ⇧⌘Z. Option-click a bin's box
  to tick or untick it with every bin inside it.

Speed
- Opens at once: each project's bin list is saved and shown immediately, then checked against Resolve
  in the background. Timeline tracks/markers are read only for the bins on screen or ticked.
- Render runs in two passes across all timelines (all no-subs, then all with-subs) instead of two per
  timeline, then restores every timeline's tracks.

Workflow
- Preset per bin ("Same as top" by default), so mixed formats go out in one run.
- Filename template in Options: `{timeline}` `{bin}` `{project}` `{date}` `{preset}`. Rows renamed by hand keep their name.
- Saved setups (toolbar): save, update, load and delete whole configurations; works across projects with the same bins.
- Mac notification when an export finishes (click to open the folder) and an "Open folder" button.
- Output check after rendering: each file's length (to the frame) and size are read from its header and
  compared with what was asked for; mismatches are logged as CHECK lines and the row shows "Done – check".
- Search box for bins and timelines.

Look
- '80s splash screen with loading progress and film grain; synthwave theme across the app.
- Bin list in the sidebar replaces the + / − batch buttons; larger destination box with a pink Choose button.
- Bin choices are saved per project.

## 2.0.0 (in progress)

- Engine (`plugin/engine.js`): port of the v1.5 export logic to the Workflow Integration JS API, built on
  the confirmed behaviour in NOTES.md. No temporary timelines.
  - No-subs / subs versions switch the subtitle track on the real timeline only while the job renders
    (Edit page, verified by read-back), poll `GetRenderJobStatus`, and always restore tracks, timeline and page.
  - Queue-only leaves out jobs that need a track switched (Resolve reads track state at render time).
  - Retries `AddRenderJob`, waits for timeline/page changes to settle, checks finished files for a missing `moov` box.
- Settings are saved in the plugin's data folder; first run imports `~/.resolve_batch_export.json`.
- Tests: `node --test test/*.test.js` runs the engine against a fake Resolve that models the real page/track behaviour.
- Not yet run inside Resolve. See "Test pass" in PLAN.md.
