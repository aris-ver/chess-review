// The web build's side of the opening trainer's built-in data (server/opening-trees.js): index.json and the tree files
// it lists are served beside the code (trees/<tag>/, scripts/build_web.js). index.json is small and on the offline
// list; a tree file is fetched the first time a drill needs it, checked against index.json's sha256 and kept in Cache
// Storage ('blundr-trees'), so the next drill, offline too, reads it from there. A new month has a new tag and so new
// URLs; whatever is cached under another tag is deleted at start.

export const TREES_CACHE = 'blundr-trees';

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

/** base: the URL of trees/<tag>/ (ends in '/'). Returns {index, read, clean} for an OpeningTrees ({index, read}) and
 * for the worker's start-up. Without `caches` (no Cache Storage here), every read is a fetch. */
export function webTrees({ base, fetch = globalThis.fetch.bind(globalThis), caches = globalThis.caches, subtle = globalThis.crypto?.subtle, log = console }) {
  let shas = null;                     // file name → sha256, from index.json
  const open = () => (caches ? caches.open(TREES_CACHE) : null);

  async function index() {
    let r;
    try {
      r = await fetch(base + 'index.json');
    } catch (e) {
      return null;                     // offline and not on the offline list: no built-in data
    }
    if (!r.ok) return null;
    const idx = await r.json();
    shas = new Map();
    for (const o of idx.openings ?? []) for (const f of Object.values(o.files ?? {})) shas.set(f.file, f.sha256);
    return idx;
  }

  async function read(rel) {
    const url = base + rel;
    const cache = await open();
    const hit = cache && await cache.match(url);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
    const r = await fetch(url);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`${rel}: HTTP ${r.status}`);
    const bytes = new Uint8Array(await r.arrayBuffer());
    if (!shas) await index();
    const want = shas?.get(rel);
    if (want && subtle && hex(await subtle.digest('SHA-256', bytes)) !== want) throw new Error(`${rel}: doesn't match index.json (a damaged download)`);
    if (cache) await cache.put(url, new Response(bytes)).catch(e => log.warn?.('opening data not kept', e));
    return bytes;
  }

  /** Deletes what is cached under another tag. */
  async function clean() {
    const cache = await open();
    if (!cache) return [];
    const gone = [];
    for (const req of await cache.keys()) {
      if (req.url.startsWith(base)) continue;
      await cache.delete(req);
      gone.push(req.url);
    }
    return gone;
  }

  return { index, read, clean };
}

/** Deletes the whole cache: a build with no trees keeps none of an earlier build's. */
export async function dropTrees(caches = globalThis.caches) {
  if (caches) await caches.delete(TREES_CACHE);
}
