// Differential testing of the TypeScript graphics port against the original C (reference
// graphics module): both sides start from the same bitmaps and state, run the same drawing
// call, and must end with identical pixels, masks, line style and InvalidateScreen() calls.
// Cases where the reference traps (e.g. a float->int conversion out of range) are discarded.
import fc from "fast-check";
import { expect } from "vitest";

import { Bitmap } from "../../src/core/gfx/bitmap.ts";
import { Gfx, screenRect } from "../../src/core/gfx/gfx.ts";
import { prng } from "../cpu/differential.ts";
import type { BitmapData, RefGfx } from "../reference/ref-gfx.ts";

/** Number of random cases per test (FUZZ_RUNS env overrides). */
export const FUZZ_RUNS = Number(process.env["FUZZ_RUNS"] ?? 200);
const FUZZ_SEED = process.env["FUZZ_SEED"] ? Number(process.env["FUZZ_SEED"]) : undefined;

/** A bitmap to build on both sides. `seed` fills the pixels and the mask. */
export interface BmSpec {
  w: number;
  h: number;
  orient: number;
  seed: number;
  /** Which mask the bitmap has: none, or a random one. */
  mask: boolean;
  /** SYS_CLIP arguments; null leaves the clip at the full size. */
  clip: [number, number, number, number] | null;
  /** How many distinct colour values the pixels use (small = many equal pixels / masks). */
  palette: number;
}

export interface World {
  bms: BmSpec[];
  /** Index of the bitmap that is kBuf (the screen). */
  screen: number;
  alphaD: number;
  lineStyle: number;
  textColor: number;
  backColor: number;
  font: number;
}

export function bitmapData(spec: BmSpec): BitmapData {
  const bm = new Bitmap(spec.w, spec.h);
  const rand = prng(spec.seed);
  const palette = [0x00, 0x80, 0x81, 0xff, ...Array.from({ length: 8 }, () => rand() & 0xff)];
  const n = Math.max(1, spec.palette);
  for (let i = 0; i < bm.bits.length; i++) {
    bm.bits[i] = palette[rand() % n] ?? 0;
  }
  if (spec.mask) {
    const and = new Uint8Array(spec.w * spec.h);
    const density = 1 + (rand() % 7);
    for (let i = 0; i < and.length; i++) and[i] = rand() % 8 < density ? 255 : 0;
    bm.and = and;
  }
  bm.setOrient(spec.orient);
  if (spec.clip) bm.setClip(...spec.clip);
  return {
    physW: bm.physW,
    physH: bm.physH,
    linelen: bm.linelen,
    orient: bm.orient,
    logW: bm.logW,
    logH: bm.logH,
    clip: [bm.clipX1, bm.clipY1, bm.clipX2, bm.clipY2],
    bits: bm.bits,
    and: bm.and,
  };
}

export function toBitmap(d: BitmapData): Bitmap {
  const bm = new Bitmap(d.physW, d.physH);
  bm.bits.set(d.bits);
  bm.and = d.and ? d.and.slice() : null;
  bm.orient = d.orient;
  bm.logW = d.logW;
  bm.logH = d.logH;
  [bm.clipX1, bm.clipY1, bm.clipX2, bm.clipY2] = d.clip;
  return bm;
}

export const bmSpecArb = (
  opts: { maxDim?: number; mask?: boolean | undefined; orient?: number | undefined } = {},
): fc.Arbitrary<BmSpec> =>
  fc.record({
    w: fc.integer({ min: 1, max: opts.maxDim ?? 40 }),
    h: fc.integer({ min: 1, max: opts.maxDim ?? 40 }),
    orient: opts.orient === undefined ? fc.integer({ min: 0, max: 7 }) : fc.constant(opts.orient),
    seed: fc.integer({ min: 0, max: 0xffffffff }),
    mask: opts.mask === undefined ? fc.boolean() : fc.constant(opts.mask),
    clip: fc.option(
      fc.tuple(
        fc.integer({ min: -2, max: 30 }),
        fc.integer({ min: -2, max: 30 }),
        fc.integer({ min: 0, max: 45 }),
        fc.integer({ min: 0, max: 45 }),
      ),
      { freq: 3, nil: null },
    ),
    palette: fc.integer({ min: 1, max: 12 }),
  });

export const worldArb = (
  bms: fc.Arbitrary<BmSpec[]>,
  extra: { alpha?: boolean } = {},
): fc.Arbitrary<World> =>
  bms.chain((list) =>
    fc.record({
      bms: fc.constant(list),
      screen: fc.integer({ min: 0, max: list.length - 1 }),
      alphaD:
        extra.alpha === false
          ? fc.constant(0)
          : fc.oneof(
              { arbitrary: fc.constant(0), weight: 2 },
              // SYS_ALPHABLEND, the only setter, takes a BYTE: 255 keeps the destination only.
              { arbitrary: fc.integer({ min: 1, max: 255 }), weight: 2 },
              { arbitrary: fc.constantFrom(1, 254, 255), weight: 1 },
            ),
      lineStyle: fc.oneof(
        fc.constant(0xffffffff),
        fc.integer({ min: 0, max: 0xffffffff }),
        fc.constantFrom(0xf0f0f0f0, 0xaaaaaaaa, 0x80000000),
      ),
      textColor: fc.integer({ min: 0, max: 0xffffffff }),
      backColor: fc.oneof(fc.constant(0xffffffff), fc.integer({ min: 0, max: 0xffffffff })),
      font: fc.constant(0),
    }),
  );

/** Handle choice: index into the world's bitmaps, or -1 for the NULL handle (screen). */
export const bmIdx = (n: number): fc.Arbitrary<number> =>
  fc.oneof(
    { arbitrary: fc.integer({ min: 0, max: n - 1 }), weight: 6 },
    { arbitrary: fc.constant(-1), weight: 1 },
  );

export interface Sides {
  /** TypeScript side: the bitmap for an index (null for -1). */
  ts(i: number): Bitmap | null;
  /** Reference side: the PBMB for an index (0 for -1). */
  ref(i: number): number;
  g: Gfx;
  r: RefGfx;
}

export interface FuzzStats {
  valid: number;
  discarded: number;
}

function firstDiff(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) return i;
  return -1;
}

/** One drawing call as made on each implementation. */
export interface Op {
  ts(s: Sides): void;
  ref(s: Sides): void;
}

function compareBitmaps(world: World, r: RefGfx, handles: number[], bms: Bitmap[]): void {
  bms.forEach((bm, i) => {
    const ref = r.readBitmap(handles[i] ?? 0);
    expect(ref, `bitmap ${i} missing`).not.toBeNull();
    if (!ref) return;
    const d = firstDiff(bm.bits, ref.bits);
    if (d >= 0) {
      const y = Math.floor(d / bm.linelen);
      const x = Math.floor((d % bm.linelen) / 3);
      throw new Error(
        `bitmap ${i} (orient ${bm.orient}, ${bm.physW}x${bm.physH}) differs at byte ${d} ` +
          `(phys x=${x} y=${y} channel ${d % 3}): ts=${bm.bits[d]} ref=${ref.bits[d]}\n` +
          `world: ${JSON.stringify(world)}`,
      );
    }
    expect(bm.and === null ? null : Array.from(bm.and), `mask of bitmap ${i}`).toEqual(
      ref.and === null ? null : Array.from(ref.and),
    );
    expect([bm.orient, bm.logW, bm.logH, bm.clipX1, bm.clipY1, bm.clipX2, bm.clipY2]).toEqual([
      ref.orient,
      ref.logW,
      ref.logH,
      ref.clip[0],
      ref.clip[1],
      ref.clip[2],
      ref.clip[3],
    ]);
  });
}

/**
 * Runs `op` on both implementations from the same initial world and compares pixels, masks,
 * line style and invalidated rectangles. Returns false if the reference trapped (discard).
 * `setup` configures extra state on both sides (fonts).
 */
export function runDifferential(
  r: RefGfx,
  world: World,
  op: Op,
  setup?: (g: Gfx, r: RefGfx) => void,
): boolean {
  r.reset();
  const data = world.bms.map(bitmapData);
  const handles = data.map((d) => r.createBitmap(d));
  const bms = data.map(toBitmap);
  r.setState(
    handles[world.screen] ?? 0,
    world.alphaD,
    world.lineStyle,
    world.textColor,
    world.backColor,
    world.font,
  );
  const g = new Gfx();
  g.kBuf = bms[world.screen] ?? null;
  g.setAlphaBlend(world.alphaD);
  g.lineStyle = world.lineStyle >>> 0;
  g.curTextColor = world.textColor >>> 0;
  g.curBackColor = world.backColor >>> 0;
  g.curFont = world.font;
  const invalidations: number[][] = [];
  g.onInvalidate = (x1, y1, x2, y2) => invalidations.push([x1, y1, x2, y2]);
  setup?.(g, r);
  const sides: Sides = {
    ts: (i) => (i < 0 ? null : (bms[i] ?? null)),
    ref: (i) => (i < 0 ? 0 : (handles[i] ?? 0)),
    g,
    r,
  };

  // The reference runs first: if it traps (a wasm RuntimeError), the case is discarded.
  try {
    op.ref(sides);
  } catch (e) {
    if (e instanceof WebAssembly.RuntimeError) {
      r.recover();
      return false;
    }
    throw e;
  }
  op.ts(sides);
  compareBitmaps(world, r, handles, bms);
  expect(g.lineStyle, "LineStyle").toBe(r.x.getLineStyle() >>> 0);
  // The harness logs InvalidateScreen()'s arguments; the port reports InvalidateRect()'s.
  const screen = g.kBuf;
  const expected = screen
    ? r
        .invalidations()
        .map(([x1 = 0, y1 = 0, x2 = 0, y2 = 0]) => screenRect(screen, x1, y1, x2, y2))
    : [];
  expect(invalidations, "InvalidateScreen calls").toEqual(expected);
  return true;
}

/**
 * Fuzzes `op` over random worlds and parameters. Batches are repeated until at least 10% of
 * FUZZ_RUNS cases were compared; a test fails if none could be.
 */
export function fuzz<P>(
  r: RefGfx,
  label: string,
  worldArbitrary: fc.Arbitrary<World>,
  paramsArbitrary: (w: World) => fc.Arbitrary<P>,
  makeOp: (p: P, w: World) => Op,
  setup?: (g: Gfx, r: RefGfx) => void,
): void {
  const stats: FuzzStats = { valid: 0, discarded: 0 };
  const arb = worldArbitrary.chain((w) => paramsArbitrary(w).map((p) => ({ w, p })));
  const property = fc.property(arb, ({ w, p }) => {
    if (runDifferential(r, w, makeOp(p, w), setup)) stats.valid++;
    else stats.discarded++;
  });
  for (let batch = 0; batch < 20; batch++) {
    fc.assert(property, {
      numRuns: FUZZ_RUNS,
      ...(FUZZ_SEED === undefined ? {} : { seed: FUZZ_SEED + batch }),
    });
    if (stats.valid >= FUZZ_RUNS / 10) break;
  }
  if (process.env["FUZZ_STATS"]) {
    console.log(`${label}: ${stats.valid} compared, ${stats.discarded} discarded`);
  }
  expect(stats.valid, `all ${stats.discarded} generated cases trapped`).toBeGreaterThan(0);
}
