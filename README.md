# Max's Super Duper Batch Exporter

A DaVinci Resolve Studio Workflow Integration plugin that exports many timelines at once, with and
without subtitles.

- Tick whole bins; each bin gets its own destination folder and, if you like, its own render preset.
- Clean files by default; tick Subtitles to add a `_Subs` version (or export only that). Subtitles come
  from a video track named `subs` (switched off only while clean files render, then restored) or from
  Resolve's built-in subtitle track.
- Range: whole timeline, In to Out, or one file per marker.
- Filename templates (`{timeline}` `{bin}` `{project}` `{date}` `{preset}`), saved setups, undo for ticks.
- Stop button mid-render (tracks restored, unrendered jobs cleared), full output names in the list.
- Checks each rendered file's length and size, and notifies you when a render finishes.
- Tells you when a new release is out, with the exact command to install it.

**New here? Start with the [user guide](docs/USER_GUIDE.md)**: install, a tour of the window, and every feature step by step.

Built and tested on DaVinci Resolve Studio 21 (macOS). See `CHANGELOG.md` for what's new.

## Install

Clone to a local folder (not iCloud Drive or another synced folder), then run the installer:

```bash
git clone https://github.com/BeepBoop95/Super-Duper-Batch-Exporter.git ~/Developer/Super-Duper-Batch-Exporter
cd ~/Developer/Super-Duper-Batch-Exporter
bash install.sh
```

It asks for your Mac password once (Resolve's plugin folder is in the system Library). Then quit and
reopen Resolve and open **Workspace > Workflow Integrations > Super Duper Batch Exporter**.

`WorkflowIntegration.node` (Blackmagic's bridge to Resolve) isn't in this repo; `install.sh` copies it
from a previous install or from Resolve's developer examples.

## Update

When a new release is out, the plugin shows **Update to x.y.z** next to its version number, with the
command to run. Or by hand:

```bash
cd ~/Developer/Super-Duper-Batch-Exporter
git pull
./install.sh
```

Then quit and reopen Resolve (it only loads plugins at startup).

## Develop

- `plugin/engine.js`: everything that talks to Resolve (reading projects, queueing, rendering).
- `plugin/renderer.js`, `index.html`, `css/`: the window. `main.js` / `preload.js`: Electron glue.
- Tests: `node --test test/*.test.js` runs the engine against a fake Resolve (`test/fake-resolve.js`) that models
  the real page and track behaviour described in `NOTES.md`.
- Preview the window without Resolve: open `plugin/index.html` in a browser; `plugin/dev/mock-api.js`
  stands in for Resolve.
- `bash install.sh --devtools` opens Electron's dev tools when the plugin starts.
- Log file: `~/Library/Application Support/<plugin>/batch-export.log` (connection, timing, marker frame data).
- Manual test pass inside Resolve: `TESTING.md`.

### Releasing

The update notice reads GitHub's **latest release**, so every version people should install needs one:

1. Bump the version in `plugin/package.json` and `plugin/manifest.xml` (a test checks they match) and add
   a `CHANGELOG.md` entry.
2. Merge to `main`, then publish a release tagged `v<version>` (e.g. `v2.3.0`) from `main`, with that
   changelog entry as the notes. The notes appear in the plugin's update dialog.

Drafts and pre-releases are ignored by the check.

`batch_export_v1.5.py` and `reference/` are the earlier Python script versions this replaced.

## License

MIT, see [LICENSE](LICENSE). Fonts in `plugin/fonts/` are under the SIL Open Font License (licence files alongside). `WorkflowIntegration.node` belongs to Blackmagic Design and isn't included.
