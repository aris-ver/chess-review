// The Lichess dump's frames, and its games cut out of their text.
//
// Every zstd frame of the dump is headed by a 12-byte skippable frame (magic 0x184D2A50, size 4) whose payload is
// the compressed size of the zstd frame after it, so a reader walks header to header without decompressing. A frame
// decompresses alone. Frames don't end on game boundaries: a game belongs to the frame its `[Event "` starts in.

import { zstdDecompressSync } from 'node:zlib';

export const HEADER = 12;
const PATTERN = [0x50, 0x2a, 0x4d, 0x18, 0x04, 0x00, 0x00, 0x00];
const ZSTD = [0x28, 0xb5, 0x2f, 0xfd];

/** The 12-byte header of a zstd frame of `size` compressed bytes (tests and fixtures). */
export function frameHeader(size) {
  const h = Buffer.alloc(HEADER);
  h.writeUInt32LE(0x184d2a50, 0);
  h.writeUInt32LE(4, 4);
  h.writeUInt32LE(size, 8);
  return h;
}

const isHeaderAt = (buf, i) => PATTERN.every((v, k) => buf[i + k] === v) && ZSTD.every((v, k) => buf[i + 12 + k] === v);

/** Index of the first frame header at or after `from` (whose zstd magic is in `buf` too), else -1. */
export function findHeader(buf, from = 0) {
  for (let i = buf.indexOf(0x50, from); i >= 0 && i + 16 <= buf.length; i = buf.indexOf(0x50, i + 1)) {
    if (isHeaderAt(buf, i)) return i;
  }
  return -1;
}

/** Cuts a byte stream into frames. `offset` is the stream's first byte in the file; `seek`: the stream may start
 * anywhere and bytes before the first header are dropped, else it must start at a header. push(chunk) returns the
 * frames completed: [{offset, size (header included), zstd (Buffer, the zstd frame)}]. */
export class FrameCutter {
  constructor(offset, { seek = false } = {}) {
    this.offset = offset;      // file offset of buffered[0]
    this.chunks = [];
    this.length = 0;
    this.seeking = seek;
  }

  take() {
    const b = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks, this.length);
    this.chunks = [b];
    return b;
  }

  push(chunk) {
    if (chunk.length) { this.chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length)); this.length += chunk.length; }
    const out = [];
    if (this.seeking) {
      const b = this.take(), i = findHeader(b);
      if (i < 0) {
        const keep = Math.min(b.length, 15);            // a header may straddle this chunk and the next
        this.chunks = [b.subarray(b.length - keep)];
        this.offset += b.length - keep;
        this.length = keep;
        return out;
      }
      this.chunks = [b.subarray(i)];
      this.offset += i;
      this.length -= i;
      this.seeking = false;
    }
    for (;;) {
      if (this.length < HEADER) return out;
      let b = this.chunks[0];
      if (b.length < HEADER) b = this.take();
      if (b.readUInt32LE(0) !== 0x184d2a50 || b.readUInt32LE(4) !== 4) throw new Error(`no frame header at ${this.offset}`);
      const size = HEADER + b.readUInt32LE(8);
      if (this.length < size) return out;
      b = this.take();
      const zstd = Buffer.from(b.subarray(HEADER, size));
      if (!ZSTD.every((v, k) => zstd[k] === v)) throw new Error(`no zstd frame at ${this.offset + HEADER}`);
      out.push({ offset: this.offset, size, zstd });
      this.chunks = b.length > size ? [b.subarray(size)] : [];
      this.length -= size;
      this.offset += size;
    }
  }

  /** Bytes left over (an incomplete frame) at the end of the stream. */
  get pending() { return this.seeking ? 0 : this.length; }
}

/** A frame's text. latin1: one byte, one char, so a character split between frames can't break anything (the
 * fields read are ASCII). */
export const frameText = zstd => zstdDecompressSync(zstd).toString('latin1');

/** First game start in `text` at or after `from`: an `[Event "` at index 0 or right after a newline. -1 if none. */
export function gameStart(text, from = 0) {
  if (from === 0 && text.startsWith('[Event "')) return 0;
  const i = text.indexOf('\n[Event "', from === 0 ? 0 : from - 1);
  return i < 0 ? -1 : i + 1;
}

/** Cuts the text of a range's frames into its games. owned(text) for each frame the range owns, in order; then
 * after(text) for the frames past it until it says done; finish() at the end of the file. Each returns the games
 * completed. A range not starting at byte 0 drops the text before its first frame's first game start (the previous
 * range's last game), and the previous range reads past its end up to the start that lies in the next frame. */
export class GameCutter {
  constructor(atFileStart) { this.started = atFileStart; this.carry = ''; this.done = false; }

  owned(text) {
    if (!this.started) {
      const i = gameStart(text);
      if (i < 0) return [];
      text = text.slice(i);
      this.started = true;
    }
    const full = this.carry + text, games = [];
    let a = 0;
    for (let s = gameStart(full, 1); s >= 0; s = gameStart(full, s + 1)) { games.push(full.slice(a, s)); a = s; }
    this.carry = full.slice(a);
    return games;
  }

  after(text) {
    if (this.done) return [];
    if (!this.started) { this.done = true; return []; }
    this.boundary ??= this.carry.length;        // starts before this are in the range's own frames
    const boundary = this.boundary, full = this.carry + text, games = [];
    let a = 0;
    for (let s = gameStart(full, 1); s >= 0; s = gameStart(full, s + 1)) {
      games.push(full.slice(a, s));
      a = s;
      if (s >= boundary) { this.done = true; this.carry = ''; return games; }
    }
    this.carry = full.slice(a);
    return games;
  }

  finish() {
    this.done = true;
    const c = this.carry;
    this.carry = '';
    return this.started && c ? [c] : [];
  }
}
