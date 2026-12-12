// Unit tests for the parts that do not need the reference build (the differential tests in
// test/gfx cover the drawing code against the original C).
import { describe, expect, it } from "vitest";

import { Bitmap, BMO_90 } from "./bitmap.ts";
import { stretchBMB } from "./blit.ts";
import { colorizeBMB, hsl2rgb, rgb2hsl } from "./color.ts";
import { pointBMB, rectBMB } from "./draw.ts";
import { Gfx, GfxError, screenRect } from "./gfx.ts";

describe("Bitmap", () => {
  it("pads lines to whole DWORDs", () => {
    const bm = new Bitmap(5, 3);
    expect(bm.linelen).toBe(16);
    expect(bm.bits.length).toBe(48);
    expect([bm.clipX2, bm.clipY2]).toEqual([5, 3]);
  });

  it("swaps the logical size when rotated by 90 degrees (SYS_ORIENTBM)", () => {
    const bm = new Bitmap(8, 3);
    bm.setOrient(BMO_90);
    expect([bm.logW, bm.logH, bm.clipX2, bm.clipY2]).toEqual([3, 8, 3, 8]);
    bm.setOrient(5); // flipped 90: no further swap
    expect([bm.logW, bm.logH]).toEqual([3, 8]);
    bm.setOrient(0);
    expect([bm.logW, bm.logH]).toEqual([8, 3]);
  });

  it("clamps the clip rectangle (SYS_CLIP)", () => {
    const bm = new Bitmap(10, 10);
    bm.setClip(-3, 2, 20, 4);
    expect([bm.clipX1, bm.clipY1, bm.clipX2, bm.clipY2]).toEqual([0, 2, 10, 6]);
    bm.setClip(-1, 0, 0, 0);
    expect([bm.clipX1, bm.clipY1, bm.clipX2, bm.clipY2]).toEqual([0, 0, 10, 10]);
  });

  it("clamps the clip of a rotated bitmap to the physical size too, like the original", () => {
    const bm = new Bitmap(8, 3);
    bm.setOrient(BMO_90); // logical 3x8
    bm.setClip(0, 0, 100, 100);
    // C clamps x2/y2 to logW/logH and then to physW/physH: y2 = min(8, 3).
    expect([bm.clipX1, bm.clipY1, bm.clipX2, bm.clipY2]).toEqual([0, 0, 3, 3]);
    bm.setClip(-1, 0, 0, 0); // reset uses the logical size
    expect([bm.clipX2, bm.clipY2]).toEqual([3, 8]);
  });
});

describe("drawing", () => {
  it("stores pixels as B, G, R from 0x00BBGGRR colours", () => {
    const g = new Gfx();
    const bm = new Bitmap(4, 4);
    pointBMB(g, bm, 1, 2, 0x00332211);
    const o = 2 * bm.linelen + 3;
    expect(Array.from(bm.bits.subarray(o, o + 3))).toEqual([0x33, 0x22, 0x11]);
  });

  it("uses the screen bitmap for a null handle and reports invalidated rectangles", () => {
    const g = new Gfx();
    const screen = new Bitmap(10, 10);
    g.kBuf = screen;
    const seen: number[][] = [];
    g.onInvalidate = (...r) => seen.push(r);
    rectBMB(g, null, 1, 2, 5, 6, 0x0000ff, 0xffffffff);
    expect(seen).toEqual([[1, 2, 5, 6]]);
    expect(screen.bits[2 * screen.linelen + 3 + 2]).toBe(0xff);
    expect(() => {
      pointBMB(new Gfx(), null, 0, 0, 0);
    }).toThrow(GfxError);
  });

  it("reports the physical pixels a drawing changed on a screen in any orientation", () => {
    for (let orient = 0; orient < 8; orient++) {
      const g = new Gfx();
      const screen = new Bitmap(8, 5);
      screen.setOrient(orient);
      g.kBuf = screen;
      const seen: number[][] = [];
      g.onInvalidate = (...r) => seen.push(r);
      pointBMB(g, null, 1, 2, 0xffffff);
      const changed = screen.bits.findIndex((b) => b !== 0);
      const px = (changed % screen.linelen) / 3;
      const py = Math.floor(changed / screen.linelen);
      expect(seen, `orient ${String(orient)}`).toEqual([[px, py, px + 1, py + 1]]);
    }
  });

  it("sorts the corners of an invalidated rectangle", () => {
    const screen = new Bitmap(8, 5);
    expect(screenRect(screen, 5, 4, 1, 2)).toEqual([1, 2, 5, 4]);
    screen.setOrient(BMO_90); // logical 5x8
    expect(screenRect(screen, 4, 7, 0, 1)).toEqual([1, 1, 7, 5]);
    screen.orient = 8;
    expect(screenRect(screen, 0, 0, 1, 1)).toBeUndefined();
  });

  it("invalidates the whole screen and reports SOerr for an invalid screen orientation", () => {
    const g = new Gfx();
    const screen = new Bitmap(8, 5);
    g.kBuf = screen;
    const seen: number[][] = [];
    const messages: string[] = [];
    g.onInvalidate = (...r) => seen.push(r);
    g.onSystemMessage = (m) => messages.push(m);
    screen.orient = 9;
    g.invalidate(screen, 1, 1, 2, 2);
    expect(seen).toEqual([[0, 0, 8, 5]]);
    expect(messages).toEqual(["ERR SO: 9"]);
  });

  it("keeps AlphaBlendS at 255 - AlphaBlendD (SYS_ALPHABLEND)", () => {
    const g = new Gfx();
    expect([g.alphaBlendD, g.alphaBlendS]).toEqual([0, 255]);
    expect(g.setAlphaBlend(100)).toBe(0);
    expect([g.alphaBlendD, g.alphaBlendS]).toEqual([100, 155]);
    expect(g.setAlphaBlend(0x1ff)).toBe(100); // R95 is a BYTE
    expect([g.alphaBlendD, g.alphaBlendS]).toEqual([255, 0]);
  });

  it("throws where StretchBMB's loops would run with a negative count (both heights < 0)", () => {
    const g = new Gfx();
    const dst = new Bitmap(10, 10);
    const src = new Bitmap(4, 4);
    expect(() => {
      stretchBMB(g, dst, 0, 0, 4, -3, src, 0, 0, 2, -2, 0);
    }).toThrow(GfxError);
    stretchBMB(g, dst, 0, 0, 4, -3, src, 0, 0, 2, 2, 0); // terminates in C too
  });

  it("rejects invalid orientations", () => {
    const g = new Gfx();
    const bm = new Bitmap(2, 2);
    bm.orient = 9;
    expect(() => {
      pointBMB(g, bm, 0, 0, 0);
    }).toThrow(GfxError);
  });
});

describe("HSL conversion", () => {
  it("round-trips grays and primaries", () => {
    expect(rgb2hsl(128, 128, 128)).toEqual([0, 0, 128]);
    expect(hsl2rgb(0, 0, 77)).toEqual([77, 77, 77]);
    const [h, s, l] = rgb2hsl(255, 0, 0);
    expect([s, l]).toEqual([255, 255]);
    expect(hsl2rgb(h, s, l)).toEqual([255, 0, 0]);
  });

  it("matches ColorizeBMB with nothing replaced", () => {
    const g = new Gfx();
    for (let seed = 1; seed < 200; seed++) {
      const rgb: [number, number, number] = [
        (seed * 37) & 0xff,
        (seed * 91) & 0xff,
        (seed * 53) & 0xff,
      ];
      const bm = new Bitmap(1, 1);
      bm.bits.set([rgb[2], rgb[1], rgb[0]]);
      colorizeBMB(g, bm, 0, 0, 1, 1, -1, -1, 0, 0);
      const [h, s, v] = rgb2hsl(...rgb);
      const [r2, g2, b2] = hsl2rgb(h, s, v);
      expect(Array.from(bm.bits.subarray(0, 3))).toEqual([b2, g2, r2]);
    }
  });
});
