"""
Batch Export Timelines (with window) - DaVinci Resolve   |   Version 1.5.2

CHANGELOG
  1.5.2 NEW: after each render the script checks the output file and warns if it is incomplete
       (an .mp4/.mov with no 'moov' index, which won't play). Seen on a OneDrive-synced
       destination: Resolve reported Complete after a full-length render but left ~800 KB
       files behind. Render to a local folder and move the files afterwards.
  1.5.1 FIX: "FAILED to queue" for every timeline after the first one rendered. Resolve was
       still changing page when the next timeline was selected, and AddRenderJob returned
       nothing. The script now waits for the timeline switch to land, lets Resolve settle,
       and retries AddRenderJob (up to 4 times), logging the reason if it still fails.
  1.5  No more temporary timelines. Subtitle tracks are now switched on the real timeline
       only while the jobs that need it render, then restored. Verified on Resolve 21.0.2.4:
       SetTrackEnable does nothing on the Deliver page (and LoadRenderPreset/AddRenderJob
       jump to it), so the script returns to the Edit page before every switch and reads
       the state back; a job is skipped, never rendered wrongly, if a switch doesn't take.
       Jobs that need a switch are rendered by the script (Queue + Render); "Queue only"
       queues only the exports that need no switch and says which it left out.
       Removed the "Delete temp timelines" button. Queue code split into small functions.
  1.4  FIX: Edit-tracks settings saved by older versions overrode the subtitle name rule.
       Subtitle track name accepts several names ("subs, sub"). "Reload from Resolve"
       re-reads bins, timelines, track names and markers.
  1.3  New "Subtitle source": Resolve built-in subtitles, or a custom video track by name.
  1.2  Streamlined subtitle track rules; Edit tracks is Include / Subtitle track per track.
  1.1  Export by marker range: pick markers per timeline, one file per marker.
  1.0  First versioned release. Batches (bin + destination), per-timeline tick boxes,
       with/without subtitle exports, editable filenames, In/Out-only toggle,
       per-timeline track setup, resolution + frame rate matching.

Set up one or more BATCHES. Each batch = a bin + a destination folder.
Pick a render preset, tick the timelines you want, and export with and/or without
subtitles. Each export matches that timeline's own resolution (and optionally frame
rate); everything else (codec, bitrate, etc.) comes from your preset. Timelines from
different batches go to their own destinations.

INSTALL
  Save this file in Resolve's Scripts/Utility folder, then run it from
  Workspace > Scripts > Batch Export Timelines
    macOS:    ~/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Scripts/Utility
    Windows:  %APPDATA%\\Blackmagic Design\\DaVinci Resolve\\Support\\Fusion\\Scripts\\Utility
    Linux:    ~/.local/share/DaVinciResolve/Fusion/Scripts/Utility

USE
  1. Open your project and run the script.
  2. Add a batch: choose a bin, choose its destination folder, click "Add batch".
     Repeat for each bin/destination pair. Click a batch in the list to edit or remove it.
  3. Untick any timelines you don't want. Double-click a Filename to rename that export
     (the _Subs / _NoSubs suffix is added after it). Choose the Subtitle source: Resolve's
     built-in subtitles, or a custom video track found by name (e.g. "subs, sub").
     After renaming tracks or editing bins in Resolve, press "Reload from Resolve".
     To change the subtitle tracks for one timeline, click it and press "Edit tracks...".
     To export marker ranges, click a timeline, press "Choose markers...", tick the
     markers, Save, then tick "Export chosen marker ranges".
  4. Choose a render preset and which versions to export.
  5. "Queue + Render" renders everything. With a custom subtitle track, the track is
     switched off on the real timeline while its no-subtitle jobs render, then switched
     back on; Resolve will move between the Edit and Deliver pages while this runs, and
     this window waits until rendering finishes. "Queue only" adds just the jobs that
     need no track switch to the Deliver queue.

Your batches and settings are remembered between runs (~/.resolve_batch_export.json).
"""

import json
import os
import time

VERSION = "1.5.2"

CONFIG_PATH = os.path.expanduser("~/.resolve_batch_export.json")

# Where subtitles come from (dropdown in the main window)
SUB_SOURCES = [
    ("Resolve built-in subtitles", "builtin"),
    ("Custom video track", "video"),
]

# Timeline copies made by v1.3/v1.4 are hidden from the list; this version makes none
LEGACY_TEMP_TAG = "[BatchExport temp]"

# Subtitle mode names shown in the dropdown -> Resolve's SubtitleFormat value
SUBTITLE_MODES = [
    ("Burn into video", "BurnIn"),
    ("Embedded in file", "EmbeddedCaptions"),
    ("Separate file", "SeparateFile"),
]

# ---------------------------------------------------------------------------
# Connect to Resolve (must be run from inside Resolve's Scripts menu)
# ---------------------------------------------------------------------------
try:
    resolve  # noqa: F821  (injected by Resolve)
    _bmd = bmd  # noqa: F821
except NameError:
    raise SystemExit("Run this from inside DaVinci Resolve: Workspace > Scripts > Batch Export Timelines")

app = resolve  # noqa: F821
fu = app.Fusion()
ui = fu.UIManager
disp = _bmd.UIDispatcher(ui)

project = app.GetProjectManager().GetCurrentProject()
if not project:
    raise SystemExit("No project is open.")
media_pool = project.GetMediaPool()


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def load_config():
    try:
        with open(CONFIG_PATH, "r") as f:
            return json.load(f)
    except Exception:
        return {}


def save_config(cfg):
    try:
        with open(CONFIG_PATH, "w") as f:
            json.dump(cfg, f, indent=2)
    except Exception:
        pass


def walk_folders(folder, prefix=""):
    """Flatten the bin tree into [(display_path, folder), ...]."""
    name = folder.GetName()
    path = f"{prefix}/{name}" if prefix else name
    out = [(path, folder)]
    for sub in folder.GetSubFolderList() or []:
        out.extend(walk_folders(sub, path))
    return out


def timeline_names_in_folder(folder, recurse):
    names = []
    for clip in folder.GetClipList() or []:
        try:
            if clip.GetClipProperty("Type") == "Timeline" and LEGACY_TEMP_TAG not in clip.GetName():
                names.append(clip.GetName())
        except Exception:
            pass
    if recurse:
        for sub in folder.GetSubFolderList() or []:
            names.extend(timeline_names_in_folder(sub, True))
    return names


def project_timelines_by_name():
    result = {}
    for i in range(1, project.GetTimelineCount() + 1):
        tl = project.GetTimelineByIndex(i)
        result.setdefault(tl.GetName(), tl)  # first one wins if names repeat
    return result


def safe_name(name):
    bad = '<>:"/\\|?*'
    return "".join("_" if c in bad else c for c in name).strip()


TRACK_TYPES = [("video", "V"), ("audio", "A"), ("subtitle", "ST")]


def read_tracks(tl):
    """Every track on the timeline as [(key, short_label, track_name, enabled)]. key is 'type:index'."""
    out = []
    for ttype, abbr in TRACK_TYPES:
        try:
            count = int(tl.GetTrackCount(ttype) or 0)
        except Exception:
            count = 0
        for i in range(1, count + 1):
            try:
                enabled = bool(tl.GetIsTrackEnabled(ttype, i))
            except Exception:
                enabled = True
            try:
                tname = tl.GetTrackName(ttype, i) or ""
            except Exception:
                tname = ""
            out.append((f"{ttype}:{i}", f"{abbr}{i}", tname, enabled))
    return out


def apply_track_states(tl, states):
    """Set each 'type:index' track on or off. Returns the keys Resolve couldn't set."""
    failed = []
    for key, enabled in states.items():
        ttype, idx = key.split(":")
        try:
            ok = tl.SetTrackEnable(ttype, int(idx), bool(enabled))
        except Exception:
            ok = False
        if not ok:
            failed.append(key)
    return failed


def timeline_fps(tl):
    try:
        return float(tl.GetSetting("timelineFrameRate"))
    except Exception:
        return 24.0


def frames_to_tc(frames, fps):
    """Plain (non-drop) timecode for display only."""
    fps = max(int(round(fps)), 1)
    s, f = divmod(int(frames), fps)
    m, s = divmod(s, 60)
    h, m = divmod(m, 60)
    return f"{h:02d}:{m:02d}:{s:02d}:{f:02d}"


def marker_list(tl):
    """Timeline markers as [(offset_frame, color, name, duration_frames, note)], in timeline order.
    offset_frame is measured from the start of the timeline."""
    try:
        markers = tl.GetMarkers() or {}
    except Exception:
        return []
    out = []
    for frame, info in markers.items():
        try:
            dur = int(float(info.get("duration", 1) or 1))
        except Exception:
            dur = 1
        out.append((int(float(frame)), info.get("color", "") or "", info.get("name", "") or "",
                    max(dur, 1), info.get("note", "") or ""))
    out.sort(key=lambda m: m[0])
    return out


def marker_ranges(tl, picked):
    """[(tag, (in_frame, out_frame))] for the picked marker offsets, as timeline frame numbers.
    tag is the marker's name (made filename-safe and unique) for use in the output filename."""
    start = int(tl.GetStartFrame())
    result, used = [], set()
    for offset, color, mname, dur, note in marker_list(tl):
        if offset not in picked:
            continue
        tag = safe_name(mname) or f"marker{len(result) + 1}"
        if tag in used:
            tag = f"{tag}_{offset}"
        used.add(tag)
        result.append((tag, (start + offset, start + offset + dur - 1)))
    return result


def get_in_out(tl):
    """Return (in_frame, out_frame) marked on the timeline, or None if none are set."""
    try:
        marks = tl.GetMarkInOut() or {}
    except Exception:
        return None
    for kind in ("video", "audio"):
        m = marks.get(kind) or {}
        if "in" in m and "out" in m:
            return int(m["in"]), int(m["out"])
    return None


# ---------------------------------------------------------------------------
# State
# ---------------------------------------------------------------------------
cfg = load_config()

folders = walk_folders(media_pool.GetRootFolder())
folder_labels = [p for p, _ in folders]
folder_by_label = dict(folders)

# Each batch: {"bin": "Master/Finals", "recurse": False, "dest": "/path/to/folder"}
batches = list(cfg.get("batches", []))

# Carry over a single bin/destination from the older version of this script
if not batches and cfg.get("bin") in folder_labels and cfg.get("out_dir"):
    batches = [{"bin": cfg["bin"], "recurse": False, "dest": cfg["out_dir"]}]

dropped = [b for b in batches if b.get("bin") not in folder_labels]
batches = [b for b in batches if b.get("bin") in folder_labels]

try:
    presets = list(project.GetRenderPresetList() or [])
except Exception:
    presets = []

tree_rows = []      # [(row_item, timeline_name, batch_index)]
job_ids = {}        # job_id -> label
log_lines = []
selected_batch = {"i": None}

# Saved track settings, per project then per timeline:
#   {timeline_name: {"without": {"video:1": True, ...}, "with": {...}}}
all_overrides = cfg.get("track_overrides", {})
overrides = all_overrides.setdefault(project.GetName(), {})
_old_track_settings = [n for n, o in overrides.items() if not (isinstance(o, dict) and o.get("v") == 4)]
for _n in _old_track_settings:
    overrides.pop(_n)

# Saved marker picks, per project then per timeline: {timeline_name: [marker_offset_frames]}
all_marker_picks = cfg.get("marker_picks", {})
marker_picks = all_marker_picks.setdefault(project.GetName(), {})
mk_editing = {"name": None, "rows": [], "open": False}   # state of the marker picker window
editing = {"name": None, "rows": [], "current": {}, "defaults": {}, "open": False}   # track editor window
selected_tl = {"name": None}                          # last timeline clicked in the list

# ---------------------------------------------------------------------------
# Window
# ---------------------------------------------------------------------------
win = disp.AddWindow(
    {"ID": "BatchWin", "WindowTitle": f"Batch Export Timelines v{VERSION}", "Geometry": [200, 80, 780, 980]},
    ui.VGroup([
        ui.Label({"Text": "<b>1. Batches</b> (each batch = a bin + a destination)", "Weight": 0}),
        ui.Tree({"ID": "Batches", "Weight": 0.22}),

        ui.HGroup({"Weight": 0}, [
            ui.Label({"Text": "Bin", "Weight": 0.2}),
            ui.ComboBox({"ID": "Bin", "Weight": 0.8}),
        ]),
        ui.CheckBox({"ID": "Recurse", "Text": "Include sub-bins", "Checked": False, "Weight": 0}),
        ui.HGroup({"Weight": 0}, [
            ui.Label({"Text": "Destination", "Weight": 0.2}),
            ui.LineEdit({"ID": "OutDir", "Weight": 0.62}),
            ui.Button({"ID": "Browse", "Text": "Browse...", "Weight": 0.18}),
        ]),
        ui.HGroup({"Weight": 0}, [
            ui.Button({"ID": "AddBatch", "Text": "Add batch"}),
            ui.Button({"ID": "UpdateBatch", "Text": "Update selected batch"}),
            ui.Button({"ID": "RemoveBatch", "Text": "Remove selected batch"}),
        ]),

        ui.Label({"Text": "<b>2. Timelines</b> (untick to skip, double-click a filename to rename it, click a row to use Edit tracks / Choose markers)", "Weight": 0}),
        ui.Tree({"ID": "TL", "Weight": 0.33}),
        ui.HGroup({"Weight": 0}, [
            ui.CheckBox({"ID": "SelAll", "Text": "Select all", "Checked": True}),
            ui.Button({"ID": "EditTracks", "Text": "Edit tracks..."}),
            ui.Button({"ID": "EditMarkers", "Text": "Choose markers..."}),
            ui.Button({"ID": "Reload", "Text": "Reload from Resolve"}),
        ]),

        ui.Label({"Text": "<b>3. Export settings</b>", "Weight": 0}),
        ui.HGroup({"Weight": 0}, [
            ui.Label({"Text": "Render preset", "Weight": 0.2}),
            ui.ComboBox({"ID": "Preset", "Weight": 0.8}),
        ]),
        ui.HGroup({"Weight": 0}, [
            ui.CheckBox({"ID": "MatchRes", "Text": "Match each timeline's resolution", "Checked": True}),
            ui.CheckBox({"ID": "MatchFPS", "Text": "Match frame rate", "Checked": True}),
        ]),
        ui.CheckBox({"ID": "Subfolders", "Text": "Put each timeline in its own subfolder", "Checked": False, "Weight": 0}),
        ui.CheckBox({"ID": "InOut", "Text": "Render only the marked In/Out range (otherwise the whole timeline)",
                     "Checked": False, "Weight": 0}),
        ui.CheckBox({"ID": "MarkerMode", "Text": "Export chosen marker ranges (one file per marker; overrides the In/Out option)",
                     "Checked": False, "Weight": 0}),
        ui.HGroup({"Weight": 0}, [
            ui.CheckBox({"ID": "NoSubs", "Text": "Without subtitles", "Checked": True, "Weight": 0.45}),
            ui.Label({"Text": "filename suffix", "Weight": 0.2}),
            ui.LineEdit({"ID": "NoSubsSuffix", "Text": "_NoSubs", "Weight": 0.35}),
        ]),
        ui.HGroup({"Weight": 0}, [
            ui.CheckBox({"ID": "WithSubs", "Text": "With subtitles", "Checked": True, "Weight": 0.45}),
            ui.Label({"Text": "filename suffix", "Weight": 0.2}),
            ui.LineEdit({"ID": "WithSubsSuffix", "Text": "_Subs", "Weight": 0.35}),
        ]),
        ui.HGroup({"Weight": 0}, [
            ui.Label({"Text": "Subtitle source", "Weight": 0.2}),
            ui.ComboBox({"ID": "SubSource", "Weight": 0.4}),
            ui.Label({"Text": "track name(s), comma-separated:", "Weight": 0.2}),
            ui.LineEdit({"ID": "SubKeyword", "Text": "subs, sub", "Weight": 0.2}),
        ]),
        ui.HGroup({"Weight": 0}, [
            ui.Label({"Text": "Built-in subtitle format", "Weight": 0.2}),
            ui.ComboBox({"ID": "SubMode", "Weight": 0.8}),
        ]),

        ui.HGroup({"Weight": 0}, [
            ui.Button({"ID": "QueueOnly", "Text": "Queue only"}),
            ui.Button({"ID": "QueueRender", "Text": "Queue + Render"}),
            ui.Button({"ID": "Status", "Text": "Check render status"}),
        ]),
        ui.TextEdit({"ID": "Log", "ReadOnly": True, "Weight": 0.25}),
    ]),
)

items = win.GetItems()

# Second window: per-timeline track setup. Its rows are rebuilt each time it opens,
# so it always matches however many tracks that timeline currently has.
track_win = disp.AddWindow(
    {"ID": "TrackWin", "WindowTitle": "Track setup", "Geometry": [260, 140, 620, 640]},
    ui.VGroup([
        ui.Label({"ID": "TrackTitle", "Text": "", "Weight": 0}),
        ui.Label({"Text": "Include: the track is on in every export. Subtitle track: the track is OFF in the "
                          "no-subtitle version and ON in the subtitle version (this overrides Include). "
                          "Subtitle track only applies when Subtitle source is 'Custom video track'; it's pre-ticked by track name.",
                  "WordWrap": True, "Weight": 0}),
        ui.Tree({"ID": "Tracks", "Weight": 1}),
        ui.HGroup({"Weight": 0}, [
            ui.Button({"ID": "TrkReset", "Text": "Reset to timeline's current state"}),
            ui.Button({"ID": "TrkClear", "Text": "Clear saved settings"}),
        ]),
        ui.HGroup({"Weight": 0}, [
            ui.Button({"ID": "TrkSave", "Text": "Save"}),
            ui.Button({"ID": "TrkSaveAll", "Text": "Save + copy to all ticked timelines"}),
            ui.Button({"ID": "TrkClose", "Text": "Close"}),
        ]),
    ]),
)
track_items = track_win.GetItems()

# Third window: pick which markers on a timeline to export. Rebuilt from the timeline's real
# markers each time it opens.
marker_win = disp.AddWindow(
    {"ID": "MarkerWin", "WindowTitle": "Choose markers", "Geometry": [300, 160, 720, 620]},
    ui.VGroup([
        ui.Label({"ID": "MarkerTitle", "Text": "", "Weight": 0}),
        ui.Label({"Text": "Tick the markers to export. Each ticked marker becomes its own file, running from the "
                          "marker's start for its duration. A marker with a duration of 1 exports a single frame: "
                          "drag the marker's edge on the timeline to give it a range.",
                  "WordWrap": True, "Weight": 0}),
        ui.Tree({"ID": "Markers", "Weight": 1}),
        ui.HGroup({"Weight": 0}, [
            ui.CheckBox({"ID": "MkAll", "Text": "Select all", "Checked": False}),
            ui.Button({"ID": "MkRefresh", "Text": "Reload markers"}),
            ui.Button({"ID": "MkClear", "Text": "Clear selection"}),
        ]),
        ui.HGroup({"Weight": 0}, [
            ui.Button({"ID": "MkSave", "Text": "Save"}),
            ui.Button({"ID": "MkClose", "Text": "Close"}),
        ]),
    ]),
)
marker_items = marker_win.GetItems()


def log(msg):
    log_lines.append(str(msg))
    items["Log"].PlainText = "\n".join(log_lines)


# Dropdowns and saved values
items["Bin"].AddItems(folder_labels)

if presets:
    items["Preset"].AddItems(presets)
    if cfg.get("preset") in presets:
        items["Preset"].CurrentIndex = presets.index(cfg["preset"])
else:
    log("Couldn't read the preset list from Resolve. Make sure you've saved a preset in the "
        "Deliver page, and that you're on Resolve 18 or newer.")

mode_labels = [l for l, _ in SUBTITLE_MODES]
items["SubMode"].AddItems(mode_labels)
if cfg.get("sub_mode") in mode_labels:
    items["SubMode"].CurrentIndex = mode_labels.index(cfg["sub_mode"])

items["NoSubsSuffix"].Text = cfg.get("no_subs_suffix", "_NoSubs")
items["WithSubsSuffix"].Text = cfg.get("with_subs_suffix", "_Subs")
items["Subfolders"].Checked = cfg.get("subfolders", False)
items["InOut"].Checked = cfg.get("in_out", False)
items["MarkerMode"].Checked = cfg.get("marker_mode", False)
items["SubSource"].AddItems([label for label, _ in SUB_SOURCES])
_source_keys = [key for _, key in SUB_SOURCES]
_saved_source = cfg.get("sub_source", "video")
items["SubSource"].CurrentIndex = _source_keys.index(_saved_source) if _saved_source in _source_keys else 1
items["SubKeyword"].Text = cfg.get("sub_track_names", "subs, sub")
items["MatchRes"].Checked = cfg.get("match_res", True)
items["MatchFPS"].Checked = cfg.get("match_fps", True)
items["OutDir"].Text = os.path.expanduser("~/Desktop/Resolve_Exports")

items["Batches"].SetHeaderLabels(["#", "Bin", "Sub-bins", "Destination"])
items["TL"].SetHeaderLabels(["Timeline", "Filename (double-click to edit)", "Bin", "Destination", "Subtitle tracks", "Markers"])
marker_items["Markers"].SetHeaderLabels(["Position (from start)", "Color", "Name", "Frames", "Note"])
for col, w in enumerate([130, 70, 160, 60, 200]):
    try:
        marker_items["Markers"].ColumnWidth[col] = w
    except Exception:
        pass
track_items["Tracks"].SetHeaderLabels(["Track", "Name", "Include", "Subtitle track"])
for col, w in enumerate([60, 200, 130, 130]):
    try:
        track_items["Tracks"].ColumnWidth[col] = w
    except Exception:
        pass
for tree_id, widths in (("Batches", [30, 220, 70, 300]), ("TL", [140, 150, 90, 150, 120, 70])):
    for col, w in enumerate(widths):
        try:
            items[tree_id].ColumnWidth[col] = w
        except Exception:
            pass

if dropped:
    log(f"Note: {len(dropped)} saved batch(es) were removed because their bin no longer exists.")
if _old_track_settings:
    log(f"Note: cleared Edit-tracks settings saved by an older version for {len(_old_track_settings)} "
        f"timeline(s). Subtitle tracks are now found by name again.")


# ---------------------------------------------------------------------------
# Batch list + timeline list
# ---------------------------------------------------------------------------
def persist():
    save_config({
        "batches": batches,
        "preset": items["Preset"].CurrentText,
        "no_subs_suffix": items["NoSubsSuffix"].Text,
        "with_subs_suffix": items["WithSubsSuffix"].Text,
        "sub_mode": mode_labels[items["SubMode"].CurrentIndex],
        "subfolders": items["Subfolders"].Checked,
        "in_out": items["InOut"].Checked,
        "track_overrides": all_overrides,
        "marker_picks": all_marker_picks,
        "marker_mode": items["MarkerMode"].Checked,
        "sub_source": sub_source(),
        "sub_track_names": items["SubKeyword"].Text,
        "match_res": items["MatchRes"].Checked,
        "match_fps": items["MatchFPS"].Checked,
    })


def refresh_batches():
    items["Batches"].Clear()
    for i, b in enumerate(batches, 1):
        row = items["Batches"].NewItem()
        row.Text[0] = str(i)
        row.Text[1] = b["bin"]
        row.Text[2] = "Yes" if b.get("recurse") else "No"
        row.Text[3] = b["dest"]
        items["Batches"].AddTopLevelItem(row)


def load_timelines():
    """Rebuild the timeline list from every batch, keeping existing tick states."""
    previous = {}
    prev_files = {}
    for row, name, bi in tree_rows:
        previous[(bi, name)] = str(row.CheckState[0])
        prev_files[(bi, name)] = row.Text[1]

    items["TL"].Clear()
    tree_rows.clear()
    available = project_timelines_by_name()

    for bi, b in enumerate(batches):
        folder = folder_by_label.get(b["bin"])
        if not folder:
            continue   # bin was deleted or renamed; on_reload reports it
        names = timeline_names_in_folder(folder, b.get("recurse", False))
        for name in names:
            if name not in available:
                continue
            row = items["TL"].NewItem()
            row.Text[0] = name
            row.Text[1] = prev_files.get((bi, name)) or safe_name(name)
            row.Text[2] = b["bin"]
            row.Text[3] = b["dest"]
            row.Text[4] = tracks_label(name, available.get(name))
            row.Text[5] = markers_label(name)
            row.Flags = {"ItemIsSelectable": True, "ItemIsEnabled": True,
                         "ItemIsUserCheckable": True, "ItemIsEditable": True}
            row.CheckState[0] = previous.get((bi, name), "Checked")
            items["TL"].AddTopLevelItem(row)
            tree_rows.append((row, name, bi))

    items["SelAll"].Checked = all(str(r.CheckState[0]) == "Checked" for r, _, _ in tree_rows)
    log(f"{len(tree_rows)} timeline(s) across {len(batches)} batch(es).")


def read_editor():
    """Return a batch dict from the editor fields, or None if invalid."""
    dest = items["OutDir"].Text.strip()
    if not dest:
        log("Choose a destination folder for this batch.")
        return None
    return {
        "bin": folder_labels[items["Bin"].CurrentIndex],
        "recurse": bool(items["Recurse"].Checked),
        "dest": dest,
    }


def on_add(ev):
    b = read_editor()
    if not b:
        return
    batches.append(b)
    selected_batch["i"] = None
    persist()
    refresh_batches()
    load_timelines()


def on_update(ev):
    i = selected_batch["i"]
    if i is None or i >= len(batches):
        log("Click a batch in the list first, then edit the fields and press Update.")
        return
    b = read_editor()
    if not b:
        return
    batches[i] = b
    persist()
    refresh_batches()
    load_timelines()


def on_remove(ev):
    i = selected_batch["i"]
    if i is None or i >= len(batches):
        log("Click a batch in the list first.")
        return
    del batches[i]
    selected_batch["i"] = None
    persist()
    refresh_batches()
    load_timelines()


def on_batch_clicked(ev):
    try:
        i = int(ev["item"].Text[0]) - 1
    except Exception:
        return
    if i < 0 or i >= len(batches):
        return
    selected_batch["i"] = i
    b = batches[i]
    items["Bin"].CurrentIndex = folder_labels.index(b["bin"])
    items["Recurse"].Checked = bool(b.get("recurse"))
    items["OutDir"].Text = b["dest"]


def on_browse(ev):
    try:
        path = fu.RequestDir(items["OutDir"].Text or os.path.expanduser("~"))
    except Exception:
        path = None
    if path:
        items["OutDir"].Text = str(path)


def set_checks(state):
    for row, _, _ in tree_rows:
        row.CheckState[0] = state


# ---------------------------------------------------------------------------
# Queue / render
# ---------------------------------------------------------------------------
def sub_source():
    """'builtin' or 'video', from the Subtitle source dropdown."""
    return SUB_SOURCES[items["SubSource"].CurrentIndex][1]


def sub_track_names():
    """The subtitle track names typed in the main window, lower-case, e.g. ['subs', 'sub']."""
    return [n.strip().lower() for n in items["SubKeyword"].Text.split(",") if n.strip()]


def is_auto_sub(key, tname):
    """In custom-video-track mode: a video track whose name matches one of the subtitle
    track names (case-insensitive, ignoring spaces at the ends). Built-in mode never
    switches tracks."""
    if sub_source() != "video" or not key.startswith("video:"):
        return False
    return (tname or "").strip().lower() in sub_track_names()


TRACK_SETTINGS_FORMAT = 4   # bump when the saved track-settings layout changes


def saved_tracks(name):
    """This timeline's saved Edit-tracks settings, or None. Settings saved by older
    versions are ignored (they could hide the subtitle track from the name rule)."""
    o = overrides.get(name)
    if isinstance(o, dict) and o.get("v") == TRACK_SETTINGS_FORMAT and "on" in o and "subs" in o:
        return o
    return None


def track_plan(tl, name):
    """Which tracks are on for each version of this timeline.
    Subtitle tracks are OFF in the without-subtitles version and ON in the with-subtitles
    version. Every other track follows 'Include' (default: its current state)."""
    saved = saved_tracks(name)
    current, nosubs, withsubs, sub_labels = {}, {}, {}, []
    for key, short, tname, enabled in read_tracks(tl):
        on = saved["on"].get(key, enabled) if saved else enabled
        if sub_source() == "video":
            sub = saved["subs"].get(key, is_auto_sub(key, tname)) if saved else is_auto_sub(key, tname)
        else:
            sub = False   # built-in subtitles are controlled by the render setting, not tracks
        current[key] = enabled
        nosubs[key] = False if sub else on
        withsubs[key] = True if sub else on
        if sub:
            sub_labels.append(short)
    return {"current": current, "nosubs": nosubs, "subs": withsubs, "sub_labels": sub_labels}


def tracks_label(name, tl=None):
    tl = tl or project_timelines_by_name().get(name)
    if not tl:
        return "?"
    if sub_source() == "builtin":
        labels = [s for k, s, _n, _e in read_tracks(tl) if k.startswith("subtitle:")]
        return (", ".join(labels) + " (built-in)") if labels else "no built-in subs"
    labels = track_plan(tl, name)["sub_labels"]
    text = ", ".join(labels) if labels else "none found"
    return text + (" (custom)" if name in overrides else "")


def refresh_tracks_column(ev=None):
    available = project_timelines_by_name()
    for row, name, _ in tree_rows:
        row.Text[4] = tracks_label(name, available.get(name))


def on_tl_clicked(ev):
    try:
        selected_tl["name"] = ev["item"].Text[0]
    except Exception:
        pass


def open_track_editor(ev, name=None):
    name = name or selected_tl["name"]
    if not name:
        log("Click a timeline in the list first, then press 'Edit tracks'.")
        return
    tl = project_timelines_by_name().get(name)
    if not tl:
        log(f"Couldn't find timeline '{name}' in the project.")
        return
    tracks = read_tracks(tl)
    if not tracks:
        log(f"Couldn't read any tracks from '{name}'.")
        return

    saved = saved_tracks(name)
    editing["name"] = name
    editing["rows"] = []
    editing["defaults"] = {}

    track_items["TrackTitle"].Text = f"Tracks for: {name}"
    track_items["Tracks"].Clear()
    for key, short, tname, enabled in tracks:
        auto = is_auto_sub(key, tname)
        editing["defaults"][key] = (enabled, auto)
        on = saved["on"].get(key, enabled) if saved else enabled
        sub = saved["subs"].get(key, auto) if saved else auto
        row = track_items["Tracks"].NewItem()
        row.Text[0] = short
        row.Text[1] = tname
        row.Flags = {"ItemIsSelectable": True, "ItemIsEnabled": True, "ItemIsUserCheckable": True}
        row.CheckState[2] = "Checked" if on else "Unchecked"
        row.CheckState[3] = "Checked" if sub else "Unchecked"
        track_items["Tracks"].AddTopLevelItem(row)
        editing["rows"].append((row, key))
    editing["open"] = True
    track_win.Show()


def editor_states():
    states = {"v": TRACK_SETTINGS_FORMAT, "on": {}, "subs": {}}
    for row, key in editing["rows"]:
        states["on"][key] = str(row.CheckState[2]) == "Checked"
        states["subs"][key] = str(row.CheckState[3]) == "Checked"
    return states


def on_trk_save(ev):
    if not editing["name"]:
        return
    overrides[editing["name"]] = editor_states()
    persist()
    refresh_tracks_column()
    log(f"Saved track settings for '{editing['name']}'.")


def on_trk_copy_all(ev):
    if not editing["name"]:
        return
    source = editor_states()
    overrides[editing["name"]] = source
    available = project_timelines_by_name()
    copied = 0
    for row, name, _ in tree_rows:
        if name == editing["name"] or str(row.CheckState[0]) != "Checked":
            continue
        tl = available.get(name)
        if not tl:
            continue
        new = {"v": TRACK_SETTINGS_FORMAT, "on": {}, "subs": {}}
        for key, _s, tname, enabled in read_tracks(tl):
            # matched by track number; tracks the source doesn't have keep their defaults
            new["on"][key] = source["on"].get(key, enabled)
            new["subs"][key] = source["subs"].get(key, is_auto_sub(key, tname))
        overrides[name] = new
        copied += 1
    persist()
    refresh_tracks_column()
    log(f"Saved for '{editing['name']}' and copied (by track number) to {copied} other ticked timeline(s).")


def on_trk_reset(ev):
    for row, key in editing["rows"]:
        on, auto = editing.get("defaults", {}).get(key, (True, False))
        row.CheckState[2] = "Checked" if on else "Unchecked"
        row.CheckState[3] = "Checked" if auto else "Unchecked"


def on_trk_clear(ev):
    if not editing["name"]:
        return
    overrides.pop(editing["name"], None)
    on_trk_reset(ev)
    persist()
    refresh_tracks_column()
    log(f"Cleared saved track settings for '{editing['name']}'. It now follows the main window's subtitle-track rule.")


def markers_label(name):
    n = len(marker_picks.get(name, []))
    return f"{n} picked" if n else "-"


def refresh_markers_column():
    for row, name, _ in tree_rows:
        row.Text[5] = markers_label(name)


def open_marker_editor(ev, name=None):
    name = name or selected_tl["name"]
    if not name:
        log("Click a timeline in the list first, then press 'Choose markers'.")
        return
    tl = project_timelines_by_name().get(name)
    if not tl:
        log(f"Couldn't find timeline '{name}' in the project.")
        return
    markers = marker_list(tl)
    if not markers:
        log(f"'{name}' has no markers. Add some on the timeline (M), then try again.")
        return

    picked = set(marker_picks.get(name, []))
    fps = timeline_fps(tl)
    mk_editing["name"] = name
    mk_editing["rows"] = []

    marker_items["MarkerTitle"].Text = f"Markers on: {name}"
    marker_items["Markers"].Clear()
    for offset, color, mname, dur, note in markers:
        row = marker_items["Markers"].NewItem()
        row.Text[0] = frames_to_tc(offset, fps)
        row.Text[1] = color
        row.Text[2] = mname
        row.Text[3] = str(dur)
        row.Text[4] = note
        row.Flags = {"ItemIsSelectable": True, "ItemIsEnabled": True, "ItemIsUserCheckable": True}
        row.CheckState[0] = "Checked" if offset in picked else "Unchecked"
        marker_items["Markers"].AddTopLevelItem(row)
        mk_editing["rows"].append((row, offset))
    marker_items["MkAll"].Checked = all(off in picked for _, off in mk_editing["rows"])
    mk_editing["open"] = True
    marker_win.Show()


def on_mk_all(ev):
    state = "Checked" if marker_items["MkAll"].Checked else "Unchecked"
    for row, _ in mk_editing["rows"]:
        row.CheckState[0] = state


def on_mk_clear(ev):
    marker_items["MkAll"].Checked = False
    for row, _ in mk_editing["rows"]:
        row.CheckState[0] = "Unchecked"


def on_mk_save(ev):
    name = mk_editing["name"]
    if not name:
        return
    picks = [off for row, off in mk_editing["rows"] if str(row.CheckState[0]) == "Checked"]
    if picks:
        marker_picks[name] = picks
    else:
        marker_picks.pop(name, None)
    persist()
    refresh_markers_column()
    log(f"Saved {len(picks)} marker(s) for '{name}'." if picks else f"No markers chosen for '{name}'.")



# ---------------------------------------------------------------------------
# ENGINE START  (no UI; only needs `app`, `project` and `log`)
# ---------------------------------------------------------------------------
PAGE_SETTLE = 1.0      # seconds Resolve needs after OpenPage before track edits register
QUEUE_SETTLE = 1.0     # seconds to let Resolve finish a timeline/page change before queueing
QUEUE_TRIES = 4        # AddRenderJob attempts per export
FINISHED = ("Complete", "Failed", "Cancelled")


def set_tracks(tl, states):
    """Put tracks into `states` ({'type:index': bool}) and confirm by reading them back.
    SetTrackEnable only works on the Edit/Cut pages (it silently does nothing on Deliver),
    so go to Edit first. Returns the keys that did not take (empty list = success)."""
    app.OpenPage("edit")
    time.sleep(PAGE_SETTLE)
    project.SetCurrentTimeline(tl)
    apply_track_states(tl, states)
    wrong = list(states)
    for _ in range(6):
        wrong = []
        for key, want in states.items():
            ttype, idx = key.split(":")
            if bool(tl.GetIsTrackEnabled(ttype, int(idx))) != bool(want):
                wrong.append(key)
        if not wrong:
            break
        time.sleep(0.4)
    return wrong


def wait_for_jobs(job_ids, poll=1.0):
    """Block until every job has finished. Returns {job_id: status dict}.
    Polls GetRenderJobStatus; IsRenderingInProgress can return before a job has started."""
    status = {}
    while True:
        status = {j: project.GetRenderJobStatus(j) for j in job_ids}
        if all(not s or s.get("JobStatus") in FINISHED for s in status.values()):
            return status
        time.sleep(poll)


def build_render_settings(tl, name, target_dir, custom_name, rng, with_subs, opts):
    """Render settings for one export. `rng` is (in_frame, out_frame) or None for the whole timeline."""
    settings = {"SelectAllFrames": True, "TargetDir": target_dir, "CustomName": custom_name}
    if rng:
        settings["SelectAllFrames"] = False
        settings["MarkIn"], settings["MarkOut"] = rng
    if opts["match_res"]:
        try:
            settings["FormatWidth"] = int(tl.GetSetting("timelineResolutionWidth"))
            settings["FormatHeight"] = int(tl.GetSetting("timelineResolutionHeight"))
        except (TypeError, ValueError):
            log(f"Couldn't read resolution for {name}; using preset's.")
    if opts["match_fps"]:
        try:
            settings["FrameRate"] = float(tl.GetSetting("timelineFrameRate"))
        except (TypeError, ValueError):
            log(f"Couldn't read frame rate for {name}; using preset's.")
    settings["ExportSubtitle"] = bool(with_subs and opts["builtin"])
    if settings["ExportSubtitle"]:
        settings["SubtitleFormat"] = opts["sub_format"]
    return settings


def video_file_problem(path):
    """None if an .mp4/.mov/.m4v looks complete, else a short reason. A finished file has a
    'moov' box; Resolve writes a placeholder header first and only completes it at the end."""
    try:
        size = os.path.getsize(path)
        pos, found = 0, False
        with open(path, "rb") as f:
            while pos < size:
                f.seek(pos)
                head = f.read(8)
                if len(head) < 8:
                    break
                box = int.from_bytes(head[:4], "big")
                kind = head[4:8]
                if box == 1:
                    box = int.from_bytes(f.read(8), "big")
                elif box == 0:
                    box = size - pos          # runs to the end of the file
                if kind == b"moov":
                    found = True
                    break
                if box < 8:
                    break
                pos += box
        return None if found else f"incomplete ({size / 1e6:.1f} MB, no 'moov' index)"
    except OSError as e:
        return f"couldn't be read ({e})"


def check_output(job):
    """After a job completes, look for its file(s) in the target folder and report problems."""
    folder, prefix = job.get("dir"), job["label"] + "."
    if not folder or not os.path.isdir(folder):
        return
    files = [f for f in os.listdir(folder) if f.startswith(prefix) and f.lower().endswith((".mp4", ".mov", ".m4v"))]
    if not files:
        log(f"WARNING: no output file for {job['label']} found in {folder}.")
    for fname in files:
        problem = video_file_problem(os.path.join(folder, fname))
        if problem:
            log(f"WARNING: {fname} is {problem}. Resolve said it finished, so something stopped the write. "
                f"Cloud-synced folders (OneDrive, Dropbox) can do this: render to a local folder, then move the files.")


def select_timeline(tl, name):
    """Make `tl` the current timeline and wait until Resolve says it is. Resolve changes
    timeline and page asynchronously; queueing straight after a switch can silently fail."""
    project.SetCurrentTimeline(tl)
    for _ in range(10):
        cur = project.GetCurrentTimeline()
        if cur and cur.GetName() == name:
            break
        time.sleep(0.5)
    else:
        log(f"Warning: Resolve didn't switch to '{name}' in 5 seconds; trying anyway.")
    time.sleep(QUEUE_SETTLE)


def add_job(preset, settings, name):
    """Load the preset, apply settings and add the job, retrying if Resolve isn't ready.
    Returns (job_id or None, reason for the last failure)."""
    reason = ""
    for attempt in range(1, QUEUE_TRIES + 1):
        if not project.LoadRenderPreset(preset):
            raise RuntimeError(f"Preset '{preset}' failed to load.")
        if not project.SetRenderSettings(settings):
            reason = "Resolve rejected some render settings"
            log(f"Warning: Resolve rejected some render settings for '{name}'. "
                f"(Subtitle options need a recent Resolve version.)")
        job_id = project.AddRenderJob()
        if job_id:
            return job_id, ""
        reason = reason or "AddRenderJob returned nothing"
        if attempt < QUEUE_TRIES:
            time.sleep(QUEUE_SETTLE * attempt)
    return None, reason


def queue_timeline_jobs(tl, name, target_dir, exports, plan, preset, opts, render_now):
    """Add a render job for each export of one timeline.
    exports = [(custom_name, with_subs, rng)]. Returns (jobs, left_out); each job is
    {'id', 'label', 'states'}. A job's track state is read when it RENDERS, not when it is
    queued, so a job that needs tracks switched is only queued when render_now is set (the
    caller then renders it with those tracks switched); otherwise it goes in left_out."""
    jobs, left_out = [], []
    select_timeline(tl, name)
    for custom_name, with_subs, rng in exports:
        states = plan["subs"] if with_subs else plan["nosubs"]
        if states != plan["current"] and not render_now:
            left_out.append(custom_name)
            continue
        settings = build_render_settings(tl, name, target_dir, custom_name, rng, with_subs, opts)
        job_id, reason = add_job(preset, settings, name)
        if job_id:
            jobs.append({"id": job_id, "label": custom_name, "states": states, "dir": target_dir})
            log(f"Queued: {custom_name}  ->  {target_dir}")
        else:
            log(f"FAILED to queue: {custom_name} ({reason} after {QUEUE_TRIES} tries; "
                f"{os.path.basename(target_dir) or target_dir}, {settings.get('FormatWidth')}x{settings.get('FormatHeight')})")
    return jobs, left_out


def render_timeline_jobs(tl, name, jobs, current):
    """Render one timeline's queued jobs, switching tracks on the real timeline only while
    the jobs that need them render, and always restoring the original state afterwards."""
    groups = {}
    for job in jobs:
        groups.setdefault(tuple(sorted(job["states"].items())), []).append(job)
    applied = dict(current)
    try:
        for sig, group in groups.items():
            states = dict(sig)
            if states != applied:
                wrong = set_tracks(tl, states)
                applied = {**applied, **states}
                if wrong:
                    log(f"FAILED: Resolve didn't switch tracks {', '.join(wrong)} on '{name}', so "
                        f"{', '.join(j['label'] for j in group)} was NOT rendered.")
                    continue
            if project.IsRenderingInProgress():
                log("Another render is already running. Waiting for it to finish first.")
                while project.IsRenderingInProgress():
                    time.sleep(1.0)
            ids = [j["id"] for j in group]
            project.StartRendering(ids)
            log(f"Rendering {', '.join(j['label'] for j in group)} ...")
            for jid, st in wait_for_jobs(ids).items():
                label = job_ids.get(jid, jid)
                extra = f" - {st.get('Error')}" if st.get("JobStatus") == "Failed" and st.get("Error") else ""
                log(f"{st.get('JobStatus')}: {label}{extra}")
                if st.get("JobStatus") == "Complete":
                    check_output(next(j for j in group if j["id"] == jid))
    finally:
        if applied != current:
            wrong = set_tracks(tl, current)
            if wrong:
                log(f"WARNING: couldn't switch tracks {', '.join(wrong)} on '{name}' back to how they "
                    f"were. Check that timeline's tracks in the Edit page.")
            else:
                log(f"Restored the tracks on '{name}'.")
            time.sleep(PAGE_SETTLE)
# ENGINE END



def on_reload(ev=None):
    """Re-read bins, timelines, track names and markers from Resolve, and refresh any
    open Edit tracks / Choose markers window."""
    current_bin = items["Bin"].CurrentText
    folders[:] = walk_folders(media_pool.GetRootFolder())
    folder_labels[:] = [p for p, _ in folders]
    folder_by_label.clear()
    folder_by_label.update(dict(folders))
    items["Bin"].Clear()
    items["Bin"].AddItems(folder_labels)
    if current_bin in folder_labels:
        items["Bin"].CurrentIndex = folder_labels.index(current_bin)
    missing = [b["bin"] for b in batches if b["bin"] not in folder_by_label]
    if missing:
        log(f"These batch bins no longer exist and were skipped: {', '.join(missing)}")
    load_timelines()
    if editing.get("open") and editing.get("name"):
        open_track_editor(None, editing["name"])
    if mk_editing.get("open") and mk_editing.get("name"):
        open_marker_editor(None, mk_editing["name"])
    log("Reloaded bins, timelines, track names and markers from Resolve.")


def close_track_win(ev=None):
    editing["open"] = False
    track_win.Hide()


def close_marker_win(ev=None):
    mk_editing["open"] = False
    marker_win.Hide()



def subtitle_warnings(tl, name, plan, want_nosubs, want_subs):
    if sub_source() == "builtin":
        if want_subs and not any(k.startswith("subtitle:") for k in plan["current"]):
            log(f"{name}: WARNING, no built-in subtitle track, so the subtitle version will have none.")
    elif plan["sub_labels"]:
        log(f"{name}: custom subtitle track {', '.join(plan['sub_labels'])} will be OFF in the "
            f"no-subtitle version.")
    elif want_nosubs and want_subs:
        vids = ", ".join(f"{s} '{n}'" for k, s, n, _e in read_tracks(tl) if k.startswith("video:"))
        log(f"{name}: WARNING, no video track matches '{items['SubKeyword'].Text.strip()}', so both "
            f"versions will look the same. This timeline's video tracks are: {vids}.")


def timeline_ranges(tl, name):
    """[(marker tag or None, (in, out) or None)] for this timeline, or None to skip it."""
    if items["MarkerMode"].Checked:
        if marker_picks.get(name):
            ranges = marker_ranges(tl, marker_picks[name])
            if ranges:
                log(f"{name}: exporting {len(ranges)} marker range(s).")
                return ranges
            log(f"{name}: none of its chosen markers exist any more, so it was skipped. "
                f"Re-pick them with 'Choose markers'.")
            return None
        log(f"{name}: no markers chosen, so it exports as a whole.")
    in_out = get_in_out(tl) if items["InOut"].Checked else None
    if items["InOut"].Checked:
        if in_out:
            log(f"{name}: rendering marked range, frames {in_out[0]} to {in_out[1]}.")
        else:
            log(f"{name}: no In/Out marked, so the full timeline will render.")
    return [(None, in_out)]


def find_filename_clash(targets, variants):
    """Describe the first pair of exports that would write the same file, or None."""
    seen = set()
    for name, bi, fname in targets:
        dest = batches[bi]["dest"]
        folder = os.path.join(dest, safe_name(name)) if items["Subfolders"].Checked else dest
        for suffix, _ in variants:
            key = (folder, (safe_name(fname) + suffix).lower())
            if key in seen:
                return f"'{safe_name(fname)}{suffix}' would be written twice to {folder}"
            seen.add(key)
    return None


def queue_jobs(start_render):
    targets = [(name, bi, (row.Text[1] or "").strip() or name)
               for row, name, bi in tree_rows if str(row.CheckState[0]) == "Checked"]
    if not targets:
        log("No timelines ticked. Add a batch first, then tick the timelines you want.")
        return
    want_nosubs = items["NoSubs"].Checked
    want_subs = items["WithSubs"].Checked
    if not (want_nosubs or want_subs):
        log("Tick at least one version (with or without subtitles).")
        return
    preset = items["Preset"].CurrentText
    if not preset:
        log("Choose a render preset.")
        return

    variants = []
    if want_nosubs:
        variants.append((items["NoSubsSuffix"].Text, False))
    if want_subs:
        variants.append((items["WithSubsSuffix"].Text, True))
    opts = {"match_res": items["MatchRes"].Checked, "match_fps": items["MatchFPS"].Checked,
            "builtin": sub_source() == "builtin", "sub_format": SUBTITLE_MODES[items["SubMode"].CurrentIndex][1]}
    persist()

    clash = find_filename_clash(targets, variants)
    if clash:
        log(f"Filename clash: {clash}. Rename one of them and try again.")
        return
    if start_render and project.IsRenderingInProgress():
        log("A render is already running. Wait for it to finish, then try again.")
        return

    original_tl = project.GetCurrentTimeline()
    original_page = app.GetCurrentPage()
    available = project_timelines_by_name()
    queued_total, left_out = 0, []

    try:
        for name, bi, fname in targets:
            tl = available.get(name)
            if not tl:
                log(f"Skipped (not found in project): {name}")
                continue
            ranges = timeline_ranges(tl, name)
            if ranges is None:
                continue
            target_dir = os.path.join(batches[bi]["dest"], safe_name(name)) if items["Subfolders"].Checked \
                else batches[bi]["dest"]
            os.makedirs(target_dir, exist_ok=True)

            plan = track_plan(tl, name)
            subtitle_warnings(tl, name, plan, want_nosubs, want_subs)
            exports = [(safe_name(fname) + ("_" + tag if tag else "") + sfx, ws, rng)
                       for tag, rng in ranges for sfx, ws in variants]

            jobs, skipped = queue_timeline_jobs(tl, name, target_dir, exports, plan, preset, opts, start_render)
            left_out.extend(skipped)
            for job in jobs:
                job_ids[job["id"]] = job["label"]
            queued_total += len(jobs)
            if start_render and jobs:
                render_timeline_jobs(tl, name, jobs, plan["current"])
    except RuntimeError as e:
        log(f"Stopping: {e}")
    finally:
        if original_tl:
            project.SetCurrentTimeline(original_tl)
        if original_page:
            app.OpenPage(original_page)

    if left_out:
        log(f"Not queued ({len(left_out)}): these need a track switched while they render, which "
            f"Resolve can't hold in its queue. Use 'Queue + Render' for them: {', '.join(left_out)}")
    if not start_render and queued_total:
        log(f"{queued_total} job(s) queued. Start them from the Deliver page.")



def on_status(ev):
    if not job_ids:
        log("No jobs from this session yet.")
        return
    log("--- Status ---")
    for jid, label in job_ids.items():
        st = project.GetRenderJobStatus(jid)
        state = st.get("JobStatus", "Unknown")
        pct = st.get("CompletionPercentage", 0)
        extra = f" - {st.get('Error')}" if state == "Failed" and st.get("Error") else ""
        log(f"{state} ({pct}%): {label}{extra}")


def on_close(ev):
    persist()
    track_win.Hide()
    marker_win.Hide()
    disp.ExitLoop()


# ---------------------------------------------------------------------------
# Wire up events and run
# ---------------------------------------------------------------------------
win.On.AddBatch.Clicked = on_add
win.On.UpdateBatch.Clicked = on_update
win.On.RemoveBatch.Clicked = on_remove
win.On.Batches.ItemClicked = on_batch_clicked
win.On.Browse.Clicked = on_browse
win.On.SelAll.Clicked = lambda ev: set_checks("Checked" if items["SelAll"].Checked else "Unchecked")
win.On.Reload.Clicked = on_reload
win.On.QueueOnly.Clicked = lambda ev: queue_jobs(False)
win.On.QueueRender.Clicked = lambda ev: queue_jobs(True)
win.On.Status.Clicked = on_status
win.On.TL.ItemClicked = on_tl_clicked
win.On.EditTracks.Clicked = open_track_editor
track_win.On.TrackWin.Close = close_track_win
track_win.On.TrkClose.Clicked = close_track_win
track_win.On.TrkSave.Clicked = on_trk_save
track_win.On.TrkSaveAll.Clicked = on_trk_copy_all
track_win.On.TrkReset.Clicked = on_trk_reset
track_win.On.TrkClear.Clicked = on_trk_clear
win.On.EditMarkers.Clicked = open_marker_editor
win.On.SubKeyword.EditingFinished = refresh_tracks_column
win.On.SubSource.CurrentIndexChanged = refresh_tracks_column
marker_win.On.MarkerWin.Close = close_marker_win
marker_win.On.MkClose.Clicked = close_marker_win
marker_win.On.MkSave.Clicked = on_mk_save
marker_win.On.MkAll.Clicked = on_mk_all
marker_win.On.MkClear.Clicked = on_mk_clear
marker_win.On.MkRefresh.Clicked = lambda ev: open_marker_editor(ev, mk_editing["name"])
win.On.BatchWin.Close = on_close

refresh_batches()
load_timelines()

win.Show()
disp.RunLoop()
win.Hide()
