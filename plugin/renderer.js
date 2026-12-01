const $ = (id) => document.getElementById(id);

// Outside Resolve there is no preload bridge: load the fake API so the UI can be previewed.
function ensureApi() {
    if (window.resolveAPI) return Promise.resolve();
    return new Promise((resolve) => {
        const s = document.createElement('script');
        s.src = 'dev/mock-api.js?' + Date.now();
        s.onload = resolve;
        document.head.appendChild(s);
    });
}

function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
        if (k === 'class') el.className = v;
        else if (k === 'style') el.style.cssText = v;   // setAttribute('style') is blocked by the CSP
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (v === true) el.setAttribute(k, '');
        else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const c of children.flat()) if (c != null) el.append(c);
    return el;
}

// Tabler-style 24px stroke icons, drawn inline because the CSP blocks remote fonts and images.
const ICONS = {
    folder: 'M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2',
    'arrow-right': 'M5 12h14M13 18l6-6M13 6l6 6',
    'chevron-right': 'M9 6l6 6-6 6',
    plus: 'M12 5v14M5 12h14',
    minus: 'M5 12h14',
    refresh: 'M20 11a8.1 8.1 0 0 0-15.5-2M4 5v4h4M4 13a8.1 8.1 0 0 0 15.5 2M20 19v-4h-4'
};

function icon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'ico');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', ICONS[name]);
    svg.append(path);
    return svg;
}

function fillIcons() {
    document.querySelectorAll('[data-icon]').forEach((el) => el.prepend(icon(el.dataset.icon)));
}

const MARKER_COLORS = {
    Blue: '#0a84ff', Cyan: '#64d2ff', Green: '#32d74b', Yellow: '#ffd60a', Red: '#ff453a',
    Pink: '#ff6482', Purple: '#bf5af2', Fuchsia: '#d6409f', Rose: '#ff8a9b', Lavender: '#a78bfa',
    Sky: '#5ac8fa', Mint: '#63e6be', Lemon: '#e5e56b', Sand: '#c9b38c', Cocoa: '#8d6e55', Cream: '#f2e8cf'
};

const state = {
    data: null,
    batches: [],
    binSel: null,             // bin shown in the centre panel
    selected: null,           // timeline name shown in the inspector
    tab: 'tracks',
    rows: {},                 // `${batch.id}|${name}` -> { checked, filename, status }
    versions: 'none',         // none | subs | both  (none = Subtitles unticked: clean file only)
    cleanToo: true,           // with Subtitles ticked, also export a clean file
    source: 'video',          // builtin | video
    trackNames: 'subs, sub',
    format: 'BurnIn',
    range: 'whole',           // whole | inout | markers
    busy: false,              // an export is running
    rendering: false,         // ...and it renders (Render shows Stop)
    stopping: false,          // Stop was pressed
    loaded: false,            // saved settings have been read
    setups: {},               // name -> saved setup
    project: null,            // Resolve project the batches belong to
    byProject: {},            // saved bin choices per project
    tlPresets: {},            // timeline name -> render preset set for that timeline only (current project)
    tlPresetsByProject: {},   // the same, saved per project
    legacyBatches: null,
    pending: new Set(),       // timeline names whose tracks/markers are being read from Resolve
    failed: new Set()         // names whose read failed; not retried until Reload
};

let nextBatchId = 1;
const logLines = [];

function log(msg) {
    logLines.push(msg);
    $('activity').textContent = logLines.join('\n');
    $('activity').scrollTop = $('activity').scrollHeight;
}

/* Data helpers */

const activeBatches = () => state.batches.filter((b) => b.on);
const binBatch = (bin) => state.batches.find((b) => b.bin === bin);
const currentBatch = () => { const b = binBatch(state.binSel); return b && b.on ? b : undefined; };
const binDirect = (bin) => state.data.timelines.filter((t) => t.bin === bin).length;

// Ticking a bin creates its batch the first time; unticking keeps it so destination and row choices come back.
function setBinOn(bin, on) {
    let b = binBatch(bin);
    if (!b) { b = { id: nextBatchId++, bin, recurse: false, dest: '', on: false, preset: '' }; state.batches.push(b); }
    b.on = on;
    return b;
}
const rowKey = (b, name) => `${b.id}|${name}`;

function batchTimelines(batch) {
    return state.data.timelines.filter((t) =>
        t.bin === batch.bin || (batch.recurse && t.bin.startsWith(batch.bin + '/')));
}

// Filename from the template in Options. Tokens: {timeline} {bin} {project} {date} {preset}.
function templateName(batch, tl) {
    const d = new Date();
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const vals = { timeline: tl.name, bin: batch.bin.split('/').pop(), project: state.project || '', date, preset: effectivePreset(batch, tl) };
    const tpl = ($('nameTpl').value || '{timeline}').trim() || '{timeline}';
    const out = tpl.replace(/\{(\w+)\}/g, (m, k) => (k.toLowerCase() in vals ? vals[k.toLowerCase()] : m));
    return out.replace(/[<>:"/\\|?*]/g, '_').trim() || tl.name.replace(/[<>:"/\\|?*]/g, '_');
}

// The preset a timeline renders with: its own, else the bin preset, else the master preset.
function effectivePreset(batch, tl) {
    return state.tlPresets[tl.name] || batch.preset || $('preset').value || '';
}

function presetCell(b, tl) {
    const own = state.tlPresets[tl.name] || '';
    const inherited = b.preset || $('preset').value || 'No preset';
    const from = b.preset ? 'the bin preset' : 'the master preset';
    const sel = h('select', {
        class: `row-preset${own ? ' own' : ''}`, 'aria-label': `Render preset for ${tl.name}`,
        title: own ? `Set for this timeline only. Choose the first option to follow ${from} again.` : `Follows ${from}: ${inherited}`,
        onclick: (e) => e.stopPropagation(),
        onchange: (e) => {
            if (e.target.value) state.tlPresets[tl.name] = e.target.value; else delete state.tlPresets[tl.name];
            const rs = rowState(b, tl);
            if (!rs.custom) rs.filename = templateName(b, tl);   // {preset} may be in the filename template
            renderList(); renderSummary(); persist();
        }
    },
    h('optgroup', { label: b.preset ? 'Bin preset' : 'Master preset' }, h('option', { value: '' }, inherited)),
    h('optgroup', { label: 'This timeline only' }, ...state.data.presets.map((p) => h('option', { value: p }, p))));
    if (own && !state.data.presets.includes(own)) sel.lastChild.append(h('option', { value: own }, `${own} (missing)`));
    sel.value = own;
    return sel;
}

function rowState(batch, tl) {
    const key = rowKey(batch, tl.name);
    return state.rows[key] ||= { checked: true, filename: templateName(batch, tl), custom: false, status: '' };
}

// Template changed: rename every row the user hasn't renamed by hand.
function applyTemplate() {
    for (const b of state.batches) for (const tl of state.data ? batchTimelines(b) : []) {
        const rs = state.rows[rowKey(b, tl.name)];
        if (rs && !rs.custom) rs.filename = templateName(b, tl);
    }
}

function subTracks(tl) {
    return tl.tracks.filter((t) => t.sub);
}

function pickedMarkers(tl) {
    return tl.markers.filter((m) => m.picked).length;
}

/* Rendering */

// Bin search: matches bin names and the names of timelines inside them; keeps the parents of matches
// (and always ticked bins) so the tree still reads.
function visibleBins() {
    const q = ($('binFilter').value || '').trim().toLowerCase();
    if (!q) return { bins: state.data.bins, hits: new Set() };
    const hits = new Set(state.data.bins.filter((b) => b.split('/').pop().toLowerCase().includes(q)));
    for (const t of state.data.timelines) if (t.name.toLowerCase().includes(q)) hits.add(t.bin);
    const keep = new Set(hits);
    for (const b of hits) { const parts = b.split('/'); for (let i = 1; i < parts.length; i++) keep.add(parts.slice(0, i).join('/')); }
    for (const b of state.batches) if (b.on) keep.add(b.bin);
    return { bins: state.data.bins.filter((b) => keep.has(b)), hits };
}

function renderBatches() {
    const list = $('batches');
    const { bins, hits } = visibleBins();
    list.replaceChildren(...bins.map((bin) => {
        const b = binBatch(bin);
        const on = Boolean(b && b.on);
        const depth = bin.split('/').length - 1;
        const direct = binDirect(bin);
        const box = h('input', { type: 'checkbox', 'aria-label': `Export ${bin}`,
            title: 'Option-click to tick or untick this bin and every bin inside it',
            onclick: (e) => { e.stopPropagation(); box.dataset.tree = e.altKey ? '1' : ''; },
            onchange: (e) => {
                const tree = box.dataset.tree === '1';
                for (const n of state.data.bins) if (n === bin || (tree && n.startsWith(bin + '/'))) setBinOn(n, e.target.checked);
                if (tree) toast(`${e.target.checked ? 'Ticked' : 'Unticked'} ${bin.split('/').pop()} and the bins inside it`);
                state.binSel = bin;
                selectFirst(); renderAll();
            } });
        box.checked = on;
        let count = String(direct);
        if (on) {
            const tls = batchTimelines(b);
            count = `${tls.filter((t) => rowState(b, t).checked).length}/${tls.length}`;
        }
        const li = h('li', {
            role: 'option',
            class: `${direct || on ? '' : 'empty-bin'}${hits.has(bin) ? ' match' : ''}`,
            'aria-selected': String(bin === state.binSel),
            title: bin,
            onclick: () => { state.binSel = bin; selectFirst(); renderAll(); }
        }, box, h('span', { class: 'name' }, bin.split('/').pop()), h('span', { class: 'count' }, count));
        li.style.cssText = `padding-left:${8 + depth * 14}px`;
        return li;
    }));
}

function renderBatchConfig() {
    const b = currentBatch();
    const sel = state.binSel;
    $('batchConfig').hidden = !sel;
    $('binPrompt').hidden = !sel || Boolean(b);
    $('binSettings').hidden = !b;
    $('binTitle').textContent = sel ? sel : '';
    $('binTitle').title = sel || '';
    $('tlHead').hidden = !b;
    $('timelines').hidden = !b;
    if (sel && !b) $('empty').hidden = true;
    if (!b) return;
    $('recurse').checked = b.recurse;
    // Bin preset: '' means use the master preset.
    const top = $('preset').value;
    $('binPreset').replaceChildren(
        h('option', { value: '' }, `Master preset (${top || 'none'})`),
        ...state.data.presets.map((p) => h('option', { value: p }, p)));
    $('binPreset').value = b.preset && (state.data.presets.includes(b.preset) || !state.data.presets.length) ? b.preset : (b.preset ? '' : '');
    if (b.preset && !state.data.presets.includes(b.preset)) {
        $('binPreset').append(h('option', { value: b.preset }, `${b.preset} (missing)`));
        $('binPreset').value = b.preset;
    }
    $('dest').value = b.dest;
    $('destBox').classList.toggle('needs', !b.dest.trim());
}

function statusCell(rs) {
    const cell = h('span', { class: `status ${rs.statusClass || ''}` }, rs.status);
    if (rs.statusClass === 'active' && Number.isFinite(rs.pct)) {
        const fill = h('span', { class: 'fill' });
        fill.style.width = `${Math.max(2, Math.min(100, rs.pct))}%`;
        cell.append(h('span', { class: 'rowbar' }, fill));
    }
    return cell;
}

function fmtDuration(ms) {
    const sec = Math.max(0, Math.round(ms / 1000));
    if (sec < 60) return `${sec} s`;
    const m = Math.floor(sec / 60), r = sec % 60;
    if (m < 60) return r && m < 10 ? `${m} min ${r} s` : `${m} min`;
    return `${Math.floor(m / 60)} h ${m % 60} min`;
}

function renderList() {
    const b = currentBatch();
    const tls = b ? batchTimelines(b) : [];
    $('empty').hidden = !b || tls.length > 0;
    const list = $('timelines');
    list.parentElement.classList.toggle('no-status', !tls.some((tl) => rowState(b, tl).status));
    list.replaceChildren(...tls.map((tl) => {
        const rs = rowState(b, tl);
        const pill = subsCell(tl);
        const picked = pickedMarkers(tl);
        const markerText = !tl.loaded ? '…' : !tl.markers.length ? '–'
            : state.range === 'markers' ? `${picked} of ${tl.markers.length}` : String(tl.markers.length);

        return h('div', {
            class: 'row', role: 'option', 'data-name': tl.name,
            'aria-selected': String(tl.name === state.selected),
            onclick: (e) => { if (e.target.tagName !== 'INPUT') select(tl.name); }
        },
        h('input', {
            type: 'checkbox', checked: rs.checked, 'aria-label': `Export ${tl.name}`,
            onchange: (e) => { rs.checked = e.target.checked; renderBatches(); renderSummary(); renderSelectAll(); }
        }),
        h('span', { class: 'name', title: tl.name }, tl.name),
        filenameCell(b, tl, rs),
        presetCell(b, tl),
        h('span', {}, pill),
        h('span', { class: 'num muted' }, markerText),
        statusCell(rs));
    }));
    renderSelectAll();
}

// Every file a row will write, without the extension (the render preset decides that): the filename,
// then the marker name when exporting markers, then the subtitle suffix. Mirrors the engine.
function outputNames(b, tl, base) {
    const tags = state.range === 'markers' && tl.loaded && pickedMarkers(tl)
        ? tl.markers.filter((m) => m.picked).map((m) => '_' + safeName(m.name)) : [''];
    const versions = tl.loaded ? versionsFor(tl) : state.versions === 'both' ? [false, true] : [state.versions === 'subs'];
    const out = [];
    for (const tag of tags) for (const v of versions) out.push(`${base}${tag}${v ? $('sfxSubs').value : ''}`);
    return out;
}
const safeName = (name) => String(name).replace(/[<>:"/\\|?*]/g, '_').trim();

// Filename column: the editable name, then in grey whatever is added to it, e.g. "+ _Subs" when a
// subtitled copy is made too, or the marker names. Hover lists every file in full.
let measureCtx = null;
function textWidth(text, el) {
    measureCtx ||= document.createElement('canvas').getContext('2d');
    measureCtx.font = getComputedStyle(el).font;
    return measureCtx.measureText(text).width;
}
function filenameCell(b, tl, rs) {
    const more = h('span', { class: 'more' });
    const input = h('input', {
        type: 'text', value: rs.filename, spellcheck: 'false', 'aria-label': 'Output filename',
        onfocus: () => select(tl.name),
        class: rs.custom ? 'custom-name' : '',
        oninput: (e) => { rs.filename = e.target.value; rs.custom = e.target.value.trim() !== ''; e.target.classList.toggle('custom-name', rs.custom); update(); persist(); },
        onblur: (e) => { if (!rs.custom) { rs.filename = templateName(b, tl); e.target.value = rs.filename; update(); } }
    });
    const cell = h('div', { class: 'fname' }, input, more);
    function update() {
        const base = safeName(rs.filename.trim() || tl.name);
        const names = outputNames(b, tl, base);
        const rest = names.map((n) => n.slice(base.length));
        const extra = rest.filter(Boolean);
        // One addition shows as is ("+ _Subs", "_Hero"); more than that as the first plus a count.
        const head = rest.includes('') ? '+ ' : '';
        const tail = extra.length > 1 ? ` + ${extra.length - 1} more` : '';
        more.textContent = extra.length ? (head && tail ? `+ ${extra.length} more` : head + extra[0] + tail) : '';
        const hint = rs.custom ? 'Renamed by hand. Clear it to go back to the filename template.' : 'From the filename template in Options';
        cell.title = `${names.length === 1 ? 'Writes' : `Writes ${names.length} files`}:\n${names.join('\n')}\n\n${hint}`;
        input.style.width = extra.length ? `${Math.ceil(textWidth(input.value || ' ', input)) + 20}px` : '';
    }
    requestAnimationFrame(update);
    return cell;
}

// Subtitles column: what this timeline gets, in words. Which track that is goes in the tooltip.
function subsCell(tl) {
    if (!tl.loaded) return h('span', { class: 'muted', title: 'Reading tracks and markers from Resolve' }, '\u2026');
    const src = subSource() === 'builtin' ? tl.tracks.filter((t) => t.id.startsWith('S')) : subTracks(tl);
    const which = src.map((t) => `${t.id} \u201c${t.name}\u201d`).join(', ');
    const custom = tl.custom ? '\nTrack settings changed for this timeline (Tracks tab).' : '';
    if (state.versions === 'none') {
        return h('span', { class: 'subs-state off', title: (src.length ? `Turned off while rendering: ${which}` : 'No subtitle track found') + custom }, 'Off');
    }
    if (!src.length) return h('span', { class: 'subs-state warn', title: `No subtitle track found, so the subtitled file will have none.${custom}` }, 'No track');
    if (subsEmpty(tl)) return h('span', { class: 'subs-state warn', title: `${which} has no clips, so only the clean file is exported.${custom}` }, 'Empty');
    return h('span', { class: 'subs-state on', title: `Subtitles from ${which}${state.versions === 'both' ? ', plus a clean file without them' : ''}.${custom}` },
        state.versions === 'both' ? 'On + clean' : 'On');
}

function renderSelectAll() {
    const b = currentBatch();
    const rows = b ? batchTimelines(b).map((tl) => rowState(b, tl)) : [];
    const n = rows.filter((r) => r.checked).length;
    const box = $('selectAll');
    box.checked = rows.length > 0 && n === rows.length;
    box.indeterminate = n > 0 && n < rows.length;
}

function renderInspector() {
    const b = currentBatch();
    const tl = b && batchTimelines(b).find((t) => t.name === state.selected);
    $('inspectorTitle').textContent = tl ? tl.name : 'No timeline selected';
    const tabs = $('inspectorTabs');
    tabs.hidden = !tl;
    tabs.replaceChildren(...[['tracks', 'Tracks'], ['markers', 'Markers']].map(([id, label]) =>
        h('button', {
            role: 'tab', 'aria-selected': String(state.tab === id),
            onclick: () => { state.tab = id; renderInspector(); }
        }, label)));
    const body = $('inspectorBody');
    if (!tl) {
        body.replaceChildren(h('div', { class: 'inspector-empty' }, 'Select a timeline'));
        return;
    }
    if (!tl.loaded) {
        body.replaceChildren(h('div', { class: 'inspector-empty' }, 'Reading tracks and markers from Resolve…'));
        return;
    }
    body.replaceChildren(state.tab === 'tracks' ? tracksView(tl) : markersView(tl));
}

function tracksView(tl) {
    const refresh = () => { renderInspector(); renderList(); renderSummary(); };
    return h('div', { class: 'tracks' },
        h('div', { class: 'irow head' }, h('span', {}, 'Track'), h('span', {}, 'Name'),
            h('span', { class: 'center-cell' }, 'On'), h('span', { class: 'center-cell' }, 'Subs')),
        tl.tracks.map((t) => h('div', { class: 'irow' },
            h('span', { class: 'muted' }, t.id),
            h('span', { class: 'tname', title: t.name }, t.name),
            h('input', { type: 'checkbox', class: 'center-cell', checked: t.on, 'aria-label': `${t.id} on`,
                onchange: (e) => { t.on = e.target.checked; tl.custom = true; refresh(); } }),
            h('input', { type: 'checkbox', class: 'center-cell', checked: t.sub, 'aria-label': `${t.id} is a subtitle track`,
                disabled: !t.id.startsWith('V') || subSource() !== 'video',
                onchange: (e) => { t.sub = e.target.checked; tl.custom = true; refresh(); } }))),
        h('div', { class: 'inspector-foot' },
            h('button', { title: "Forget saved settings for this timeline and go back to its current state in Resolve",
                disabled: !tl.custom,
                onclick: () => resetTracks(tl) }, 'Reset to current state'),
            h('button', { title: 'Copy these track settings to every other ticked timeline, matching by track number',
                onclick: () => copyTracks(tl) }, 'Match to ticked timelines')));
}

function resetTracks(tl) {
    for (const t of tl.tracks) { t.on = t.def.on; t.sub = t.def.sub; }
    tl.custom = false;
    log(`Reset track settings for ${tl.name}.`);
    renderInspector(); renderList(); renderSummary();
}

// Copy on/sub flags from `tl` to every other ticked timeline, matched by track id (V1, A2, ...).
function copyTracks(tl) {
    let n = 0;
    for (const b of activeBatches()) {
        for (const other of batchTimelines(b)) {
            if (other === tl || !rowState(b, other).checked) continue;
            for (const t of tl.tracks) {
                const o = other.tracks.find((x) => x.id === t.id);
                if (o) { o.on = t.on; o.sub = t.sub; other.custom = true; }
            }
            n++;
        }
    }
    log(`Copied track settings from ${tl.name} to ${n} ${n === 1 ? 'timeline' : 'timelines'}.`);
    renderList();
    renderSummary();
}

function markersView(tl) {
    if (!tl.markers.length) return h('div', { class: 'inspector-empty' }, 'No markers on this timeline');
    const all = tl.markers.every((m) => m.picked);
    const refresh = () => { renderInspector(); renderList(); renderSummary(); };
    return h('div', { class: 'markers' },
        h('div', { class: 'irow head' },
            h('input', { type: 'checkbox', checked: all, 'aria-label': 'Select all markers',
                onchange: (e) => { tl.markers.forEach((m) => { m.picked = e.target.checked; }); refresh(); } }),
            h('span'), h('span', {}, 'Marker')),
        tl.markers.map((m) => h('div', { class: `irow m${m.note ? ' note' : ''}` },
            h('input', { type: 'checkbox', checked: m.picked, 'aria-label': `Export ${m.name}`,
                onchange: (e) => { m.picked = e.target.checked; refresh(); } }),
            h('span', { class: 'dot', style: `background:${MARKER_COLORS[m.color] || '#888'}` }),
            h('span', {}, m.name, h('div', { class: 'meta' }, `${m.pos} · ${m.dur} frames · ${m.color}`),
                m.note ? h('div', { class: 'meta' }, m.note) : null))),
        h('div', { class: 'inspector-foot' },
            h('button', { disabled: !tl.markers.some((m) => m.picked),
                onclick: () => { tl.markers.forEach((m) => { m.picked = false; }); refresh(); } }, 'Clear selection')));
}

// Whether rendering this version of the timeline needs a track switched first. Resolve reads
// track state when a job renders, so those exports can't wait in the Deliver queue.
// The subtitle source for this timeline exists but holds no clips (seen on 1X1 cuts), so a with-subs
// and a clean file would be identical. Only matters when both versions are asked for.
// Where subtitles come from. With Subtitles unticked, clean files still turn off any video track
// marked as subtitles (found by Track names), so a timeline whose subtitle track is on comes out clean.
function subSource() { return state.versions === 'none' ? 'video' : state.source; }

function subsEmpty(tl) {
    if (!tl.loaded || state.versions !== 'both') return false;
    const src = state.source === 'video' ? tl.tracks.filter((t) => t.sub) : tl.tracks.filter((t) => t.id.startsWith('S'));
    return src.length > 0 && src.every((t) => t.clips === 0);
}

function versionsFor(tl) {
    if (subsEmpty(tl)) return [false];
    return state.versions === 'both' ? [false, true] : [state.versions === 'subs'];
}

function needsSwitch(tl, withSubs) {
    return tl.tracks.some((t) => {
        const target = subSource() === 'video' && t.sub ? withSubs : t.on;
        return target !== t.def.on;
    });
}

function exportCount() {
    let exports = 0, timelines = 0, queueable = 0;
    for (const b of activeBatches()) {
        for (const tl of batchTimelines(b)) {
            if (!rowState(b, tl).checked) continue;
            timelines++;
            const versions = versionsFor(tl);
            const ranges = state.range === 'markers' && pickedMarkers(tl) ? pickedMarkers(tl) : 1;
            for (const v of versions) {
                exports += ranges;
                if (!needsSwitch(tl, v)) queueable += ranges;
            }
        }
    }
    return { exports, timelines, queueable };
}

function renderSummary() {
    const { exports, timelines, queueable } = exportCount();
    let text = exports
        ? `${exports} ${exports === 1 ? 'export' : 'exports'} from ${timelines} ${timelines === 1 ? 'timeline' : 'timelines'}`
        : 'Nothing selected';
    if (exports && queueable < exports) text += ` \u00b7 ${exports - queueable} only with Render`;
    $('summary').textContent = text;
    // While rendering, Render becomes Stop.
    const r = $('render');
    r.classList.toggle('stop', state.rendering);
    r.textContent = !state.rendering ? 'Render' : state.stopping ? 'Stopping\u2026' : 'Stop';
    r.disabled = state.rendering ? state.stopping : !exports || state.busy;
    r.title = state.rendering ? 'Stop (\u2318.): unrendered files are dropped and tracks put back' : 'Render (\u2318R)';
    $('queue').disabled = !queueable || state.busy;
    const n = collectIssues('render').length;
    $('issues').hidden = !n;
    $('issues').textContent = `${n} ${n === 1 ? 'issue' : 'issues'}`;
}

function segmented(el, options, key, after) {
    el.replaceChildren(...options.map(([value, label]) =>
        h('button', {
            role: 'tab', 'aria-selected': String(state[key] === value),
            onclick: () => { state[key] = value; after(); }
        }, label)));
}

function renderExportBar() {
    segmented($('segSource'), [['builtin', 'Built-in'], ['video', 'Video track']], 'source', renderAll);
    segmented($('segRange'), [['whole', 'Whole'], ['inout', 'In to out'], ['markers', 'Markers']], 'range', renderAll);
    const on = state.versions !== 'none';
    $('subsOn').checked = on;
    $('cleanToo').checked = state.cleanToo;
    $('subsOptions').hidden = !on;
    $('sfxSubsField').hidden = !on;
    const extra = $('sourceExtra');
    if (state.source === 'video') {
        extra.replaceChildren(
            h('span', {}, 'Track names'),
            h('input', { type: 'text', value: state.trackNames, spellcheck: 'false', 'aria-label': 'Subtitle track names',
                oninput: (e) => { state.trackNames = e.target.value; rederiveSubs(); } }));
    } else {
        extra.replaceChildren(
            h('span', {}, 'Format'),
            h('select', { 'aria-label': 'Built-in subtitle format', onchange: (e) => { state.format = e.target.value; } },
                [['BurnIn', 'Burn into video'], ['EmbeddedCaptions', 'Embedded in file'], ['SeparateFile', 'Separate file']]
                    .map(([v, l]) => h('option', { value: v, selected: v === state.format }, l))));
    }
}

function renderAll() {
    renderBatches();
    renderBatchConfig();
    renderList();
    renderInspector();
    renderExportBar();
    renderSummary();
    persist();
    queueDetails();
}

// Read tracks and markers for the bin on screen and every ticked bin, a bin at a time, as they're needed.
function queueDetails() {
    if (!state.data || window.resolveAPI.isMock) return;
    const want = [];
    const sel = currentBatch() || (state.binSel ? { bin: state.binSel, recurse: false } : null);
    if (sel) want.push(...batchTimelines(sel));
    for (const b of activeBatches()) want.push(...batchTimelines(b));
    ensureDetails(want);
}

async function ensureDetails(tls, wait) {
    const names = [...new Set(tls.filter((t) => !t.loaded).map((t) => t.name))];
    const fresh = names.filter((n) => !state.pending.has(n) && (wait || !state.failed.has(n)));
    if (fresh.length) {
        fresh.forEach((n) => state.pending.add(n));
        showProgress({ stage: 'Reading tracks and markers', done: 0, total: fresh.length });
        const res = await window.resolveAPI.getTimelineDetails({ names: fresh, trackNames: state.trackNames });
        fresh.forEach((n) => state.pending.delete(n));
        if (!state.pending.size) showProgress(null);
        if (!res.ok) { fresh.forEach((n) => state.failed.add(n)); log(`Couldn't read timelines from Resolve: ${res.error}`); openActivity(); }
        else {
            for (const d of res.data) {
                for (const tl of state.data.timelines.filter((t) => t.name === d.name)) {
                    tl.tracks = d.tracks.map((t) => ({ ...t, def: { on: t.on, sub: t.sub } }));
                    tl.markers = d.markers; tl.inOut = d.inOut; tl.loaded = true;
                    restoreChoices(tl);
                }
                if (d.missing) log(`${d.name}: no longer in the project. Press Reload.`);
            }
        }
        renderAll();
    }
    // Wait for reads another call started (e.g. the bin on screen) when an export needs them.
    while (wait && names.some((n) => state.pending.has(n))) await new Promise((r) => setTimeout(r, 200));
}

// Reload re-reads everything from Resolve; keep the marker picks and hand-edited track settings the user
// made, matched by timeline name (markers by position, tracks by id), and re-apply them as details arrive.
function rememberChoices() {
    if (!state.data) return;
    state.memo ||= new Map();
    for (const tl of state.data.timelines) {
        if (!tl.loaded) continue;
        const picked = tl.markers.filter((m) => m.picked).map((m) => m.offset);
        const tracks = tl.custom ? tl.tracks.map((t) => [t.id, t.on, t.sub]) : null;
        if (picked.length || tracks) state.memo.set(tl.name, { picked, tracks });
        else state.memo.delete(tl.name);
    }
}

function restoreChoices(tl) {
    const m = state.memo && state.memo.get(tl.name);
    if (!m) return;
    for (const mk of tl.markers) mk.picked = m.picked.includes(mk.offset);
    if (m.tracks) {
        for (const [id, on, sub] of m.tracks) {
            const t = tl.tracks.find((x) => x.id === id);
            if (t) { t.on = on; t.sub = sub; }
        }
        tl.custom = true;
    }
    state.memo.delete(tl.name);
}

function selectFirst() {
    const b = currentBatch();
    state.selected = b ? (batchTimelines(b)[0]?.name ?? null) : null;
}

function select(name) {
    if (state.selected === name) return;
    state.selected = name;
    for (const r of $('timelines').children) r.setAttribute('aria-selected', String(r.dataset.name === name));
    renderInspector();
}


/* Issues: everything that will stop or change an export, with the reason and the fix. */

const joinList = (a) => a.join(', ');

// mode: 'render' (Render) or 'queue' (Add to queue; exports needing a track switch are left out)
function collectIssues(mode) {
    const out = [];
    const add = (level, title, items, why, fix) => out.push({ level, title, items, why, fix });
    const suffix = (withSubs) => (withSubs ? $('sfxSubs').value : '');
    const vname = (withSubs) => (withSubs ? 'subtitled' : 'clean');
    let targets = [];
    for (const b of activeBatches()) for (const tl of batchTimelines(b)) if (rowState(b, tl).checked) targets.push([b, tl]);

    // Blocked: nothing runs until these are fixed
    const unread = targets.filter(([, tl]) => !tl.loaded).map(([b, tl]) => rowState(b, tl).filename);
    if (unread.length) add('blocked', 'Still reading timelines from Resolve', unread,
        'Their tracks and markers haven\u2019t arrived yet.',
        ['Wait for the timeline list to finish filling in, then try again.']);
    targets = targets.filter(([, tl]) => tl.loaded);
    const presets = state.data ? state.data.presets : [];
    const badPreset = [...new Set(targets.filter(([b]) => b.preset && !presets.includes(b.preset)).map(([b]) => `${b.bin.split('/').pop()}: ${b.preset}`))];
    if (badPreset.length) add('blocked', 'A bin\u2019s render preset no longer exists', badPreset,
        'Resolve doesn\u2019t have a preset with that name any more (renamed or deleted).',
        ['Select the bin and pick another preset, or choose \u201cMaster preset\u201d.']);
    const badTl = [...new Set(targets.filter(([, tl]) => state.tlPresets[tl.name] && !presets.includes(state.tlPresets[tl.name])).map(([, tl]) => `${tl.name}: ${state.tlPresets[tl.name]}`))];
    if (badTl.length) add('blocked', 'A timeline\u2019s render preset no longer exists', badTl,
        'Resolve doesn\u2019t have a preset with that name any more (renamed or deleted).',
        ['Pick another preset in that timeline\u2019s Preset column, or choose its first option to follow the bin again.']);
    if (targets.some(([b, tl]) => !effectivePreset(b, tl))) add('blocked', 'No render preset chosen', ['Preset'],
        'Pick a master preset at the top of the window.', ['Create one on Resolve\u2019s Deliver page if the list is empty, then press Reload.']);
    const noDest = [...new Set(targets.filter(([b]) => !b.dest.trim()).map(([b]) => b.bin.split('/').pop()))];
    if (noDest.length) add('blocked', 'A bin has no destination folder', noDest,
        'Resolve needs a folder to write the files to.',
        ['Select the bin in the sidebar.', 'Click Choose, or type a folder path above the timeline list.']);

    const seen = new Map();
    const clashes = new Set();
    for (const [b, tl] of targets) {
        const rs = rowState(b, tl);
        const folder = $('subfolders').checked ? `${b.dest}/${rs.filename}` : b.dest;
        const tags = state.range === 'markers' && pickedMarkers(tl)
            ? tl.markers.filter((m) => m.picked).map((m) => '_' + m.name) : [''];
        for (const tag of tags) for (const v of versionsFor(tl)) {
            const file = `${rs.filename}${tag}${suffix(v)}`;
            const key = `${folder}|${file.toLowerCase()}`;
            if (seen.has(key)) clashes.add(file); else seen.set(key, true);
        }
    }
    if (clashes.size) add('blocked', 'Two exports would write the same file', [...clashes],
        'The second export would overwrite the first, so nothing is queued until this is fixed.',
        ['Edit the Filename column of one of the timelines.',
            'Or open Options and tick "Put each timeline in its own subfolder".',
            'Or make the two suffixes different in Options.']);

    // Skipped: these exports won't run in this mode
    if (mode === 'queue') {
        const skipped = [];
        for (const [b, tl] of targets) for (const v of versionsFor(tl)) if (needsSwitch(tl, v)) skipped.push(`${rowState(b, tl).filename} (${vname(v)})`);
        if (skipped.length) add('skipped', `${skipped.length} ${skipped.length === 1 ? 'export needs' : 'exports need'} a track switched`, skipped,
            'Resolve reads which tracks are on when a job renders, not when it is queued. A queued job would come out with the wrong subtitle track state.',
            ['Click Render instead: the plugin switches the track, renders, and puts it back.',
                'Or switch the track yourself on the Edit page, then click Add to queue.']);
    }

    // Notes: the export runs, but not the way you may expect
    if (state.range === 'markers') {
        const none = targets.filter(([, tl]) => !pickedMarkers(tl)).map(([b, tl]) => rowState(b, tl).filename);
        if (none.length) add('note', 'No markers chosen', none,
            'These timelines will export as a whole instead of one file per marker.',
            ['Select the timeline, open the Markers tab, and tick the markers to export.', 'Or set Range to Whole.']);
    }
    if (state.range === 'inout') {
        const none = targets.filter(([, tl]) => !tl.inOut).map(([b, tl]) => rowState(b, tl).filename);
        if (none.length) add('note', 'No In or Out point set', none,
            'There is no marked range on these timelines, so the whole timeline will render.',
            ['In Resolve, open the timeline and press I and O to mark the range.', 'Click the reload button in this window.']);
    }
    if (state.source === 'video' && state.versions === 'both') {
        const same = targets.filter(([, tl]) => !tl.tracks.some((t) => t.sub)).map(([b, tl]) => rowState(b, tl).filename);
        if (same.length) add('note', 'No subtitle track found', same,
            `No video track is named ${state.trackNames}, so the clean and subtitled files will look the same.`,
            ['Select the timeline, open the Tracks tab, and tick Subs on the subtitle track.',
                'Or add the track\'s name to Track names in the export bar.']);
    }
    {
        const empty = targets.filter(([, tl]) => subsEmpty(tl)).map(([b, tl]) => rowState(b, tl).filename);
        if (empty.length) add('note', 'Subtitle track is empty', empty,
            'The subtitle track on these timelines has no clips, so a subtitled file would match the clean one. Only the clean file is exported.',
            ['Nothing to do if that\u2019s expected (for example a 1X1 cut without captions).', 'Otherwise add the subtitles in Resolve, then press Reload.']);
    }
    if (state.source === 'builtin' && state.versions !== 'none') {
        const none = targets.filter(([, tl]) => !tl.tracks.some((t) => t.id.startsWith('S'))).map(([b, tl]) => rowState(b, tl).filename);
        if (none.length) add('note', 'No built-in subtitle track', none,
            'The with-subs file will have no subtitles.',
            ['In Resolve, add subtitles to the timeline, then click the reload button here.',
                'Or set Subtitles to Video track if your subtitles are on a video track.']);
    }

    const order = { blocked: 0, skipped: 1, note: 2 };
    return out.sort((a, b) => order[a.level] - order[b.level]);
}

const LEVEL_TAG = { blocked: 'Stops everything', skipped: 'Skipped', note: 'Heads up' };

// Resolves true when the user chooses to continue. With no proceedLabel it only informs.
function showIssues(issues, proceedLabel) {
    const dlg = $('issuesDlg');
    const blocked = issues.some((i) => i.level === 'blocked');
    const count = (l) => issues.filter((i) => i.level === l).length;
    const parts = [['blocked', 'problem'], ['skipped', 'skipped'], ['note', 'note']]
        .filter(([l]) => count(l)).map(([l, w]) => `${count(l)} ${w}${w !== 'skipped' && count(l) > 1 ? 's' : ''}`);
    $('issuesTitle').textContent = issues.length ? parts.join(', ') : 'No issues';
    $('issuesBody').replaceChildren(...issues.map((i) => h('section', { class: 'issue' },
        h('div', { class: 'issue-title' }, h('span', { class: `dot ${i.level}` }), i.title,
            h('span', { class: 'issue-tag' }, LEVEL_TAG[i.level])),
        h('div', { class: 'issue-items' }, i.items.slice(0, 12).map((n) => h('span', { class: 'chip' }, n)),
            i.items.length > 12 ? h('span', { class: 'chip' }, `+${i.items.length - 12} more`) : null),
        h('p', { class: 'issue-why' }, i.why),
        h('div', { class: 'issue-fix' }, h('div', { class: 'hd2' }, 'How to fix'), h('ol', {}, i.fix.map((f) => h('li', {}, f)))))));
    const canGo = proceedLabel && !blocked;
    // replaceChildren(null) would insert the text "null", so only pass real nodes.
    $('issuesFoot').replaceChildren(...[
        h('button', { onclick: () => dlg.close('cancel') }, canGo ? 'Cancel' : 'Close'),
        canGo ? h('button', { class: 'primary', onclick: () => dlg.close('go') }, proceedLabel) : null
    ].filter(Boolean));
    return new Promise((resolve) => {
        dlg.addEventListener('close', () => resolve(dlg.returnValue === 'go'), { once: true });
        dlg.returnValue = '';
        dlg.showModal();
    });
}

async function run(render) {
    const need = [];
    for (const b of activeBatches()) for (const tl of batchTimelines(b)) if (rowState(b, tl).checked && !tl.loaded) need.push(tl);
    if (need.length) {
        log(`Reading ${need.length} more ${need.length === 1 ? 'timeline' : 'timelines'} from Resolve before ${render ? 'rendering' : 'queueing'}…`);
        await ensureDetails(need, true);
    }
    const issues = collectIssues(render ? 'render' : 'queue');
    if (issues.length) {
        log(`${issues.length} ${issues.length === 1 ? 'issue' : 'issues'} found before ${render ? 'rendering' : 'queueing'}.`);
        const go = await showIssues(issues, render ? 'Render anyway' : 'Queue the rest');
        if (!go) return;
    }
    startExport(render);
}

/* Saved settings */

const optionValues = () => ({
    sfxNo: '', sfxSubs: $('sfxSubs').value, subfolders: $('subfolders').checked, nameTpl: $('nameTpl').value,
    matchRes: $('matchRes').checked, matchFps: $('matchFps').checked
});

function collectSettings() {
    return {
        setups: state.setups,
        tlPresetsByProject: state.project ? { ...state.tlPresetsByProject, [state.project]: state.tlPresets } : state.tlPresetsByProject,
        byProject: state.project ? { ...state.byProject, [state.project]: state.batches.filter((b) => b.on || b.dest).map(({ bin, recurse, dest, on, preset }) => ({ bin, recurse, dest, on, preset: preset || '' })) } : state.byProject,
        preset: $('preset').value, versions: state.versions, cleanToo: state.cleanToo, source: state.source, trackNames: state.trackNames,
        format: state.format, range: state.range, options: optionValues()
    };
}

let saveTimer = null;
function persist() {
    if (!state.data || window.resolveAPI.isMock) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => window.resolveAPI.saveSettings(collectSettings()), 400);
}

function applySettings(s, imported) {
    const pick = (key, allowed) => { if (allowed.includes(s[key])) state[key] = s[key]; };
    pick('versions', ['none', 'subs', 'both']);
    state.cleanToo = typeof s.cleanToo === 'boolean' ? s.cleanToo : state.versions !== 'subs';
    pick('source', ['builtin', 'video']);
    pick('format', ['BurnIn', 'EmbeddedCaptions', 'SeparateFile']);
    pick('range', ['whole', 'inout', 'markers']);
    if (typeof s.trackNames === 'string') state.trackNames = s.trackNames;
    if (s.preset && state.data.presets.includes(s.preset)) $('preset').value = s.preset;
    const o = s.options || {};
    if (typeof o.nameTpl === 'string' && o.nameTpl.trim()) $('nameTpl').value = o.nameTpl;
    if (typeof o.sfxSubs === 'string') $('sfxSubs').value = o.sfxSubs;
    for (const id of ['subfolders', 'matchRes', 'matchFps']) if (typeof o[id] === 'boolean') $(id).checked = o[id];
    state.byProject = (s.byProject && typeof s.byProject === 'object') ? s.byProject : {};
    state.tlPresetsByProject = (s.tlPresetsByProject && typeof s.tlPresetsByProject === 'object') ? s.tlPresetsByProject : {};
    state.setups = (s.setups && typeof s.setups === 'object') ? s.setups : {};
    renderSetups();
    state.legacyBatches = Array.isArray(s.batches) ? s.batches : null;   // pre-2.0.4: one list for every project
    if (imported) log('Imported your batches and settings from the Python script (marker picks and per-timeline track settings are not carried over).');
}

// Bin choices are saved per Resolve project, so a scratch project's bins don't turn up in the real one.
function applyBatches(project) {
    let list = state.byProject[project];
    if (!list && state.legacyBatches) { list = state.legacyBatches; state.legacyBatches = null; }
    const missing = [];
    state.batches = [];
    for (const b of list || []) {
        if (!state.data.bins.includes(b.bin)) { missing.push(b.bin); continue; }
        // Older versions allowed two batches on one bin. Keep one per bin, preferring the one with a destination.
        const dup = state.batches.find((x) => x.bin === b.bin);
        if (dup) { if (!dup.dest && b.dest) dup.dest = b.dest; dup.on = dup.on || b.on !== false; continue; }
        state.batches.push({ id: nextBatchId++, bin: b.bin, recurse: Boolean(b.recurse), dest: b.dest || '', on: b.on !== false, preset: typeof b.preset === 'string' ? b.preset : '' });
    }
    if (!state.data.bins.includes(state.binSel)) state.binSel = state.batches.find((b) => b.on)?.bin ?? state.data.bins.find((n) => binDirect(n)) ?? null;
    if (missing.length) log(`These bins are no longer in ${project} and were skipped: ${missing.join(', ')}`);
}

// Subtitle track names changed: re-flag video tracks on timelines whose tracks haven't been edited by hand.
function rederiveSubs() {
    const names = state.trackNames.split(',').map((n) => n.trim().toLowerCase()).filter(Boolean);
    for (const tl of state.data?.timelines || []) {
        if (tl.custom) continue;
        for (const t of tl.tracks) if (t.id.startsWith('V')) { t.sub = names.includes(t.name.trim().toLowerCase()); t.def.sub = t.sub; }
    }
    renderList(); renderInspector(); renderSummary(); persist();
}

/* Actions */

// Put a project's data on screen. fresh: details will be re-read (a Reload), so remember the user's picks
// and re-apply them as details arrive. Otherwise (background refresh after showing the saved bin list)
// carry over any tracks/markers already read for timelines that are still there.
function applyData(data, { fresh }) {
    const old = state.data ? state.data.timelines : [];
    if (fresh) { rememberChoices(); state.pending.clear(); state.failed.clear(); }
    state.data = data;
    for (const tl of data.timelines) {
        tl.loaded = tl.loaded !== false;
        if (!fresh && !tl.loaded) {
            const o = old.find((x) => x.name === tl.name && x.loaded);
            if (o) Object.assign(tl, { tracks: o.tracks, markers: o.markers, inOut: o.inOut, custom: o.custom, loaded: true });
        }
        for (const t of tl.tracks) t.def ||= { on: t.on, sub: t.sub };
        if (fresh && tl.loaded) restoreChoices(tl);
    }
    $('project').textContent = data.project;
    const keep = $('preset').value;
    $('preset').replaceChildren(...data.presets.map((p) => h('option', {}, p)));
    if (keep && data.presets.includes(keep)) $('preset').value = keep;
    if (state.pendingSettings) { applySettings(state.pendingSettings.settings, state.pendingSettings.imported); state.pendingSettings = null; }
    if (state.project !== data.project) {
        // Another project: park this one's bin choices and bring up the new one's.
        if (state.project) {
            state.byProject[state.project] = collectSettings().byProject[state.project];
            state.tlPresetsByProject[state.project] = state.tlPresets;
        }
        state.project = data.project;
        state.tlPresets = { ...(state.tlPresetsByProject[data.project] || {}) };
        applyBatches(data.project);
    }
    // Real projects start with no batches (the user adds them); the preview fills in some so the UI can be judged.
    if (!state.batches.length && window.resolveAPI.isMock) {
        const bins = data.bins.filter((b) => b.includes('/'));
        state.batches = bins.map((bin) => ({ id: nextBatchId++, bin, recurse: false, on: true, dest: `/Volumes/Exports/${bin.split('/').pop()}` }));
        state.binSel = state.batches[0]?.bin ?? null;
    }
    if (!state.binSel || !data.bins.includes(state.binSel)) state.binSel = state.batches.find((b) => b.on)?.bin ?? data.bins.find((n) => binDirect(n)) ?? null;
    if (!state.selected || !data.timelines.some((t) => t.name === state.selected)) selectFirst();
    renderAll();
}

const ago = (when) => {
    const min = Math.round((Date.now() - when) / 60000);
    return min < 2 ? 'just now' : min < 60 ? `${min} min ago` : min < 48 * 60 ? `${Math.round(min / 60)} h ago` : `${Math.round(min / 1440)} days ago`;
};

async function load() {
    if (!state.loaded) {
        state.loaded = true;
        const s = await window.resolveAPI.loadSettings();
        if (s.ok && s.data.settings) {
            state.pendingSettings = s.data;
            if (s.data.settings.trackNames) state.trackNames = s.data.settings.trackNames;
        }
    }
    const t0 = Date.now();
    $('reload').disabled = true;
    // First open: show the bin list saved last time straight away, then check Resolve for changes.
    let fromCache = null;
    if (!state.data && window.resolveAPI.getCachedProject) {
        const c = await window.resolveAPI.getCachedProject();
        if (c.ok && c.data) {
            fromCache = c.data;
            applyData(c.data, { fresh: true });
            log(`Showing the bin list saved ${ago(c.data.savedAt)}. Checking Resolve for changes…`);
        }
    }
    state.firstLoad = !state.data;
    if (state.firstLoad) {
        $('project').textContent = 'Reading project from Resolve…';
        log('Reading project from Resolve…');
    }
    $('splashBar').hidden = false;
    // On launch with a saved bin list, the splash steps aside after SPLASH_MAX at most and the check
    // carries on in the bottom bar.
    if (fromCache && intro.up) setTimeout(() => endIntro(), SPLASH_MAX);
    showProgress({ stage: fromCache ? 'Checking bins for changes' : 'Connecting to Resolve' }, intro.up);
    let res;
    try {
        res = await window.resolveAPI.getProjectData({ trackNames: state.trackNames });
    } finally {
        $('reload').disabled = false;
    }
    showProgress(null);
    if (!res.ok && state.firstLoad) splashError(res.error);
    else if (intro.up) endIntro(SPLASH_MIN - (Date.now() - intro.at));
    if (!res.ok) {
        log(`Couldn't read the project: ${res.error}`);
        if (!fromCache) {
            $('project').textContent = 'Couldn\u2019t read the project';
            $('summary').textContent = 'Couldn\u2019t read the project. Open Activity for details, then press Reload.';
        } else {
            log('Still showing the saved bin list. Press Reload to try again.');
            renderSummary();
        }
        openActivity();
        return;
    }
    if (fromCache && fromCache.project === res.data.project) {
        const key = (t) => `${t.bin}|${t.name}`;
        const before = new Set(fromCache.timelines.map(key)), after = new Set(res.data.timelines.map(key));
        const added = [...after].filter((k) => !before.has(k)).length, gone = [...before].filter((k) => !after.has(k)).length;
        applyData(res.data, { fresh: false });
        log(added || gone ? `Bin list updated: ${added} timeline${added === 1 ? '' : 's'} added, ${gone} removed or moved.` : 'Bin list is up to date.');
    } else {
        applyData(res.data, { fresh: true });
        log(`Loaded ${res.data.timelines.length} timelines in ${res.data.bins.length} bins from ${res.data.project} (${((Date.now() - t0) / 1000).toFixed(1)} s).`);
    }
}

function buildPayload(render) {
    const items = [];
    for (const b of activeBatches()) {
        for (const tl of batchTimelines(b)) {
            const rs = rowState(b, tl);
            if (!rs.checked) continue;
            items.push({
                key: rowKey(b, tl.name), name: tl.name, dest: b.dest.trim(), filename: rs.filename.trim() || tl.name,
                single: subsEmpty(tl) ? 'none' : undefined,
                preset: state.tlPresets[tl.name] || b.preset || undefined,
                tracks: tl.tracks.map((t) => ({ key: t.key, id: t.id, on: t.on, sub: t.sub, cur: t.def.on })),
                markers: tl.markers.filter((m) => m.picked).map((m) => ({ offset: m.offset, name: m.name }))
            });
        }
    }
    return {
        render, preset: $('preset').value, versions: state.versions, source: subSource(), range: state.range,
        format: state.format, options: optionValues(), items
    };
}

function setBusy(busy, rendering = false) {
    state.busy = busy;
    state.rendering = busy && rendering;
    if (!busy) state.stopping = false;
    $('reload').disabled = busy;
    renderSummary();
}

// Progress events from the engine: log lines and per-row status.
function onProgress(evt) {
    if (evt.type === 'details') {
        showProgress(evt.done < evt.total ? { stage: 'Reading tracks and markers', done: evt.done, total: evt.total } : null);
        if (evt.done >= evt.total) renderSummary();
        return;
    }
    if (evt.type === 'load') {
        if (!$('reload').disabled) return;   // a late event after loading finished
        // With the saved bin list on screen this is a background check, so say that rather than each step.
        showProgress(state.firstLoad ? evt : { ...evt, stage: 'Checking bins for changes' }, intro.up);
        return;
    }
    if (evt.type === 'log') log(evt.msg);
    else if (evt.type === 'status' && state.rows[evt.key]) {
        state.rows[evt.key].status = evt.text;
        state.rows[evt.key].statusClass = evt.cls;
        state.rows[evt.key].pct = evt.pct ?? null;
        renderList();
    } else if (evt.type === 'progress') {
        const pct = Math.round(evt.frac * 100);
        const eta = evt.eta === null ? '' : evt.frac >= 1 ? '' : ` \u00b7 about ${fmtDuration(evt.eta)} left`;
        showProgress({ stage: 'Rendering', done: evt.frac * 1000, total: 1000,
            text: `Rendering ${Math.min(evt.done + 1, evt.total)} of ${evt.total} \u00b7 ${pct}%${eta}` });
    }
}

// After a render, a button in the bottom bar opens the output folder(s).
function showOpenFolder(payload) {
    const dirs = [...new Set(payload.items.map((i) => (payload.options.subfolders ? i.dest : i.dest)))];
    const btn = $('openFolder');
    btn.hidden = false;
    btn.textContent = dirs.length > 1 ? `Open ${dirs.length} folders` : 'Open folder';
    btn.title = dirs.join('\n');
    btn.onclick = async () => {
        for (const d of dirs.slice(0, 6)) {
            const res = await window.resolveAPI.openFolder(d);
            if (!res.ok) log(res.error);
        }
    };
}

// Stop the render in progress (the Render button turns into Stop while it runs).
async function stopRun() {
    if (!state.rendering || state.stopping) return;
    state.stopping = true;
    renderSummary();
    if (window.resolveAPI.isMock) return;
    const res = await window.resolveAPI.stopExport();
    if (!res.ok) log(`Couldn't stop: ${res.error}`);
}

// After a run, a short result next to Open folder until the next run starts.
function showLastRun(text, warn) {
    const el = $('lastRun');
    el.hidden = !text;
    el.textContent = text || '';
    el.classList.toggle('warn', Boolean(warn));
}

async function runReal(render) {
    const payload = buildPayload(render);
    $('openFolder').hidden = true;
    showLastRun('');
    for (const it of payload.items) {
        if (state.rows[it.key]) { state.rows[it.key].status = 'Waiting'; state.rows[it.key].statusClass = ''; }
    }
    renderList();
    setBusy(true, render);
    try {
        const res = await window.resolveAPI.startExport(payload);
        if (!res.ok) { log(`Stopped: ${res.error}`); showLastRun('Didn\u2019t start \u00b7 see Activity', true); return; }
        const r = res.data;
        const took = fmtDuration((r.seconds || 0) * 1000);
        if (render && !r.stopped) log(`Finished: ${r.rendered} rendered${r.failed ? `, ${r.failed} failed` : ''} in ${took}.`);
        if (!render) log(`Finished: ${r.queued} queued${r.leftOut.length ? `, ${r.leftOut.length} left out` : ''}.`);
        showLastRun(render
            ? [r.stopped ? 'Stopped' : null, `${r.rendered} rendered`, r.failed ? `${r.failed} failed` : null,
                r.checkProblems ? `${r.checkProblems} to check` : null, took].filter(Boolean).join(' \u00b7 ')
            : [`${r.queued} queued`, r.leftOut.length ? `${r.leftOut.length} left out` : null].filter(Boolean).join(' \u00b7 '),
            r.stopped || r.failed || r.checkProblems);
        $('activity').hidden = false;
        $('activityToggle').setAttribute('aria-expanded', 'true');
        if (render && r.rendered) showOpenFolder(payload);
    } finally {
        showProgress(null);
        setBusy(false);
        renderSummary();
    }
}

async function startExport(render) {
    if (!window.resolveAPI.isMock) return runReal(render);
    const verb = render ? 'Rendering' : 'Queueing';
    const { exports, queueable } = exportCount();
    const n = render ? exports : queueable;
    log(`${verb} ${n} ${n === 1 ? 'export' : 'exports'}${!render && n < exports ? `; ${exports - n} left out (they need a track switched)` : ''}.`);
    // Preview only: step each ticked row through its states so the status column can be judged.
    if (window.resolveAPI.isMock) {
        const rows = [];
        for (const b of activeBatches()) for (const tl of batchTimelines(b)) if (rowState(b, tl).checked) rows.push(rowState(b, tl));
        for (const b of activeBatches()) for (const tl of batchTimelines(b)) {
            const r = rowState(b, tl);
            if (!r.checked) continue;
            const skip = !render && versionsFor(tl).every((v) => needsSwitch(tl, v));
            r.status = skip ? 'Skipped' : 'Queued'; r.statusClass = skip ? 'warn' : '';
        }
        renderList();
        if (!render) return;
        const t0 = Date.now();
        setBusy(true, true);
        showLastRun('');
        let done = 0;
        for (const [i, r] of rows.entries()) {
            if (state.stopping) { r.status = 'Stopped'; r.statusClass = 'warn'; r.pct = null; continue; }
            for (let pct = 0; pct <= 100; pct += 20) {
                if (state.stopping) break;
                r.status = `Rendering ${pct}%`; r.statusClass = 'active'; r.pct = pct; renderList();
                const frac = (i + pct / 100) / rows.length;
                onProgress({ type: 'progress', done: i, total: rows.length, frac, eta: frac > 0.03 ? (Date.now() - t0) / frac * (1 - frac) : null });
                await new Promise((res) => setTimeout(res, 180));
            }
            if (state.stopping) { r.status = 'Stopped'; r.statusClass = 'warn'; r.pct = null; renderList(); continue; }
            r.status = 'Done'; r.statusClass = 'done'; r.pct = null; renderList(); done++;
        }
        const stopped = state.stopping;
        renderList(); showProgress(null); setBusy(false);
        showLastRun([stopped ? 'Stopped' : null, `${done} rendered`, fmtDuration(Date.now() - t0)].filter(Boolean).join(' \u00b7 '), stopped);
        log(stopped ? 'Preview stopped. Nothing was rendered.' : 'Preview finished. Nothing was rendered.');
    }
}

/* Undo / redo for ticks: bins, timelines, marker picks and track tweaks. A snapshot is taken just before
   any of those controls changes (capture-phase listener), so every way of ticking is covered. */
const history = { undo: [], redo: [] };

function snapshot() {
    return {
        batches: state.batches.map(({ bin, on, recurse, dest, preset }) => ({ bin, on, recurse, dest, preset })),
        rows: Object.fromEntries(Object.entries(state.rows).map(([k, r]) => [k, r.checked])),
        tls: (state.data ? state.data.timelines : []).filter((t) => t.loaded).map((t) => ({
            name: t.name, picked: t.markers.filter((m) => m.picked).map((m) => m.offset),
            tracks: t.tracks.map((x) => [x.id, x.on, x.sub]), custom: t.custom
        })),
        binSel: state.binSel,
        tlPresets: { ...state.tlPresets },
        subs: [state.versions, state.cleanToo]
    };
}

function restore(snap) {
    if (snap.tlPresets) state.tlPresets = { ...snap.tlPresets };
    if (snap.subs) [state.versions, state.cleanToo] = snap.subs;
    for (const b of state.batches) if (!snap.batches.some((x) => x.bin === b.bin)) b.on = false;
    for (const x of snap.batches) { const b = binBatch(x.bin) || setBinOn(x.bin, x.on); Object.assign(b, x); }
    for (const [k, checked] of Object.entries(snap.rows)) if (state.rows[k]) state.rows[k].checked = checked;
    for (const t of snap.tls) {
        for (const tl of state.data.timelines.filter((x) => x.name === t.name && x.loaded)) {
            for (const m of tl.markers) m.picked = t.picked.includes(m.offset);
            for (const [id, on, sub] of t.tracks) { const tr = tl.tracks.find((x) => x.id === id); if (tr) { tr.on = on; tr.sub = sub; } }
            tl.custom = t.custom;
        }
    }
    if (snap.binSel && state.data.bins.includes(snap.binSel)) state.binSel = snap.binSel;
    renderAll();
}

function remember() {
    if (!state.data || state.busy) return;
    history.undo.push(snapshot());
    if (history.undo.length > 100) history.undo.shift();
    history.redo.length = 0;
}

function undo(redo) {
    if (state.busy) return;
    const from = redo ? history.redo : history.undo, to = redo ? history.undo : history.redo;
    if (!from.length) { toast(redo ? 'Nothing to redo' : 'Nothing to undo'); return; }
    to.push(snapshot());
    restore(from.pop());
    toast(redo ? 'Redone' : 'Undone');
}

let toastTimer = null;
function toast(text) {
    const t = $('toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 1400);
}

// Edit > Undo / Redo (Cmd+Z, Shift+Cmd+Z) from the app menu: text fields keep their own undo.
function editCommand(cmd) {
    if (cmd === 'find') { $('binFilter').focus(); $('binFilter').select(); return; }
    if (cmd === 'render') { if (!state.busy && !$('render').disabled) run(true); return; }
    if (cmd === 'stop') { stopRun(); return; }
    const el = document.activeElement;
    const typing = el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && el.type === 'text'));
    if (typing) { document.execCommand(cmd); return; }
    undo(cmd === 'redo');
}

/* Saved setups: the whole configuration under a name, recalled from the toolbar. Bins are matched by path,
   so a setup also works in another project with the same bin structure. */
function setupNow() {
    return {
        versions: state.versions, cleanToo: state.cleanToo, source: state.source, format: state.format, range: state.range, trackNames: state.trackNames,
        preset: $('preset').value, options: optionValues(),
        batches: state.batches.filter((b) => b.on).map(({ bin, recurse, dest, preset }) => ({ bin, recurse, dest, preset: preset || '' })),
        timelinePresets: { ...state.tlPresets }
    };
}

function renderSetups() {
    const sel = $('setups');
    const names = Object.keys(state.setups).sort((a, b) => a.localeCompare(b));
    sel.replaceChildren(
        h('option', { value: '' }, names.length ? 'Setups\u2026' : 'Setups'),
        ...names.map((n) => h('option', { value: `load:${n}` }, n)),
        h('option', { disabled: true }, '\u2500\u2500\u2500\u2500\u2500\u2500'),
        h('option', { value: 'save' }, 'Save current setup\u2026'),
        ...(state.activeSetup && state.setups[state.activeSetup] ? [
            h('option', { value: 'update' }, `Update \u201c${state.activeSetup}\u201d`),
            h('option', { value: 'delete' }, `Delete \u201c${state.activeSetup}\u201d`)] : []));
    sel.value = '';
}

function applySetup(name) {
    const su = state.setups[name];
    if (!su || !state.data) return;
    remember();
    for (const k of ['versions', 'source', 'format', 'range']) if (su[k]) state[k] = su[k];
    state.cleanToo = typeof su.cleanToo === 'boolean' ? su.cleanToo : state.versions !== 'subs';
    if (su.trackNames) { state.trackNames = su.trackNames; }
    if (su.preset && state.data.presets.includes(su.preset)) $('preset').value = su.preset;
    const o = su.options || {};
    for (const id of ['sfxSubs', 'nameTpl']) if (typeof o[id] === 'string') $(id).value = o[id];
    for (const id of ['subfolders', 'matchRes', 'matchFps']) if (typeof o[id] === 'boolean') $(id).checked = o[id];
    if (su.timelinePresets && typeof su.timelinePresets === 'object') state.tlPresets = { ...su.timelinePresets };
    for (const b of state.batches) b.on = false;
    const missing = [];
    for (const x of su.batches || []) {
        if (!state.data.bins.includes(x.bin)) { missing.push(x.bin); continue; }
        const b = setBinOn(x.bin, true);
        Object.assign(b, { recurse: Boolean(x.recurse), dest: x.dest || '', preset: x.preset || '' });
    }
    state.binSel = (su.batches || []).map((x) => x.bin).find((n) => state.data.bins.includes(n)) || state.binSel;
    state.activeSetup = name;
    rederiveSubs();
    applyTemplate();
    selectFirst();
    renderAll();
    renderSetups();
    toast(`Loaded \u201c${name}\u201d`);
    log(`Loaded setup \u201c${name}\u201d.${missing.length ? ` These bins aren't in this project: ${missing.join(', ')}` : ''}`);
}

async function saveSetupDialog() {
    const dlg = $('setupDlg');
    $('setupName').value = state.activeSetup || '';
    dlg.showModal();
    $('setupName').focus();
    const name = await new Promise((done) => {
        const finish = (v) => { cleanup(); dlg.close(); done(v); };
        const onSave = () => finish($('setupName').value.trim());
        const onCancel = () => finish('');
        const onKey = (e) => { if (e.key === 'Enter') { e.preventDefault(); onSave(); } };
        const cleanup = () => { $('setupSave').removeEventListener('click', onSave); $('setupCancel').removeEventListener('click', onCancel); $('setupName').removeEventListener('keydown', onKey); dlg.removeEventListener('cancel', onCancel); };
        $('setupSave').addEventListener('click', onSave); $('setupCancel').addEventListener('click', onCancel);
        $('setupName').addEventListener('keydown', onKey); dlg.addEventListener('cancel', onCancel);
    });
    if (!name) return;
    state.setups[name] = setupNow();
    state.activeSetup = name;
    renderSetups();
    persist();
    toast(`Saved \u201c${name}\u201d`);
}

function wire() {
    $('setups').addEventListener('change', (e) => {
        const v = e.target.value;
        e.target.value = '';
        if (v.startsWith('load:')) applySetup(v.slice(5));
        else if (v === 'save') saveSetupDialog();
        else if (v === 'update' && state.activeSetup) { state.setups[state.activeSetup] = setupNow(); persist(); toast(`Updated \u201c${state.activeSetup}\u201d`); }
        else if (v === 'delete' && state.activeSetup) {
            const n = state.activeSetup;
            delete state.setups[n]; state.activeSetup = null; renderSetups(); persist(); toast(`Deleted \u201c${n}\u201d`);
        }
    });
    // Snapshot before any tick-type change, wherever it comes from.
    document.addEventListener('change', (e) => {
        if (e.target.matches && (e.target.matches('input[type="checkbox"]') || e.target.matches('select.row-preset')) && !e.target.closest('#options')) {
            // The change has already applied to the checkbox itself, but not yet to state.
            remember();
        }
    }, true);
    $('binFilter').addEventListener('input', () => { if (state.data) renderBatches(); });
    $('binFilter').addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.target.value = ''; renderBatches(); }
        if (e.key === 'Enter') { const first = $('batches').querySelector('li.match'); if (first) first.click(); }
    });
    $('binEnable').addEventListener('click', remember, true);
    $('timelines').addEventListener('keydown', (e) => { if (e.key === ' ') remember(); }, true);
    for (const id of ['inspectorBody']) $(id).addEventListener('click', (e) => { if (e.target.closest('button')) remember(); }, true);
    if (window.resolveAPI.onEditCommand) window.resolveAPI.onEditCommand(editCommand);
    // In a browser preview (no app menu) the keys come straight to the page.
    document.addEventListener('keydown', (e) => {
        if (!window.resolveAPI.isMock || !(e.metaKey || e.ctrlKey)) return;
        const k = e.key.toLowerCase();
        const cmd = k === 'f' ? 'find' : k === 'r' ? 'render' : k === '.' ? 'stop' : k === 'z' ? (e.shiftKey ? 'redo' : 'undo') : null;
        if (!cmd) return;
        e.preventDefault();
        editCommand(cmd);
    });
    // Esc skips the splash. (Search clears itself on Esc; dialogs close on Esc by themselves.)
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && intro.up && state.data) endIntro(); });

    $('reload').addEventListener('click', load);
    $('binEnable').addEventListener('click', () => { setBinOn(state.binSel, true); selectFirst(); renderAll(); });
    const subsMode = () => { state.versions = !$('subsOn').checked ? 'none' : state.cleanToo ? 'both' : 'subs'; renderAll(); };
    $('subsOn').addEventListener('change', subsMode);
    $('cleanToo').addEventListener('change', (e) => { state.cleanToo = e.target.checked; subsMode(); });
    $('recurse').addEventListener('change', (e) => { currentBatch().recurse = e.target.checked; renderAll(); });
    $('binPreset').addEventListener('change', (e) => { remember(); currentBatch().preset = e.target.value; applyTemplate(); renderAll(); });
    $('dest').addEventListener('input', (e) => { const b = currentBatch(); b.dest = e.target.value; $('destBox').classList.toggle('needs', !b.dest.trim()); renderSummary(); persist(); });
    $('chooseDest').addEventListener('click', async () => {
        const res = await window.resolveAPI.chooseFolder();
        if (res.ok && res.data) { currentBatch().dest = res.data; renderBatchConfig(); renderSummary(); persist(); }
    });
    $('selectAll').addEventListener('change', (e) => {
        const b = currentBatch();
        batchTimelines(b).forEach((tl) => { rowState(b, tl).checked = e.target.checked; });
        renderAll();
    });
    $('optionsToggle').addEventListener('click', (e) => {
        const open = e.currentTarget.getAttribute('aria-expanded') !== 'true';
        e.currentTarget.setAttribute('aria-expanded', String(open));
        $('options').hidden = !open;
    });
    $('activityToggle').addEventListener('click', (e) => {
        const open = e.currentTarget.getAttribute('aria-expanded') !== 'true';
        e.currentTarget.setAttribute('aria-expanded', String(open));
        $('activity').hidden = !open;
    });
    for (const id of ['sfxSubs', 'subfolders', 'matchRes', 'matchFps']) $(id).addEventListener('input', () => { renderSummary(); persist(); });
    $('nameTpl').addEventListener('input', () => { applyTemplate(); renderList(); renderSummary(); persist(); });
    $('preset').addEventListener('change', () => { applyTemplate(); renderAll(); });
    if (!window.resolveAPI.isMock) window.resolveAPI.onProgress(onProgress);
    $('queue').addEventListener('click', () => run(false));
    $('render').addEventListener('click', () => (state.rendering ? stopRun() : run(true)));
    $('splashRetry').addEventListener('click', load);
    $('splash').addEventListener('click', (e) => { if (state.data && e.target.tagName !== 'BUTTON') endIntro(); });
    $('issues').addEventListener('click', () => showIssues(collectIssues('render')));

    // Arrow keys move through timelines, Space toggles the tick box.
    $('timelines').addEventListener('keydown', (e) => {
        const b = currentBatch();
        if (!b) return;
        const tls = batchTimelines(b);
        const i = tls.findIndex((t) => t.name === state.selected);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const next = tls[Math.max(0, Math.min(tls.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
            if (next) select(next.name);
        } else if (e.key === ' ' && i >= 0) {
            e.preventDefault();
            const rs = rowState(b, tls[i]);
            rs.checked = !rs.checked;
            renderBatches(); renderList(); renderSummary();
        }
    });
}

// done/total known: fills; otherwise slides. big: also show the panel in the timeline area (first load).
function showProgress(p, big) {
    const frac = p && p.total ? Math.min(1, p.done / p.total) : null;
    const text = !p ? '' : p.text ? p.text : p.total ? `${p.stage} ${p.done} of ${p.total}` : p.stage;
    $('progress').hidden = !p;
    $('progress').classList.toggle('indeterminate', frac === null);
    $('progressFill').style.width = frac === null ? '' : `${Math.round(frac * 100)}%`;
    if (frac !== null) $('progress').setAttribute('aria-valuenow', String(Math.round(frac * 100)));
    else $('progress').removeAttribute('aria-valuenow');
    if (big) splash(p, frac, text);
    if (p) $('summary').textContent = p.text ? text : `${text}\u2026`;
}

// The plugin's version (from package.json), in the toolbar, on the splash and in Activity.
async function showVersion() {
    if (!window.resolveAPI.getVersion) return;
    const r = await window.resolveAPI.getVersion();
    if (!r.ok || !r.data) return;
    const v = /^\d/.test(r.data) ? `v${r.data}` : r.data;
    $('appVersion').textContent = v;
    $('splashVersion').textContent = v;
    $('appVersion').title = `Super Duper Batch Exporter ${v}`;
    log(`Super Duper Batch Exporter ${v}`);
}

/* Update notice: once per launch, a quiet check for a newer release on GitHub. If there is one, a button
   next to the version opens what's new and the command that installs it. */
async function checkForUpdate() {
    if (!window.resolveAPI.checkUpdate) return;
    const r = await window.resolveAPI.checkUpdate();
    const u = r.ok && r.data;
    if (!u || !u.newer) return;
    log(`Version ${u.latest} is available (this is ${u.current}).`);
    const btn = $('updateBtn');
    btn.textContent = `Update to ${u.latest}`;
    btn.hidden = false;
    btn.onclick = () => showUpdate(u);
}

// Release notes are Markdown; show them as plain lines (headings bold, bullets as dots), never as HTML.
function notesView(md) {
    return md.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 40).map((l) => {
        const head = /^#+\s*/.test(l);
        const text = l.replace(/^#+\s*/, '').replace(/^[-*]\s+/, '\u2022 ').replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');
        return h('p', { class: head ? 'h' : '' }, text);
    });
}

function showUpdate(u) {
    const dlg = $('updateDlg');
    $('updateTitle').textContent = `Version ${u.latest} is available`;
    $('updateSub').textContent = `You have ${u.current}.`;
    $('updateNotes').replaceChildren(...notesView(u.notes || ''));
    $('updateNotes').hidden = !u.notes;
    const cmd = u.source ? `cd "${u.source.replace(/(["\\$`])/g, '\\$1')}" && git pull && ./install.sh` : '';
    $('updateHow').replaceChildren(...(cmd
        ? [h('span', {}, 'Paste this into Terminal, then quit and reopen Resolve:'), h('code', {}, cmd)]
        : [h('span', {}, 'Download it from the release page, run install.sh, then quit and reopen Resolve.')]));
    $('updateCopy').hidden = !cmd;
    $('updateCopy').onclick = async () => { await window.resolveAPI.copyText(cmd); dlg.close(); toast('Copied. Paste it into Terminal.'); };
    $('updatePage').onclick = () => { window.resolveAPI.openReleases(u.url); dlg.close(); };
    $('updateLater').onclick = () => dlg.close();
    dlg.showModal();
}

// Full-window splash, shown on every launch: from the first paint, for at least SPLASH_MIN, and until the
// project is read (or SPLASH_MAX when a saved bin list is already showing behind it). Click to skip.
const SPLASH_MIN = 2200, SPLASH_MAX = 6000;
const intro = { up: true, at: Date.now() };
function endIntro(delay = 0) {
    if (delay > 0) { setTimeout(() => endIntro(), delay); return; }
    if (!intro.up || !$('splashRetry').hidden) return;
    intro.up = false;
    const el = $('splash');
    el.classList.add('leaving');
    setTimeout(() => { el.hidden = true; el.classList.remove('leaving'); grain(false); }, 450);
}

// Stages without a total slide; counted stages fill.
const SPLASH_STEPS = { 'Connecting to Resolve': [0, 0.05], 'Finding timelines': [0.05, 0.15], 'Reading bins': [0.15, 1] };
function splash(p, frac, text) {
    if (!p) { $('splash').hidden = true; grain(false); return; }
    $('splash').hidden = false;
    grain(true);
    $('splashError').hidden = true; $('splashRetry').hidden = true;
    $('splashText').textContent = 'Reading the project from Resolve\u2026';
    $('splashSub').textContent = text;
    // Map each stage to its share of the bar so it only ever moves forward.
    const step = SPLASH_STEPS[p.stage] || (p.stage.startsWith('Found') ? [0.15, 0.15] : null);
    const bar = $('splashBar');
    if (step) {
        const v = step[0] + (step[1] - step[0]) * (frac ?? 0.5);
        bar.classList.remove('indeterminate');
        $('splashFill').style.width = `${Math.max(4, Math.round(v * 100))}%`;
    } else {
        bar.classList.toggle('indeterminate', frac === null);
        $('splashFill').style.width = frac === null ? '' : `${Math.round(frac * 100)}%`;
    }
}

// Film grain. Real grain is fine, soft and clumped around mid grey (roughly Gaussian), so: a few
// tiles of Gaussian noise made once, lightly blurred, then tiled over the splash at a random offset
// each frame. Soft-light blending puts it mostly in the mid-tones, as on film.
let grainTimer = null;
let grainTiles = null;
function makeGrainTiles() {
    const size = 256;
    return Array.from({ length: 6 }, () => {
        const t = document.createElement('canvas');
        t.width = t.height = size;
        const ctx = t.getContext('2d');
        const img = ctx.createImageData(size, size);
        const d = img.data;
        for (let i = 0; i < d.length; i += 4) {
            const g = (Math.random() + Math.random() + Math.random() + Math.random() - 2) * 0.5;   // ~Gaussian, -1..1
            const v = Math.max(0, Math.min(255, 128 + g * 120)) | 0;
            d[i] = d[i + 1] = d[i + 2] = v;
            d[i + 3] = 255;
        }
        ctx.putImageData(img, 0, 0);
        // Soften: grain clumps rather than sitting on exact pixels.
        const soft = document.createElement('canvas');
        soft.width = soft.height = size;
        const sctx = soft.getContext('2d');
        sctx.filter = 'blur(0.6px)';
        sctx.drawImage(t, 0, 0);
        return soft;
    });
}

function grain(on) {
    const c = $('splashGrain');
    if (!on) { clearInterval(grainTimer); grainTimer = null; return; }
    if (grainTimer) return;
    grainTiles ||= makeGrainTiles();
    const ctx = c.getContext('2d');
    const draw = () => {
        const dpr = window.devicePixelRatio || 1;
        const w = Math.ceil(innerWidth * dpr), h = Math.ceil(innerHeight * dpr);
        if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
        const tile = grainTiles[(Math.random() * grainTiles.length) | 0];
        const pat = ctx.createPattern(tile, 'repeat');
        const ox = (Math.random() * 256) | 0, oy = (Math.random() * 256) | 0;
        ctx.save();
        ctx.scale(1.5, 1.5);   // grain a touch larger than a screen pixel, like 16mm on a Retina display
        ctx.translate(-ox, -oy);
        ctx.fillStyle = pat;
        ctx.fillRect(0, 0, w + 256, h + 256);
        ctx.restore();
    };
    draw();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) grainTimer = setInterval(draw, 42);
}

function splashError(msg) {
    $('splash').hidden = false;
    grain(true);
    $('splashText').textContent = 'Couldn\u2019t read the project';
    $('splashSub').textContent = '';
    $('splashBar').hidden = true;
    $('splashError').textContent = msg;
    $('splashError').hidden = false;
    $('splashRetry').hidden = false;
}

function openActivity() {
    $('activityToggle').setAttribute('aria-expanded', 'true');
    $('activity').hidden = false;
}

// Anything that slips through still reaches the Activity log instead of leaving a blank window.
window.addEventListener('error', (e) => { log(`Error: ${e.message}`); openActivity(); });
window.addEventListener('unhandledrejection', (e) => { log(`Error: ${e.reason && e.reason.message || e.reason}`); openActivity(); });

grain(true);
ensureApi().then(() => { fillIcons(); wire(); showVersion(); setTimeout(checkForUpdate, 4000); renderExportBar(); renderSetups(); load(); });
