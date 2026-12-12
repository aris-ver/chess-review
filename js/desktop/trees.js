// The desktop's side of the opening trainer's built-in data (server/opening-trees.js). The full install zip carries
// the files (resources/opening-trees); a small update replaces only app.asar, so an install updated from one has
// none. Then the files come from the website like the web build's (js/web/trees.js): index.json once, each .bin the
// first time a drill needs it, checked against index.json's sha256 and kept in DATA/opening-trees/<tag>/.
// Order: the bundled folder (when it has an index.json), the kept copy, the site. Offline with nothing kept: no
// index (the trainer then asks for a token), and a file read throws (the trainer's "couldn't load this opening's data").

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const TREES_URL = 'https://blundr.gr/trees';
const TIMEOUT_MS = 60_000;
const NAME = /^[\w.-]+$/;              // a file in the folder, never a path out of it

const enoent = err => {
  if (err.code === 'ENOENT') return null;
  throw err;
};

/** bundled: the folder resources/opening-trees; root: DATA/opening-trees (kept copies, one folder per tag); base: the
 * site's trees/ URL. Returns {index, read, clean} for an OpeningTrees ({index, read}). */
export function desktopTrees({ bundled, root, tag, base = TREES_URL, fetch = globalThis.fetch, log = console, timeoutMs = TIMEOUT_MS }) {
  const dir = join(root, tag), url = `${base.replace(/\/$/, '')}/${tag}/`;
  let useBundled = null;               // whether the bundled folder has an index.json (decided once)
  let shas = null;                     // file name → sha256, from index.json

  const load = async rel => {
    const r = await fetch(url + rel, { headers: { 'User-Agent': 'Blundr' }, signal: AbortSignal.timeout(timeoutMs) });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`${rel}: HTTP ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  };

  async function keep(rel, bytes) {
    await mkdir(dir, { recursive: true });
    const tmp = join(dir, `${rel}.${process.pid}.tmp`);
    try {
      await writeFile(tmp, bytes);
      await rename(tmp, join(dir, rel));
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      log.warn?.(`opening data not kept: ${e.message}`);
    }
  }

  function setShas(idx) {
    shas = new Map();
    for (const o of idx.openings ?? []) for (const f of Object.values(o.files ?? {})) shas.set(f.file, f.sha256);
  }

  async function bundledIndex() {
    if (useBundled === null) useBundled = !!(await readFile(join(bundled, 'index.json')).catch(enoent));
    return useBundled;
  }

  async function index() {
    if (await bundledIndex()) return JSON.parse(await readFile(join(bundled, 'index.json'), 'utf8'));
    let bytes = await readFile(join(dir, 'index.json')).catch(enoent);
    if (!bytes) {
      try {
        bytes = await load('index.json');
      } catch (e) {
        log.warn?.(`opening data index: ${e.message}`);
        return null;                   // offline: no built-in data
      }
      if (!bytes) return null;
    }
    let idx;
    try {
      idx = JSON.parse(bytes.toString('utf8'));
    } catch (e) {
      log.warn?.(`opening data index is damaged: ${e.message}`);
      await rm(join(dir, 'index.json'), { force: true }).catch(() => {});
      return null;
    }
    if (!Array.isArray(idx?.openings)) return null;
    setShas(idx);
    await keep('index.json', bytes);   // after the parse: a bad page is not kept
    return idx;
  }

  async function read(rel) {
    if (!NAME.test(rel)) return null;
    if (await bundledIndex()) return readFile(join(bundled, rel)).catch(enoent);
    if (!shas && !(await index())) throw new Error('no index.json');
    const want = shas.get(rel);
    if (!want) return null;            // not a file the index lists
    const kept = await readFile(join(dir, rel)).catch(enoent);
    if (kept && createHash('sha256').update(kept).digest('hex') === want) return kept;
    const bytes = await load(rel);
    if (!bytes) return null;
    if (createHash('sha256').update(bytes).digest('hex') !== want) throw new Error(`${rel}: doesn't match index.json (a damaged download)`);
    await keep(rel, bytes);
    return bytes;
  }

  /** Deletes the kept copies of other tags. Best effort. */
  async function clean() {
    const gone = [];
    for (const e of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (e.name === tag) continue;
      await rm(join(root, e.name), { recursive: true, force: true }).then(() => gone.push(e.name), () => {});
    }
    return gone;
  }

  return { index, read, clean };
}
