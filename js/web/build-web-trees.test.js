// scripts/build_web.js with the opening trees: index.json is on the offline list, the .bin files are not, config.js
// names the folder, _headers caches it for good. Runs the real build (about 20 s), so only where everything it needs
// is already there (the book, the endgame tables, the engine's npm package in data/web-cache, the trees in
// data/opening-trees/<tag>/); a fresh checkout skips it rather than download or build 100 MB of them.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { NAMES, fileName } from '../../scripts/build_endgame_tables.js';
import { DEFAULT_DIR, TAG } from '../../scripts/opening_trees_asset.js';
import { ROOT } from '../desktop/paths.js';

const trees = join(DEFAULT_DIR, TAG);
const ready = existsSync(join(trees, 'index.json')) && existsSync(join(ROOT, 'data', 'book'))
  && existsSync(join(ROOT, 'data', 'web-cache')) && NAMES.every(n => existsSync(join(ROOT, 'data', 'endgames', fileName(n))));

test('build_web: trees/<tag>/index.json is offline, no tree .bin is', { skip: !ready && 'needs data/book, data/endgames, data/web-cache and data/opening-trees/<tag>/', timeout: 300000 }, () => {
  const out = mkdtempSync(join(tmpdir(), 'web-dist-'));
  try {
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'build_web.js'), '--out', out, '--engine-wasm', 'cdn'],
      { encoding: 'utf8', env: { ...process.env, REQUIRE_TREES: '1' } });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const head = readFileSync(join(out, 'offline.js'), 'utf8').split('\n', 1)[0];
    const { files } = JSON.parse(head.replace(/^self\.OFFLINE = /, '').replace(/;$/, ''));
    const paths = Object.keys(files);
    assert.deepEqual(paths.filter(p => p.startsWith('trees/')), [`trees/${TAG}/index.json`]);
    assert.ok(!paths.some(p => /^trees\/.*\.bin$/.test(p)));
    const shipped = readdirSync(join(out, 'trees', TAG));
    assert.ok(shipped.includes('index.json') && shipped.some(f => f.endsWith('.bin')));
    const cfg = readFileSync(join(out, 'v', readdirSync(join(out, 'v'))[0], 'web', 'config.js'), 'utf8');
    assert.match(cfg, new RegExp(`"trees": "trees/${TAG}/"`));
    assert.match(readFileSync(join(out, '_headers'), 'utf8'), /\/trees\/\*\n  Cache-Control: public, max-age=31536000, immutable/);
  } finally { rmSync(out, { recursive: true, force: true }); }
});
