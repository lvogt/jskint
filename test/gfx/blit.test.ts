// Differential tests: BltBMB, StretchBMB, CompressBMB, GrayBMB, ColorizeBMB against the
// original C (see test/gfx/diff.ts). Source rectangles may reach outside the source bitmap:
// the original then reads neighbouring memory, which the harness fills with zeros (guard
// zones), like the TypeScript port's out-of-range reads.
import fc from "fast-check";
import { describe, it } from "vitest";

import { bltBMB, compressBMB, stretchBMB } from "../../src/core/gfx/blit.ts";
import { colorizeBMB, grayBMB } from "../../src/core/gfx/color.ts";
import { createRefGfx } from "../reference/ref-gfx.ts";
import { bmIdx, bmSpecArb, fuzz, worldArb } from "./diff.ts";

const r = createRefGfx();

const coord = fc.integer({ min: -20, max: 60 });
const size = fc.integer({ min: -3, max: 50 });
const posSize = fc.integer({ min: 1, max: 60 });
const flag = fc.integer({ min: 0, max: 1 });
const world2 = worldArb(fc.array(bmSpecArb(), { minLength: 1, maxLength: 3 }));

describe.skipIf(!r)("bitmap transfer and colour functions vs. reference", () => {
  if (!r) return;

  it("BltBMB", () => {
    fuzz(
      r,
      "BltBMB",
      world2,
      (w) =>
        fc.tuple(
          bmIdx(w.bms.length),
          bmIdx(w.bms.length),
          fc.tuple(coord, coord, coord, coord),
          fc.tuple(size, size),
          flag,
          flag,
        ),
      ([d, s, [xd, yd, xs, ys], [ws, hs], masked, invert]) => ({
        ts: (x) => {
          bltBMB(x.g, x.ts(d), xd, yd, x.ts(s), xs, ys, ws, hs, masked, invert);
        },
        ref: (x) => {
          r.x.blt(x.ref(d), xd, yd, x.ref(s), xs, ys, ws, hs, masked, invert);
        },
      }),
    );
  });

  it("StretchBMB", () => {
    fuzz(
      r,
      "StretchBMB",
      world2,
      (w) =>
        fc.tuple(
          bmIdx(w.bms.length),
          bmIdx(w.bms.length),
          fc.tuple(coord, coord, coord, coord),
          // SYS_STRETCHBM passes a negative source width to CompressBMB; the other sizes may
          // be negative. With both heights negative the original loops ~2^32 times (the port
          // throws, see the unit tests), so the reference can't run those.
          fc.tuple(size, size, posSize, size).filter(([, hd, , hs]) => hd >= 0 || hs >= 0),
          flag,
        ),
      ([d, s, [xd, yd, xs, ys], [wd, hd, ws, hs], masked]) => ({
        ts: (x) => {
          stretchBMB(x.g, x.ts(d), xd, yd, wd, hd, x.ts(s), xs, ys, ws, hs, masked);
        },
        ref: (x) => {
          r.x.stretch(x.ref(d), xd, yd, wd, hd, x.ref(s), xs, ys, ws, hs, masked);
        },
      }),
    );
  });

  it("CompressBMB", () => {
    const dim = fc.integer({ min: 1, max: 45 });
    fuzz(
      r,
      "CompressBMB",
      world2,
      (w) =>
        fc.tuple(
          bmIdx(w.bms.length),
          bmIdx(w.bms.length),
          fc.tuple(
            coord,
            coord,
            fc.integer({ min: -5, max: 30 }),
            fc.integer({ min: -5, max: 30 }),
          ),
          fc.tuple(dim, dim, dim, dim),
          flag,
        ),
      ([d, s, [xd, yd, xs, ys], [wd, hd, ws, hs], masked]) => ({
        ts: (x) => {
          compressBMB(x.g, x.ts(d), xd, yd, wd, hd, x.ts(s), xs, ys, ws, hs, masked);
        },
        ref: (x) => {
          r.x.compress(x.ref(d), xd, yd, wd, hd, x.ref(s), xs, ys, ws, hs, masked);
        },
      }),
    );
  });

  it("GrayBMB", () => {
    const adj = fc.integer({ min: -255, max: 255 });
    fuzz(
      r,
      "GrayBMB",
      world2,
      (w) => fc.tuple(bmIdx(w.bms.length), coord, coord, size, size, adj, adj),
      ([i, x, y, w, h, light, contrast]) => ({
        ts: (s) => {
          grayBMB(s.g, s.ts(i), x, y, w, h, light, contrast);
        },
        ref: (s) => {
          r.x.gray(s.ref(i), x, y, w, h, light, contrast);
        },
      }),
    );
  });

  it("ColorizeBMB", () => {
    const adj = fc.integer({ min: -255, max: 255 });
    const hue = fc.integer({ min: -2, max: 300 });
    fuzz(
      r,
      "ColorizeBMB",
      world2,
      (w) => fc.tuple(bmIdx(w.bms.length), coord, coord, size, size, hue, hue, adj, adj),
      ([i, x, y, w, h, hu, sa, light, contrast]) => ({
        ts: (s) => {
          colorizeBMB(s.g, s.ts(i), x, y, w, h, hu, sa, light, contrast);
        },
        ref: (s) => {
          r.x.colorize(s.ref(i), x, y, w, h, hu, sa, light, contrast);
        },
      }),
    );
  });
});
