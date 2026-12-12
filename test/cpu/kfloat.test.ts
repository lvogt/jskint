// Differential tests of the soft-float routines (float.c) against the reference (C -> wasm).
import fc from "fast-check";
import { describe, it } from "vitest";

import { kfAdd, kfDiv, kfMul, kfNeg, kfSqr, kfSub } from "../../src/core/cpu/kfloat.ts";
import { createRefCpu } from "../reference/ref-cpu.ts";

const RUNS = Number(process.env["FUZZ_RUNS"] ?? 20000);
const SEED = process.env["FUZZ_SEED"] ? Number(process.env["FUZZ_SEED"]) : undefined;
const hex = (v: number): string => "0x" + (v >>> 0).toString(16).padStart(8, "0");

const ref = createRefCpu()?.exports;

const word = fc.integer({ min: 0, max: 0xffffffff });
const sign = fc.integer({ min: 0, max: 1 });
const frac = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 0, max: 0x7fffff }) },
  fc.constantFrom(0, 1, 2, 3, 0x400000, 0x400001, 0x7fffff, 0x7ffffe, 0x200000, 0x000100),
  fc.integer({ min: 0, max: 22 }).map((k) => 1 << k),
);
const mk = (s: number, e: number, f: number): number => ((s << 31) | (e << 23) | f) >>> 0;

const SPECIALS = [
  0x00000000, 0x80000000, 0x7f800000, 0xff800000, 0x7fc00000, 0xffc00000, 0x7f800001, 0xff800001,
  0x7fbfffff, 0x7fffffff, 0xffffffff, 0x00000001, 0x80000001, 0x007fffff, 0x00800000, 0x7f7fffff,
  0xff7fffff, 0x3f800000, 0xbf800000, 0x40000000, 0x3f000000,
];
const specials = fc.constantFrom(...SPECIALS);
const exponent = fc.oneof(
  fc.integer({ min: 0, max: 255 }),
  fc.constantFrom(0, 1, 2, 126, 127, 128, 253, 254, 255),
);
const anyFloat = fc.oneof(
  { weight: 2, arbitrary: word },
  { weight: 2, arbitrary: specials },
  { weight: 3, arbitrary: fc.tuple(sign, exponent, frac).map(([s, e, f]) => mk(s, e, f)) },
  // denormals
  fc.tuple(sign, frac).map(([s, f]) => mk(s, 0, f)),
  // powers of two
  fc.tuple(sign, fc.integer({ min: 0, max: 254 })).map(([s, e]) => mk(s, e, 0)),
  // small integers
  fc.tuple(sign, fc.integer({ min: 0, max: 1000 })).map(([s, n]) => {
    const f = new Float32Array([n]);
    return ((new Uint32Array(f.buffer)[0] ?? 0) | (s << 31)) >>> 0;
  }),
  // NaNs with payloads
  fc.tuple(sign, fc.integer({ min: 1, max: 0x7fffff })).map(([s, f]) => mk(s, 255, f)),
);

/** (x, y) where y is x with a small perturbation (cancellation) or a near exponent. */
const near = fc
  .tuple(anyFloat, fc.integer({ min: -40, max: 40 }), sign, fc.integer({ min: -3, max: 3 }))
  .map(([x, df, flip, de]): [number, number] => {
    const e = Math.min(255, Math.max(0, ((x >>> 23) & 255) + de));
    const y = (((x & 0x807fffff) ^ (flip << 31)) & 0x807fffff) | (e << 23);
    return [x, ((y & 0xff800000) | (((y & 0x7fffff) + df) & 0x7fffff)) >>> 0];
  });
/** Large exponent differences and likely overflow/underflow pairs. */
const farExp = fc
  .tuple(sign, fc.integer({ min: 0, max: 255 }), frac, sign, fc.integer({ min: 0, max: 255 }), frac)
  .map(([s1, e1, f1, s2, e2, f2]): [number, number] => [mk(s1, e1, f1), mk(s2, e2, f2)]);
const extremes = fc
  .tuple(
    sign,
    fc.constantFrom(1, 2, 3, 64, 100, 126, 127, 128, 150, 190, 200, 253, 254),
    frac,
    sign,
    fc.constantFrom(1, 2, 3, 64, 100, 126, 127, 128, 150, 190, 200, 253, 254),
    frac,
  )
  .map(([s1, e1, f1, s2, e2, f2]): [number, number] => [mk(s1, e1, f1), mk(s2, e2, f2)]);

const pairs = fc.oneof(
  { weight: 3, arbitrary: fc.tuple(anyFloat, anyFloat) },
  { weight: 2, arbitrary: near },
  { weight: 2, arbitrary: farExp },
  { weight: 2, arbitrary: extremes },
  { weight: 1, arbitrary: fc.tuple(word, word) },
);

const run = (name: string, check: () => void): void => {
  it(name, check, 120000);
};

describe.skipIf(!ref)("soft-float vs. reference float.c", () => {
  if (!ref) return;
  const params = { numRuns: RUNS, ...(SEED !== undefined ? { seed: SEED } : {}) };

  const binary: [string, (a: number, b: number) => number, (a: number, b: number) => number][] = [
    ["kfAdd", kfAdd, (a, b) => ref.kfAdd(a, b)],
    ["kfSub", kfSub, (a, b) => ref.kfSub(a, b)],
    ["kfMul", kfMul, (a, b) => ref.kfMul(a, b)],
    ["kfDiv", kfDiv, (a, b) => ref.kfDiv(a, b)],
  ];
  for (const [name, ts, c] of binary) {
    run(name, () => {
      fc.assert(
        fc.property(pairs, ([a, b]) => {
          const got = ts(a, b) >>> 0;
          const want = c(a, b) >>> 0;
          if (got !== want) {
            throw new Error(`${name}(${hex(a)}, ${hex(b)}): ts ${hex(got)}, ref ${hex(want)}`);
          }
        }),
        params,
      );
    });
  }

  it("matches on every pair of special values", () => {
    for (const [name, ts, c] of binary) {
      for (const a of SPECIALS) {
        for (const b of SPECIALS) {
          const got = ts(a, b) >>> 0;
          const want = c(a, b) >>> 0;
          if (got !== want) {
            throw new Error(`${name}(${hex(a)}, ${hex(b)}): ts ${hex(got)}, ref ${hex(want)}`);
          }
        }
      }
    }
  });

  const unary: [string, (a: number) => number, (a: number) => number][] = [
    ["kfNeg", kfNeg, (a) => ref.kfNeg(a)],
    ["kfSqr", kfSqr, (a) => ref.kfSqr(a)],
  ];
  for (const [name, ts, c] of unary) {
    run(name, () => {
      fc.assert(
        fc.property(anyFloat, (a) => {
          const got = ts(a) >>> 0;
          const want = c(a) >>> 0;
          if (got !== want) {
            throw new Error(`${name}(${hex(a)}): ts ${hex(got)}, ref ${hex(want)}`);
          }
        }),
        params,
      );
    });
  }
});
