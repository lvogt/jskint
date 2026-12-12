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
  /** `mem.view` and `mem.size`, kept here for the access fast path. */
  readonly view: DataView;
  readonly size: number;
}

/** Placeholder for "no recently used region": no address is inside it. */
const NO_REGION: Region = {
  base: 0,
  mem: undefined as unknown as KMemory,
  view: new DataView(new ArrayBuffer(0)),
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
  private readonly slots: (Region | undefined)[] = new Array<Region | undefined>(SLOT_COUNT);
  // The most recently used region, unpacked for the access fast path: an access of n bytes at
  // offset o = a - lastBase is inside it iff (o >>> 0) <= lastSize - n.
  private last: Region = NO_REGION;
  private lastBase = 0;
  private lastSize = 0;
  private lastView: DataView = NO_REGION.view;

  /** Maps `mem` at `base` (64 KiB-aligned) or at the lowest free base above 0. Returns the base. */
  map(mem: KMemory, base?: number): number {
    const slotCount = Math.max(1, Math.ceil(mem.size / SLOT_SIZE));
    const first = base === undefined ? this.findFree(slotCount) : this.checkBase(base, slotCount);
    const region: Region = { base: first * SLOT_SIZE, mem, view: mem.view, size: mem.size };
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

  /** The block containing `address` and the offset into it. Throws MemoryFault if unmapped. */
  resolve(address: number): { mem: KMemory; offset: number } {
    const a = address >>> 0;
    const region = this.slots[a >>> SLOT_BITS];
    if (!region) throw new MemoryFault(a);
    return { mem: region.mem, offset: a - region.base };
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

  getU8(address: number): number {
    const o = (address >>> 0) - this.lastBase;
    return o >>> 0 < this.lastSize
      ? this.lastView.getUint8(o)
      : this.region(address, 1).getUint8(this.offset(address));
  }

  getU16(address: number): number {
    const o = (address >>> 0) - this.lastBase;
    return o >>> 0 <= this.lastSize - 2
      ? this.lastView.getUint16(o, true)
      : this.region(address, 2).getUint16(this.offset(address), true);
  }

  getU32(address: number): number {
    const o = (address >>> 0) - this.lastBase;
    return o >>> 0 <= this.lastSize - 4
      ? this.lastView.getUint32(o, true)
      : this.region(address, 4).getUint32(this.offset(address), true);
  }

  getU64(address: number): bigint {
    return this.region(address, 8).getBigUint64(this.offset(address), true);
  }

  /** Reads a double (the caller handles NaN bit patterns: see f64 helpers). */
  getF64(address: number): number {
    const o = (address >>> 0) - this.lastBase;
    return o >>> 0 <= this.lastSize - 8
      ? this.lastView.getFloat64(o, true)
      : this.region(address, 8).getFloat64(this.offset(address), true);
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

  /** Offset of `address` in the recent block (after `region`). */
  private offset(address: number): number {
    return (address >>> 0) - this.lastBase;
  }

  private setLast(region: Region): void {
    this.last = region;
    this.lastBase = region.base;
    this.lastSize = region.size;
    this.lastView = region.view;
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
