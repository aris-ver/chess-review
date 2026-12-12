// The counter's aggregation table and its 36-byte on-disk records.
//
// Key (hi, lo, move, group): a position's hash64, the move played from it, the game's rating group (index into
// GROUPS). Values: white wins, draws, black wins, the movers' rating sum, the openings' mask OR'd, the lowest ply.
// Typed arrays with linear probing: a range's 3M entries cost about 150 MB, not the GBs a Map of objects would.
//
// Record (little-endian), 36 bytes: 0 hi u32, 4 lo u32, 8 move u16, 10 group u8, 11 ply u8, 12 white u32,
// 16 draws u32, 20 black u32, 24 rating sum f64 (an integer), 32 mask u32. Partition = hi >>> 24.

import { appendFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const RECORD = 36;
export const PARTITIONS = 256;
export const partitionName = p => `p-${p.toString(16).padStart(2, '0')}.bin`;

const EMPTY = 0xffffffff;      // no move is 0xffff | group << 16, so this marks a free slot

export class AggTable {
  constructor(bits = 22) { this.alloc(bits); }

  alloc(bits) {
    const cap = 1 << bits;
    this.bits = bits;
    this.mask_ = cap - 1;
    this.hi = new Uint32Array(cap);
    this.lo = new Uint32Array(cap);
    this.mg = new Uint32Array(cap).fill(EMPTY);
    this.w = new Uint32Array(cap);
    this.d = new Uint32Array(cap);
    this.b = new Uint32Array(cap);
    this.r = new Float64Array(cap);
    this.m = new Uint32Array(cap);
    this.p = new Uint8Array(cap).fill(255);
    this.size = 0;
  }

  get capacity() { return this.mask_ + 1; }

  slot(hi, lo, mg) {
    let i = (Math.imul(hi, 0x9e3779b1) ^ lo ^ Math.imul(mg, 0x85ebca6b)) >>> 0;
    i = (i ^ (i >>> 15)) & this.mask_;
    for (;;) {
      const k = this.mg[i];
      if (k === EMPTY) return i;
      if (k === mg && this.hi[i] === hi && this.lo[i] === lo) return i;
      i = (i + 1) & this.mask_;
    }
  }

  add(hi, lo, move, group, w, d, b, rsum, mask, ply) {
    if (this.grows && this.size >= this.capacity * 0.7) this.rehash(this.bits + 1);
    const mg = (move | group << 16) >>> 0, i = this.slot(hi, lo, mg);
    if (this.mg[i] === EMPTY) {
      if (this.size >= this.capacity - 1) throw new Error('AggTable full');
      this.mg[i] = mg; this.hi[i] = hi; this.lo[i] = lo; this.size++;
    }
    this.w[i] += w; this.d[i] += d; this.b[i] += b; this.r[i] += rsum;
    this.m[i] |= mask;
    if (ply < this.p[i]) this.p[i] = ply;
  }

  rehash(bits) {
    const old = this;
    const { hi, lo, mg, w, d, b, r, m, p } = old, cap = mg.length;
    this.alloc(bits);
    for (let i = 0; i < cap; i++) if (mg[i] !== EMPTY) this.add(hi[i], lo[i], mg[i] & 0xffff, mg[i] >>> 16, w[i], d[i], b[i], r[i], m[i], p[i]);
  }

  /** Slots in use, in table order. */
  used() {
    const out = new Uint32Array(this.size);
    let n = 0;
    for (let i = 0; i < this.mg.length; i++) if (this.mg[i] !== EMPTY) out[n++] = i;
    return out;
  }

  /** Records of these slots, in their order, as one Buffer. */
  records(slots) {
    const buf = Buffer.alloc(slots.length * RECORD);
    for (let j = 0; j < slots.length; j++) {
      const i = slots[j], o = j * RECORD;
      buf.writeUInt32LE(this.hi[i], o);
      buf.writeUInt32LE(this.lo[i], o + 4);
      buf.writeUInt16LE(this.mg[i] & 0xffff, o + 8);
      buf.writeUInt8(this.mg[i] >>> 16, o + 10);
      buf.writeUInt8(this.p[i], o + 11);
      buf.writeUInt32LE(this.w[i], o + 12);
      buf.writeUInt32LE(this.d[i], o + 16);
      buf.writeUInt32LE(this.b[i], o + 20);
      buf.writeDoubleLE(this.r[i], o + 24);
      buf.writeUInt32LE(this.m[i], o + 32);
    }
    return buf;
  }

  /** Append every entry to dir/p-xx.bin by partition, then empty the table. */
  flush(dir) {
    const slots = this.used(), counts = new Uint32Array(PARTITIONS);
    for (const i of slots) counts[this.hi[i] >>> 24]++;
    const start = new Uint32Array(PARTITIONS + 1);
    for (let p = 0; p < PARTITIONS; p++) start[p + 1] = start[p] + counts[p];
    const order = new Uint32Array(slots.length), at = start.slice(0, PARTITIONS);
    for (const i of slots) order[at[this.hi[i] >>> 24]++] = i;
    const buf = this.records(order);
    for (let p = 0; p < PARTITIONS; p++) {
      if (counts[p]) appendFileSync(join(dir, partitionName(p)), buf.subarray(start[p] * RECORD, start[p + 1] * RECORD));
    }
    this.clear();
    return slots.length;
  }

  clear() {
    this.mg.fill(EMPTY);
    this.w.fill(0); this.d.fill(0); this.b.fill(0); this.r.fill(0); this.m.fill(0); this.p.fill(255);
    this.size = 0;
  }

  /** Add every record of a Buffer. */
  addRecords(buf) {
    for (let o = 0; o + RECORD <= buf.length; o += RECORD) {
      this.add(buf.readUInt32LE(o), buf.readUInt32LE(o + 4), buf.readUInt16LE(o + 8), buf.readUInt8(o + 10),
        buf.readUInt32LE(o + 12), buf.readUInt32LE(o + 16), buf.readUInt32LE(o + 20),
        buf.readDoubleLE(o + 24), buf.readUInt32LE(o + 32), buf.readUInt8(o + 11));
    }
  }

  /** Used slots sorted by (hi, lo, move, group). */
  sorted() {
    const s = Array.from(this.used());
    const { hi, lo, mg } = this;
    s.sort((a, c) => hi[a] - hi[c] || lo[a] - lo[c] || (mg[a] & 0xffff) - (mg[c] & 0xffff) || (mg[a] >>> 16) - (mg[c] >>> 16));
    return s;
  }
}

/** A growable table that never needs flushing (the reduce). */
export function growingTable(bits = 16) {
  const t = new AggTable(bits);
  t.grows = true;
  return t;
}

/** Records of a file as plain objects (tests, small files). */
export function readRecords(file) {
  if (!existsSync(file)) return [];
  const buf = readFileSync(file), out = [];
  for (let o = 0; o + RECORD <= buf.length; o += RECORD) out.push(recordAt(buf, o));
  return out;
}

export function recordAt(buf, o) {
  return {
    hi: buf.readUInt32LE(o), lo: buf.readUInt32LE(o + 4), move: buf.readUInt16LE(o + 8), group: buf.readUInt8(o + 10),
    ply: buf.readUInt8(o + 11), white: buf.readUInt32LE(o + 12), draws: buf.readUInt32LE(o + 16),
    black: buf.readUInt32LE(o + 20), rsum: buf.readDoubleLE(o + 24), mask: buf.readUInt32LE(o + 32),
  };
}
