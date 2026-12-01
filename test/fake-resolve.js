'use strict';
// A fake Resolve that behaves like the real one where it matters (see NOTES.md):
//  - SetTrackEnable only takes effect on the Edit page
//  - LoadRenderPreset / SetRenderSettings / AddRenderJob switch to the Deliver page
//  - track state is captured when a job RENDERS (StartRendering), not when it is queued
function makeFake(timelineDefs, opts = {}) {
    const world = {
        page: 'edit', current: null, jobs: [], rendered: [], calls: [], nextJob: 1, addFailures: opts.addFailures || 0,
        settings: {}
    };
    const timelines = timelineDefs.map((d) => {
        const tracks = {
            video: d.video.map((t) => ({ ...t })), audio: (d.audio || [{ name: 'A1', on: true }]).map((t) => ({ ...t })),
            subtitle: (d.subtitle || []).map((t) => ({ ...t }))
        };
        const tl = {
            def: d, tracks,
            GetName: async () => d.name,
            GetStartFrame: async () => d.start ?? 86400,
            GetStartTimecode: async () => {
                if (d.startTc === null) throw new Error('GetStartTimecode is not available');
                return d.startTc ?? '01:00:00:00';
            },
            GetSetting: async (k) => ({ timelineFrameRate: String(d.fps || 24), timelineResolutionWidth: String(d.w || 1920), timelineResolutionHeight: String(d.h || 1080) }[k]),
            GetTrackCount: async (t) => tracks[t].length,
            GetIsTrackEnabled: async (t, i) => tracks[t][i - 1].on,
            GetTrackName: async (t, i) => tracks[t][i - 1].name,
            SetTrackEnable: async (t, i, on) => {
                world.calls.push(['SetTrackEnable', d.name, t, i, on, world.page]);
                if (world.page !== 'edit' || opts.ignoreTrackEnable) return true;   // silently does nothing, like Resolve
                tracks[t][i - 1].on = on;
                return true;
            },
            GetItemListInTrack: async (t, i) => Array.from({ length: (d.clips || {})[`${t}:${i}`] ?? 1 }, () => ({})),
            GetMarkers: async () => d.markers || {},
            GetMarkInOut: async () => (d.inOut ? { video: { in: d.inOut[0], out: d.inOut[1] } } : {})
        };
        return tl;
    });
    world.current = timelines[0];
    const clip = (name) => ({ GetClipProperty: async () => 'Timeline', GetName: async () => name });
    const bins = {};
    timelineDefs.forEach((d) => { (bins[d.bin || 'Master'] ||= []).push(d.name); });
    const folder = (name, sub = []) => ({
        GetName: async () => name,
        GetSubFolderList: async () => sub,
        GetClipList: async () => (bins[name] || []).map(clip)
    });
    const project = {
        GetName: async () => 'TEST_PROJECT',
        GetTimelineCount: async () => timelines.length,
        GetTimelineByIndex: async (i) => timelines[i - 1],
        GetCurrentTimeline: async () => world.current,
        SetCurrentTimeline: async (tl) => { world.current = tl; return true; },
        GetRenderPresetList: async () => ['2K 16X9 ADS', 'Other'],
        LoadRenderPreset: async () => { world.page = 'deliver'; return true; },
        SetRenderSettings: async (s) => { world.page = 'deliver'; world.settings = { ...s }; return true; },
        AddRenderJob: async () => {
            world.page = 'deliver';
            if (world.addFailures > 0) { world.addFailures--; return null; }
            const id = `job${world.nextJob++}`;
            world.jobs.push({ id, settings: world.settings, tl: world.current, state: 'Ready', polls: 0 });
            return id;
        },
        StartRendering: async (ids) => {
            for (const id of ids) {
                const j = world.jobs.find((x) => x.id === id);
                j.state = 'Rendering';
                j.snapshot = Object.fromEntries(['video', 'audio', 'subtitle'].flatMap((t) =>
                    j.tl.tracks[t].map((tr, i) => [`${t}:${i + 1}`, tr.on])));
                world.rendered.push({ id, name: j.settings.CustomName, tl: j.tl.def.name, tracks: j.snapshot, settings: j.settings });
            }
            return true;
        },
        IsRenderingInProgress: async () => world.jobs.some((j) => j.state === 'Rendering'),
        StopRendering: async () => { world.calls.push(['StopRendering']); for (const j of world.jobs) if (j.state === 'Rendering') j.state = 'Cancelled'; return true; },
        DeleteRenderJob: async (id) => { world.calls.push(['DeleteRenderJob', id]); world.jobs = world.jobs.filter((j) => j.id !== id); return true; },
        GetRenderJobStatus: async (id) => {
            const j = world.jobs.find((x) => x.id === id);
            if (j.state === 'Rendering' && ++j.polls >= 2) j.state = 'Complete';
            return { JobStatus: j.state, CompletionPercentage: j.state === 'Complete' ? 100 : 40 };
        },
        GetMediaPool: async () => ({ GetRootFolder: async () => folder('Master', [folder('HOLIDAY GEN')]) })
    };
    const resolve = {
        GetProjectManager: async () => ({ GetCurrentProject: async () => project }),
        GetCurrentPage: async () => world.page,
        OpenPage: async (p) => { world.calls.push(['OpenPage', p]); world.page = p; return true; }
    };
    return { resolve, world, timelines };
}
module.exports = { makeFake };
