import { describe, expect, it } from "vitest";

import { AddressSpace, MemoryFault } from "./address-space.ts";
import { KMemory } from "./memory.ts";

const K64 = 0x10000;

function block(size: number): KMemory {
  const mem = new KMemory(size);
  mem.bytes.forEach((_, i) => (mem.bytes[i] = i & 0xff));
  return mem;
}

describe("AddressSpace", () => {
  it("maps blocks at the lowest free 64 KiB base above 0, a large one over several slots", () => {
    const space = new AddressSpace();
    expect(space.map(block(16))).toBe(K64);
    expect(space.map(block(K64 + 8))).toBe(2 * K64); // takes slots 2 and 3
    expect(space.map(block(0))).toBe(4 * K64); // an empty block still takes a slot
    expect(space.map(block(4), 8 * K64)).toBe(8 * K64);
    expect(space.map(block(4))).toBe(5 * K64);
    expect(() => space.map(block(4), 8 * K64)).toThrow(/not free/);
    expect(() => space.map(block(4), 0)).toThrow(/multiple of 64 KiB/);
    expect(() => space.map(block(4), K64 + 2)).toThrow(/multiple of 64 KiB/);
    expect(() => space.map(block(2 * K64), 0xffff0000)).toThrow(/not free/); // past 4 GiB
  });

  it("reads and writes little-endian values of every size", () => {
    const space = new AddressSpace();
    const base = space.map(new KMemory(64));
    space.setU8(base, 0x1ff);
    space.setU16(base + 2, 0x12345);
    space.setU32(base + 4, -1);
    space.setU64(base + 8, -2n);
    space.setF64(base + 16, 1.5);
    expect(space.getU8(base)).toBe(0xff);
    expect(space.getU16(base + 2)).toBe(0x2345);
    expect(space.getU32(base + 4)).toBe(0xffffffff);
    expect(space.getU64(base + 8)).toBe(0xfffffffffffffffen);
    expect(space.getF64(base + 16)).toBe(1.5);
    expect(space.getU32(base)).toBe(0x234500ff);
  });

  it("faults on unmapped addresses and on accesses that leave a block", () => {
    const space = new AddressSpace();
    const base = space.map(block(10));
    expect(space.getU16(base + 8)).toBe(0x0908);
    expect(() => space.getU16(base + 9)).toThrow(MemoryFault);
    expect(() => space.getU32(base + 8)).toThrow(MemoryFault);
    expect(() => space.getU64(base + 4)).toThrow(MemoryFault);
    expect(() => {
      space.setF64(base + 4, 0);
    }).toThrow(MemoryFault);
    expect(() => space.getU8(base + 10)).toThrow(MemoryFault); // rest of the slot is unmapped
    expect(() => space.getU8(base - 1)).toThrow(MemoryFault);
    expect(() => space.getU8(0)).toThrow(MemoryFault);
    const fault = (() => {
      try {
        space.getU32(base + 8);
      } catch (error) {
        return error;
      }
      return undefined;
    })();
    expect(fault).toBeInstanceOf(MemoryFault);
    expect(fault).toBeInstanceOf(RangeError); // differential tests discard faults by type
    expect(fault).toMatchObject({ address: base + 8, message: "Memory fault at 0x00010008" });
  });

  it("does not let an access run from one block into the next one", () => {
    const space = new AddressSpace();
    const a = space.map(block(K64));
    const b = space.map(block(16));
    expect(b).toBe(a + K64);
    expect(space.getU8(a + K64 - 1)).toBe(0xff);
    expect(space.getU8(b)).toBe(0);
    expect(() => space.getU32(a + K64 - 2)).toThrow(MemoryFault);
    expect(() => {
      space.setU16(a + K64 - 1, 0);
    }).toThrow(MemoryFault);
  });

  it("finds a block spanning several slots from any of them", () => {
    const space = new AddressSpace();
    const base = space.map(block(K64 + 0x100));
    expect(space.getU32(base + K64 - 2)).toBe(0x0100fffe); // straddles the slot boundary
    expect(space.getU8(base + K64 + 0xff)).toBe(0xff);
    expect(() => space.getU8(base + K64 + 0x100)).toThrow(MemoryFault);
  });

  it("wraps addresses to 32 bits", () => {
    const space = new AddressSpace();
    const top = space.map(block(K64), 0xffff0000);
    expect(space.getU32(-4)).toBe(0xfffefdfc);
    expect(space.getU8(top + 0xffff)).toBe(0xff);
    expect(space.getU8(0x1_0000_0000 - 1)).toBe(0xff);
    expect(() => space.getU16(-1)).toThrow(MemoryFault); // no wrap into address 0
    space.setU8(-1, 7);
    expect(space.getU8(0xffffffff)).toBe(7);
  });

  it("stops using a block's cached view once it is unmapped", () => {
    const space = new AddressSpace();
    const base = space.map(block(16));
    expect(space.getU8(base + 3)).toBe(3); // now the recently used block
    space.unmap(base);
    expect(() => space.getU8(base + 3)).toThrow(MemoryFault);
    expect(() => {
      space.setU32(base, 0);
    }).toThrow(MemoryFault);
    expect(() => {
      space.unmap(base);
    }).toThrow(/No block mapped/);
    const other = space.map(block(32)); // reuses the slot
    expect(other).toBe(base);
    expect(space.getU8(base + 20)).toBe(20);
  });

  it("unmaps every slot of a large block and only that block", () => {
    const space = new AddressSpace();
    const big = space.map(block(2 * K64 + 1));
    const next = space.map(block(4));
    expect(() => {
      space.unmap(big + K64);
    }).toThrow(/No block mapped/); // not the base
    space.unmap(big);
    expect(() => space.getU8(big + 2 * K64)).toThrow(MemoryFault);
    expect(space.getU8(next + 3)).toBe(3);
    expect(space.map(block(3 * K64))).toBe(big);
  });

  it("locates ranges inside one block and makes it the current view", () => {
    const space = new AddressSpace();
    const a = space.map(block(16));
    const b = space.map(block(32));
    expect(space.locate(b + 4, 28)).toBe(4);
    expect(space.view.getUint8(4)).toBe(4);
    expect(space.view.byteLength).toBe(32);
    expect(space.locate(a, 16)).toBe(0);
    expect(space.view.byteLength).toBe(16);
    expect(space.locate(a + 1, 16)).toBe(-1);
    expect(space.locate(a + 16, 1)).toBe(-1);
    expect(space.locate(0, 0)).toBe(-1);
    expect(space.locate(b + 32, 0)).toBe(32); // empty range at the end
  });
});
