# Max's Super Duper Batch Exporter — user guide

Version 2.3.0 · DaVinci Resolve Studio 21 (macOS)

## What it does

The plugin renders every timeline in the bins you tick, in one go, each to that bin's folder, clean or with subtitles. It runs inside DaVinci Resolve Studio, so there's no script to launch and nothing to set up per job beyond ticking bins and picking folders.

A typical job: tick the desired bin, choose a folder, press Render. You get a clean `.mp4` for every timeline in the bin (tick Subtitles to add a `_Subs.mp4` too), rendered with your Master preset, and a notification when they're done.

It can also export one file per marker or just the In to Out range, give each bin its own render preset, name files from a template, and save the whole setup to reuse next time.

**Words used in this guide**

| Term | Meaning in Resolve |
| --- | --- |
| Bin | A folder in the Media Pool. Timelines live in bins, and bins can hold other bins |
| Timeline | An edit: one cut of a video, such as a 30-second ad in 16:9 |
| Render preset | A saved set of render settings (format, codec, quality) from the Deliver page |
| Render queue | The list of render jobs on the Deliver page, waiting to render |
| Track | A layer of a timeline: video tracks V1, V2…, audio A1…, subtitle tracks S1… |
| In and Out points | The start and end of a marked section of a timeline, set with I and O |
| Marker | A coloured flag on a timeline; it can have a name and a duration |
| Edit page, Deliver page | Two of Resolve's pages, chosen along the bottom of the Resolve window |

## Install and update

**What you need**

- **DaVinci Resolve Studio**, the paid version. Workflow Integrations, the plugin type this is, aren't available in the free DaVinci Resolve. Built and tested on Studio 21.
- **A Mac.** The installer is macOS only; Windows and Linux aren't supported yet.
- **git**, to download the plugin. If it isn't installed, macOS offers to install it the first time you type `git` in Terminal.
- An administrator password for the Mac, used once during install.

**First install**

1. Open Terminal and run:

   ```bash
   git clone https://github.com/BeepBoop95/Super-Duper-Batch-Exporter.git ~/Developer/Super-Duper-Batch-Exporter
   cd ~/Developer/Super-Duper-Batch-Exporter
   bash install.sh
   ```

2. Type your Mac password when asked. Resolve's plugin folder is in the system Library, so the installer needs it once.
3. Quit Resolve completely and open it again. Resolve only looks for plugins when it starts.

Keep the clone in a normal local folder such as `~/Developer`. Don't put it in iCloud Drive, Dropbox or OneDrive: synced folders can swap files for placeholders, and the installer may copy an old or empty file.

**Updating**

```bash
cd ~/Developer/Super-Duper-Batch-Exporter
git pull
./install.sh
```

Then quit and reopen Resolve. Your settings, bins, folders and saved setups are kept; they live outside the plugin folder.

**Update notices.** Each time it opens, the plugin asks GitHub whether there's a newer release. If there is, **Update to 2.x.x** appears next to the version number in the toolbar. Click it to see what's new and to copy the exact install command for your copy of the repo; paste it into Terminal, then quit and reopen Resolve. The check only reads the public release list: nothing about you or your projects is sent, and if you're offline it simply doesn't show.

The installer also copies in `WorkflowIntegration.node`, Blackmagic's bridge between the plugin and Resolve. It takes it from the previous install or from Resolve's developer examples. If it can't find one, it stops and says where to look.

## Opening it

Open the project you want to export from, then choose **Workspace > Workflow Integrations > Super Duper Batch Exporter**. The plugin opens in its own window and works on whichever project is open in Resolve.

- **Every launch:** the splash screen shows for a couple of seconds. Click it to skip.
- **First time in a project:** the splash stays up while the plugin reads the project's bins, with a progress bar ("Reading bins 63 of 125"). On a large project, with hundreds of timelines and thousands of clips, this can take a minute or so.
- **Every time after that:** the bin list from last time is ready behind the splash. The splash steps aside after a few seconds at most; the plugin checks Resolve for changes in the background (a thin bar under the toolbar) and updates the list when it's done. The Activity log says whether anything changed.
- **If it can't read the project:** the splash shows the reason and a **Try again** button. The usual causes are no project open, or Resolve busy with a dialog.

Timeline details (tracks, markers, In/Out) are read only for the bins you look at or tick. Until they arrive, the Subtitles and Markers columns show "…". That takes a few seconds per timeline.

## A tour of the window

The window reads left to right: pick bins, check their timelines, fine-tune one timeline, then set how everything exports along the bottom. The numbers match the labelled screenshot below.

![The plugin window with its areas numbered 1 to 16 (example bins and timelines)](images/window-tour.png)

| # | Area | What it's for |
| --- | --- | --- |
| 1 | Setups | Save and recall whole configurations by name |
| 2 | Master preset | The render preset for everything that doesn't set its own |
| 3 | Reload | Re-read bins, timelines, tracks and markers from Resolve |
| 4 | Search | Filter the bin list by bin or timeline name |
| 5 | Bins | Every bin in the project. Tick a bin to export it; click its name to see it |
| 6 | Bin preset | This bin's own render preset, or "Master preset" to use the one in the toolbar |
| 7 | Save exports to | This bin's destination folder, with Choose… to pick one |
| 8 | Timeline list | The bin's timelines: tick box, output filename, render preset, subtitle track, markers, status |
| 9 | Inspector | The selected timeline's tracks and markers |
| 10 | Subtitles | Tick to add a subtitled version; its options appear when ticked |
| 11 | Subtitles | Where subtitles come from: a video track by name, or Resolve's built-in subtitles |
| 12 | Range | Whole timeline, In to out, or one file per marker |
| 13 | Options | Resolution, frame rate, subfolders, filename template, subs suffix |
| 14 | Activity | A log of everything the plugin did, including warnings |
| 15 | Summary | How many files will be made, then live progress during a render |
| 16 | Render | Queue and render now. Add to queue, beside it, only queues |

## Choosing what to export

Everything starts in the bin list: a ticked bin exports, an unticked one doesn't. Each ticked bin has its own folder and, if you want, its own preset.

1. **Tick a bin** in the sidebar. Its timelines appear in the middle, all ticked. The number beside a bin shows ticked timelines out of the total, for example 3/5.
2. **Choose a folder.** Click Choose… under "Save exports to", or type or paste a path. While a ticked bin has no folder, its box glows amber and Render reports a problem.
3. **Optional: set a Bin preset.** Leave it on "Master preset" to use the Master preset in the toolbar. Pick another to send this bin out differently, for example a 9X16 preset for a social bin. For a single timeline, use its Preset column (see Timelines and filenames).
4. **Repeat** for each bin. Every bin keeps its own settings.

Things worth knowing:

- **Clicking a bin's name** shows it without ticking it. An unticked bin shows an **Export this bin** button instead of its timelines.
- **Include sub-bins** adds the timelines from every bin inside this one to the same export, using this bin's folder.
- **Option-click a bin's box** to tick or untick it together with every bin inside it. Each of those bins exports to its own folder, so give each one a folder (or use Include sub-bins on the parent instead).
- **Search** (top of the sidebar) matches bin names and timeline names. A bin with a matching timeline stays listed, and Enter opens the first match. Ticked bins always stay visible.
- **Unticking a bin** keeps its folder and choices, so ticking it again brings them back.
- **Ticks and folders are saved per project.** A scratch project's bins never show up in your working project.

## Timelines and filenames

Every timeline in a ticked bin exports unless you untick it. Filenames come from a template, and you can override any single one.

**Picking timelines**

- Untick a timeline's box to leave it out. The box in the header ticks or unticks the whole bin.
- Click a row to show that timeline in the inspector on the right.
- With the list selected, the up and down arrows move between timelines and Space ticks or unticks.

**Preset per timeline**

Presets work at three levels, and the most specific one wins:

| Level | Where you set it | Applies to |
|---|---|---|
| Master preset | Toolbar, top right | Every timeline, unless something below overrides it |
| Bin preset | Above the bin's folder | Every timeline in that bin |
| Timeline preset | The timeline's Preset column | That timeline only |

The Preset column shows the preset each timeline will actually use. Grey means it's inherited from the Bin preset, or the Master preset if the bin doesn't set one. To give one timeline its own preset, pick it from that row's dropdown; it turns pink. To make it follow the bin again, choose the first option in the dropdown (listed under "Bin preset" or "Master preset").

Leave the Bin preset and Preset column alone and everything renders with the Master preset.

**How a file is named**

The Filename column shows each row's name, then in grey whatever gets added to it: `+ _Subs` when a subtitled copy is made as well, or the marker names when exporting markers (`_Hero + 3 more`). Hover over it to see every file the row will write.

A file's name is the filename column, then a marker name when exporting markers, then `_Subs` for the subtitled version, for example `Brand film 60s_Hero_Subs.mp4`. Clean files get no suffix. Characters a Mac can't use in a filename become `_`.

**Filename template** (Options > Filename) sets the filename column for every row. The default `{timeline}` uses the timeline's name.

| Token | Becomes |
| --- | --- |
| `{timeline}` | The timeline's name |
| `{bin}` | The bin's name (just the last part, e.g. Promos) |
| `{project}` | The Resolve project's name |
| `{date}` | Today, as 2026-12-01 |
| `{preset}` | The render preset that timeline uses |

For example, `{bin}_{timeline}_{date}` gives `Promos_Spring Sale 30s_2026-12-01_Subs.mp4`.

**Renaming one file:** click its filename and type. A hand-typed name shows in pink and stays when the template changes. Clear the field to go back to the template.

**Subs suffix** (Options, shown when Subtitles is ticked) is added to subtitled files: `_Subs` by default. Clean files have no suffix.

**Put each timeline in its own subfolder** (Options) writes each timeline's files into a folder named after its filename, inside the bin's folder.

## Subtitles

By default every timeline exports as one clean file, without subtitles, named just like the timeline (`Brand film 60s.mp4`).

Tick **Subtitles** to add a subtitled version. Its options appear next to it:

- **Built-in / Video track:** where the subtitles come from (below).
- **Also export clean:** ticked, you get both files, `Brand film 60s.mp4` and `Brand film 60s_Subs.mp4`. Unticked, you get only the subtitled one.

Untick **Subtitles** again and the options go away. Clean files still turn off any subtitle track the plugin finds (see Video track below), so a timeline whose `subs` track is switched on still exports clean.

**Subtitles: Video track** (subtitles made as clips)

Use this when your subtitles are clips on their own video track, such as Text+ captions or the titles a captioning plugin generates, on a track named `subs`.

- The plugin finds the track by name. **Track names** lists the names it looks for, `subs, sub` by default, ignoring capitals. Add names separated by commas if some timelines use another.
- The Subtitles column says what each timeline gets: **Off**, **On**, or **On + clean** (both files). **No track** (orange) means no track matched, so the subtitled file would have none. Hover to see which track it found, for example V3 "subs".
- For a clean file, the plugin switches that track off just while the file renders, then switches it back on. Resolve only allows track switching on the Edit page, so it jumps to Edit during the render and returns to your page afterwards.

**Subtitles: Built-in**

Uses Resolve's own subtitle track (S1 in the inspector) and leaves your tracks alone. **Format** sets how they're delivered:

- **Burn into video:** drawn into the picture.
- **Embedded in file:** a subtitle stream inside the file, which players can switch on or off.
- **Separate file:** a subtitle file next to the video.

**Per-timeline track settings** (inspector > Tracks)

- **On:** untick to leave a track out of this timeline's export, for example a temp music track. It's switched off only while rendering.
- **Subs:** tick to treat a track as subtitles even if its name doesn't match.
- Hovering a timeline's Subtitles cell tells you if its track settings were changed. **Reset to current state** undoes your changes. **Match to ticked timelines** copies them to every other ticked timeline, matching tracks by number (V1, V2, A1…).

**Empty subtitle tracks:** if a timeline's subtitle track has no clips, as on a 1X1 cut without captions, its Subtitles column says **Empty**. Only the clean file is made, because the two would be identical.

## Range

Range sets how much of each timeline renders: all of it, its In to Out section, or one file per chosen marker.

- **Whole:** the full timeline.
- **In to out:** the range between the In and Out points marked on each timeline (press I and O in Resolve). A timeline with no In/Out renders whole, and the issues list says so.
- **Markers:** one file per marker you tick, covering that marker's duration and named after it.

**Exporting markers**

1. Set Range to **Markers**.
2. Click a timeline, open the **Markers** tab in the inspector, and tick the markers to export. Each line shows the marker's colour, start timecode and length. The tick box at the top ticks all of them.
3. The Markers column shows the count picked, for example 2 of 3. A timeline with none picked exports whole.

Give markers a duration in Resolve: a marker with no duration is one frame long. Give ticked markers on one timeline different names: two with the same name would write the same file, so the plugin stops before rendering and lists them.

Your picks survive Reload, as long as the markers are still in the same place.

## Rendering

Use **Render** for anything with Video track subtitles. **Add to queue** can't hold a clean file of a timeline whose subtitle track is on, because Resolve reads track on/off when a job renders, not when it's queued.

**Render** queues every file, then renders them in two passes: all the clean files, then all the subtitled files. Each timeline's subtitle track is off only during its clean pass and back on afterwards. When it's done, Resolve is left on the timeline and page you started from.

While it runs, leave Resolve alone: switching timelines or toggling tracks mid-render can end up in the files. Jobs already sitting in Resolve's render queue aren't touched; only this run's jobs render.

**Add to queue** puts the files in Resolve's render queue (Deliver page) without rendering, so you can start them later. Anything that needs a track switched is left out and listed in the Activity log. In practice: with Built-in subtitles everything queues; with Video track subtitles, only the files that match the timeline as it stands now do (usually the subtitled files, since the subs track is normally on). To queue clean files, switch the subs track off in Resolve first.

**Stopping.** While a render runs, **Render** turns into **Stop** (or press ⌘.). The plugin stops Resolve's render, skips anything not started, takes this run's unrendered jobs out of Resolve's render queue, and switches subtitle tracks back on. Rows that didn't finish say **Stopped**. A file that was mid-render when you stopped is incomplete; delete it or render again.

**Following progress**

- Each row's Status shows a bar and percentage, then the outcome.
- The bottom bar shows the whole run, for example "Rendering 3 of 10 · 42% · about 3 min left".
- Activity lists each file as it's queued, rendered and checked.

| Status | Meaning |
| --- | --- |
| Waiting | Queued, not started yet |
| Rendering 40% | In progress |
| Done | Rendered and passed the output check |
| Done – check | Rendered, but the file's length or size isn't what was asked for, or it's incomplete. See the CHECK line in Activity |
| Failed | Resolve reported an error, or a track wouldn't switch. Activity says which |
| Queued / Partly queued | Add to queue only: all or some of its files are in Resolve's queue |
| Left out | Nothing could be queued for it (needs Render) |
| Stopped | You pressed Stop before this timeline finished |

The Status column appears once there's something to show, so the list has more room for names before a render.

**Output check.** After each file finishes, the plugin opens it and compares its length (to the frame) and picture size with what was asked for. It also spots files that were cut off mid-write, which can happen in synced folders such as iCloud Drive. The last Activity line sums it up, for example "Output check: all 10 files have the expected length and size".

**When it's done** you get a Mac notification; click it to open the folder. The bottom bar sums up the run next to **Open folder**, for example "12 rendered · 1 to check · 4 min 12 s"; it turns orange if anything failed, needs a check or was stopped. The first time, macOS may ask whether to allow notifications.

## The issues list

Before anything renders, the plugin checks the setup and lists what's wrong. The orange "1 issue" link in the bottom bar opens the list at any time; Render and Add to queue open it automatically when there's something to see.

Each issue says which bins or files it affects, why it matters, and how to fix it. There are three kinds:

| Kind | Label | What happens |
| --- | --- | --- |
| Problem | Stops everything | Nothing runs until it's fixed. The dialog only offers Close |
| Skipped | Skipped | Add to queue only: those files are left out; the rest can go ahead with Queue the rest |
| Note | Heads up | Runs as described; Render anyway carries on |

**Problems:** a ticked bin with no folder; no Master preset chosen, or a Bin or timeline preset that no longer exists in Resolve; two exports that would write the same file; timelines whose tracks are still being read from Resolve.

**Notes:** timelines with no subtitle track found; an empty subtitle track; no In/Out set while Range is In to out; no markers ticked while Range is Markers; no built-in subtitle track while Subtitles is Built-in.

## Setups, undo and options

**Saved setups** keep a whole configuration under a name, such as "Holiday deliverables", so a recurring job is one click.

- **Save:** Setups (toolbar) > **Save current setup…**, type a name, Save. It stores the ticked bins with their folders, sub-bin choice and presets, any per-timeline presets, plus Subtitles (and Also export clean), Track names, Range, the Master preset and Options.
- **Load:** pick the name from the Setups menu. Bins not in the open project are skipped and listed in Activity. Bins are matched by path, so a setup also works in another project with the same bin layout.
- **Update** or **Delete** the setup you last loaded or saved, from the same menu.

**Undo.** ⌘Z undoes the last tick: bins, timelines, markers, track settings, a bin's or timeline's preset, or loading a setup. ⇧⌘Z redoes it. In a text field, ⌘Z undoes typing as usual.

**Options** (bottom bar)

- **Match each timeline's resolution:** renders at each timeline's own size, so 16X9, 9X16 and 1X1 timelines can share one preset. On by default.
- **Match frame rate:** renders at each timeline's frame rate. On by default.
- **Put each timeline in its own subfolder**, **Filename** template and **Subs suffix:** see Timelines and filenames.

**Reload** (toolbar, circular arrow) re-reads the project after you've changed it in Resolve: new timelines, renamed tracks, moved markers, new In/Out points. Your ticks, filenames, marker picks and track settings are kept.

**Saved automatically:** ticked bins and folders per project, Subtitles, Range, presets, options and setups. They come back next time you open the plugin.

## Troubleshooting

Most problems show up in Activity first, so open it before anything else.

| Symptom | What to do |
| --- | --- |
| The plugin isn't in Workspace > Workflow Integrations | Quit Resolve fully and reopen it. If it's still missing, run `bash install.sh` again and read its last lines |
| Splash says it couldn't read the project | Open a project in Resolve, close any open dialogs, then press Try again |
| Subtitles or Markers column stays on "…" | Resolve is slow with that bin's timelines. Wait, or press Reload. Activity shows any error |
| Subtitles column says No track | The subtitle track's name isn't in Track names. Add it, or tick Subs on that track in the inspector |
| A clean file still has subtitles | Hover the Subtitles cell to check it found the right track, and use Render, not Add to queue. Make sure no other track also carries the captions |
| No update notice, though there's a newer version | The check needs internet access to github.com when the plugin opens. Update by hand: `git pull`, then `./install.sh` |
| "Done – check" on a row | Read the CHECK line in Activity: it gives the file's length and size against what was asked for |
| A file is incomplete | Render to a local folder, not iCloud Drive or another synced folder, then move the files |
| "FAILED: Resolve didn't switch tracks" | Resolve ignored the track change. Make sure the timeline isn't locked and Resolve isn't showing a dialog, then render again |
| Plugin window stops updating | Click the window once to bring it to the front |
| Something else | Open an issue on GitHub (see below) describing what you clicked, with the log file attached |

**Good practice**

- Try a new kind of job on a short scratch timeline first.
- Keep subtitle tracks named consistently (`subs`) across projects.
- Render to a local drive, then copy to the server or a synced folder.
- Save a setup for each recurring delivery.

## Getting help and contributing

The plugin is open source and developed on GitHub. Questions, bug reports and ideas all go there.

- **Report a problem:** open an issue at [github.com/BeepBoop95/Super-Duper-Batch-Exporter/issues](https://github.com/BeepBoop95/Super-Duper-Batch-Exporter/issues). Include your Resolve version (DaVinci Resolve > About DaVinci Resolve), your macOS version, what you clicked, what you expected, and the log file `batch-export.log` (see Quick reference).
- **Suggest a feature:** open an issue describing the job you're trying to do, not just the button you want.
- **Contribute code:** fork the repo, make your change on a branch, run the tests with `node --test test/*.test.js`, and open a pull request. The repo's [README](../README.md) explains how the code is laid out and how to preview the window in a browser without Resolve.

## Quick reference

| Keys | Does |
| --- | --- |
| ⌘R | Render (shows the issues list first if there is one) |
| ⌘. | Stop the render |
| ⌘F | Search bins and timelines |
| Esc on the splash screen | Skip it (clicking it works too) |
| ⌘Z / ⇧⌘Z | Undo / redo the last tick |
| Option-click a bin's box | Tick or untick it with every bin inside it |
| ↑ ↓ in the timeline list | Move between timelines |
| Space in the timeline list | Tick or untick the selected timeline |
| Enter in Search | Open the first matching bin |
| Esc in Search | Clear the search |

**Filename tokens:** `{timeline}` `{bin}` `{project}` `{date}` `{preset}`

| What | Where |
| --- | --- |
| The plugin, as installed | `/Library/Application Support/Blackmagic Design/DaVinci Resolve/Workflow Integration Plugins/com.batchexport.resolve` |
| Settings, saved bin lists and the log (`batch-export.log`) | The plugin's data folder, usually `~/Library/Application Support/batch-export` |
| Source code and updates | [github.com/BeepBoop95/Super-Duper-Batch-Exporter](https://github.com/BeepBoop95/Super-Duper-Batch-Exporter) |
| Changes in each version | [CHANGELOG.md](../CHANGELOG.md) |
| Step-by-step checks inside Resolve | [TESTING.md](../TESTING.md) |
