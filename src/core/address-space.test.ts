import { describe, expect, it } from "vitest";

import {
  AddressSpace,
  latin1,
  MemoryFault,
  READ_SLACK_AFTER,
  READ_SLACK_BEFORE,
} from "./address-space.ts";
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

  it("faults on unmapped addresses, on writes that leave a block and far reads", () => {
    const space = new AddressSpace();
    const base = space.map(block(10));
    expect(space.getU16(base + 8)).toBe(0x0908);
    expect(() => {
      space.setU16(base + 9, 0);
    }).toThrow(MemoryFault);
    expect(() => {
      space.setF64(base + 4, 0);
    }).toThrow(MemoryFault);
    expect(() => {
      space.setU8(base - 1, 0);
    }).toThrow(MemoryFault);
    expect(() => space.getU8(base + 10 + READ_SLACK_AFTER)).toThrow(MemoryFault);
    expect(() => space.getU8(base - READ_SLACK_BEFORE - 1)).toThrow(MemoryFault);
    expect(() => space.getU8(0)).toThrow(MemoryFault);
    expect(() => space.getBytes(base + 8, 4)).toThrow(MemoryFault); // bulk reads stay strict
    const fault = (() => {
      try {
        space.getU32(base + 8 + READ_SLACK_AFTER);
      } catch (error) {
        return error;
      }
      return undefined;
    })();
    expect(fault).toBeInstanceOf(MemoryFault);
    expect(fault).toBeInstanceOf(RangeError); // differential tests discard faults by type
    expect(fault).toMatchObject({
      address: base + 8 + READ_SLACK_AFTER,
      message: "Memory fault at 0x00011008",
    });
  });

  it("reads 0 just before and after a block, like the heap around a C block", () => {
    const space = new AddressSpace();
    const base = space.map(block(10));
    expect(space.getU16(base + 9)).toBe(0x0009);
    expect(space.getU32(base + 8)).toBe(0x0908);
    expect(space.getU64(base + 4)).toBe(0x090807060504n);
    expect(space.getU8(base + 10)).toBe(0);
    expect(space.getU32(base + 9 + READ_SLACK_AFTER - 4)).toBe(0);
    expect(space.getU32(base - 1)).toBe(0x020100_00); // Sherlock 5.0: LD0 d,=0xFFFFFFFF
    expect(space.getU8(base - READ_SLACK_BEFORE)).toBe(0);
    expect(space.getF64(base - 8)).toBe(0);
    expect(space.getU8(base)).toBe(0); // the block is still read as it is
    expect(space.getU8(base + 9)).toBe(9);
    const seen: number[] = [];
    space.onSlackRead = (address) => seen.push(address);
    space.getU8(base + 9);
    space.getU16(base + 9);
    expect(seen).toEqual([base + 9]); // only reads that use the slack
  });

  it("does not let an access run from one block into the next one", () => {
    const space = new AddressSpace();
    const a = space.map(block(K64));
    const b = space.map(block(16));
    expect(b).toBe(a + K64);
    expect(space.getU8(a + K64 - 1)).toBe(0xff);
    expect(space.getU8(b)).toBe(0);
    expect(space.getU8(b + 1)).toBe(1);
    expect(space.getU32(a + K64 - 2)).toBe(0x0000fffe); // a's slack, not b's bytes
    expect(() => {
      space.setU16(a + K64 - 1, 0);
    }).toThrow(MemoryFault);
  });

  it("finds a block spanning several slots from any of them", () => {
    const space = new AddressSpace();
    const base = space.map(block(K64 + 0x100));
    expect(space.getU32(base + K64 - 2)).toBe(0x0100fffe); // straddles the slot boundary
    expect(space.getU8(base + K64 + 0xff)).toBe(0xff);
    expect(space.getU8(base + K64 + 0x100)).toBe(0); // slack
    expect(() => space.getU8(base + K64 + 0x100 + READ_SLACK_AFTER)).toThrow(MemoryFault);
  });

  it("wraps addresses to 32 bits", () => {
    const space = new AddressSpace();
    const top = space.map(block(K64), 0xffff0000);
    expect(space.getU32(-4)).toBe(0xfffefdfc);
    expect(space.getU8(top + 0xffff)).toBe(0xff);
    expect(space.getU8(0x1_0000_0000 - 1)).toBe(0xff);
    expect(space.getU16(-1)).toBe(0x00ff); // slack: address 0 itself is not mapped
    expect(() => space.getU8(0)).toThrow(MemoryFault);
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

  it("gives views and copies of byte ranges inside one block", () => {
    const space = new AddressSpace();
    const a = space.map(block(16));
    const view = space.bytes(a + 2, 3);
    expect([...view]).toEqual([2, 3, 4]);
    view[0] = 99; // a live view
    expect(space.getU8(a + 2)).toBe(99);
    const copy = space.getBytes(a + 2, 3);
    copy[0] = 1;
    expect(space.getU8(a + 2)).toBe(99);
    space.setBytes(a + 14, Uint8Array.of(7, 8));
    expect(space.getU16(a + 14)).toBe(0x0807);
    expect(space.bytes(0, 0).length).toBe(0); // length 0: no access, no fault
    expect(space.u8.length).toBe(16);
  });

  it("faults at the first address outside the block, before writing anything", () => {
    const space = new AddressSpace();
    const a = space.map(block(16));
    const faultAt = (f: () => unknown): number => {
      try {
        f();
      } catch (error) {
        if (error instanceof MemoryFault) return error.address;
        throw error;
      }
      throw new Error("no fault");
    };
    expect(faultAt(() => space.bytes(a + 10, 7))).toBe(a + 16);
    expect(faultAt(() => space.bytes(a + 20, 1))).toBe(a + 20); // unused rest of the slot
    expect(faultAt(() => space.bytes(0x50000, 1))).toBe(0x50000);
    expect(faultAt(() => space.bytes(a, 0x100000000 - 1))).toBe(a + 16);
    expect(
      faultAt(() => {
        space.setBytes(a + 15, Uint8Array.of(1, 2));
      }),
    ).toBe(a + 16);
    expect(space.getU8(a + 15)).toBe(15);
  });

  it("reads and writes C strings (Latin-1) that end inside their block", () => {
    const space = new AddressSpace();
    const a = space.map(new KMemory(8));
    space.setCString(a, "Ab\xe9");
    expect([...space.getBytes(a, 4)]).toEqual([0x41, 0x62, 0xe9, 0]);
    expect(space.strlen(a)).toBe(3);
    expect(space.strlen(a + 3)).toBe(0);
    expect(space.getCString(a + 1)).toBe("b\xe9");
    expect(() => {
      space.setCString(a + 5, "abc"); // the NUL would not fit
    }).toThrow(MemoryFault);
    expect(space.getU8(a + 5)).toBe(0);
    expect(() => {
      space.setCString(a, "\u0100");
    }).toThrow(RangeError);
    space.setBytes(a, Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8)); // no NUL left
    expect(() => space.strlen(a + 2)).toThrow(MemoryFault);
    expect(() => space.getCString(a)).toThrow(MemoryFault);
    expect(() => space.strlen(a + 8)).toThrow(MemoryFault);
  });

  it("decodes Latin-1 also for long byte strings", () => {
    const bytes = new Uint8Array(20000).map((_, i) => 0x20 + (i % 0xdf));
    const s = latin1(bytes);
    expect(s.length).toBe(20000);
    expect(s.charCodeAt(19999)).toBe(bytes[19999]);
  });
});
