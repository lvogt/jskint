import { describe, expect, it } from "vitest";

import {
  F_ADD as add,
  F_DIV as div,
  F_MUL as mul,
  f32Arith,
  f32BitsToF64Bits,
  f64Arith,
  f64BitsToF32Bits,
  isNaNHiLo,
  truncToI32Bits,
  truncToI64Bits,
} from "./bits.ts";

// Expected values follow the x86 SSE rules (Intel SDM vol. 1, 4.8.3.5 "Operating on SNaNs and
// QNaNs"); the differential tests can't check NaN bits exactly (see DiffOptions.nanEquivalent).

describe("f32Arith", () => {
  it("computes ordinary results rounded to float", () => {
    expect(f32Arith(0x3f800000, 0x40000000, add)).toBe(0x40400000); // 1 + 2 = 3
    expect(f32Arith(0x3f800000, 0x40400000, div)).toBe(0x3eaaaaab); // 1/3
    expect(f32Arith(0x7f7fffff, 0x7f7fffff, add)).toBe(0x7f800000); // overflow to +inf
  });

  it("gives the negative default NaN for invalid operations", () => {
    expect(f32Arith(0x7f800000, 0xff800000, add)).toBe(0xffc00000); // inf + -inf
    expect(f32Arith(0x00000000, 0x7f800000, mul)).toBe(0xffc00000); // 0 * inf
    expect(f32Arith(0x00000000, 0x80000000, div)).toBe(0xffc00000); // 0 / -0
  });

  it("returns a NaN operand quieted, the first one if both are NaN", () => {
    expect(f32Arith(0x7fc12345, 0x3f800000, add)).toBe(0x7fc12345);
    expect(f32Arith(0x3f800000, 0xff812345, add)).toBe(0xffc12345); // SNaN quieted
    expect(f32Arith(0x7f812345, 0xffc54321, mul)).toBe(0x7fc12345);
  });
});

describe("f64Arith", () => {
  it("computes ordinary results", () => {
    expect(f64Arith(0x3ff0000000000000n, 0x4000000000000000n, add)).toBe(0x4008000000000000n);
  });

  it("gives the negative default NaN for invalid operations", () => {
    expect(f64Arith(0x7ff0000000000000n, 0xfff0000000000000n, add)).toBe(0xfff8000000000000n);
  });

  it("returns a NaN operand quieted, the first one if both are NaN", () => {
    expect(f64Arith(0x7ff0000000000001n, 0x7ff8000000000002n, add)).toBe(0x7ff8000000000001n);
    expect(f64Arith(0x3ff0000000000000n, 0xfff0000000000002n, mul)).toBe(0xfff8000000000002n);
  });
});

describe("float <-> double conversion", () => {
  it("converts ordinary values", () => {
    expect(f32BitsToF64Bits(0x3f800000)).toBe(0x3ff0000000000000n);
    expect(f64BitsToF32Bits(0x3ff0000000000000n)).toBe(0x3f800000);
    expect(f64BitsToF32Bits(0x7fefffffffffffffn)).toBe(0x7f800000); // DBL_MAX -> inf
  });

  it("keeps sign and payload of a NaN, quieted", () => {
    expect(f32BitsToF64Bits(0xff812345)).toBe(0xfff82468a0000000n);
    expect(f64BitsToF32Bits(0xfff82468a0000000n)).toBe(0xffc12345);
    expect(f64BitsToF32Bits(0x7ff0000000000001n)).toBe(0x7fc00000); // low payload bits lost
  });
});

describe("x86 float -> integer conversion", () => {
  it("truncates towards zero into 32 bits", () => {
    expect(truncToI32Bits(-1.9)).toBe(0xffffffff);
    expect(truncToI32Bits(-0)).toBe(0);
    expect(truncToI32Bits(2147483647.9)).toBe(0x7fffffff);
    expect(truncToI32Bits(-2147483648.9)).toBe(0x80000000);
  });

  it("gives the integer indefinite for NaN and out-of-range values", () => {
    for (const v of [NaN, Infinity, -Infinity, 2147483648, -2147483649, 1e20]) {
      expect(truncToI32Bits(v)).toBe(0x80000000);
    }
  });

  it("truncates towards zero into 64 bits", () => {
    expect(truncToI64Bits(-1.5)).toBe(0xffffffffffffffffn);
    expect(truncToI64Bits(2 ** 53 + 2)).toBe(2n ** 53n + 2n);
    expect(truncToI64Bits(-(2 ** 63))).toBe(0x8000000000000000n);
    expect(truncToI64Bits(2 ** 63 - 1024)).toBe(0x7ffffffffffffc00n); // largest double below
  });

  it("gives the 64-bit integer indefinite for NaN and out-of-range values", () => {
    for (const v of [NaN, Infinity, -Infinity, 2 ** 63, -(2 ** 64), 1e300]) {
      expect(truncToI64Bits(v)).toBe(0x8000000000000000n);
    }
  });
});

describe("isNaNHiLo (double as high and low DWORD)", () => {
  it.each([
    ["+infinity", 0x7ff00000, 0, false],
    ["-infinity", 0xfff00000, 0, false],
    ["lowest signalling NaN payload in the low DWORD", 0x7ff00000, 1, true],
    ["negative, payload bit 31 of the low DWORD", 0xfff00000, 0x80000000, true],
    ["payload in the high DWORD only", 0x7ff00001, 0, true],
    ["default quiet NaN", 0x7ff80000, 0, true],
    ["all ones", 0xffffffff, 0xffffffff, true],
    ["largest finite", 0x7fefffff, 0xffffffff, false],
    ["smallest denormal", 0x00000000, 1, false],
    ["-0", 0x80000000, 0, false],
  ])("%s", (_, hi, lo, nan) => {
    expect(isNaNHiLo(hi, lo)).toBe(nan);
  });
});
