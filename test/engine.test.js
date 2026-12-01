'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { makeFake } = require('./fake-resolve');
const engine = require('../plugin/engine');

const FAST = { pageSettle: 0, queueSettle: 0, poll: 0, verifyWait: 0 };
const out = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bex-'));

const subsTl = (name, extra = {}) => ({
    name, bin: 'HOLIDAY GEN',
    video: [{ name: 'Video 1', on: true }, { name: 'Video 2', on: true }, { name: 'subs', on: true }],
    subtitle: [{ name: 'Subtitle 1', on: false }], ...extra
});

// What the renderer sends: one item per ticked timeline, with the UI's track flags.
async function itemsFrom(resolve, names, dest) {
    const data = await engine.getProjectData(resolve);
    return names.map((n) => {
        const tl = data.timelines.find((t) => t.name === n);
        return { key: `1|${n}`, name: n, dest, filename: n,
            tracks: tl.tracks.map((t) => ({ key: t.key, on: t.on, sub: t.sub, cur: t.on })), markers: [] };
    });
}
const payload = (items, over = {}) => ({
    render: true, preset: '2K 16X9 ADS', versions: 'both', source: 'video', range: 'whole', format: 'BurnIn',
    options: { sfxNo: '_NoSubs', sfxSubs: '_Subs', subfolders: false, matchRes: true, matchFps: true }, items, ...over
});

test('getProjectData finds the subs track by name and reads markers', async () => {
    const { resolve } = makeFake([subsTl('A', { markers: { 48: { name: 'Hero', color: 'Red', duration: 24, note: 'n' } }, inOut: [86400, 86500] })]);
    const d = await engine.getProjectData(resolve);
    assert.equal(d.project, 'TEST_PROJECT');
    assert.deepEqual(d.bins, ['Master', 'Master/HOLIDAY GEN']);
    const tl = d.timelines[0];
    assert.equal(tl.bin, 'Master/HOLIDAY GEN');
    assert.equal(tl.tracks.find((t) => t.id === 'V3').sub, true);
    assert.equal(tl.tracks.find((t) => t.id === 'V2').sub, false);
    assert.equal(tl.tracks.find((t) => t.id === 'S1').sub, false);
    assert.equal(tl.markers[0].pos, '01:00:02:00');
    assert.equal(tl.inOut, true);
});

test('Render both: subs file is rendered with the track ON, no-subs with it OFF, then restored', async () => {
    const { resolve, world, timelines } = makeFake([subsTl('A'), subsTl('B')]);
    const dest = out();
    const items = await itemsFrom(resolve, ['A', 'B'], dest);
    const res = await engine.runExport(resolve, payload(items), () => {}, FAST);
    assert.equal(res.rendered, 4);
    assert.equal(res.failed, 0);
    for (const r of world.rendered) {
        const subsOn = r.tracks['video:3'];
        assert.equal(subsOn, r.name.endsWith('_Subs'), `${r.name}: V3 should be ${r.name.endsWith('_Subs')}`);
        assert.equal(r.tracks['video:1'], true);
    }
    for (const tl of timelines) assert.equal(tl.tracks.video[2].on, true, 'subs track restored');
    assert.equal(world.page, 'edit', 'original page restored');
    assert.equal(world.current, timelines[0], 'original timeline restored');
});

test('Subtitles unticked: one clean file named without a suffix, subs track off for it, then restored', async () => {
    const { resolve, world, timelines } = makeFake([subsTl('A')]);
    const items = await itemsFrom(resolve, ['A'], out());
    const res = await engine.runExport(resolve, payload(items, { versions: 'none', options: { sfxNo: '', sfxSubs: '_Subs', subfolders: false, matchRes: true, matchFps: true } }), () => {}, FAST);
    assert.equal(res.rendered, 1);
    assert.deepEqual(world.rendered.map((r) => r.name), ['A']);
    assert.equal(world.rendered[0].tracks['video:3'], false, 'subs track off in the clean file');
    assert.equal(timelines[0].tracks.video[2].on, true, 'subs track restored');
});

test('Subtitles ticked without Also export clean: only the _Subs file', async () => {
    const { resolve, world } = makeFake([subsTl('A')]);
    const items = await itemsFrom(resolve, ['A'], out());
    await engine.runExport(resolve, payload(items, { versions: 'subs' }), () => {}, FAST);
    assert.deepEqual(world.rendered.map((r) => r.name), ['A_Subs']);
    assert.equal(world.rendered[0].tracks['video:3'], true);
});

test('Stop during the clean pass: Resolve is stopped, the subtitled pass never starts, unrendered jobs are removed, tracks restored', async () => {
    const { resolve, world, timelines } = makeFake([subsTl('A'), subsTl('B')]);
    const items = await itemsFrom(resolve, ['A', 'B'], out());
    const statuses = {};
    const emit = (e) => {
        if (e.type === 'status') statuses[e.key] = e.text;
        if (e.type === 'log' && e.msg.startsWith('Rendering 2 clean')) engine.requestStop();
    };
    const res = await engine.runExport(resolve, payload(items), emit, FAST);
    assert.equal(res.stopped, true);
    assert.equal(res.rendered, 0);
    assert.equal(res.failed, 0, 'stopped jobs are not failures');
    assert.ok(world.calls.some((c) => c[0] === 'StopRendering'));
    assert.deepEqual(world.rendered.map((r) => r.name).sort(), ['A_NoSubs', 'B_NoSubs'], 'only the clean pass started');
    assert.equal(world.jobs.length, 0, 'this run\'s jobs are gone from the queue');
    assert.deepEqual(Object.values(statuses), ['Stopped', 'Stopped']);
    for (const tl of timelines) assert.equal(tl.tracks.video[2].on, true, 'subs track restored');
    assert.equal(engine.requestStop(), false, 'nothing to stop afterwards');
});

test('Track switches only happen on the Edit page', async () => {
    const { resolve, world } = makeFake([subsTl('A')]);
    await engine.runExport(resolve, payload(await itemsFrom(resolve, ['A'], out())), () => {}, FAST);
    const sets = world.calls.filter((c) => c[0] === 'SetTrackEnable');
    assert.ok(sets.length >= 2);
    assert.ok(sets.every((c) => c[5] === 'edit'));
});

test('Queue only: no-subs jobs that need a switch are left out and nothing is toggled', async () => {
    const { resolve, world } = makeFake([subsTl('A')]);
    const res = await engine.runExport(resolve, payload(await itemsFrom(resolve, ['A'], out()), { render: false }), () => {}, FAST);
    assert.equal(res.queued, 1);
    assert.deepEqual(res.leftOut, ['A_NoSubs']);
    assert.equal(world.jobs.length, 1);
    assert.equal(world.rendered.length, 0);
    assert.equal(world.calls.filter((c) => c[0] === 'SetTrackEnable').length, 0);
});

test('A timeline with no subs track queues both versions without switching, and warns', async () => {
    const { resolve, world } = makeFake([{ name: 'S', bin: 'HOLIDAY GEN', video: [{ name: 'Video 1', on: true }, { name: 'subs', on: true }].slice(0, 1) }]);
    const logs = [];
    const res = await engine.runExport(resolve, payload(await itemsFrom(resolve, ['S'], out()), { render: false }), (e) => e.type === 'log' && logs.push(e.msg), FAST);
    assert.equal(res.queued, 2);
    assert.equal(world.calls.filter((c) => c[0] === 'SetTrackEnable').length, 0);
    assert.ok(logs.some((m) => /no subtitle track found/.test(m)));
});

test('If Resolve ignores the track switch, the job is NOT rendered and the failure is reported', async () => {
    const { resolve, world } = makeFake([subsTl('A')], { ignoreTrackEnable: true });
    const logs = [];
    const res = await engine.runExport(resolve, payload(await itemsFrom(resolve, ['A'], out())), (e) => e.type === 'log' && logs.push(e.msg), FAST);
    assert.equal(res.rendered, 1);                       // only the _Subs job (no switch needed)
    assert.equal(res.failed, 1);
    assert.ok(world.rendered.every((r) => r.name === 'A_Subs'));
    assert.ok(logs.some((m) => /FAILED: Resolve didn't switch tracks/.test(m)));
});

test('AddRenderJob is retried when Resolve is not ready', async () => {
    const { resolve, world } = makeFake([subsTl('A')], { addFailures: 2 });
    const res = await engine.runExport(resolve, payload(await itemsFrom(resolve, ['A'], out()), { versions: 'subs', render: false }), () => {}, FAST);
    assert.equal(res.queued, 1);
    assert.equal(world.jobs.length, 1);
});

test('Marker ranges use start frame + offset, inclusive, one file per marker', async () => {
    const { resolve, world } = makeFake([subsTl('A', { markers: { 48: { name: 'Hero', color: 'Red', duration: 24 }, 200: { name: 'Outro', color: 'Blue', duration: 10 } } })]);
    const items = await itemsFrom(resolve, ['A'], out());
    items[0].markers = [{ offset: 48, name: 'Hero' }, { offset: 200, name: 'Outro' }];
    await engine.runExport(resolve, payload(items, { versions: 'subs', range: 'markers', render: false }), () => {}, FAST);
    const [a, b] = world.jobs;
    assert.equal(a.settings.CustomName, 'A_Hero_Subs');
    assert.deepEqual([a.settings.MarkIn, a.settings.MarkOut], [86448, 86471]);
    assert.deepEqual([b.settings.MarkIn, b.settings.MarkOut], [86600, 86609]);
    assert.equal(a.settings.SelectAllFrames, false);
});

test('Marker ranges follow the start timecode when GetStartFrame reports one frame low (23.976)', async () => {
    // Seen in Studio 21: a 23.976 timeline starting 01:00:00:00 reported GetStartFrame 86399.
    const { resolve, world } = makeFake([subsTl('A', { fps: 23.976, start: 86399, markers: { 0: { name: 'First', color: 'Blue', duration: 49 } } })]);
    const data = await engine.getProjectData(resolve);
    assert.equal(data.timelines[0].markers[0].pos, '01:00:00:00');
    const items = await itemsFrom(resolve, ['A'], out());
    items[0].markers = [{ offset: 0, name: 'First' }];
    await engine.runExport(resolve, payload(items, { versions: 'subs', range: 'markers', render: false }), () => {}, FAST);
    assert.deepEqual([world.jobs[0].settings.MarkIn, world.jobs[0].settings.MarkOut], [86400, 86448]);
});

test('Marker ranges are right when GetStartTimecode is missing and GetStartFrame is a frame low (23.976)', async () => {
    const { resolve, world } = makeFake([subsTl('A', { fps: 23.976, start: 86399, startTc: null,
        markers: { 0: { name: 'First', color: 'Blue', duration: 49 }, 156: { name: 'Third', color: 'Green', duration: 73 } } })]);
    const data = await engine.getProjectData(resolve);
    assert.deepEqual(data.timelines[0].markers.map((m) => m.pos), ['01:00:00:00', '01:00:06:12']);
    const items = await itemsFrom(resolve, ['A'], out());
    items[0].markers = [{ offset: 0, name: 'First' }, { offset: 156, name: 'Third' }];
    await engine.runExport(resolve, payload(items, { versions: 'subs', range: 'markers', render: false }), () => {}, FAST);
    assert.deepEqual(world.jobs.map((j) => [j.settings.MarkIn, j.settings.MarkOut]), [[86400, 86448], [86556, 86628]]);
});

test('A true 24 fps start frame is left alone even without GetStartTimecode', async () => {
    const { resolve } = makeFake([subsTl('A', { fps: 24, start: 86399, startTc: null, markers: { 0: { name: 'M', color: 'Blue', duration: 10 } } })]);
    const data = await engine.getProjectData(resolve);
    assert.equal(data.timelines[0].markers[0].pos, '00:59:59:23');
});

test('Track clip counts are read, and an item marked single exports one version', async () => {
    const { resolve, world } = makeFake([subsTl('A', { clips: { 'video:3': 0 } })]);
    const data = await engine.getProjectData(resolve);
    assert.equal(data.timelines[0].tracks.find((t) => t.id === 'V3').clips, 0);
    assert.equal(data.timelines[0].tracks.find((t) => t.id === 'V1').clips, 1);
    const items = await itemsFrom(resolve, ['A'], out());
    items[0].single = 'none';
    await engine.runExport(resolve, payload(items, { versions: 'both', render: true }), () => {}, FAST);
    assert.deepEqual(world.jobs.map((j) => j.settings.CustomName), ['A_NoSubs']);
});

test('Render reports overall progress ending at 100%', async () => {
    const { resolve } = makeFake([subsTl('A'), subsTl('B')]);
    const items = await itemsFrom(resolve, ['A', 'B'], out());
    const events = [];
    await engine.runExport(resolve, payload(items, { versions: 'both', render: true }), (e) => events.push(e), FAST);
    const prog = events.filter((e) => e.type === 'progress');
    assert.ok(prog.length >= 2);
    assert.equal(prog.at(-1).total, 4);
    assert.equal(prog.at(-1).frac, 1);
    assert.ok(prog.every((p, i) => i === 0 || p.frac >= prog[i - 1].frac - 1e-9), 'progress never goes backwards');
});

test('Render uses one pass per version across all timelines, with the right tracks, then restores', async () => {
    const { resolve, world, timelines } = makeFake([subsTl('A'), subsTl('B'), subsTl('C')]);
    const project = await (await resolve.GetProjectManager()).GetCurrentProject();
    let starts = 0;
    const orig = project.StartRendering;
    project.StartRendering = async (ids) => { starts++; return orig(ids); };
    const items = await itemsFrom(resolve, ['A', 'B', 'C'], out());
    const res = await engine.runExport(resolve, payload(items, { versions: 'both', render: true }), () => {}, FAST);
    assert.equal(starts, 2, 'one StartRendering for no-subs, one for with-subs');
    assert.equal(res.rendered, 6);
    assert.equal(res.failed, 0);
    for (const r of world.rendered) assert.equal(r.tracks['video:3'], r.name.endsWith('_Subs'), r.name);
    for (const tl of timelines) assert.equal(tl.tracks.video[2].on, true, `${tl.def.name} restored`);
});

test('A bin preset overrides the top preset for its items', async () => {
    const { resolve, world } = makeFake([subsTl('A'), subsTl('B')]);
    const project = await (await resolve.GetProjectManager()).GetCurrentProject();
    const loaded = [];
    const orig = project.LoadRenderPreset;
    project.LoadRenderPreset = async (p) => { loaded.push(p); return orig(p); };
    const items = await itemsFrom(resolve, ['A', 'B'], out());
    items[1].preset = '9X16 SOCIAL';
    await engine.runExport(resolve, payload(items, { versions: 'subs', render: false }), () => {}, FAST);
    assert.equal(world.jobs.length, 2);
    assert.ok(loaded.includes('9X16 SOCIAL'));
    assert.ok(loaded.some((p) => p !== '9X16 SOCIAL'));
});

test('Filename clashes and bad input are refused before anything is queued', async () => {
    const { resolve, world } = makeFake([subsTl('A'), subsTl('B')]);
    const dest = out();
    const items = await itemsFrom(resolve, ['A', 'B'], dest);
    items[1].filename = 'A';
    await assert.rejects(engine.runExport(resolve, payload(items), () => {}, FAST), /Filename clash/);
    assert.equal(world.jobs.length, 0);
    await assert.rejects(engine.runExport(resolve, payload([]), () => {}, FAST), /Nothing is ticked/);
    await assert.rejects(engine.runExport(resolve, payload(items.slice(0, 1), { preset: '' }), () => {}, FAST), /preset/);
});

test('Built-in subtitles: ExportSubtitle follows the version, tracks are never switched', async () => {
    const { resolve, world } = makeFake([subsTl('A')]);
    const items = await itemsFrom(resolve, ['A'], out());
    await engine.runExport(resolve, payload(items, { source: 'builtin', format: 'EmbeddedCaptions' }), () => {}, FAST);
    const by = Object.fromEntries(world.rendered.map((r) => [r.name, r.settings]));
    assert.equal(by.A_NoSubs.ExportSubtitle, false);
    assert.equal(by.A_Subs.ExportSubtitle, true);
    assert.equal(by.A_Subs.SubtitleFormat, 'EmbeddedCaptions');
    assert.equal(world.calls.filter((c) => c[0] === 'SetTrackEnable').length, 0);
});

test('videoFileProblem spots a file with no moov box', () => {
    const d = out();
    const box = (type, size) => { const b = Buffer.alloc(size); b.writeUInt32BE(size, 0); b.write(type, 4, 'latin1'); return b; };
    fs.writeFileSync(path.join(d, 'good.mp4'), Buffer.concat([box('ftyp', 24), box('mdat', 100), box('moov', 40)]));
    const trunc = Buffer.concat([box('ftyp', 24), box('free', 8)]);
    const m = Buffer.alloc(8); m.write('mdat', 4, 'latin1');            // size 0 = "to end of file", no moov
    fs.writeFileSync(path.join(d, 'bad.mp4'), Buffer.concat([trunc, m, Buffer.alloc(50)]));
    assert.equal(engine.videoFileProblem(path.join(d, 'good.mp4')), null);
    assert.match(engine.videoFileProblem(path.join(d, 'bad.mp4')), /incomplete/);
});

test('Log messages name tracks by their short id (V3), not the internal key', async () => {
    const { resolve } = makeFake([subsTl('A')]);
    const logs = [];
    const items = await itemsFrom(resolve, ['A'], out());
    items.forEach((i) => i.tracks.forEach((tr) => { tr.id = { 'video:1': 'V1', 'video:2': 'V2', 'video:3': 'V3' }[tr.key] || tr.key; }));
    await engine.runExport(resolve, payload(items, { render: false }), (e) => e.type === 'log' && logs.push(e.msg), FAST);
    assert.ok(logs.some((m) => /subtitle track V3 will be OFF/.test(m)), logs.join('\n'));
});

// A minimal MP4: ftyp + moov(trak(tkhd, mdia(mdhd, hdlr 'vide', minf(stbl(stts))))) + mdat.
function fakeMp4({ width = 1920, height = 1080, frames = 120, timescale = 24000, frameDur = 1001 } = {}) {
    const box = (kind, ...parts) => {
        const body = Buffer.concat(parts);
        const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length, 0); h.write(kind, 4, 'latin1');
        return Buffer.concat([h, body]);
    };
    const u32 = (...v) => { const b = Buffer.alloc(4 * v.length); v.forEach((x, i) => b.writeUInt32BE(x >>> 0, i * 4)); return b; };
    const tkhd = Buffer.alloc(84); tkhd.writeUInt32BE(width * 65536, 76); tkhd.writeUInt32BE(height * 65536, 80);
    const mdhd = Buffer.concat([u32(0, 0, 0, timescale, frames * frameDur), Buffer.alloc(4)]);
    const hdlr = Buffer.concat([u32(0, 0), Buffer.from('vide'), Buffer.alloc(13)]);
    const stts = u32(0, 1, frames, frameDur);
    const stbl = box('stbl', box('stts', stts));
    const mdia = box('mdia', box('mdhd', mdhd), box('hdlr', hdlr), box('minf', stbl));
    const moov = box('moov', box('trak', box('tkhd', tkhd), mdia));
    return Buffer.concat([box('ftyp', Buffer.from('isom0000')), moov, box('mdat', Buffer.alloc(16))]);
}

test('movieInfo reads length and size from an MP4 header; outputMismatch flags differences', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bex-mp4-'));
    const good = path.join(dir, 'good.mp4');
    fs.writeFileSync(good, fakeMp4({ frames: 49 }));
    const info = engine.movieInfo(good);
    assert.equal(info.frames, 49);
    assert.equal(info.width, 1920);
    assert.ok(Math.abs(info.seconds - 49 * 1001 / 24000) < 1e-9);
    assert.equal(engine.outputMismatch(info, { seconds: 49 / 23.976, width: 1920, height: 1080 }, 23.976), null);
    const short = engine.movieInfo((() => { const f = path.join(dir, 'short.mp4'); fs.writeFileSync(f, fakeMp4({ frames: 47, width: 1080, height: 1920 })); return f; })());
    const msg = engine.outputMismatch(short, { seconds: 49 / 23.976, width: 1920, height: 1080 }, 23.976);
    assert.match(msg, /47 frames .* expected 49 frames/);
    assert.match(msg, /size 1080x1920, expected 1920x1080/);
    assert.equal(engine.movieInfo(path.join(dir, 'nope.mp4')), null);
});
