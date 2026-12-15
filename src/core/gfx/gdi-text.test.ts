import { describe, expect, it } from "vitest";

import { decodeAnsi, GDI_MAXFONTS, GdiText } from "./gdi-text.ts";
import { Gfx } from "./gfx.ts";
import { BoxSysFontRenderer } from "./sysfont-box.ts";

const encode = (s: string): Uint8Array => new TextEncoder().encode(s);

function setup(): { gdi: GdiText; boxes: BoxSysFontRenderer; warnings: string[]; g: Gfx } {
  const boxes = new BoxSysFontRenderer();
  const warnings: string[] = [];
  const gdi = new GdiText(boxes, (m) => warnings.push(m));
  const g = new Gfx();
  if (!g.createScreen(40, 20)) throw new Error("no screen");
  return { gdi, boxes, warnings, g };
}

/** The B, G, R bytes of the screen pixel (x, y). */
function pixel(g: Gfx, x: number, y: number): number[] {
  const bm = g.kBuf;
  if (!bm) throw new Error("no screen");
  const o = y * bm.linelen + 3 * x;
  return [...bm.bits.subarray(o, o + 3)];
}

describe("GdiText (KINT 1 text)", () => {
  it("fits fonts as FitFont: from 10 pixels in steps of 2, the largest that fits", () => {
    const { gdi, boxes } = setup();
    // box font of n pixels: "WW" is 2 * ceil(0.6 n) wide, the cell ceil(1.2 n) high
    const a = gdi.fitFont("WW", 100, 17, 0); // 12: cell 15; 14: cell 17, too high
    expect(a).toEqual({ handle: 0, size: { cx: 8, cy: 15 } });
    expect(gdi.ascent(a.handle)).toBe(15 - 3);
    const b = gdi.fitFont("WW", 12, 1000, 1); // 8: 2 * 5 = 10 fits, 10: 12 does not
    expect(b.handle).toBe(1);
    expect(b.size.cx).toBe(5);
    // an empty text, or nothing fits: 8 pixels
    expect(gdi.fitFont("", 1, 1, 0).size).toEqual({ cx: 5, cy: 10 });
    expect(gdi.fitFont("W", 1, 1, 0).size).toEqual({ cx: 5, cy: 10 });
    expect(boxes.live.size).toBe(4); // the fonts in the table, nothing leaked
    gdi.release(1);
    gdi.release(1);
    gdi.release(99);
    expect(boxes.live.size).toBe(3);
    expect(gdi.fitFont("W", 1, 1, 0).handle).toBe(1); // the free slot again
    gdi.free();
    expect(boxes.live.size).toBe(0);
  });

  it("hands out MAXFONTS with a warning when the table is full", () => {
    const { gdi, boxes, warnings } = setup();
    for (let i = 0; i < GDI_MAXFONTS; i++) expect(gdi.fitFont("W", 50, 20, 0).handle).toBe(i);
    expect(gdi.fitFont("W", 50, 20, 0).handle).toBe(GDI_MAXFONTS);
    expect(warnings).toEqual(["Too many FONTS created by .KE"]);
    expect(boxes.live.size).toBe(GDI_MAXFONTS);
  });

  it("measures and draws in the current font, opaque or transparent", () => {
    const { gdi, g } = setup();
    gdi.initScreen(400, 480); // default font: "Wy" into 400 x 12 pixels: 8 pixels, cell 10
    expect(gdi.textSize(encode("Hi\0junk"))).toEqual({ w: 8, h: 10, a: 8 });
    const big = gdi.fitFont("W", 100, 13, 0).handle; // 10: cell 12
    gdi.style(0x0000ff, 0x00ff00, big);
    expect(gdi.textSize(encode("W")).h).toBe(12);
    gdi.text(g, null, 2, 3, encode("W "));
    expect(pixel(g, 2, 3)).toEqual([0, 0, 255]); // the box's empty top row: background
    expect(pixel(g, 3, 5)).toEqual([0, 255, 0]); // inside the box: text colour
    expect(pixel(g, 2 + 6 + 1, 5)).toEqual([0, 0, 255]); // the space (3 wide): background
    expect(pixel(g, 2 + 12, 5)).toEqual([0, 0, 0]); // right of the text: untouched
    gdi.style(0xffffffff, 0xff0000, 99); // transparent; an invalid font is ignored
    gdi.text(g, null, 20, 3, encode("W"));
    expect(pixel(g, 20, 3)).toEqual([0, 0, 0]);
    expect(pixel(g, 21, 5)).toEqual([255, 0, 0]);
    expect(gdi.textSize(encode("W")).h).toBe(12);
    // clipped at the bitmap's edges
    gdi.text(g, null, 36, 15, encode("WWW"));
    expect(pixel(g, 39, 19)).toEqual([255, 0, 0]);
  });

  it("saves the text state with BEGTEXT, which selects the default font", () => {
    const { gdi } = setup();
    gdi.initScreen(400, 480);
    const big = gdi.fitFont("W", 100, 13, 0).handle;
    gdi.style(0, 0, big);
    gdi.begin();
    expect(gdi.textSize(encode("W")).h).toBe(10);
    gdi.style(0, 0, big);
    gdi.end();
    gdi.end(); // unbalanced: ignored
    expect(gdi.textSize(encode("W")).h).toBe(12);
  });

  it("decodes text as Windows-1252", () => {
    expect(decodeAnsi(new Uint8Array([0x80, 0xe9, 0x41, 0, 0x42]))).toBe("€éA");
  });
});
