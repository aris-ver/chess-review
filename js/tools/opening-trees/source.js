// Where the dump's bytes come from: database.lichess.org over HTTP Range requests, or a local file / Buffer (tests).
// open(offset) yields the bytes from `offset` to the end of the file, in chunks.

import { createReadStream, statSync } from 'node:fs';

export const USER_AGENT = 'opening-trees-counter/1.0';
export const IDLE_MS = 60_000;

export class RateLimited extends Error {}
export class SourceChanged extends Error {}     // the file was re-published: never retried

/** {length, etag} of the URL (a HEAD request). */
export async function headOf(url, fetchFn = fetch) {
  const res = await fetchFn(url, { method: 'HEAD', headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`HEAD ${url}: HTTP ${res.status}`);
  const length = Number(res.headers.get('content-length'));
  if (!Number.isSafeInteger(length) || length <= 0) throw new Error(`HEAD ${url}: no Content-Length`);
  return { length, etag: res.headers.get('etag') ?? '' };
}

export function httpSource({ url, length, etag, idleMs = IDLE_MS, fetchFn = fetch }) {
  return {
    size: length,
    async *open(offset) {
      const ac = new AbortController();
      let timer = setTimeout(() => ac.abort(new Error('idle timeout')), idleMs);
      try {
        const res = await fetchFn(url, { headers: { 'User-Agent': USER_AGENT, Range: `bytes=${offset}-` }, signal: ac.signal });
        if (res.status === 429) throw new RateLimited('HTTP 429');
        if (res.status !== 206) throw new Error(`HTTP ${res.status} for bytes=${offset}-`);
        const tag = res.headers.get('etag') ?? '';
        if (etag && tag && tag !== etag) throw new SourceChanged(`ETag ${tag}, expected ${etag}: the dump was re-published`);
        for await (const chunk of res.body) {
          clearTimeout(timer);
          timer = setTimeout(() => ac.abort(new Error('idle timeout')), idleMs);
          yield chunk;
        }
      } finally {
        clearTimeout(timer);
        ac.abort();
      }
    },
  };
}

/** A local file (tests, a downloaded copy). */
export function fileSource(path) {
  return {
    size: statSync(path).size,
    async *open(offset) {
      if (offset >= this.size) return;
      yield* createReadStream(path, { start: offset, highWaterMark: 1 << 16 });
    },
  };
}

/** A Buffer, in chunks of `chunk` bytes; `failAt(offset)` may throw to imitate a dropped connection. */
export function bufferSource(buf, { chunk = 4096, failAt = null } = {}) {
  return {
    size: buf.length,
    async *open(offset) {
      for (let o = offset; o < buf.length; o += chunk) {
        if (failAt) failAt(o);
        yield buf.subarray(o, Math.min(buf.length, o + chunk));
      }
    },
  };
}
