#!/bin/bash
# Installs Super Duper Batch Exporter into DaVinci Resolve Studio.
# Run it from Terminal:   bash install.sh          (add --devtools to open Electron dev tools on launch)
# It asks for your admin password once (the plugins folder is in the system Library).
# It COPIES the plugin (not a symlink). To update: git pull, then run this again.
# Re-run it after every change to the plugin, then quit and reopen Resolve.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERE/plugin"
DEST="/Library/Application Support/Blackmagic Design/DaVinci Resolve/Workflow Integration Plugins/com.batchexport.resolve"

# WorkflowIntegration.node is Blackmagic's bridge to Resolve. It ships with Resolve, so it isn't in the
# repo: take it from an earlier install of this plugin, or from Resolve's developer examples.
if [ ! -f "$SRC/WorkflowIntegration.node" ]; then
    for cand in "$DEST/WorkflowIntegration.node" \
        "/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Workflow Integrations/Examples/SamplePlugin/WorkflowIntegration.node"; do
        if [ -f "$cand" ]; then cp "$cand" "$SRC/WorkflowIntegration.node"; echo "Using WorkflowIntegration.node from: $cand"; break; fi
    done
fi
if [ ! -f "$SRC/WorkflowIntegration.node" ]; then
    echo "Can't find WorkflowIntegration.node. In Finder, look under"
    echo "  /Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Workflow Integrations/Examples/"
    echo "and copy it into: $SRC"
    exit 1
fi

for f in manifest.xml main.js preload.js renderer.js engine.js settings.js update.js index.html WorkflowIntegration.node; do
    [ -f "$SRC/$f" ] || { echo "Missing $SRC/$f"; exit 1; }
done

if pgrep -x "Resolve" >/dev/null; then
    echo "Note: DaVinci Resolve is running. Quit and reopen it after this finishes (it scans plugins at startup)."
fi

echo "Installing to: $DEST"
sudo mkdir -p "$DEST"
sudo rsync -a --delete --exclude '.devtools' --exclude '.source' "$SRC"/ "$DEST"/   # --delete clears files removed from the plugin
# Remember where this copy of the repo lives, so the plugin's update notice can give the exact command.
echo "$HERE" | sudo tee "$DEST/.source" >/dev/null
if [ "${1:-}" = "--devtools" ]; then sudo touch "$DEST/.devtools"; echo "Dev tools will open on launch."; else sudo rm -f "$DEST/.devtools"; fi
echo "Installed. Files:"
ls -1 "$DEST"
echo
echo "Next: quit and reopen Resolve, then Workspace > Workflow Integrations > Super Duper Batch Exporter."
