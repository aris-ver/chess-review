// The opening trainer's built-in data as a release asset (.coordination/trees-spec.md section 9, docs/openings.md):
// opening-trees-2026-11.tar on the GitHub release of the same name, a plain tar of opening-trees/index.json and
// opening-trees/*.bin (the .bin are gzip already). The web build (scripts/build_web.js) and the desktop build
// (js/desktop/build.js) call ensureTrees(), which downloads it once into data/opening-trees/<TAG>/ and checks it
// against SHA256 below; both CI workflows cache that folder, keyed on this file, so a new month (new TAG and SHA256)
// is a new key.
//
// Making and publishing the asset (after a full `run`, `reduce` and `build`, docs/openings.md):
//   node scripts/build_opening_trees.js pack            # data/opening-trees-2026-11.tar and its sha256
//   (put that sha256 into SHA256 below, commit)
//   bash scripts/upload_opening_trees.sh <report.md>    # a prerelease, never "latest" (the desktop updater reads it)
//
// Without the asset (no release yet, no network) a build warns and goes on with no trees: the apps then run as they
// did, the trainer asking the live explorer. REQUIRE_TREES=1 (CI) makes that an error.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TAG = 'opening-trees-2026-11';
export const ASSET = `${TAG}.tar`;
// The tar's SHA-256, from `build_opening_trees.js pack`'s output. While it is not 64 hex digits, ensureTrees()
// downloads nothing (and, with REQUIRE_TREES=1, fails).
export const SHA256 = 'e895e01a4139268087e6cecab85c76e326fa569bc9e7ab2d82f42923792aa48d';
export const REPO = 'aris-ver/chess-review';
export const DOWNLOAD_URL = `https://github.com/${REPO}/releases/download/${TAG}/${ASSET}`;
export const DEFAULT_DIR = join(fileURLToPath(new URL('..', import.meta.url)), 'data', 'opening-trees');
export const STAMP = '.sha256';
export const isPlaceholder = (sha = SHA256) => !/^[0-9a-f]{64}$/.test(sha);

// ---- ustar: just enough tar for the asset ---------------------------------------------------------------------

const BLOCK = 512;
const octal = (n, width) => n.toString(8).padStart(width - 1, '0') + '\0';

/** A ustar archive of [{name, data}] (names under 100 bytes, regular files): Buffer. Deterministic (mtime 0). */
export function packTar(entries) {
  const parts = [];
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    if (nameBytes.length > 100) throw new Error(`${name}: a tar name over 100 bytes`);
    const h = Buffer.alloc(BLOCK);
    nameBytes.copy(h, 0);
    h.write(octal(0o644, 8), 100, 'latin1');
    h.write(octal(0, 8), 108, 'latin1');
    h.write(octal(0, 8), 116, 'latin1');
    h.write(octal(data.length, 12), 124, 'latin1');
    h.write(octal(0, 12), 136, 'latin1');
    h.write('        ', 148, 'latin1');                  // the checksum counts these as spaces
    h.write('0', 156, 'latin1');
    h.write('ustar\0', 257, 'latin1');
    h.write('00', 263, 'latin1');
    let sum = 0;
    for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
    parts.push(h, data, Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK));
  }
  parts.push(Buffer.alloc(2 * BLOCK));
  return Buffer.concat(parts);
}

/** The regular files of a tar as [{name, data}]. Reads ustar (and a GNU/ustar name prefix); skips directories and
 * pax headers; throws on anything it can't read (a bad checksum, a link, a cut-off file). */
export function readTar(buf) {
  const out = [];
  let pos = 0, ended = false;
  while (pos + BLOCK <= buf.length) {
    const h = buf.subarray(pos, pos + BLOCK);
    if (h.every(b => b === 0)) { ended = true; break; }
    const str = (a, n) => h.toString('latin1', a, a + n).replace(/\0.*$/s, '');
    const sum = parseInt(str(148, 8).trim(), 8);
    let calc = 0;
    for (let i = 0; i < BLOCK; i++) calc += i >= 148 && i < 156 ? 32 : h[i];
    if (sum !== calc) throw new Error(`tar: bad header checksum at byte ${pos}`);
    const size = parseInt(str(124, 12).trim() || '0', 8);
    const type = str(156, 1) || '0';
    const prefix = str(345, 155);
    const name = (prefix ? prefix + '/' : '') + h.toString('utf8', 0, 100).replace(/\0.*$/s, '');
    const start = pos + BLOCK;
    if (start + size > buf.length) throw new Error(`tar: ${name} is cut off`);
    if (type === '0') out.push({ name, data: buf.subarray(start, start + size) });
    else if (!['5', 'x', 'g'].includes(type)) throw new Error(`tar: ${name}: entry type '${type}' not supported`);
    pos = start + Math.ceil(size / BLOCK) * BLOCK;
  }
  if (!ended) throw new Error('tar: no end marker (a cut-off file)');
  return out;
}

// ---- the asset ------------------------------------------------------------------------------------------------

const sha256 = b => createHash('sha256').update(b).digest('hex');
const SAFE = /^opening-trees\/(index\.json|[a-z0-9][a-z0-9.-]*\.bin)$/;

/** The files the asset holds, read from a build output folder (index.json and every .bin): [{name, data}]. */
export function treeEntries(dir) {
  if (!existsSync(join(dir, 'index.json'))) throw new Error(`${dir}: no index.json (run build_opening_trees.js build first)`);
  const names = readdirSync(dir).filter(f => f.endsWith('.bin')).sort();
  if (!names.length) throw new Error(`${dir}: no .bin files`);
  return [{ name: 'opening-trees/index.json', data: readFileSync(join(dir, 'index.json')) },
    ...names.map(f => ({ name: `opening-trees/${f}`, data: readFileSync(join(dir, f)) }))];
}

/** Makes the tar of a build output folder at `file`. Returns {file, bytes, sha256, files}. */
export function packTrees(dir, file) {
  const entries = treeEntries(dir);
  const tar = packTar(entries);
  writeFileSync(file, tar);
  return { file, bytes: tar.length, sha256: sha256(tar), files: entries.length };
}

/** The folder with the trees (data/opening-trees/<TAG>/: index.json and the .bin files, flat) for a build, or null
 * when there is none (a warning says why). Downloads the asset when the folder isn't there with this SHA256's stamp:
 * checks the SHA-256, extracts into a fresh folder (no platform tar: Git Bash's breaks on C:\ paths) and stamps it.
 * A folder with an index.json and no stamp is a local build output (build_opening_trees.js build --out): used as it
 * is, for testing before the release exists. `require` (default: env REQUIRE_TREES=1): no trees is an error.
 * fetch, sha, tag, url, retryMs: for tests. */
export async function ensureTrees({ dir = DEFAULT_DIR, require = process.env.REQUIRE_TREES === '1', log = console.log,
  fetch = globalThis.fetch, sha = SHA256, tag = TAG, url = DOWNLOAD_URL, retryMs = 1500, token = process.env.GH_TOKEN } = {}) {
  const out = join(dir, tag), stampFile = join(out, STAMP);
  const none = (why) => {
    if (require) throw new Error(`opening trees: ${why} (REQUIRE_TREES=1)`);
    log(`warning: opening trees: ${why}; building without them (the trainer asks the live explorer)`);
    return null;
  };
  if (!isPlaceholder(sha) && existsSync(stampFile) && readFileSync(stampFile, 'utf8').trim() === sha
      && existsSync(join(out, 'index.json'))) return out;
  if (!existsSync(stampFile) && existsSync(join(out, 'index.json'))) {
    log(`opening trees: using the local build in ${out} (no stamp, so not a download)`);
    return out;
  }
  if (isPlaceholder(sha)) return none(`scripts/opening_trees_asset.js has no SHA256 yet (the asset isn't published)`);

  let bytes = null, why = '', missing = false;
  for (let attempt = 1; attempt <= 3 && !bytes; attempt++) {
    try {
      const get = auth => fetch(url, { headers: { 'User-Agent': 'chess-review-build', ...(auth && { Authorization: `Bearer ${auth}` }) } });
      let r = await get(token);
      if (token && (r.status === 401 || r.status === 403)) r = await get(null);      // the asset is public: a token that is refused isn't needed
      if (r.status === 404) { missing = true; break; }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      bytes = Buffer.from(await r.arrayBuffer());
    } catch (e) {
      why = e.message;
      if (attempt < 3) await new Promise(res => setTimeout(res, retryMs * attempt));
    }
  }
  if (missing) return none(`${url} doesn't exist (not published yet)`);
  if (!bytes) return none(`couldn't download ${url}: ${why}`);
  const got = sha256(bytes);
  if (got !== sha) throw new Error(`opening trees: ${url} has SHA-256 ${got}, expected ${sha} (a damaged download, or SHA256 in scripts/opening_trees_asset.js is stale)`);

  const files = readTar(bytes);
  for (const f of files) if (!SAFE.test(f.name)) throw new Error(`opening trees: unexpected file ${JSON.stringify(f.name)} in the tar`);
  if (!files.some(f => f.name === 'opening-trees/index.json')) throw new Error('opening trees: the tar has no index.json');
  const tmp = `${out}.tmp`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  for (const f of files) writeFileSync(join(tmp, f.name.slice('opening-trees/'.length)), f.data);
  writeFileSync(join(tmp, STAMP), sha + '\n');
  rmSync(out, { recursive: true, force: true });
  renameSync(tmp, out);
  log(`opening trees: downloaded ${(bytes.length / 1048576).toFixed(1)} MiB, ${files.length} files, into ${out}`);
  return out;
}
