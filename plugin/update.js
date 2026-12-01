'use strict';
const https = require('https');
const fs = require('fs');
const path = require('path');

/* Update check: the latest GitHub release, compared with this version. Read-only, no account needed,
   once per launch. Fails quietly (offline, firewall, no releases yet). */
const REPO = 'BeepBoop95/Super-Duper-Batch-Exporter';
const RELEASES = `https://github.com/${REPO}/releases`;

function getJson(url, ms = 6000) {
    return new Promise((resolve, reject) => {
        const req = https.get(url, { headers: { 'User-Agent': 'SuperDuperBatchExporter', Accept: 'application/vnd.github+json' } }, (res) => {
            if (res.statusCode !== 200) { res.resume(); reject(new Error(`GitHub answered ${res.statusCode}`)); return; }
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { body += c; });
            res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
        });
        req.setTimeout(ms, () => req.destroy(new Error('timed out')));
        req.on('error', reject);
    });
}

// '2.10.0' > '2.9.1'. Anything that isn't plain numbers counts as not newer.
function isNewer(latest, current) {
    const a = String(latest).split('.').map(Number), b = String(current).split('.').map(Number);
    if (a.some(Number.isNaN) || b.some(Number.isNaN)) return false;
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
    }
    return false;
}

async function checkForUpdate(dir, get = getJson) {
    const current = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
    const rel = await get(`https://api.github.com/repos/${REPO}/releases/latest`);
    const latest = String(rel.tag_name || '').replace(/^v/, '');
    // install.sh records the folder it was run from, so the update command can point straight at it.
    let source = null;
    try { source = fs.readFileSync(path.join(dir, '.source'), 'utf8').trim() || null; } catch (e) { /* installed another way */ }
    const url = String(rel.html_url || '').startsWith(`${RELEASES}/`) ? rel.html_url : RELEASES;
    return { current, latest, newer: isNewer(latest, current), url, notes: String(rel.body || '').slice(0, 4000), source };
}

module.exports = { checkForUpdate, isNewer, RELEASES };
