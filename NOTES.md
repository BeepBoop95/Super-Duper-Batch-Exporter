# Confirmed API facts

All tested on DaVinci Resolve Studio **21.0.2.4**, macOS, via external Python scripting, in a
scratch project (`Batch_test`). Test media: 10 s 1920x1080 24 fps clip on V1, a full-frame red
clip on V2 named `subs` (red pixels in a rendered frame = the subs track was rendered).

## Track enable / disable

- **`Timeline.SetTrackEnable` only works on the Edit and Cut pages.** On the Deliver page it
  returns `True` but changes nothing (`GetIsTrackEnabled` still reports the old state).
  Reproduced for video and audio tracks.
- **`LoadRenderPreset` (and `SetRenderSettings`) switch Resolve to the Deliver page.** So the
  order "load preset, then toggle tracks" silently fails unless you call
  `resolve.OpenPage("edit")` first. This is a likely cause of the old "`_NoSubs` still shows
  subtitles" bug.
- **`AddRenderJob` also switches to the Deliver page**, so restoring a track right after
  queueing needs `OpenPage("edit")` again.
- Allow about 1 s after `OpenPage` before toggling; read the state back to confirm.

## Does a queued job capture track state? (E1) No.

Disable `subs` (on the Edit page, confirmed disabled), `AddRenderJob()`, re-enable `subs`
(confirmed enabled), render: output **contained** the red subs clip. The track state is read
**when the job renders**, not when it's queued. So a "no subtitles" job can't wait in the queue
with the track enabled and still come out clean.

## Render-level option to exclude a track (E3): none

No render setting or job field in `Scripting/README.txt` excludes a video track.

## Switch only while the job renders (E2): works

`OpenPage("edit")`, disable `subs`, `StartRendering([jobId])`, poll `GetRenderJobStatus(jobId)`
until `JobStatus` is `Complete` / `Failed` / `Cancelled`, then `OpenPage("edit")` and re-enable.
Output had no subs clip; a second job rendered after restoring had it. Restoring worked, and
the original timeline was never duplicated.

Consequence: jobs that need a track switched can only be rendered by the script (Queue + Render).
They can't sit in the Deliver queue for later.

## Frame maths (confirmed)

- Timeline starting at `01:00:00:00` has `GetStartFrame()` = 86400 at 24 fps.
- `MarkIn` / `MarkOut` are absolute timeline frame numbers and the range is **inclusive**:
  86424..86471 gave exactly 48 frames.
- `GetMarkers()` keys are offsets from timeline start. `AddMarker(48, ..., duration=24)` then
  `MarkIn = GetStartFrame() + 48`, `MarkOut = MarkIn + duration - 1` gave 24 frames starting at
  `01:00:02:00`.
- `GetMarkInOut()` returns absolute frame numbers (same base as `MarkIn`/`MarkOut`):
  `{'video': {'in': 86424, 'out': 86471}, 'audio': {...}}`.

## Other

- `Timeline.InsertFusionTitleIntoTimeline` inserts at the playhead on V1 in insert mode (it
  split the clip). It returned `None` when V1 was locked. A title can't be targeted at V2 this
  way.
- `MediaPool.AppendToTimeline([{"mediaPoolItem", "trackIndex", "mediaType", "recordFrame"}])`
  places clips on a chosen track at a chosen frame.

## Not yet verified

- `ExportSubtitle` / `SubtitleFormat` with a real built-in subtitle track.
- Behaviour with the user's subtitle plugin (Snap Captions) on the track.

# UI preview (no Resolve needed)

`plugin/renderer.js` loads `plugin/dev/mock-api.js` (dummy project data) when `window.resolveAPI`
is missing, so the page runs in any browser:

```
cd plugin && python3 -m http.server 8765      # then open http://localhost:8765/index.html
```

The page's CSP blocks inline styles, so set styles from JS (`el.style.cssText`), not `setAttribute('style')`.
The mock API shape (`getProjectData`, `chooseFolder`, `startExport`) is the contract main.js must implement in Task 4.

# Queueing right after a page or timeline change (found 2026-11-10, Resolve 21.0.2.4)

Symptom (v1.5, user's project): first timeline queued and rendered, then every later export
logged "FAILED to queue" (`AddRenderJob` returned nothing), including exports that needed no
track switch. Resolve's log (`davinci_resolve.log`) showed the remaining timelines being
selected 0.4-0.5 s apart right after the restore step's `OpenPage("edit")`.

Likely cause (inferred from timing, not yet reproduced in the scratch project): Resolve changes
page/timeline asynchronously, and `LoadRenderPreset` + `AddRenderJob` straight after
`SetCurrentTimeline` run before it has settled. Fix in v1.5.1: wait until `GetCurrentTimeline()`
is the target, sleep 1 s, retry `AddRenderJob` up to 4 times, sleep after each restore. The
plugin engine must do the same. **Still to confirm by reproducing in `Batch_test`.**

# Truncated renders on a OneDrive destination (2026-11-10, Resolve 21.0.2.4)

`/Users/maxstovall/Library/CloudStorage/OneDrive-.../Holiday`: 5 of 10 files from one run were
~800 KB-2 MB (the others 107 MB). Resolve reported every job Complete/100% with a normal
35-47 s render time. The small files start `ftyp, free, mdat(size 0)` and have no `moov` box:
Resolve writes a placeholder header and only finalises it when the render ends, so writing
stopped early. Bad files were spread across NoSubs/Subs and four timelines, so it is not the
track logic. Suspected cause: the cloud-synced destination. Not yet confirmed; test = same batch to
a local folder. v1.5.2 adds `video_file_problem`/`check_output`, which warn after each render.
Note: this folder is readable from the user's Terminal panel but not from Claude's own shell (macOS privacy).

## To confirm on Resolve 21 (added 2.3.0)

- `project.StopRendering()` stops a render started with `StartRendering(ids)`, and the jobs then report
  `JobStatus: 'Cancelled'`. (The engine doesn't rely on it: after Stop it also returns once
  `IsRenderingInProgress()` is false.)
- `project.DeleteRenderJob(id)` removes an unrendered job from the Deliver queue.
