// Opening tree files (.bin): one rating band's (or the strong players') move counts for one opening's positions,
// made by scripts/build_opening_trees.js from a Lichess database month and read by the opening trainer.
//
// A file is gzip (level 9) of:
//   "OTR1"                        magic and version
//   u32 L, L bytes of JSON        {id, file, side_to_move, max_ply, month, min_games, groups, positions}
//   pad with zeros to 4 bytes
//   u32 N
//   u32[N] hi, u32[N] lo          hash64 of each position's fenKey, sorted by (hi, lo)
//   u32[N+1] offsets into blob
//   blob, per position:           varint white, draws, black (the position's totals, all moves);
//                                 u8 n; n x (u16 move, varint white, draws, black, u16 average mover rating, 0 = none)
// Integers are little-endian; varints are unsigned LEB128. A move is from | to << 6 | promotion << 12 (0 none,
// 1 n, 2 b, 3 r, 4 q), castling as the king's two-square step (e1g1).
//
// Pure: no I/O, no gzip (the writer's caller compresses, the reader's caller decompresses).

export const MAGIC = 'OTR1';

/** cyrb53's two 32-bit lanes in full: [hi, lo], each an unsigned 32-bit integer. */
export function hash64(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return [h2 >>> 0, h1 >>> 0];
}

const PROMO = ['', 'n', 'b', 'r', 'q'];
const sq = s => (s.charCodeAt(0) - 97) + 8 * (s.charCodeAt(1) - 49);
const name = i => String.fromCharCode(97 + (i & 7), 49 + (i >> 3));

/** A UCI move (castling as e1g1) as its u16. */
export function encodeMove(uci) {
  const p = uci.length > 4 ? PROMO.indexOf(uci[4]) : 0;
  if (p < 0) throw new Error(`bad promotion in ${uci}`);
  return sq(uci) | sq(uci.slice(2)) << 6 | p << 12;
}

/** A move's u16 back as UCI. */
export const decodeMove = m => name(m & 63) + name((m >> 6) & 63) + PROMO[(m >> 12) & 7];

/** Grows as written to; `bytes()` is a copy of what was written. */
class Bytes {
  constructor(size = 1 << 16) { this.buf = new Uint8Array(size); this.length = 0; }
  room(n) {
    if (this.length + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.length + n) size *= 2;
    const b = new Uint8Array(size);
    b.set(this.buf.subarray(0, this.length));
    this.buf = b;
  }
  u8(v) { this.room(1); this.buf[this.length++] = v; }
  u16(v) { this.room(2); this.buf[this.length++] = v & 255; this.buf[this.length++] = (v >>> 8) & 255; }
  u32(v) { this.room(4); for (let i = 0; i < 4; i++) this.buf[this.length++] = (v >>> (8 * i)) & 255; }
  varint(v) {
    if (!(v >= 0) || !Number.isSafeInteger(v)) throw new Error(`varint: ${v}`);
    this.room(8);
    while (v >= 128) { this.buf[this.length++] = (v % 128) | 128; v = Math.floor(v / 128); }
    this.buf[this.length++] = v;
  }
  bytes(src) { this.room(src.length); this.buf.set(src, this.length); this.length += src.length; }
  view() { return this.buf.subarray(0, this.length); }
}

class U32s {
  constructor() { this.a = new Uint32Array(1024); this.length = 0; }
  push(v) {
    if (this.length === this.a.length) { const b = new Uint32Array(this.a.length * 2); b.set(this.a); this.a = b; }
    this.a[this.length++] = v;
  }
  view() { return this.a.subarray(0, this.length); }
}

/** Writes a tree file's content one position at a time, in (hi, lo) order. */
export class TreeWriter {
  constructor() { this.hi = new U32s(); this.lo = new U32s(); this.offsets = new U32s(); this.blob = new Bytes(); }
  get size() { return this.hi.length; }

  /** moves: [{move, white, draws, black, avg}] in the order to store (most played first), at most 255. */
  add(hi, lo, white, draws, black, moves) {
    const n = this.hi.length;
    if (n) {
      const ph = this.hi.a[n - 1], pl = this.lo.a[n - 1];
      if (hi < ph || (hi === ph && lo <= pl)) throw new Error('TreeWriter.add: positions out of order or repeated');
    }
    if (moves.length > 255) throw new Error('TreeWriter.add: more than 255 moves');
    this.hi.push(hi);
    this.lo.push(lo);
    this.offsets.push(this.blob.length);
    const b = this.blob;
    b.varint(white); b.varint(draws); b.varint(black);
    b.u8(moves.length);
    for (const m of moves) {
      b.u16(m.move);
      b.varint(m.white); b.varint(m.draws); b.varint(m.black);
      b.u16(Math.max(0, Math.min(65535, m.avg | 0)));
    }
  }

  /** The file's content (before gzip); `meta` gets `positions` added. */
  finish(meta) {
    const json = new TextEncoder().encode(JSON.stringify({ ...meta, positions: this.size }));
    const out = new Bytes(16 + json.length + 12 * this.size + this.blob.length);
    for (const c of MAGIC) out.u8(c.charCodeAt(0));
    out.u32(json.length);
    out.bytes(json);
    while (out.length % 4) out.u8(0);
    out.u32(this.size);
    for (const v of this.hi.view()) out.u32(v);
    for (const v of this.lo.view()) out.u32(v);
    for (const v of this.offsets.view()) out.u32(v);
    out.u32(this.blob.length);
    out.bytes(this.blob.view());
    return out.view().slice();
  }
}

/** A whole file's content from sorted positions: [{hi, lo, white, draws, black, moves}]. */
export function encodeTree(meta, positions) {
  const w = new TreeWriter();
  for (const p of positions) w.add(p.hi, p.lo, p.white, p.draws, p.black, p.moves);
  return w.finish(meta);
}

function u32s(bytes, at, n) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset + at, 4 * n), out = new Uint32Array(n);
  for (let i = 0; i < n; i++) out[i] = dv.getUint32(4 * i, true);
  return out;
}

/** A file's content (after gunzip) as {meta, size, find(hi, lo), entry(i), lookup(fenKey)}. Throws on a bad file. */
export function decodeTree(bytes) {
  if (bytes.length < 12 || String.fromCharCode(...bytes.subarray(0, 4)) !== MAGIC) throw new Error('not an opening tree file');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const L = dv.getUint32(4, true);
  const meta = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + L)));
  let at = 8 + L;
  at += (4 - at % 4) % 4;
  const n = dv.getUint32(at, true);
  at += 4;
  if (at + 12 * n + 4 > bytes.length) throw new Error('opening tree file cut short');
  const hi = u32s(bytes, at, n), lo = u32s(bytes, at + 4 * n, n), offsets = u32s(bytes, at + 8 * n, n + 1);
  const blob = bytes.subarray(at + 12 * n + 4);
  if (blob.length !== offsets[n]) throw new Error('opening tree file: bad blob length');

  function find(h, l) {
    let a = 0, b = n - 1;
    while (a <= b) {
      const m = (a + b) >>> 1;
      if (hi[m] < h || (hi[m] === h && lo[m] < l)) a = m + 1;
      else if (hi[m] === h && lo[m] === l) return m;
      else b = m - 1;
    }
    return -1;
  }

  function entry(i) {
    let p = offsets[i];
    const varint = () => {
      let v = 0, mul = 1, c;
      do { c = blob[p++]; v += (c & 127) * mul; mul *= 128; } while (c & 128);
      return v;
    };
    const u16 = () => { const v = blob[p] | blob[p + 1] << 8; p += 2; return v; };
    const white = varint(), draws = varint(), black = varint(), k = blob[p++], moves = [];
    for (let j = 0; j < k; j++) {
      const move = u16(), w = varint(), d = varint(), b = varint(), avg = u16();
      moves.push({ move, uci: decodeMove(move), white: w, draws: d, black: b, avg });
    }
    return { white, draws, black, moves };
  }

  return {
    meta, size: n, find, entry,
    lookup(key) { const [h, l] = hash64(key), i = find(h, l); return i < 0 ? null : entry(i); },
  };
}
