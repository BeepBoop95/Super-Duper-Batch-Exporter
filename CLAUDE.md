# Resolve Batch Export

A batch-export tool for DaVinci Resolve Studio. The user is a video producer who exports
many timelines at once. Different bins go to different destination folders, each timeline
can export with and without subtitles, and exports can cover the whole timeline, the
In/Out range, or chosen marker ranges.

It began as a Python script run from Resolve's Workspace > Scripts menu
(`reference/batch_export_v1.4.py`, a working reference for all behaviour). We are now
rebuilding it as a **Workflow Integration Plugin**: an Electron app loaded inside Resolve
Studio (Workspace > Workflow Integrations), mainly to get a clean, Apple-style UI.

**Start with `PLAN.md`.** It lists the first tasks, in order.

## Environment

- DaVinci Resolve **Studio 21** on **macOS**. Confirm the exact version (Resolve > About)
  and record it in `NOTES.md`.
- Workflow Integration Plugins are Studio-only. Resolve scans
  `/Library/Application Support/Blackmagic Design/DaVinci Resolve/Workflow Integration Plugins/`
  at startup and reads each plugin's `manifest.xml`. That's the system Library, so it
  needs admin rights.
- Official docs and the sample plugin: Resolve > Help > Documentation > Developer. Look for
  the `Workflow Integrations` folder (sample plugin, JS API notes) and
  `Scripting/README.txt` (full API reference). On macOS this is usually
  `/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/`.
  **Read these before writing plugin code.** Don't guess the manifest format, the JS
  bootstrapping, or method names.
- The plugin's JavaScript API mirrors the Python scripting API (same objects and methods).

## Verify, don't assume

Earlier versions were written without access to Resolve, so several API behaviours were
assumed and never confirmed (see "Unverified" below). You can check them directly. With
Preferences > System > General > External scripting using: **Local** enabled, Python can
drive Resolve from the terminal. Typical macOS setup (confirm against Scripting/README.txt):

```bash
export RESOLVE_SCRIPT_API="/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Scripting"
export RESOLVE_SCRIPT_LIB="/Applications/DaVinci Resolve/DaVinci Resolve.app/Contents/Libraries/Fusion/fusionscript.so"
export PYTHONPATH="$PYTHONPATH:$RESOLVE_SCRIPT_API/Modules/"
```

Rules for experiments:
- Work in a scratch project (or duplicated timelines), never the user's working timelines.
- Keep renders short (a few seconds via MarkIn/MarkOut) and write them to a scratch
  folder such as `~/Desktop/bex-tests`.
- Anything that changes timeline state (track enable, marks) must restore it in a
  `finally` block.
- Record every confirmed API fact in `NOTES.md` with the Resolve version, so nobody has to
  guess again.

## Working agreements

- Ask before installing anything into `/Library`, changing Resolve preferences, or
  deleting anything in a Resolve project.
- Leave `reference/batch_export_v1.4.py` untouched. It's the user's fallback.
- Version the plugin starting at **2.0.0** and keep `CHANGELOG.md` up to date.
- The user checks results in Resolve. When you need them to, say exactly what to click
  and what to look for.
- The user prefers polished, finished work and honest assessments over reassurance. If
  something is a limitation of Resolve's API, say so plainly.
- UI copy: sentence case, short labels, no explanatory paragraphs inside the UI.

## Features to carry over from v1.4

- **Batches:** a bin (optionally including sub-bins) mapped to a destination folder. There
  can be several batches, and they're saved between sessions.
- **Timeline list:** gathered from all batches, with a tick box per timeline plus select all,
  and an editable output filename (defaults to the timeline name; illegal characters become `_`).
- **Render preset** from `project.GetRenderPresetList()`. The preset supplies codec and bitrate.
- **Match each timeline's resolution** (`timelineResolutionWidth/Height` → `FormatWidth/Height`)
  and optionally its frame rate (`timelineFrameRate` → `FrameRate`).
- **Optional subfolder** per timeline inside the destination.
- **Versions:** without subtitles and/or with subtitles, each with a filename suffix
  (`_NoSubs`, `_Subs`).
- **Subtitle source:**
  - Resolve built-in subtitles: `ExportSubtitle` plus `SubtitleFormat` (`BurnIn`,
    `EmbeddedCaptions`, `SeparateFile`).
  - Or a custom video track found by name (default `subs, sub`, case-insensitive), which the
    user's subtitle plugin renders onto. It must be OFF in the no-subtitle version.
- **Per-timeline track settings:** for each track, whether it's included and whether it
  counts as a subtitle track. Settings can be copied to the other ticked timelines.
- **Range:** whole timeline, the In/Out range (`GetMarkInOut`), or chosen markers
  (`GetMarkers`, one file per marker, named after the marker, covering its duration).
- **Filename clash check** before anything is queued.
- **Queue only** or **queue and render**, plus per-job render status.
- **Settings migration:** v1.4 stored settings in `~/.resolve_batch_export.json`. Import the
  batches, preset, suffixes, subtitle settings, and marker picks from it on first run.

## Known problems and unverified assumptions

- **Open bug:** the `_NoSubs` export still showed the custom subtitles (reported on v1.3).
  v1.4 fixed one likely cause (old saved track settings overriding the name rule), but that
  fix is untested. v1.3/v1.4 render `_NoSubs` from a temporary duplicate timeline with the
  subtitle track disabled. The user finds this clunky; `PLAN.md` Task 1 is about replacing it.
- **Unverified on Resolve 21:**
  - Whether `AddRenderJob` captures track enable state at queue time or at render time.
  - Whether `GetMarkers` offsets plus `GetStartFrame()` match the frame numbers that
    `MarkIn`/`MarkOut` expect.
  - What frame base `GetMarkInOut` uses.
  - Whether `ExportSubtitle` and `SubtitleFormat` are accepted by `SetRenderSettings`.
  - Whether `DuplicateTimeline`, `GetIsTrackEnabled`, and `SetTrackEnable` behave as
    documented, including on subtitle tracks.
- v1.2 tried switching tracks on the original timeline, rendering, then restoring. It waited
  with `IsRenderingInProgress()`, which likely returned before the render had actually run,
  so tracks were restored too early. Poll `GetRenderJobStatus(jobId)` instead.
