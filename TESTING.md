# Test pass (Resolve Studio 21)

Use a scratch project, never the working one. Output to a scratch folder (e.g. `~/Desktop/bex-tests`),
not iCloud/OneDrive. Short timelines (5-10 s) keep renders quick.

## Scratch project setup
Bin `Tests` with timelines:
1. `T_subs` - V1 clip, V2 graphic, V3 named `subs` with a visible Text+ title.
2. `T_nosubs_track` - V1 only (no `subs` track).
3. `T_captions` - V3 named `subs` holding a compound/adjustment clip.
4. `T_markers` - two markers with durations, plus an In/Out range.
5. `T_builtin` - Resolve built-in subtitles on the subtitle track.

## Checks (look at the rendered files)
| # | Setup | Expect |
|---|-------|--------|
| 1 | Render, Subs + clean, Video track, Whole, `T_subs` | `_Subs` shows title, the clean file does not; V3 is back ON afterwards |
| 2 | Same, but with V3 manually OFF to start | Both come out without the title; V3 still OFF afterwards |
| 3 | Add to queue, Subs + clean, `T_subs` | Only `_Subs` queued; Activity says the clean file was left out |
| 4 | Render, Subs + clean, `T_nosubs_track` | Both files identical; "No subtitle track found" note shown |
| 5 | Render, Subs + clean, `T_captions` | Clean file has no captions clip |
| 6 | Range = In to out, `T_markers` | File length matches the marked range |
| 7 | Range = Markers, tick both markers | One file per marker, named after it, right length |
| 8 | Subtitles = Built-in, Burn into video, `T_builtin` | `_Subs` has subtitles, clean file none, no track toggling |
| 9 | Two batches, different destinations | Files land in the right folders; Subfolder option works |
| 10 | Rename a filename so two clash | Blocked before anything is queued |
| 11 | Render 4 timelines in one run | All render; every timeline's tracks, the current timeline and page are as before |
| 12 | Quit/reopen the plugin | Batches, preset, options come back |

Also confirm: the old Deliver-queue jobs from earlier runs are NOT re-rendered by the plugin.
Record anything that behaves differently from NOTES.md in NOTES.md with the Resolve version.

## 2.1.0 checks
| # | Setup | Expect |
|---|-------|--------|
| 13 | Range = Markers on a 23.976 timeline with a marker at the very start | Files start on the marker frame; first marker is its full length; no CHECK lines |
| 14 | A timeline whose `subs` track has no clips, Subtitles ticked, Also export clean ticked | Row shows "V3 empty"; one clean file only |
| 15 | Tick markers, press Reload | Ticks and track tweaks are still there |
| 16 | Render 3 timelines, Subs + clean | Two render passes in the log; row bars and bottom-bar ETA move; all tracks restored |
| 17 | Set a different preset on one bin | That bin's files use it; others use the top preset |
| 18 | Filename template `{bin}_{timeline}_{date}`, rename one row by hand | Template names everywhere except the renamed row |
| 19 | Save a setup, change things, load it | Everything returns; ⌘Z undoes the load |
| 20 | Close and reopen the plugin on a big project | Bin list appears at once; log says it was checked for changes |
| 21 | After a render | Notification appears; clicking it or "Open folder" opens the output folder; log ends with "Output check" |
| 22 | Set a different preset on one timeline (Preset column), render its bin | That timeline's files use it; the others use the bin's preset; reopening the plugin keeps the choice |
| 23 | Subtitles unticked, Render `T_subs` with V3 on | One file, named just the timeline name, no title visible; V3 back ON afterwards. Ticking Subtitles shows its options again |
| 24 | Quit and reopen the plugin in a project it has opened before | Splash shows about 2 s then fades; clicking it skips sooner |
| 25 | Render 3 timelines with Subtitles + Also export clean; press Stop during the clean pass | Resolve stops; no subtitled pass; Deliver queue has none of this run's unfinished jobs; V3 back ON; rows say Stopped; bottom bar "Stopped · …" |
| 26 | Untick Subtitles, then tick it with Also export clean, then Range = Markers with 2 markers picked | Filename column: nothing extra, then `+ _Subs`, then `_<marker> + 3 more`; hover lists every file |
| 27 | Publish a GitHub release newer than the installed version, then reopen the plugin | "Update to x.y.z" by the version within ~5 s; dialog shows notes and the right `cd … && git pull && ./install.sh` |
