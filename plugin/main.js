// Batch Export: Electron main process. Owns the connection to Resolve (Promise API);
// the page talks to it through preload.js. The export logic itself lives in engine.js.
const { app, BrowserWindow, ipcMain, dialog, Menu, Notification, shell, clipboard } = require('electron');
const { checkForUpdate, RELEASES } = require('./update');
const path = require('path');
const fs = require('fs');
const WorkflowIntegration = require('./WorkflowIntegration.node');
const engine = require('./engine');
const settings = require('./settings');

const PLUGIN_ID = 'com.batchexport.resolve';
// Resolve launches the plugin, so there are no flags to pass: create an empty file named .devtools
// next to this one to open Electron dev tools on launch.
const DEV_TOOLS = fs.existsSync(path.join(__dirname, '.devtools'));

let mainWindow = null;
let resolvePromise = null;
let exporting = false;

// A plain-text log next to settings.json (Resolve gives plugins no console), so a hang can be traced afterwards.
const logFile = () => path.join(app.getPath('userData'), 'batch-export.log');
function fileLog(msg) {
    try {
        const f = logFile();
        if (fs.existsSync(f) && fs.statSync(f).size > 1e6) fs.renameSync(f, f + '.old');
        fs.appendFileSync(f, `${new Date().toISOString()}  ${msg}\n`);
    } catch (e) { /* logging must never break the plugin */ }
}

function withTimeout(promise, ms, what) {
    let timer;
    const t = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} took longer than ${Math.round(ms / 1000)} s, so it was stopped`)), ms); });
    return Promise.race([promise, t]).finally(() => clearTimeout(timer));
}

async function getResolve() {
    if (resolvePromise) return resolvePromise;
    fileLog('Connecting to Resolve');
    const ok = await withTimeout(WorkflowIntegration.InitializePromise(PLUGIN_ID), 20000, 'Connecting to Resolve');
    if (!ok) throw new Error('Could not connect to Resolve');
    const r = await withTimeout(WorkflowIntegration.GetResolvePromise(), 20000, 'Connecting to Resolve');
    if (!r) throw new Error('Could not connect to Resolve');
    resolvePromise = Promise.resolve(r);   // only cache a connection that worked
    fileLog('Connected');
    return resolvePromise;
}

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
// Each project's bins and which timelines sit in them, from the last full read, so the window can open at once.
const binCacheFile = () => path.join(app.getPath('userData'), 'bin-cache.json');
function readBinCache() {
    try { return JSON.parse(fs.readFileSync(binCacheFile(), 'utf8')) || {}; } catch (e) { return {}; }
}
function writeBinCache(data) {
    try {
        const all = readBinCache();
        all[data.project] = { project: data.project, presets: data.presets, bins: data.bins,
            timelines: data.timelines.map(({ name, bin }) => ({ name, bin, tracks: [], markers: [], inOut: false, custom: false, loaded: false })),
            savedAt: Date.now() };
        fs.writeFileSync(binCacheFile(), JSON.stringify(all));
    } catch (e) { fileLog(`Couldn't save the bin cache: ${e.message}`); }
}

// Every handler returns { ok, data } or { ok: false, error } so the page never sees a thrown IPC error.
function handle(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
        try {
            return { ok: true, data: await fn(...args) };
        } catch (err) {
            const msg = String(err && err.message || err);
            fileLog(`${channel} failed: ${msg}`);
            return { ok: false, error: msg };
        }
    });
}

// A Mac notification when an export finishes; clicking it opens the output folder.
function notifyDone(payload, r) {
    try {
        if (!Notification.isSupported()) return;
        const folders = [...new Set(payload.items.map((i) => i.dest))];
        const mins = Math.round((r.seconds || 0) / 60);
        const body = payload.render
            ? `${r.rendered} rendered${r.failed ? `, ${r.failed} failed` : ''}${mins ? ` in ${mins} min` : ''}.`
            : `${r.queued} queued in Resolve's render queue.`;
        const title = r.stopped ? 'Batch export stopped' : r.failed ? 'Batch export finished with problems' : 'Batch export finished';
        const n = new Notification({ title, body, silent: false });
        n.on('click', () => { if (folders[0]) shell.openPath(folders[0]); });
        n.show();
    } catch (e) { fileLog(`Notification failed: ${e.message}`); }
}

function send(event) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('export:progress', event);
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1100,
        height: 700,
        minWidth: 720,
        minHeight: 420,
        useContentSize: true,
        backgroundColor: '#1e1e1e',
        webPreferences: { preload: path.join(__dirname, 'preload.js') }
    });
    mainWindow.on('close', () => app.quit());
    mainWindow.loadFile('index.html');
    if (DEV_TOOLS) mainWindow.webContents.openDevTools({ mode: 'detach' });
}

// Edit menu: Undo/Redo go to the page, which undoes ticks (or typing, when a text field has focus).
function buildMenu() {
    const edit = (cmd) => () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('edit:command', cmd); };
    Menu.setApplicationMenu(Menu.buildFromTemplate([
        { role: 'appMenu' },
        { label: 'Edit', submenu: [
            { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: edit('undo') },
            { label: 'Redo', accelerator: 'Shift+CmdOrCtrl+Z', click: edit('redo') },
            { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
            { type: 'separator' }, { label: 'Find Bins and Timelines', accelerator: 'CmdOrCtrl+F', click: edit('find') }
        ] },
        { label: 'Export', submenu: [
            { label: 'Render', accelerator: 'CmdOrCtrl+R', click: edit('render') },
            { label: 'Stop', accelerator: 'CmdOrCtrl+.', click: edit('stop') }
        ] },
        { role: 'windowMenu' }
    ]));
}

app.whenReady().then(() => {
    buildMenu();
    handle('resolve:getProjectData', async (opts) => {
        const t0 = Date.now();
        let last = '';
        const progress = (p) => {
            send({ type: 'load', ...p });
            const line = p.total ? `${p.stage} ${p.done}/${p.total}` : p.stage;
            if (!p.total || p.done === p.total || p.done % 25 === 0) fileLog(line);
            last = line;
        };
        fileLog('Reading project');
        try {
            const data = await withTimeout(engine.getProjectData(await getResolve(), { ...opts, details: false }, progress), 300000, 'Reading the project');
            fileLog(`Read ${data.timelines.length} timelines in ${data.bins.length} bins in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
            writeBinCache(data);
            return data;
        } catch (e) {
            throw new Error(`${e.message} (last step: ${last || 'connecting'})`);
        }
    });
    handle('resolve:getCachedProject', async () => {
        const name = await withTimeout(engine.getProjectName(await getResolve()), 15000, 'Asking Resolve for the project name');
        return readBinCache()[name] || null;
    });
    handle('resolve:getTimelineDetails', async (opts) => {
        const t0 = Date.now();
        const n = (opts && opts.names || []).length;
        const progress = (p) => send({ type: 'details', ...p });
        const out = await withTimeout(engine.getTimelineDetails(await getResolve(), opts, progress), 120000 + n * 15000, `Reading ${n} timelines`);
        fileLog(`Read details for ${n} timelines in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        for (const d of out) if (d.debug) fileLog(`${d.name}: ${d.debug}`);
        return out;
    });
    handle('dialog:chooseFolder', async () => {
        const res = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'] });
        return res.canceled ? null : res.filePaths[0];
    });
    handle('shell:openFolder', async (dir) => {
        if (typeof dir !== 'string' || !dir || !fs.existsSync(dir)) throw new Error(`Folder not found: ${dir}`);
        const err = await shell.openPath(dir);
        if (err) throw new Error(err);
        return null;
    });
    handle('app:checkUpdate', async () => {
        try { return await checkForUpdate(__dirname); } catch (e) { fileLog(`Update check: ${e.message}`); return null; }
    });
    handle('app:openReleases', async (url) => shell.openExternal(String(url || '').startsWith(RELEASES) ? url : RELEASES));
    handle('app:copy', async (text) => { clipboard.writeText(String(text)); return null; });
    handle('export:stop', async () => engine.requestStop());
    handle('app:version', async () => require('./package.json').version);
    handle('settings:load', async () => settings.load(settingsFile()));
    handle('settings:save', async (s) => { settings.save(settingsFile(), s); return null; });
    handle('export:start', async (payload) => {
        if (exporting) throw new Error('An export is already running.');
        exporting = true;
        try {
            const r = await engine.runExport(await getResolve(), payload, send);
            notifyDone(payload, r);
            return r;
        } finally {
            exporting = false;
        }
    });
    createWindow();
});

app.on('window-all-closed', () => {
    WorkflowIntegration.CleanUp();
    app.quit();
});
