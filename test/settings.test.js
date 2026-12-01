'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const settings = require('../plugin/settings');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bexs-'));

test('first run imports the v1.4/v1.5 Python config', () => {
    const d = tmp();
    const old = path.join(d, 'old.json');
    fs.writeFileSync(old, JSON.stringify({
        batches: [{ bin: 'Master/HOLIDAY GEN', recurse: true, dest: '/x/EXPORTS' }], preset: '2K 16X9 ADS',
        no_subs_suffix: '_NoSubs', with_subs_suffix: '_Subs', sub_mode: 'Burn into video', subfolders: false,
        in_out: true, marker_mode: false, sub_source: 'video', sub_track_names: 'subs, sub', match_res: true, match_fps: false
    }));
    const r = settings.load(path.join(d, 'new.json'), old);
    assert.equal(r.imported, true);
    assert.deepEqual(r.settings.batches, [{ bin: 'Master/HOLIDAY GEN', recurse: true, dest: '/x/EXPORTS' }]);
    assert.equal(r.settings.range, 'inout');
    assert.equal(r.settings.format, 'BurnIn');
    assert.equal(r.settings.options.matchFps, false);
    assert.equal(r.settings.preset, '2K 16X9 ADS');
});

test('saved plugin settings win over the old config', () => {
    const d = tmp();
    const file = path.join(d, 'sub', 'settings.json');
    settings.save(file, { batches: [], range: 'markers' });
    const r = settings.load(file, path.join(d, 'missing.json'));
    assert.equal(r.imported, false);
    assert.equal(r.settings.range, 'markers');
});

test('nothing saved and nothing to import gives null', () => {
    const d = tmp();
    assert.deepEqual(settings.load(path.join(d, 'a.json'), path.join(d, 'b.json')), { settings: null, imported: false });
});

test('manifest.xml and package.json carry the same version', () => {
    const fs = require('fs'), path = require('path');
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../plugin/package.json'), 'utf8')).version;
    const man = fs.readFileSync(path.join(__dirname, '../plugin/manifest.xml'), 'utf8').match(/<Version>([^<]+)<\/Version>/)[1];
    assert.equal(man, pkg);
});
