'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { checkForUpdate, isNewer } = require('../plugin/update');

test('isNewer compares version numbers, not text', () => {
    assert.equal(isNewer('2.10.0', '2.9.1'), true);
    assert.equal(isNewer('2.3.0', '2.3.0'), false);
    assert.equal(isNewer('2.2.9', '2.3.0'), false);
    assert.equal(isNewer('3', '2.9.9'), true);
    assert.equal(isNewer('beta', '2.0.0'), false);
});

test('checkForUpdate reads the latest release and where the repo was installed from', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bex-up-'));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '2.2.2' }));
    fs.writeFileSync(path.join(dir, '.source'), '/Users/max/Developer/Super-Duper-Batch-Exporter\n');
    const rel = { tag_name: 'v2.3.0', body: 'notes', html_url: 'https://github.com/BeepBoop95/Super-Duper-Batch-Exporter/releases/tag/v2.3.0' };
    const u = await checkForUpdate(dir, async () => rel);
    assert.deepEqual(u, { current: '2.2.2', latest: '2.3.0', newer: true, url: rel.html_url, notes: 'notes', source: '/Users/max/Developer/Super-Duper-Batch-Exporter' });
    const odd = await checkForUpdate(dir, async () => ({ ...rel, html_url: 'https://evil.example/x' }));
    assert.equal(odd.url, 'https://github.com/BeepBoop95/Super-Duper-Batch-Exporter/releases', 'only ever opens this repo');
});
