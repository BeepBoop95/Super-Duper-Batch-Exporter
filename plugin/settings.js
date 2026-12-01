'use strict';
// Saved UI settings (batches, preset, options). Stored as JSON in the plugin's data folder.
// First run imports what it can from the Python script's ~/.resolve_batch_export.json.
const fs = require('fs');
const os = require('os');
const path = require('path');

const V14_PATH = path.join(os.homedir(), '.resolve_batch_export.json');

const SUB_FORMATS = { 'Burn into video': 'BurnIn', 'Embedded in file': 'EmbeddedCaptions', 'Separate file': 'SeparateFile' };

function fromV14(old) {
    if (!old || typeof old !== 'object') return null;
    const s = {
        batches: (old.batches || []).filter((b) => b && b.bin).map((b) => ({ bin: b.bin, recurse: Boolean(b.recurse), dest: b.dest || '' })),
        range: old.marker_mode ? 'markers' : old.in_out ? 'inout' : 'whole',
        source: old.sub_source === 'builtin' ? 'builtin' : 'video',
        options: {}
    };
    if (old.preset) s.preset = old.preset;
    if (old.sub_track_names) s.trackNames = old.sub_track_names;
    if (SUB_FORMATS[old.sub_mode]) s.format = SUB_FORMATS[old.sub_mode];
    if ('no_subs_suffix' in old) s.options.sfxNo = old.no_subs_suffix;
    if ('with_subs_suffix' in old) s.options.sfxSubs = old.with_subs_suffix;
    if ('subfolders' in old) s.options.subfolders = Boolean(old.subfolders);
    if ('match_res' in old) s.options.matchRes = Boolean(old.match_res);
    if ('match_fps' in old) s.options.matchFps = Boolean(old.match_fps);
    return s;
}

function load(file, v14Path = V14_PATH) {
    try { return { settings: JSON.parse(fs.readFileSync(file, 'utf8')), imported: false }; } catch (e) { /* first run */ }
    try {
        const s = fromV14(JSON.parse(fs.readFileSync(v14Path, 'utf8')));
        if (s && s.batches.length) return { settings: s, imported: true };
    } catch (e) { /* nothing to import */ }
    return { settings: null, imported: false };
}

function save(file, settings) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(settings, null, 2));
}

module.exports = { load, save, fromV14 };
