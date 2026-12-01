// Fake Resolve API for previewing the UI in a normal browser. renderer.js loads this only
// when window.resolveAPI is missing (i.e. outside Resolve). Dummy data, nothing is rendered.
(function () {
    const track = (id, name, on, sub) => ({ id, name, on, sub });
    const markers = (list) => list.map(([color, name, pos, dur, note]) => ({ color, name, pos, dur, note: note || '', picked: false }));
    const std = (subName, builtin) => [
        track('V1', 'Video', true, false),
        track('V2', 'Graphics', true, false),
        track('V3', subName || 'subs', true, !!subName),
        track('A1', 'Dialogue', true, false),
        track('A2', 'Music', true, false)
    ].concat(builtin ? [track('S1', 'Subtitle 1', true, false)] : []);

    const timelines = [
        ['Brand film 60s', 'Finals/Brand', std('subs'), markers([['Blue', 'Cutdown 30', '01:00:00:00', 720, 'Use alt end card'], ['Green', 'Cutdown 15', '01:00:30:00', 360]])],
        ['Brand film 30s', 'Finals/Brand', std('subs'), []],
        ['Brand film 15s', 'Finals/Brand', std('subs'), []],
        ['Product launch 90s', 'Finals/Product', std('subs'), markers([['Red', 'Hero', '01:00:05:12', 120, 'Hero shot for socials']])],
        ['Product launch teaser', 'Finals/Product', std(null, true), []],
        ['Testimonial 01', 'Finals/Social', std('Sub'), []],
        ['Testimonial 02', 'Finals/Social', std('Sub'), []],
        ['Testimonial 03', 'Finals/Social', std('Sub'), markers([['Yellow', 'Quote A', '01:00:12:00', 240], ['Yellow', 'Quote B', '01:01:02:10', 288], ['Cyan', 'Outro', '01:01:40:00', 96]])]
    ].map(([name, bin, tracks, mk]) => ({ name, bin, tracks, markers: mk, inOut: name !== 'Testimonial 02' }));

    const data = {
        project: 'VIDEO_ADS_MASTER',
        presets: ['H.264 Master', 'H.265 Master', 'ProRes 422 HQ', 'YouTube - 1080p', 'Vimeo - 1080p'],
        bins: ['Finals', 'Finals/Brand', 'Finals/Product', 'Finals/Social'],
        timelines
    };

    const delay = (v) => new Promise((r) => setTimeout(() => r({ ok: true, data: v }), 120));

    window.resolveAPI = {
        isMock: true,
        getProjectData: () => delay(structuredClone(data)),
        chooseFolder: () => delay('/Volumes/Exports/Brand'),
        getVersion: () => delay('preview'),
        // Add #update to the preview URL to see the update notice.
        checkUpdate: () => delay(location.hash === '#update' ? { current: '2.2.2', latest: '2.3.0', newer: true,
            url: 'https://github.com/BeepBoop95/Super-Duper-Batch-Exporter/releases/tag/v2.3.0',
            notes: '## What\u2019s new\n\n- **Stop button** while rendering\n- Full output names in the list\n- Subtitles column says On or Off',
            source: '/Users/you/Developer/Super-Duper-Batch-Exporter' } : null),
        openReleases: () => delay(null),
        copyText: () => delay(null),
        loadSettings: () => delay({ settings: null, imported: false }),
        saveSettings: () => delay(null),
        onProgress: () => {},
        startExport: () => delay(null)
    };
})();
