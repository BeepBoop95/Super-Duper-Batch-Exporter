'use strict';
// Batch Export engine. Pure logic on top of Resolve's Promise API: no Electron, no UI, so it can be
// tested against a fake Resolve (see ../test/engine.test.js).
//
// Facts this relies on (NOTES.md, Resolve 21.0.2.4):
//  - Resolve reads track on/off state when a job RENDERS, not when it is queued.
//  - SetTrackEnable only works on the Edit page; LoadRenderPreset/SetRenderSettings/AddRenderJob
//    switch to Deliver. So every track switch goes through OpenPage('edit') first.
//  - IsRenderingInProgress can return early; poll GetRenderJobStatus instead.
//  - Page/timeline changes are asynchronous; wait and retry before queueing.

const fs = require('fs');
const path = require('path');

const FINISHED = ['Complete', 'Failed', 'Cancelled'];
const TRACK_TYPES = [['video', 'V'], ['audio', 'A'], ['subtitle', 'S']];
const DEFAULT_TIMING = { pageSettle: 1000, queueSettle: 1000, queueTries: 4, poll: 1000, verifyWait: 400 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const safeName = (name) => String(name).replace(/[<>:"/\\|?*]/g, '_').trim();

function framesToTc(frames, fps) {
    const f = Math.max(Math.round(fps), 1);
    let s = Math.floor(frames / f);
    const ff = frames % f;
    let m = Math.floor(s / 60); s %= 60;
    const h = Math.floor(m / 60); m %= 60;
    const p = (n) => String(n).padStart(2, '0');
    return `${p(h)}:${p(m)}:${p(s)}:${p(ff)}`;
}

const splitNames = (text) => String(text || '').split(',').map((n) => n.trim().toLowerCase()).filter(Boolean);

/* ---------- Reading the project ---------- */

async function readTracks(tl) {
    const out = [];
    for (const [type, abbr] of TRACK_TYPES) {
        const count = Number(await tl.GetTrackCount(type)) || 0;
        for (let i = 1; i <= count; i++) {
            let on = true, name = '';
            try { on = Boolean(await tl.GetIsTrackEnabled(type, i)); } catch (e) { /* keep default */ }
            try { name = (await tl.GetTrackName(type, i)) || ''; } catch (e) { /* keep default */ }
            // Clip count, so an empty subtitle track can be spotted (null = unknown).
            let clips = null;
            if (type !== 'audio') {
                try { const list = await tl.GetItemListInTrack(type, i); clips = Array.isArray(list) ? list.length : Object.keys(list || {}).length; } catch (e) { /* unknown */ }
            }
            out.push({ key: `${type}:${i}`, id: `${abbr}${i}`, name, on, clips });
        }
    }
    return out;
}

// Resolve can report GetStartFrame one frame low on fractional-rate timelines (seen at 23.976 in Studio 21:
// a timeline starting 01:00:00:00 reports 86399, not 86400). Marker ranges built on it render a frame early
// and the first marker loses a frame. Use the start timecode when the API offers it; otherwise, on
// fractional rates, a start one frame short of a whole second is taken to be that second.
async function startFrameOf(tl, fps) {
    let fromApi = NaN;
    try { fromApi = Number(await tl.GetStartFrame()); } catch (e) { /* fall through */ }
    const nominal = Math.max(Math.round(fps), 1);
    try {
        if (typeof tl.GetStartTimecode === 'function') {
            const tc = String((await tl.GetStartTimecode()) || '');
            const m = tc.match(/^(\d+):(\d+):(\d+):(\d+)$/);   // non-drop only; drop-frame falls through
            if (m) return ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * nominal + +m[4];
        }
    } catch (e) { /* fall through */ }
    if (!Number.isFinite(fromApi)) return 0;
    const fractional = Math.abs(fps - nominal) > 0.001;
    if (fractional && fromApi % nominal === nominal - 1) return fromApi + 1;
    return fromApi;
}

async function readMarkers(tl) {
    let raw = {};
    try { raw = (await tl.GetMarkers()) || {}; } catch (e) { return []; }
    const out = [];
    for (const [frame, info] of Object.entries(raw)) {
        const dur = Math.max(Math.round(Number(info.duration) || 1), 1);
        out.push({ raw: frame, offset: Math.round(Number(frame)), color: info.color || '', name: info.name || '', dur, note: info.note || '' });
    }
    return out.sort((a, b) => a.offset - b.offset);
}

async function getInOut(tl) {
    let marks;
    try { marks = (await tl.GetMarkInOut()) || {}; } catch (e) { return null; }
    for (const kind of ['video', 'audio']) {
        const m = marks[kind];
        if (m && 'in' in m && 'out' in m) return [Number(m.in), Number(m.out)];
    }
    return null;
}

// Run fn over items with at most `limit` calls to Resolve in flight. Big projects made one-at-a-time reading
// take minutes; Resolve answers concurrent requests fine.
async function pmap(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
}

async function walkFolders(folder, prefix = '') {
    const name = await folder.GetName();
    const p = prefix ? `${prefix}/${name}` : name;
    const out = [[p, folder]];
    const subs = (await folder.GetSubFolderList()) || [];
    for (const list of await pmap(subs, 8, (sub) => walkFolders(sub, p))) out.push(...list);
    return out;
}

// Timeline names in one bin. Only clips whose name matches a timeline get the (slower) type check,
// so bins full of media cost one call per clip instead of two.
async function timelineNamesIn(folder, timelineNames) {
    const clips = (await folder.GetClipList()) || [];
    const names = await pmap(clips, 16, async (clip) => {
        try {
            const name = await clip.GetName();
            if (!timelineNames.has(name)) return null;
            return (await clip.GetClipProperty('Type')) === 'Timeline' ? name : null;
        } catch (e) { return null; }
    });
    return names.filter(Boolean);
}

async function timelinesByName(project) {
    const map = new Map();
    const n = Number(await project.GetTimelineCount()) || 0;
    const list = await pmap(Array.from({ length: n }, (_, i) => i + 1), 8, async (i) => {
        const tl = await project.GetTimelineByIndex(i);
        return [await tl.GetName(), tl];
    });
    for (const [name, tl] of list) if (!map.has(name)) map.set(name, tl);   // first one wins if names repeat
    return map;
}

async function getProject(resolve) {
    const project = await (await resolve.GetProjectManager()).GetCurrentProject();
    if (!project) throw new Error('No project is open');
    return project;
}

// Everything the UI needs: bins, presets, and per-timeline tracks, markers and In/Out.
// Timeline objects by name for the open project, kept between calls so reading details later is cheap.
let tlCache = { project: null, map: null };

async function timelineMap(project, refresh) {
    const name = await project.GetName();
    if (refresh || !tlCache.map || tlCache.project !== name) tlCache = { project: name, map: await timelinesByName(project) };
    return tlCache.map;
}

// Tracks, markers and In/Out for one timeline. Resolve is slow to answer these for timelines that
// aren't open (a few seconds each in big projects), so the UI asks only for the bins it shows.
async function readDetails(tl, subNames) {
    const fps = Number(await tl.GetSetting('timelineFrameRate')) || 24;
    const [start, rawTracks, rawMarkers, inOut] = await Promise.all([startFrameOf(tl, fps), readTracks(tl), readMarkers(tl), getInOut(tl)]);
    const tracks = rawTracks.map((t) => ({ ...t, sub: t.key.startsWith('video:') && subNames.includes(t.name.trim().toLowerCase()) }));
    const markers = rawMarkers.map((m) => ({
        offset: m.offset, color: m.color, name: m.name, dur: m.dur, note: m.note,
        pos: framesToTc(start + m.offset, fps), picked: false
    }));
    let debug = '';
    if (markers.length) {
        let rawTc = '', rawStart = '';
        try { rawTc = String(await tl.GetStartTimecode()); } catch (e) { rawTc = 'n/a'; }
        try { rawStart = String(await tl.GetStartFrame()); } catch (e) { rawStart = 'n/a'; }
        debug = `fps=${fps} startTc=${rawTc} startFrame=${rawStart} used=${start} markerFrames=${rawMarkers.map((m) => m.raw).join(',')}`;
    }
    return { tracks, markers, inOut: Boolean(inOut), debug, loaded: true };
}

// Bins, presets and which timelines live in which bin. With details: false the timelines come back
// without tracks or markers (loaded: false); fetch those with getTimelineDetails.
async function getProjectData(resolve, { trackNames = 'subs, sub', details = true } = {}, progress = () => {}) {
    const project = await getProject(resolve);
    const subNames = splitNames(trackNames);
    progress({ stage: 'Finding timelines' });
    const byName = await timelineMap(project, true);
    progress({ stage: `Found ${byName.size} timelines. Reading bins` });
    const root = await (await project.GetMediaPool()).GetRootFolder();
    const folders = await walkFolders(root);
    const names = new Set(byName.keys());
    const found = [];
    const seen = new Set();
    let binsDone = 0;
    await pmap(folders, 6, async ([bin, folder]) => {
        for (const name of await timelineNamesIn(folder, names)) {
            if (seen.has(`${bin}|${name}`)) continue;
            seen.add(`${bin}|${name}`);
            found.push([bin, name]);
        }
        progress({ stage: 'Reading bins', done: ++binsDone, total: folders.length });
    });
    const order = new Map(folders.map(([p], i) => [p, i]));
    found.sort((a, b) => (order.get(a[0]) - order.get(b[0])) || a[1].localeCompare(b[1], undefined, { numeric: true }));
    let tlDone = 0;
    const timelines = await pmap(found, 6, async ([bin, name]) => {
        if (!details) return { name, bin, tracks: [], markers: [], inOut: false, custom: false, loaded: false };
        const d = await readDetails(byName.get(name), subNames);
        progress({ stage: 'Reading timelines', done: ++tlDone, total: found.length });
        return { name, bin, custom: false, ...d };
    });
    return {
        project: await project.GetName(),
        presets: (await project.GetRenderPresetList()) || [],
        bins: folders.map(([p]) => p),
        timelines
    };
}

async function getProjectName(resolve) {
    return (await getProject(resolve)).GetName();
}

async function getTimelineDetails(resolve, { names = [], trackNames = 'subs, sub' } = {}, progress = () => {}) {
    const project = await getProject(resolve);
    const subNames = splitNames(trackNames);
    let byName = await timelineMap(project, false);
    if (names.some((n) => !byName.has(n))) byName = await timelineMap(project, true);
    let done = 0;
    const out = await pmap(names, 6, async (name) => {
        const tl = byName.get(name);
        const d = tl ? await readDetails(tl, subNames) : { tracks: [], markers: [], inOut: false, loaded: true, missing: true };
        progress({ stage: 'Reading timelines', done: ++done, total: names.length });
        return { name, ...d };
    });
    return out;
}

/* ---------- Planning (pure) ---------- */

// Which tracks are on for each version of a timeline. `tracks` come from the UI:
// [{ key, on, sub, cur }]  cur = the track's state in Resolve right now.
function trackPlan(tracks, source) {
    const current = {}, nosubs = {}, subs = {}, subKeys = [];
    for (const t of tracks) {
        const sub = source === 'video' && t.sub;
        current[t.key] = Boolean(t.cur);
        nosubs[t.key] = sub ? false : Boolean(t.on);
        subs[t.key] = sub ? true : Boolean(t.on);
        if (sub) subKeys.push(t.key);
    }
    return { current, nosubs, subs, subKeys };
}

const sameStates = (a, b) => {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
};

function variantsFor(payload) {
    const no = { suffix: payload.options.sfxNo, withSubs: false };
    const yes = { suffix: payload.options.sfxSubs, withSubs: true };
    return payload.versions === 'both' ? [no, yes] : payload.versions === 'subs' ? [yes] : [no];
}

// An item can ask for a single version (e.g. its subtitle track is empty, so both files would match).
const itemVariants = (payload, item) => variantsFor(item.single ? { ...payload, versions: item.single } : payload);

function findClash(payload) {
    const seen = new Set();
    for (const item of payload.items) {
        const variants = itemVariants(payload, item);
        const folder = payload.options.subfolders ? path.join(item.dest, safeName(item.filename)) : item.dest;
        const tags = payload.range === 'markers' && item.markers.length ? item.markers.map((m) => `_${safeName(m.name)}`) : [''];
        for (const tag of tags) for (const v of variants) {
            const file = `${safeName(item.filename)}${tag}${v.suffix}`;
            const key = `${folder}|${file.toLowerCase()}`;
            if (seen.has(key)) return `'${file}' would be written twice to ${folder}`;
            seen.add(key);
        }
    }
    return null;
}

/* ---------- Output check ---------- */

// null if an .mp4/.mov/.m4v looks complete, else a short reason. Resolve writes a placeholder
// header first and only completes it (the 'moov' box) when the render ends.
function videoFileProblem(file) {
    try {
        const size = fs.statSync(file).size;
        const fd = fs.openSync(file, 'r');
        try {
            let pos = 0;
            const head = Buffer.alloc(16);
            while (pos < size) {
                if (fs.readSync(fd, head, 0, 8, pos) < 8) break;
                let box = head.readUInt32BE(0);
                const kind = head.toString('latin1', 4, 8);
                if (box === 1) {
                    fs.readSync(fd, head, 8, 8, pos + 8);
                    box = Number(head.readBigUInt64BE(8));
                } else if (box === 0) {
                    box = size - pos;
                }
                if (kind === 'moov') return null;
                if (box < 8) break;
                pos += box;
            }
        } finally { fs.closeSync(fd); }
        return `incomplete (${(size / 1e6).toFixed(1)} MB, no 'moov' index)`;
    } catch (e) {
        return `couldn't be read (${e.message})`;
    }
}

// Read length and picture size from an MP4/MOV header (the 'moov' box), without any external tools.
// Returns { seconds, frames, width, height } for the first video track, or null if it can't be read.
function movieInfo(file) {
    let fd;
    try {
        fd = fs.openSync(file, 'r');
        const size = fs.fstatSync(fd).size;
        const head = Buffer.alloc(16);
        let pos = 0, moov = null;
        while (pos + 8 <= size) {
            fs.readSync(fd, head, 0, 8, pos);
            let len = head.readUInt32BE(0), hdr = 8;
            const kind = head.toString('latin1', 4, 8);
            if (len === 1) { fs.readSync(fd, head, 8, 8, pos + 8); len = Number(head.readBigUInt64BE(8)); hdr = 16; }
            else if (len === 0) len = size - pos;
            if (len < hdr) return null;
            if (kind === 'moov') {
                if (len > 64e6) return null;
                moov = Buffer.alloc(len - hdr);
                fs.readSync(fd, moov, 0, len - hdr, pos + hdr);
                break;
            }
            pos += len;
        }
        if (!moov) return null;
        const kids = (buf, from = 0, to = buf.length) => {
            const out = [];
            let p = from;
            while (p + 8 <= to) {
                let len = buf.readUInt32BE(p), hdr = 8;
                const kind = buf.toString('latin1', p + 4, p + 8);
                if (len === 1) { len = Number(buf.readBigUInt64BE(p + 8)); hdr = 16; } else if (len === 0) len = to - p;
                if (len < hdr || p + len > to) break;
                out.push({ kind, start: p + hdr, end: p + len });
                p += len;
            }
            return out;
        };
        const find = (list, kind) => list.find((b) => b.kind === kind);
        for (const trak of kids(moov).filter((b) => b.kind === 'trak')) {
            const t = kids(moov, trak.start, trak.end);
            const mdia = find(t, 'mdia'); const tkhd = find(t, 'tkhd');
            if (!mdia || !tkhd) continue;
            const m = kids(moov, mdia.start, mdia.end);
            const hdlr = find(m, 'hdlr');
            if (!hdlr || moov.toString('latin1', hdlr.start + 8, hdlr.start + 12) !== 'vide') continue;
            const v = moov[tkhd.start];
            const wOff = tkhd.start + 4 + (v === 1 ? 32 : 20) + 52;
            const width = Math.round(moov.readUInt32BE(wOff) / 65536), height = Math.round(moov.readUInt32BE(wOff + 4) / 65536);
            let seconds = null;
            const mdhd = find(m, 'mdhd');
            if (mdhd) {
                const mv = moov[mdhd.start];
                const ts = mv === 1 ? moov.readUInt32BE(mdhd.start + 20) : moov.readUInt32BE(mdhd.start + 12);
                const dur = mv === 1 ? Number(moov.readBigUInt64BE(mdhd.start + 24)) : moov.readUInt32BE(mdhd.start + 16);
                if (ts) seconds = dur / ts;
            }
            let frames = null;
            const minf = find(m, 'minf');
            const stbl = minf && find(kids(moov, minf.start, minf.end), 'stbl');
            const stts = stbl && find(kids(moov, stbl.start, stbl.end), 'stts');
            if (stts) {
                const n = moov.readUInt32BE(stts.start + 4);
                frames = 0;
                for (let i = 0; i < n; i++) frames += moov.readUInt32BE(stts.start + 8 + i * 8);
            }
            return { seconds, frames, width, height };
        }
        return null;
    } catch (e) {
        return null;
    } finally {
        if (fd !== undefined) try { fs.closeSync(fd); } catch (e) { /* ignore */ }
    }
}

// Compare a finished file with what was asked for. expect: { seconds, width, height } (any may be null).
function outputMismatch(info, expect, fps) {
    if (!info || !expect) return null;
    const problems = [];
    if (expect.seconds && info.seconds) {
        const tol = 0.6 / (fps || 24);   // under one frame: a single dropped frame should be caught
        if (Math.abs(info.seconds - expect.seconds) > tol) {
            const f = (sec) => Math.round(sec * (fps || 24));
            problems.push(`${f(info.seconds)} frames (${info.seconds.toFixed(2)} s), expected ${f(expect.seconds)} frames`);
        }
    }
    if (expect.width && info.width && (info.width !== expect.width || info.height !== expect.height)) {
        problems.push(`size ${info.width}x${info.height}, expected ${expect.width}x${expect.height}`);
    }
    return problems.length ? problems.join('; ') : null;
}

function checkOutput(job, log) {
    const prefix = `${job.label}.`;
    let files;
    try { files = fs.readdirSync(job.dir).filter((f) => f.startsWith(prefix) && /\.(mp4|mov|m4v)$/i.test(f)); }
    catch (e) { return; }
    if (!files.length) { log(`WARNING: no output file for ${job.label} found in ${job.dir}.`); return 'missing'; }
    let bad = null;
    for (const f of files) {
        const file = path.join(job.dir, f);
        const problem = videoFileProblem(file);
        if (problem) {
            log(`WARNING: ${f} is ${problem}. Resolve said it finished, so something stopped the write. ` +
                'Cloud-synced folders (OneDrive, iCloud, Dropbox) can do this: render to a local folder, then move the files.');
            bad = 'incomplete';
            continue;
        }
        const mismatch = outputMismatch(movieInfo(file), job.expect, job.fps);
        if (mismatch) { log(`CHECK: ${f} has ${mismatch}.`); bad = 'mismatch'; }
    }
    return bad;
}

/* ---------- Running an export ---------- */

// The run in progress, so Stop can reach it. Stop asks Resolve to stop rendering; the run then skips
// whatever is left, removes this run's unrendered jobs from Resolve's queue and restores tracks as usual.
let current = null;
function requestStop() {
    if (!current || current.stop) return false;
    current.stop = true;
    current.emit({ type: 'log', msg: 'Stopping\u2026' });
    Promise.resolve().then(() => current && current.project.StopRendering()).catch(() => {});
    return true;
}

async function runExport(resolve, payload, emit = () => {}, timingOverride = {}) {
    const T = { ...DEFAULT_TIMING, ...timingOverride };
    const log = (msg) => emit({ type: 'log', msg });
    const status = (key, text, cls = '', pct = null) => emit({ type: 'status', key, text, cls, pct });
    const result = { queued: 0, rendered: 0, failed: 0, leftOut: [], checked: 0, checkProblems: 0, stopped: false, notRendered: 0 };

    const project = await getProject(resolve);
    const run = { stop: false, project, emit };
    const render = Boolean(payload.render);
    if (!payload.items.length) throw new Error('Nothing is ticked.');
    if (payload.items.some((it) => !(it.preset || payload.preset))) throw new Error('Choose a render preset.');
    const clash = findClash(payload);
    if (clash) throw new Error(`Filename clash: ${clash}. Rename one of them and try again.`);
    if (render && await project.IsRenderingInProgress()) throw new Error('A render is already running. Wait for it to finish, then try again.');

    current = run;
    const originalTl = await project.GetCurrentTimeline();
    const originalPage = await resolve.GetCurrentPage();
    const byName = await timelinesByName(project);
    // Overall progress for the UI: jobs finished plus the share of the group rendering now.
    const totalJobs = payload.items.reduce((n, item) =>
        n + (payload.range === 'markers' && item.markers.length ? item.markers.length : 1) * itemVariants(payload, item).length, 0);
    let doneJobs = 0;
    const t0 = Date.now();
    const overall = (partial = 0, resolveEta = null) => {
        if (!render || !totalJobs) return;
        const frac = Math.min(1, (doneJobs + partial) / totalJobs);
        const elapsed = Date.now() - t0;
        let eta = frac > 0.03 ? elapsed / frac - elapsed : null;
        if (resolveEta !== null && eta === null) eta = resolveEta;
        emit({ type: 'progress', done: doneJobs, total: totalJobs, frac, eta: eta === null ? null : Math.round(eta) });
    };
    const opts = { ...payload.options, builtin: payload.source === 'builtin', subFormat: payload.format };

    async function selectTimeline(tl, name) {
        await project.SetCurrentTimeline(tl);
        for (let i = 0; i < 10; i++) {
            const cur = await project.GetCurrentTimeline();
            if (cur && (await cur.GetName()) === name) break;
            await sleep(T.verifyWait);
            if (i === 9) log(`Warning: Resolve didn't switch to '${name}' in time; trying anyway.`);
        }
        await sleep(T.queueSettle);
    }

    async function setTracks(tl, states) {
        await resolve.OpenPage('edit');
        await sleep(T.pageSettle);
        await project.SetCurrentTimeline(tl);
        for (const [key, want] of Object.entries(states)) {
            const [type, idx] = key.split(':');
            try { await tl.SetTrackEnable(type, Number(idx), Boolean(want)); } catch (e) { /* verified below */ }
        }
        let wrong = Object.keys(states);
        for (let i = 0; i < 6; i++) {
            wrong = [];
            for (const [key, want] of Object.entries(states)) {
                const [type, idx] = key.split(':');
                if (Boolean(await tl.GetIsTrackEnabled(type, Number(idx))) !== Boolean(want)) wrong.push(key);
            }
            if (!wrong.length) break;
            await sleep(T.verifyWait);
        }
        return wrong;
    }

    async function addJob(settings, name, preset) {
        let reason = '';
        for (let attempt = 1; attempt <= T.queueTries; attempt++) {
            if (!(await project.LoadRenderPreset(preset))) throw new Error(`Preset '${preset}' failed to load.`);
            if (!(await project.SetRenderSettings(settings))) {
                reason = 'Resolve rejected some render settings';
                log(`Warning: Resolve rejected some render settings for '${name}'. (Subtitle options need a recent Resolve version.)`);
            }
            const id = await project.AddRenderJob();
            if (id) return { id, reason: '' };
            reason = reason || 'AddRenderJob returned nothing';
            if (attempt < T.queueTries) await sleep(T.queueSettle * attempt);
        }
        return { id: null, reason };
    }

    async function buildSettings(tl, name, dir, customName, range, withSubs) {
        const s = { SelectAllFrames: true, TargetDir: dir, CustomName: customName };
        if (range) { s.SelectAllFrames = false; [s.MarkIn, s.MarkOut] = range; }
        if (opts.matchRes) {
            const w = parseInt(await tl.GetSetting('timelineResolutionWidth'), 10);
            const h = parseInt(await tl.GetSetting('timelineResolutionHeight'), 10);
            if (w && h) { s.FormatWidth = w; s.FormatHeight = h; } else log(`Couldn't read resolution for ${name}; using preset's.`);
        }
        if (opts.matchFps) {
            const f = parseFloat(await tl.GetSetting('timelineFrameRate'));
            if (f) s.FrameRate = f; else log(`Couldn't read frame rate for ${name}; using preset's.`);
        }
        s.ExportSubtitle = Boolean(withSubs && opts.builtin);
        if (s.ExportSubtitle) s.SubtitleFormat = opts.subFormat;
        return s;
    }

    // Frames in the whole timeline, for the output check (null if Resolve won't say).
    async function wholeLength(tl) {
        try {
            const end = Number(await tl.GetEndFrame()), start = Number(await tl.GetStartFrame());
            return end > start ? end - start : null;
        } catch (e) { return null; }
    }

    async function rangesFor(tl, item) {
        if (payload.range === 'markers' && item.markers.length) {
            const start = await startFrameOf(tl, Number(await tl.GetSetting('timelineFrameRate')) || 24);
            const all = await readMarkers(tl);
            const used = new Set();
            const out = [];
            for (const m of all) {
                if (!item.markers.some((x) => x.offset === m.offset)) continue;
                let tag = safeName(m.name) || `marker${out.length + 1}`;
                if (used.has(tag)) tag = `${tag}_${m.offset}`;
                used.add(tag);
                out.push({ tag, range: [start + m.offset, start + m.offset + m.dur - 1] });
            }
            if (!out.length) { log(`${item.name}: none of its chosen markers exist any more, so it was skipped. Re-pick them.`); return null; }
            log(`${item.name}: exporting ${out.length} marker range(s).`);
            return out;
        }
        if (payload.range === 'markers') log(`${item.name}: no markers chosen, so it exports as a whole.`);
        if (payload.range === 'inout') {
            const io = await getInOut(tl);
            log(io ? `${item.name}: rendering marked range, frames ${io[0]} to ${io[1]}.`
                : `${item.name}: no In/Out marked, so the full timeline will render.`);
            return [{ tag: '', range: io }];
        }
        return [{ tag: '', range: null }];
    }

    async function waitForJobs(jobs, onProgress) {
        const ids = jobs.map((j) => j.id);
        for (;;) {
            const st = {};
            for (const id of ids) st[id] = (await project.GetRenderJobStatus(id)) || {};
            onProgress(st);
            if (ids.every((id) => !st[id].JobStatus || FINISHED.includes(st[id].JobStatus))) return st;
            // After Stop, don't depend on Resolve marking every job Cancelled: once nothing renders, we're done.
            if (current && current.stop && !(await project.IsRenderingInProgress())) return st;
            await sleep(T.poll);
        }
    }

    // Render in as few passes as possible: every timeline switches to its no-subs state and all no-subs jobs
    // render together, then the same for with-subs, then every timeline's tracks are put back. Tracks are
    // only switched while the jobs that need them render (Resolve reads track state at render time).
    async function renderPasses(entries) {
        const idOf = (e, k) => (e.item.tracks.find((t) => t.key === k) || {}).id || k;
        const applied = new Map(entries.map((e) => [e, { ...e.plan.current }]));
        try {
            for (const withSubs of [false, true]) {
                if (run.stop) break;
                const runs = [];
                for (const e of entries) {
                    const jobs = e.jobs.filter((j) => j.withSubs === withSubs);
                    if (!jobs.length) continue;
                    const states = jobs[0].states;
                    if (!sameStates(states, applied.get(e))) {
                        const wrong = await setTracks(e.tl, states);
                        applied.set(e, { ...applied.get(e), ...states });
                        if (wrong.length) {
                            log(`FAILED: Resolve didn't switch tracks ${wrong.map((k) => idOf(e, k)).join(', ')} on '${e.item.name}', so ${jobs.map((j) => j.label).join(', ')} was NOT rendered.`);
                            e.failed += jobs.length;
                            status(e.item.key, 'Failed', 'warn');
                            continue;
                        }
                    }
                    for (const j of jobs) runs.push({ ...j, e });
                }
                if (!runs.length || run.stop) continue;
                while (!run.stop && await project.IsRenderingInProgress()) {
                    log('Another render is already running. Waiting for it to finish first.');
                    await sleep(T.poll);
                }
                if (run.stop) continue;
                await project.StartRendering(runs.map((j) => j.id));
                log(`Rendering ${runs.length} ${withSubs ? 'subtitled' : 'clean'} ${runs.length === 1 ? 'export' : 'exports'}: ${runs.map((j) => j.label).join(', ')} ...`);
                const final = await waitForJobs(runs, (st) => {
                    let share = 0;
                    let eta = null;
                    for (const e of entries) {
                        const mine = runs.filter((j) => j.e === e);
                        if (!mine.length) continue;
                        const part = mine.reduce((n, j) => {
                            const s = st[j.id] || {};
                            return n + (FINISHED.includes(s.JobStatus) ? 1 : (Number(s.CompletionPercentage) || 0) / 100);
                        }, 0);
                        share += part;
                        // Row: how far this timeline is overall (both passes), shown while its jobs render.
                        const totalMine = e.jobs.length;
                        const pct = Math.round(((e.done + part) / totalMine) * 100);
                        if (part > 0 && part < mine.length) status(e.item.key, `Rendering ${pct}%`, 'active', pct);
                    }
                    for (const j of runs) { const v = Number((st[j.id] || {}).EstimatedTimeRemainingInMs); if (v > 0) { eta = v; break; } }
                    overall(share, eta);
                });
                for (const job of runs) {
                    const st = final[job.id] || {};
                    const extra = st.JobStatus === 'Failed' && st.Error ? ` - ${st.Error}` : '';
                    log(`${st.JobStatus || 'Unknown'}: ${job.label}${extra}`);
                    job.e.done++;
                    if (st.JobStatus === 'Complete') {
                        result.rendered++;
                        job.rendered = true;
                        const bad = checkOutput(job, log);
                        if (bad) { result.checkProblems++; job.e.checkBad = true; } else result.checked++;
                    } else if (run.stop) { job.e.stopped = (job.e.stopped || 0) + 1; } else { job.e.failed++; }
                }
                doneJobs += runs.length;
                overall();
                for (const e of entries) {
                    if (e.failed) status(e.item.key, 'Failed', 'warn');
                    else if (run.stop && (e.stopped || e.done < e.jobs.length)) status(e.item.key, 'Stopped', 'warn');
                    else if (e.done === e.jobs.length) status(e.item.key, e.checkBad ? 'Done \u2013 check' : 'Done', e.checkBad ? 'warn' : 'done');
                    else if (e.done) status(e.item.key, `Rendering ${Math.round((e.done / e.jobs.length) * 100)}%`, 'active', Math.round((e.done / e.jobs.length) * 100));
                }
            }
        } finally {
            if (run.stop) {
                // Take this run's unrendered jobs out of Resolve's queue, so a later "Render all" on the
                // Deliver page can't render them with the wrong tracks.
                for (const e of entries) {
                    for (const j of e.jobs) {
                        if (j.rendered) continue;
                        result.notRendered++;
                        try { await project.DeleteRenderJob(j.id); } catch (err) { /* best effort */ }
                    }
                    if (e.done < e.jobs.length || e.stopped) status(e.item.key, 'Stopped', 'warn');
                }
            }
            for (const e of entries) {
                if (sameStates(applied.get(e), e.plan.current)) continue;
                const wrong = await setTracks(e.tl, e.plan.current);
                if (wrong.length) log(`WARNING: couldn't switch tracks ${wrong.map((k) => idOf(e, k)).join(', ')} on '${e.item.name}' back to how they were. Check that timeline's tracks on the Edit page.`);
                else log(`Restored the tracks on '${e.item.name}'.`);
            }
            await sleep(T.pageSettle);
        }
    }

    const entries = [];
    try {
        for (const item of payload.items) {
            if (run.stop) { status(item.key, 'Stopped', 'warn'); continue; }
            const tl = byName.get(item.name);
            if (!tl) { log(`Skipped (not found in project): ${item.name}`); status(item.key, 'Not found', 'warn'); continue; }
            const ranges = await rangesFor(tl, item);
            if (!ranges) { status(item.key, 'Skipped', 'warn'); continue; }
            const dir = payload.options.subfolders ? path.join(item.dest, safeName(item.filename)) : item.dest;
            fs.mkdirSync(dir, { recursive: true });
            const plan = trackPlan(item.tracks, payload.source);

            if (payload.source === 'video' && plan.subKeys.length) {
                log(`${item.name}: subtitle track ${plan.subKeys.map((k) => (item.tracks.find((t) => t.key === k) || {}).id || k).join(', ')} will be OFF in the no-subtitle version.`);
            } else if (payload.source === 'video' && payload.versions === 'both') {
                log(`${item.name}: WARNING, no subtitle track found, so both versions will look the same.`);
            } else if (payload.source === 'builtin' && payload.versions !== 'none' && !Object.keys(plan.current).some((k) => k.startsWith('subtitle:'))) {
                log(`${item.name}: WARNING, no built-in subtitle track, so the subtitle version will have none.`);
            }

            const variants = itemVariants(payload, item);
            const tlFps = parseFloat(await tl.GetSetting('timelineFrameRate')) || 24;
            if (item.single) log(`${item.name}: its subtitle track is empty, so only one version is exported.`);
            status(item.key, 'Queueing', 'active');
            await selectTimeline(tl, item.name);
            const jobs = [];
            let skipped = 0, queueFailed = 0;
            for (const { tag, range } of ranges) {
                for (const v of variants) {
                    const label = `${safeName(item.filename)}${tag ? `_${tag}` : ''}${v.suffix}`;
                    const states = v.withSubs ? plan.subs : plan.nosubs;
                    if (!render && !sameStates(states, plan.current)) { result.leftOut.push(label); skipped++; continue; }
                    const settings = await buildSettings(tl, item.name, dir, label, range, v.withSubs);
                    const span = range ? range[1] - range[0] + 1 : await wholeLength(tl);
                    const { id, reason } = await addJob(settings, item.name, item.preset || payload.preset);
                    const expect = { seconds: span ? span / tlFps : null, width: settings.FormatWidth || null, height: settings.FormatHeight || null };
                    if (id) { jobs.push({ id, label, states, dir, withSubs: v.withSubs, expect, fps: tlFps }); log(`Queued: ${label}  ->  ${dir}`); }
                    else { queueFailed++; log(`FAILED to queue: ${label} (${reason} after ${T.queueTries} tries)`); }
                }
            }
            result.queued += jobs.length;
            result.failed += queueFailed;

            if (render && jobs.length) {
                entries.push({ item, tl, plan, jobs, done: 0, failed: queueFailed, queueFailed });
                status(item.key, queueFailed ? 'Partly queued' : 'Waiting', queueFailed ? 'warn' : '');
            } else if (render) status(item.key, queueFailed ? 'Failed' : 'Left out', 'warn');
            else if (queueFailed) status(item.key, 'Failed', 'warn');
            else if (jobs.length) status(item.key, skipped ? 'Partly queued' : 'Queued', skipped ? 'warn' : '');
            else status(item.key, 'Left out', 'warn');
        }
        if (render && entries.length) {
            await renderPasses(entries);
            // Queue failures were counted above; add only what failed while rendering.
            for (const e of entries) result.failed += e.failed - e.queueFailed;
        }
    } finally {
        current = null;
        try { if (originalTl) await project.SetCurrentTimeline(originalTl); } catch (e) { /* best effort */ }
        try { if (originalPage) await resolve.OpenPage(originalPage); } catch (e) { /* best effort */ }
    }

    if (result.leftOut.length) {
        log(`Not queued (${result.leftOut.length}): these need a track switched while they render, which Resolve can't hold in its queue. Use Render for them: ${result.leftOut.join(', ')}`);
    }
    if (!render && result.queued) log(`${result.queued} job(s) queued. Start them from the Deliver page.`);
    result.seconds = Math.round((Date.now() - t0) / 1000);
    result.stopped = run.stop;
    if (run.stop) log(`Stopped. ${result.rendered} rendered${result.notRendered ? `; ${result.notRendered} not rendered, removed from Resolve's render queue` : ''}. Tracks are back as they were.`);
    if (render && result.rendered) {
        log(result.checkProblems
            ? `Output check: ${result.checkProblems} file${result.checkProblems === 1 ? '' : 's'} need a look (see CHECK lines above).`
            : `Output check: all ${result.checked} file${result.checked === 1 ? '' : 's'} have the expected length${result.checked ? ' and size' : ''}.`);
    }
    return result;
}

module.exports = {
    getProjectData, getProjectName, getTimelineDetails, runExport, requestStop, trackPlan, findClash, videoFileProblem, movieInfo, outputMismatch, framesToTc, safeName, variantsFor
};
