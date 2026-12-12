// The soft-float fast paths must give the same bits as the literal float.c port.
// KF_RUNS (default 200000) sets the number of operand pairs per operation and category.
import { describe, expect, it } from "vitest";

import {
  kfAdd,
  kfAddLiteral,
  kfDiv,
  kfDivLiteral,
  kfMul,
  kfMulLiteral,
  kfSqr,
  kfSqrLiteral,
  kfSub,
  kfSubLiteral,
} from "./kfloat.ts";

const RUNS = Number(process.env["KF_RUNS"] ?? 200_000);

/** mulberry32 */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const mk = (s: number, e: number, f: number): number => ((s << 31) | (e << 23) | f) >>> 0;
const hex = (v: number): string => "0x" + (v >>> 0).toString(16).padStart(8, "0");

type Pair = (rand: () => number) => [number, number];

const fraction = (rand: () => number): number => {
  const r = rand();
  // Mostly random, sometimes few bits set (exact ties are likelier then).
  return r & 1 ? rand() & 0x7fffff : rand() & 0x7fffff & ~((1 << (rand() % 23)) - 1);
};

/** Zeros, denormal and normal limits, ones, infinities and NaNs of both signs. */
const SPECIALS = [
  0x00000000, 0x00000001, 0x007fffff, 0x00800000, 0x3f800000, 0x7f7fffff, 0x7f800000, 0x7f800001,
  0x7fbfffff, 0x7fc00000, 0x7fffffff,
].flatMap((v) => [v, (v | 0x80000000) >>> 0]);

/** FNV-1a: a distinct seed for every operation and category. */
const seedOf = (s: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
};

const categories: Record<string, Pair> = {
  "special values": (rand) => [
    SPECIALS[rand() % SPECIALS.length] ?? 0,
    SPECIALS[rand() % SPECIALS.length] ?? 0,
  ],
  "any normal": (rand) => [
    mk(rand() & 1, 1 + (rand() % 254), rand() & 0x7fffff),
    mk(rand() & 1, 1 + (rand() % 254), rand() & 0x7fffff),
  ],
  "close exponents": (rand) => {
    const e = 10 + (rand() % 234);
    return [
      mk(rand() & 1, e, fraction(rand)),
      mk(rand() & 1, Math.min(254, Math.max(1, e + (rand() % 11) - 5)), fraction(rand)),
    ];
  },
  "exponent gap 2..40": (rand) => {
    const e = 50 + (rand() % 150);
    const gap = 2 + (rand() % 39);
    return [mk(rand() & 1, e, fraction(rand)), mk(rand() & 1, e - gap, fraction(rand))];
  },
  "near overflow/underflow": (rand) => {
    const big = rand() & 1;
    const e1 = big ? 200 + (rand() % 55) : 1 + (rand() % 60);
    const e2 = big ? 100 + (rand() % 100) : 60 + (rand() % 100);
    const [x, y] = [
      mk(rand() & 1, e1, fraction(rand)),
      mk(rand() & 1, Math.min(254, e2), fraction(rand)),
    ];
    return rand() & 1 ? [x, y] : [y, x];
  },
};

const ops: [string, (a: number, b: number) => number, (a: number, b: number) => number][] = [
  ["kfAdd", kfAdd, kfAddLiteral],
  ["kfSub", kfSub, kfSubLiteral],
  ["kfMul", kfMul, kfMulLiteral],
  ["kfDiv", kfDiv, kfDivLiteral],
  ["kfSqr", (a) => kfSqr(a), (a) => kfSqrLiteral(a)],
];

describe("soft-float fast paths match the literal port", () => {
  for (const [name, fast, literal] of ops) {
    for (const [category, pair] of Object.entries(categories)) {
      it(`${name}: ${category}`, () => {
        const rand = prng(seedOf(`${name}/${category}`));
        for (let i = 0; i < RUNS; i++) {
          const [a, b] = pair(rand);
          const got = fast(a, b);
          const want = literal(a, b);
          if (got !== want) {
            expect(`${name}(${hex(a)}, ${hex(b)}) = ${hex(got)}`).toBe(
              `${name}(${hex(a)}, ${hex(b)}) = ${hex(want)}`,
            );
          }
        }
      });
    }
  }
});
