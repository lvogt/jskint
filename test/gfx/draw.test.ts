// Differential tests: PointBMB, LineBMB, RectBMB, OvalBMB, RectGradientBMB against the
// original C (see test/gfx/diff.ts).
import fc from "fast-check";
import { describe, it } from "vitest";

import { lineBMB, ovalBMB, pointBMB, rectBMB, rectGradientBMB } from "../../src/core/gfx/draw.ts";
import { createRefGfx } from "../reference/ref-gfx.ts";
import { bmIdx, bmSpecArb, fuzz, worldArb } from "./diff.ts";

const r = createRefGfx();

const coord = fc.integer({ min: -20, max: 60 });
/** Colours: any DWORD, the "none" marker 0xFFFFFFFF, or a plain 24 bit colour. */
export const colorArb = fc.oneof(
  { arbitrary: fc.integer({ min: 0, max: 0xffffff }), weight: 4 },
  { arbitrary: fc.integer({ min: 0, max: 0xffffffff }), weight: 1 },
  { arbitrary: fc.constant(0xffffffff), weight: 1 },
);
const world1 = worldArb(fc.array(bmSpecArb(), { minLength: 1, maxLength: 2 }));

describe.skipIf(!r)("drawing primitives vs. reference", () => {
  if (!r) return;

  it("PointBMB", () => {
    fuzz(
      r,
      "PointBMB",
      world1,
      (w) => fc.tuple(bmIdx(w.bms.length), coord, coord, colorArb),
      ([i, x, y, c]) => ({
        ts: (s) => {
          pointBMB(s.g, s.ts(i), x, y, c);
        },
        ref: (s) => {
          r.x.point(s.ref(i), x, y, c);
        },
      }),
    );
  });

  it("LineBMB", () => {
    const endpoint = fc.oneof(
      fc.tuple(coord, coord, coord, coord),
      // vertical, horizontal, single point
      fc.tuple(coord, coord, coord, coord).map(([a, b, , d]) => [a, b, a, d] as const),
      fc.tuple(coord, coord, coord, coord).map(([a, b, c]) => [a, b, c, b] as const),
      fc.tuple(coord, coord).map(([a, b]) => [a, b, a, b] as const),
    );
    fuzz(
      r,
      "LineBMB",
      world1,
      (w) => fc.tuple(bmIdx(w.bms.length), endpoint, colorArb),
      ([i, [x1, y1, x2, y2], c]) => ({
        ts: (s) => {
          lineBMB(s.g, s.ts(i), x1, y1, x2, y2, c);
        },
        ref: (s) => {
          r.x.line(s.ref(i), x1, y1, x2, y2, c);
        },
      }),
    );
  });

  it("RectBMB", () => {
    fuzz(
      r,
      "RectBMB",
      world1,
      (w) => fc.tuple(bmIdx(w.bms.length), coord, coord, coord, coord, colorArb, colorArb),
      ([i, x1, y1, x2, y2, fill, edge]) => ({
        ts: (s) => {
          rectBMB(s.g, s.ts(i), x1, y1, x2, y2, fill, edge);
        },
        ref: (s) => {
          r.x.rect(s.ref(i), x1, y1, x2, y2, fill, edge);
        },
      }),
    );
  });

  it("OvalBMB", () => {
    fuzz(
      r,
      "OvalBMB",
      world1,
      (w) => fc.tuple(bmIdx(w.bms.length), coord, coord, coord, coord, colorArb, colorArb),
      ([i, x1, y1, x2, y2, fill, edge]) => ({
        ts: (s) => {
          ovalBMB(s.g, s.ts(i), x1, y1, x2, y2, fill, edge);
        },
        ref: (s) => {
          r.x.oval(s.ref(i), x1, y1, x2, y2, fill, edge);
        },
      }),
    );
  });

  it("RectGradientBMB", () => {
    const size = fc.integer({ min: -45, max: 45 });
    fuzz(
      r,
      "RectGradientBMB",
      world1,
      (w) =>
        fc.tuple(bmIdx(w.bms.length), coord, coord, size, size, fc.integer({ min: 0, max: 255 })),
      ([i, x, y, wo, ho, hue]) => ({
        ts: (s) => {
          rectGradientBMB(s.g, s.ts(i), x, y, wo, ho, hue);
        },
        ref: (s) => {
          r.x.gradient(s.ref(i), x, y, wo, ho, hue);
        },
      }),
    );
  });
});
