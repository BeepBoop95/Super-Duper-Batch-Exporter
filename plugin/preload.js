const { contextBridge, ipcRenderer } = require('electron/renderer');

contextBridge.exposeInMainWorld('resolveAPI', {
    getProjectData: (opts) => ipcRenderer.invoke('resolve:getProjectData', opts),
    getCachedProject: () => ipcRenderer.invoke('resolve:getCachedProject'),
    getTimelineDetails: (opts) => ipcRenderer.invoke('resolve:getTimelineDetails', opts),
    openFolder: (dir) => ipcRenderer.invoke('shell:openFolder', dir),
    chooseFolder: () => ipcRenderer.invoke('dialog:chooseFolder'),
    getVersion: () => ipcRenderer.invoke('app:version'),
    checkUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
    openReleases: (url) => ipcRenderer.invoke('app:openReleases', url),
    copyText: (text) => ipcRenderer.invoke('app:copy', text),
    loadSettings: () => ipcRenderer.invoke('settings:load'),
    saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
    startExport: (payload) => ipcRenderer.invoke('export:start', payload),
    stopExport: () => ipcRenderer.invoke('export:stop'),
    onEditCommand: (cb) => { ipcRenderer.on('edit:command', (_e, cmd) => cb(cmd)); },
    onProgress: (cb) => { ipcRenderer.on('export:progress', (_e, event) => cb(event)); }
});
