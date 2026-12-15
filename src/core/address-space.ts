import type { KMemory } from "./memory.ts";

/** Granularity of the address space: regions start on 64 KiB boundaries. */
const SLOT_BITS = 16;
const SLOT_SIZE = 1 << SLOT_BITS;
const SLOT_COUNT = 1 << (32 - SLOT_BITS);

/** Access to an unmapped address or past the end of a mapped block. */
export class MemoryFault extends RangeError {
  override name = "MemoryFault";
  readonly address: number;

  constructor(address: number) {
    super(`Memory fault at 0x${(address >>> 0).toString(16).padStart(8, "0")}`);
    this.address = address;
  }
}

interface Region {
  readonly base: number;
  readonly mem: KMemory;
  /** `mem.view`, `mem.bytes` and `mem.size`, kept here for the access fast path. */
  readonly view: DataView;
  readonly bytes: Uint8Array;
  readonly size: number;
}

/**
 * Reads this close before or after a mapped block give 0 instead of a fault (writes still
 * fault). In C a block is a heap allocation: the bytes around it are the heap's own (a block
 * header before it, the rest of the page or the next block after it), readable garbage that
 * a game may read by mistake and ignore. The sizes are assumptions: a Windows heap header
 * is 8 bytes, a large (VirtualAlloc'd) block's 32; after a block, the rest of a 4 KiB page.
 * Sherlock 5.0 (KINT 1) reads a dword at its code base - 1 when a puzzle starts.
 */
export const READ_SLACK_BEFORE = 32;
export const READ_SLACK_AFTER = 4096;

const NO_BYTES = new Uint8Array(0);

/** Placeholder for "no recently used region": no address is inside it. */
const NO_REGION: Region = {
  base: 0,
  mem: undefined as unknown as KMemory,
  view: new DataView(NO_BYTES.buffer),
  bytes: NO_BYTES,
  size: 0,
};

/**
 * The flat 32-bit address space the K CPU sees. In C, ExecKE works with real pointers:
 * pKode-relative accesses use the .KE block's address, and R0/R1/R2 hold absolute pointers
 * to memory blocks. Here every block is mapped at a 64 KiB-aligned base address and all
 * CPU memory accesses go through absolute addresses, with 32-bit wrap-around like in C.
 *
 * Accesses first check the most recently used block (nearly always the running .KE or the
 * same memory block again) and only then look up the slot table.
 */
export class AddressSpace {
  /**
   * Called for each read served from the slack around a block (READ_SLACK_*), before it
   * returns 0s: e.g. for a warning, or to throw where reads must stay strict (tests that
   * compare with the original, which reads foreign memory there).
   */
  onSlackRead: ((address: number) => void) | undefined;

  private readonly slots: (Region | undefined)[] = new Array<Region | undefined>(SLOT_COUNT);
  // The most recently used region, unpacked for the access fast path: an access of n bytes at
  // offset o = a - lastBase is inside it iff (o >>> 0) <= lastSize - n.
  private last: Region = NO_REGION;
  private lastBase = 0;
  private lastSize = 0;
  private lastView: DataView = NO_REGION.view;
  private lastBytes: Uint8Array = NO_REGION.bytes;
  /** Offset of the value in the view `read` returned. */
  private readOffset = 0;
  /** The bytes of a read assembled around a block's edge. */
  private readonly scratch = new DataView(new ArrayBuffer(8));

  /** Maps `mem` at `base` (64 KiB-aligned) or at the lowest free base above 0. Returns the base. */
  map(mem: KMemory, base?: number): number {
    const slotCount = Math.max(1, Math.ceil(mem.size / SLOT_SIZE));
    const first = base === undefined ? this.findFree(slotCount) : this.checkBase(base, slotCount);
    const region: Region = {
      base: first * SLOT_SIZE,
      mem,
      view: mem.view,
      bytes: mem.bytes,
      size: mem.size,
    };
    for (let i = 0; i < slotCount; i++) {
      this.slots[first + i] = region;
    }
    return region.base;
  }

  unmap(base: number): void {
    const region = this.slots[base >>> SLOT_BITS];
    if (region?.base !== base) {
      throw new Error(`No block mapped at 0x${base.toString(16)}`);
    }
    for (let i = base >>> SLOT_BITS; this.slots[i] === region; i++) {
      this.slots[i] = undefined;
    }
    if (this.last === region) this.setLast(NO_REGION);
  }

  /**
   * Offset of `[address, address + length)` in `view` if the range lies inside one mapped
   * block, else -1 (the caller then falls back to single accesses, which fault where C would).
   * Lets bulk operations resolve the block once.
   */
  locate(address: number, length: number): number {
    const a = address >>> 0;
    const region = this.slots[a >>> SLOT_BITS];
    if (!region || a - region.base + length > region.size) return -1;
    this.setLast(region);
    return a - region.base;
  }

  /** The DataView of the block found by the last successful `locate` (or access). */
  get view(): DataView {
    return this.lastView;
  }

  /** The bytes of the block found by the last successful `locate` (or access). */
  get u8(): Uint8Array {
    return this.lastBytes;
  }

  /**
   * The bytes `[address, address + length)` as a view into the block holding them (no copy).
   * Throws MemoryFault if the range is not inside one mapped block. A length of 0 gives an
   * empty array without checking `address` (C's mem* functions touch no memory then).
   */
  bytes(address: number, length: number): Uint8Array {
    if (length === 0) return NO_BYTES;
    const o = this.at(address, length);
    return this.lastBytes.subarray(o, o + length);
  }

  /**
   * Like `locate` for a range that must exist: its offset in `u8` (now the block holding
   * it), or MemoryFault at the first address of the range outside that block.
   */
  at(address: number, length: number): number {
    const o = this.locate(address, length);
    if (o < 0) throw new MemoryFault(this.faultAddress(address));
    return o;
  }

  /** A copy of the bytes `[address, address + length)`; faults like `bytes`. */
  getBytes(address: number, length: number): Uint8Array {
    return this.bytes(address, length).slice();
  }

  /** Writes `data` at `address`; faults like `bytes` (then nothing is written). */
  setBytes(address: number, data: Uint8Array): void {
    this.bytes(address, data.length).set(data);
  }

  /**
   * C strlen: the number of bytes before the first NUL at `address`. The string must end
   * inside its block: MemoryFault (at the end of the block) otherwise, where C would read
   * on into foreign memory.
   */
  strlen(address: number): number {
    const o = this.at(address, 1);
    const bytes = this.lastBytes;
    const end = bytes.indexOf(0, o);
    if (end < 0) throw new MemoryFault(this.lastBase + bytes.length);
    return end - o;
  }

  /** The NUL-terminated string at `address`, one char per byte (Latin-1); faults like `strlen`. */
  getCString(address: number): string {
    return latin1(this.bytes(address, this.strlen(address)));
  }

  /**
   * Writes `str` (one byte per char, Latin-1) and a terminating NUL at `address`. Faults like
   * `bytes`; chars above U+00FF are a caller error (RangeError). Either way nothing is written.
   */
  setCString(address: number, str: string): void {
    for (let i = 0; i < str.length; i++) {
      if (str.charCodeAt(i) > 0xff) {
        throw new RangeError(`Not a Latin-1 string: ${JSON.stringify(str)}`);
      }
    }
    const out = this.bytes(address, str.length + 1);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i);
    out[str.length] = 0;
  }

  getU8(address: number): number {
    const o = (address >>> 0) - this.lastBase;
    return o >>> 0 < this.lastSize
      ? this.lastView.getUint8(o)
      : this.read(address, 1).getUint8(this.readOffset);
  }

  getU16(address: number): number {
    const o = (address >>> 0) - this.lastBase;
    return o >>> 0 <= this.lastSize - 2
      ? this.lastView.getUint16(o, true)
      : this.read(address, 2).getUint16(this.readOffset, true);
  }

  getU32(address: number): number {
    const o = (address >>> 0) - this.lastBase;
    return o >>> 0 <= this.lastSize - 4
      ? this.lastView.getUint32(o, true)
      : this.read(address, 4).getUint32(this.readOffset, true);
  }

  getU64(address: number): bigint {
    return this.read(address, 8).getBigUint64(this.readOffset, true);
  }

  /** Reads a double (the caller handles NaN bit patterns: see f64 helpers). */
  getF64(address: number): number {
    const o = (address >>> 0) - this.lastBase;
    return o >>> 0 <= this.lastSize - 8
      ? this.lastView.getFloat64(o, true)
      : this.read(address, 8).getFloat64(this.readOffset, true);
  }

  setU8(address: number, value: number): void {
    const o = (address >>> 0) - this.lastBase;
    if (o >>> 0 < this.lastSize) this.lastView.setUint8(o, value);
    else this.region(address, 1).setUint8(this.offset(address), value);
  }

  setU16(address: number, value: number): void {
    const o = (address >>> 0) - this.lastBase;
    if (o >>> 0 <= this.lastSize - 2) this.lastView.setUint16(o, value, true);
    else this.region(address, 2).setUint16(this.offset(address), value, true);
  }

  setU32(address: number, value: number): void {
    const o = (address >>> 0) - this.lastBase;
    if (o >>> 0 <= this.lastSize - 4) this.lastView.setUint32(o, value, true);
    else this.region(address, 4).setUint32(this.offset(address), value, true);
  }

  setU64(address: number, value: bigint): void {
    this.region(address, 8).setBigUint64(this.offset(address), BigInt.asUintN(64, value), true);
  }

  /** Writes a non-NaN double (NaN payloads are not portable through a JS number). */
  setF64(address: number, value: number): void {
    const o = (address >>> 0) - this.lastBase;
    if (o >>> 0 <= this.lastSize - 8) this.lastView.setFloat64(o, value, true);
    else this.region(address, 8).setFloat64(this.offset(address), value, true);
  }

  /** Slow path: looks up the block for `size` bytes at `address` and makes it the recent one. */
  private region(address: number, size: number): DataView {
    const a = address >>> 0;
    const region = this.slots[a >>> SLOT_BITS];
    if (!region || a - region.base + size > region.size) throw new MemoryFault(a);
    this.setLast(region);
    return region.view;
  }

  /**
   * Slow path of the reads: the view holding `size` bytes at `address`, the value at
   * `readOffset`. A read inside a block makes it the recent one; one that reaches into the
   * slack around a block (READ_SLACK_*) is assembled with 0 for the bytes outside it.
   */
  private read(address: number, size: number): DataView {
    const a = address >>> 0;
    const region = this.slots[a >>> SLOT_BITS];
    if (region && a - region.base + size <= region.size) {
      this.setLast(region);
      this.readOffset = a - region.base;
      return region.view;
    }
    // the block the read belongs to: the one it starts in or after, or the one right after it
    const home = this.near(a);
    if (!home) throw new MemoryFault(a);
    this.onSlackRead?.(a);
    for (let i = 0; i < size; i++) {
      const o = a + i - home.base; // negative: before the block (no wrap: not into address 0)
      if (o >= home.size + READ_SLACK_AFTER) throw new MemoryFault(a);
      this.scratch.setUint8(i, o >= 0 && o < home.size ? (home.bytes[o] ?? 0) : 0);
    }
    this.readOffset = 0;
    return this.scratch;
  }

  /** The block `a` is in, or in the slack after or before (READ_SLACK_*); undefined if none. */
  private near(a: number): Region | undefined {
    for (const region of [
      this.slots[a >>> SLOT_BITS],
      this.slots[((a - READ_SLACK_AFTER) >>> 0) >>> SLOT_BITS],
      this.slots[((a + READ_SLACK_BEFORE) >>> 0) >>> SLOT_BITS],
    ]) {
      if (!region) continue;
      const o = a - region.base;
      if (o >= -READ_SLACK_BEFORE && o < region.size + READ_SLACK_AFTER) return region;
    }
    return undefined;
  }

  /** The first address of a range starting at `address` that is not in its block. */
  private faultAddress(address: number): number {
    const a = address >>> 0;
    const region = this.slots[a >>> SLOT_BITS];
    const end = region ? region.base + region.size : 0;
    return a < end ? end : a;
  }

  /** Offset of `address` in the recent block (after `region`). */
  private offset(address: number): number {
    return (address >>> 0) - this.lastBase;
  }

  private setLast(region: Region): void {
    this.last = region;
    this.lastBase = region.base;
    this.lastSize = region.size;
    this.lastView = region.view;
    this.lastBytes = region.bytes;
  }

  private findFree(slotCount: number): number {
    let run = 0;
    for (let i = 1; i < SLOT_COUNT; i++) {
      run = this.slots[i] ? 0 : run + 1;
      if (run === slotCount) return i - slotCount + 1;
    }
    throw new Error("Address space exhausted");
  }

  private checkBase(base: number, slotCount: number): number {
    if (base % SLOT_SIZE !== 0 || base <= 0) {
      throw new Error(`Base 0x${base.toString(16)} is not a non-zero multiple of 64 KiB`);
    }
    const first = base / SLOT_SIZE;
    for (let i = first; i < first + slotCount; i++) {
      if (i >= SLOT_COUNT || this.slots[i]) {
        throw new Error(`Address range at 0x${base.toString(16)} is not free`);
      }
    }
    return first;
  }
}

/** Bytes as a string, one char per byte (Latin-1; KINT's file names and window texts). */
export function latin1(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return s;
}
