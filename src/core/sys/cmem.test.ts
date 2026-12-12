import { describe, expect, it } from "vitest";

import { AddressSpace, MemoryFault } from "../address-space.ts";
import { KMemory } from "../memory.ts";
import { memcmp, memmove, memset, strcat, strcmp, strcpy, stricmp } from "./cmem.ts";

function setup() {
  const space = new AddressSpace();
  const a = space.map(new KMemory(16));
  const b = space.map(new KMemory(16));
  return { space, a, b };
}

describe("C string and memory functions", () => {
  it("memmove copies overlapping ranges in both directions and between blocks", () => {
    const { space, a, b } = setup();
    space.setBytes(a, Uint8Array.of(1, 2, 3, 4, 5));
    memmove(space, a + 1, a, 4); // forward overlap (memcpy too: msvcrt)
    expect([...space.getBytes(a, 5)]).toEqual([1, 1, 2, 3, 4]);
    memmove(space, a, a + 1, 4); // backward overlap
    expect([...space.getBytes(a, 5)]).toEqual([1, 2, 3, 4, 4]);
    memmove(space, b + 14, a, 2);
    expect([...space.getBytes(b + 14, 2)]).toEqual([1, 2]);
    memmove(space, 0, 0, 0); // n = 0 touches nothing
  });

  it("checks whole ranges before writing", () => {
    const { space, a, b } = setup();
    space.setBytes(b + 12, Uint8Array.of(9, 9, 9, 9));
    expect(() => {
      memmove(space, b + 12, a, 5);
    }).toThrow(MemoryFault);
    expect(() => {
      memset(space, b + 12, 0, 5);
    }).toThrow(MemoryFault);
    expect([...space.getBytes(b + 12, 4)]).toEqual([9, 9, 9, 9]);
    memset(space, b + 12, 0x1ff, 4);
    expect([...space.getBytes(b + 12, 4)]).toEqual([0xff, 0xff, 0xff, 0xff]);
  });

  it("strcpy and strcat copy through the NUL; the source must end in its block", () => {
    const { space, a, b } = setup();
    space.setCString(a, "abc");
    space.setCString(b, "xy");
    strcat(space, b, a);
    expect(space.getCString(b)).toBe("xyabc");
    strcpy(space, b + 1, b); // overlapping: moved like memmove
    expect(space.getCString(b)).toBe("xxyabc");
    expect(() => {
      strcat(space, b + 10, b); // b + 10 is "": "xxyabc" + NUL would need b + 10 ... b + 16
    }).toThrow(MemoryFault);
    expect(space.getU8(b + 10)).toBe(0); // nothing written
    strcat(space, b + 9, b + 3); // "abc" + NUL fits exactly
    expect(space.getCString(b + 9)).toBe("abc");
    space.setBytes(a, new Uint8Array(16).fill(0x41)); // no NUL in the block
    expect(() => {
      strcpy(space, b, a);
    }).toThrow(MemoryFault);
  });

  it("strcmp gives -1, 0, 1, _stricmp f - l, on unsigned bytes; _stricmp folds only A-Z", () => {
    const { space, a, b } = setup();
    const cmp = (f: typeof strcmp, x: string, y: string): number => {
      space.setCString(a, x);
      space.setCString(b, y);
      return f(space, a, b);
    };
    expect(cmp(strcmp, "abc", "abc")).toBe(0);
    expect(cmp(strcmp, "abc", "abd")).toBe(-1);
    expect(cmp(strcmp, "abc", "ab")).toBe(1);
    expect(cmp(strcmp, "\xe9", "a")).toBe(1); // unsigned
    expect(cmp(strcmp, "ABC", "abc")).toBe(-1);
    expect(cmp(stricmp, "ABC", "abc")).toBe(0);
    expect(cmp(stricmp, "abc", "ABE")).toBe(-2); // 'c' - 'e'
    expect(cmp(stricmp, "ab", "AB\xff")).toBe(-0xff);
    expect(cmp(stricmp, "[", "a")).toBe(0x5b - 0x61); // no folding of '['
    expect(cmp(stricmp, "\xc9", "\xe9")).toBe(0xc9 - 0xe9); // not folded in the "C" locale
  });

  it("comparisons read only up to the first difference", () => {
    const { space, a, b } = setup();
    space.setBytes(a, new Uint8Array(16).fill(0x41)); // unterminated
    space.setCString(b, "AB");
    expect(strcmp(space, a, b)).toBe(-1); // stops at index 1
    space.setBytes(b, new Uint8Array(16).fill(0x41));
    expect(() => strcmp(space, a, b)).toThrow(MemoryFault);
    expect(memcmp(space, a, b, 16)).toBe(0);
    expect(() => memcmp(space, a, b, 17)).toThrow(MemoryFault);
    space.setU8(b + 15, 0x40);
    expect(memcmp(space, a + 8, b + 8, 100)).toBe(1); // difference before the block end
    expect(memcmp(space, 0, 0, 0)).toBe(0);
  });
});
