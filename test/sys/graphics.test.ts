// The graphics and text SysFuncs: the pure register computations against the original
// SysFunc() cases (reference/sys-harness.c), the glue to the gfx functions (verified against
// the C in test/gfx) by comparing with a direct call on an identical bitmap.
import { describe, expect, it } from "vitest";

import { MemoryFault } from "../../src/core/address-space.ts";
import {
  KHDR_MAJOR_INTERP_REV,
  REG_1,
  REG_11,
  REG_12,
  REG_13,
  REG_14,
  REG_15,
  REG_32,
  REG_33,
  REG_34,
  REG_35,
  REG_36,
  REG_37,
  REG_38,
  REG_39,
  REG_94,
  REG_95,
  SYS_ALPHABLEND,
  SYS_BEGTEXT,
  SYS_CLIP,
  SYS_COLORIZE,
  SYS_CREBM,
  SYS_DELBM,
  SYS_DRAWBM,
  SYS_DRAWMBM,
  SYS_ENDTEXT,
  SYS_FLUSHSCREEN,
  SYS_GETCLIP,
  SYS_GETFONT,
  SYS_GETPIXEL,
  SYS_GETSCREENSIZE,
  SYS_GETTEXTSIZE,
  SYS_GETVIEWSIZE,
  SYS_GETWINDOWPOS,
  SYS_HSL2RGB,
  SYS_INVDRAWBM,
  SYS_LINES,
  SYS_LINESTYLE,
  SYS_LOADBM,
  SYS_LOADLOSSYBM,
  SYS_MASKBM,
  SYS_ORIENTBM,
  SYS_OVAL,
  SYS_RECT,
  SYS_RECTEDGED,
  SYS_RECTOUTLINE,
  SYS_RECTSOLID,
  SYS_RELFONT,
  SYS_RGB2HSL,
  SYS_SAVEBM,
  SYS_SETPIXEL,
  SYS_SETWINDOWPOS,
  SYS_SIZEBM,
  SYS_STRETCHBM,
  SYS_STRETCHMBM,
  SYS_TEXT,
  SYS_TEXTSTYLE,
} from "../../src/core/constants.ts";
import { Bitmap } from "../../src/core/gfx/bitmap.ts";
import { bltBMB, compressBMB, stretchBMB } from "../../src/core/gfx/blit.ts";
import { colorizeBMB, grayBMB } from "../../src/core/gfx/color.ts";
import { lineBMB, ovalBMB, pointBMB, rectBMB } from "../../src/core/gfx/draw.ts";
import { fitFont, Fonts, textBMB, textSizeBMB } from "../../src/core/gfx/font.ts";
import { GdiText } from "../../src/core/gfx/gdi-text.ts";
import { Gfx, GfxError } from "../../src/core/gfx/gfx.ts";
import { BoxSysFontRenderer } from "../../src/core/gfx/sysfont-box.ts";
import { HandleFault } from "../../src/core/sys/args.ts";
import { sysLabel } from "../../src/core/sys/dispatch.ts";
import { createRefSys } from "../reference/ref-sys.ts";
import { fuzzSysFunc } from "./differential.ts";
import { createTestEnv, type TestEnv } from "./env.ts";

const ref = createRefSys();

describe.skipIf(!ref)("graphics SysFuncs vs. the original", () => {
  for (const fn of [SYS_RGB2HSL, SYS_HSL2RGB, SYS_ALPHABLEND, SYS_LINESTYLE]) {
    it(sysLabel(fn), () => {
      if (!ref) return;
      expect(fuzzSysFunc(ref, fn)).toBeGreaterThan(0);
    });
  }
});

/** A bitmap with a pattern in every pixel (and an optional mask). */
function pattern(w: number, h: number, mask = false): Bitmap {
  const bm = new Bitmap(w, h);
  for (let i = 0; i < bm.bits.length; i++) bm.bits[i] = (i * 37 + 11) & 0xff;
  if (mask) {
    bm.and = new Uint8Array(w * h);
    for (let i = 0; i < bm.and.length; i++) bm.and[i] = i % 3 === 0 ? 255 : 0;
  }
  return bm;
}

/** The pixel bytes without the padding at the end of each line (a loaded bitmap has zeros). */
function pixels(bm: Bitmap | null | undefined): number[] {
  const out: number[] = [];
  if (!bm) return out;
  for (let y = 0; y < bm.physH; y++) {
    out.push(...bm.bits.subarray(y * bm.linelen, y * bm.linelen + 3 * bm.physW));
  }
  return out;
}

function clone(bm: Bitmap): Bitmap {
  const c = new Bitmap(bm.physW, bm.physH);
  c.bits.set(bm.bits);
  if (bm.and) c.and = bm.and.slice();
  return c;
}

/** Registers a bitmap and returns its handle. */
function register(env: TestEnv, bm: Bitmap): number {
  return env.gfx.bitmaps.add(bm);
}

function words(env: TestEnv, regs: Record<number, number>): void {
  for (const [reg, value] of Object.entries(regs)) env.cpu.setRegU16(Number(reg), value);
}

function dwords(env: TestEnv, regs: Record<number, number>): void {
  for (const [reg, value] of Object.entries(regs)) env.cpu.setRegU32(Number(reg), value);
}

/** One font, 192 glyphs all alike: 10 columns, 1 blank line, 2 lines, advance 11. */
function tinyFonts(): Fonts {
  const glyphAt = 2 + 4 + 6 + 4 * 192;
  const data = new Uint8Array(glyphAt + 4 + 2 * 2);
  const v = new DataView(data.buffer);
  v.setUint16(0, 1, true);
  v.setUint32(2, 6, true);
  v.setUint16(6, 8, true); // cell height
  v.setUint16(8, 6, true); // ascent
  for (let c = 0; c < 192; c++) v.setUint32(12 + 4 * c, glyphAt, true);
  data.set([10, 1, 2, 11, 0xff, 0x03, 0x55, 0x01], glyphAt);
  return new Fonts(data);
}

/** Puts a NUL-terminated string at offset `off` of R1's block, R95 = 1. */
function putString(env: TestEnv, off: number, text: string): void {
  const base = env.cpu.getRegU32(REG_1);
  env.cpu.space.setCString(base + off, text);
  env.cpu.setRegU8(REG_95, 1);
}

describe("bitmaps", () => {
  it("creates, sizes and deletes bitmaps", () => {
    const env = createTestEnv();
    words(env, { [REG_39]: 7, [REG_38]: 5 });
    env.call(SYS_CREBM);
    const h = env.cpu.getRegU32(REG_15);
    expect(h).not.toBe(0);
    expect(env.gfx.bitmaps.get(h)?.physW).toBe(7);
    env.cpu.setRegU16(REG_39, 0);
    env.call(SYS_SIZEBM);
    expect([
      env.cpu.getRegU16(REG_39),
      env.cpu.getRegU16(REG_38),
      env.cpu.getRegU16(REG_37),
    ]).toEqual([7, 5, 0]);
    env.call(SYS_ORIENTBM); // R39 = 0 here: unchanged
    words(env, { [REG_39]: 1 });
    env.call(SYS_ORIENTBM);
    env.call(SYS_SIZEBM);
    expect([
      env.cpu.getRegU16(REG_39),
      env.cpu.getRegU16(REG_38),
      env.cpu.getRegU16(REG_37),
    ]).toEqual([5, 7, 1]);
    env.call(SYS_DELBM);
    expect(env.gfx.bitmaps.get(h)).toBeUndefined();
    expect(() => {
      env.call(SYS_DELBM); // stale handle
    }).toThrow(HandleFault);
    expect(() => {
      env.call(SYS_SIZEBM);
    }).toThrow(HandleFault);
  });

  it("uses the screen for handle 0, deletes nothing for DELBM(0), fails without a screen", () => {
    const env = createTestEnv();
    dwords(env, { [REG_15]: 0 });
    env.call(SYS_DELBM);
    expect(() => {
      env.call(SYS_SIZEBM);
    }).toThrow(GfxError);
    env.gfx.createScreen(20, 10, 16, 8);
    env.call(SYS_SIZEBM);
    expect([env.cpu.getRegU16(REG_39), env.cpu.getRegU16(REG_38)]).toEqual([16, 8]);
    env.call(SYS_GETVIEWSIZE);
    expect([env.cpu.getRegU16(REG_39), env.cpu.getRegU16(REG_38)]).toEqual([16, 8]);
  });

  it("returns 0 for a bitmap that cannot be created", () => {
    const env = createTestEnv();
    words(env, { [REG_39]: 30000, [REG_38]: 1 });
    env.call(SYS_CREBM);
    expect(env.cpu.getRegU32(REG_15)).toBe(0);
  });

  it("draws like BltBMB / StretchBMB / CompressBMB, masked and inverted", () => {
    const env = createTestEnv();
    const src = pattern(8, 6, true);
    const dst = pattern(12, 9);
    const dstRef = clone(dst);
    const hs = register(env, src);
    const hd = register(env, dst);
    const g = new Gfx();
    const set = (op: number, a: number[]): void => {
      dwords(env, { [REG_15]: hd, [REG_14]: hs });
      words(env, {
        [REG_39]: a[0] ?? 0,
        [REG_38]: a[1] ?? 0,
        [REG_37]: a[2] ?? 0,
        [REG_36]: a[3] ?? 0,
        [REG_35]: a[4] ?? 0,
        [REG_34]: a[5] ?? 0,
        [REG_33]: a[6] ?? 0,
        [REG_32]: a[7] ?? 0,
      });
      env.call(op);
    };
    set(SYS_DRAWBM, [2, 1, 1, 1, 5, 4]);
    bltBMB(g, dstRef, 2, 1, src, 1, 1, 5, 4, 0, 0);
    set(SYS_DRAWMBM, [-1, 3, 0, 0, 6, 6]);
    bltBMB(g, dstRef, -1, 3, src, 0, 0, 6, 6, 1, 0);
    set(SYS_INVDRAWBM, [4, 4, 0, 0, 6, 4]);
    bltBMB(g, dstRef, 4, 4, src, 0, 0, 6, 4, 0, 1);
    set(SYS_STRETCHBM, [0, 0, 0, 0, 4, 3, 9, 7]);
    stretchBMB(g, dstRef, 0, 0, 9, 7, src, 0, 0, 4, 3, 0);
    set(SYS_STRETCHMBM, [1, 1, 0, 0, 4, 3, 7, 5]);
    stretchBMB(g, dstRef, 1, 1, 7, 5, src, 0, 0, 4, 3, 1);
    // negative width: smooth compression (masked for STRETCHMBM)
    set(SYS_STRETCHBM, [0, 0, 0, 0, -8, 6, 3, 2]);
    compressBMB(g, dstRef, 0, 0, 3, 2, src, 0, 0, 8, 6, 0);
    set(SYS_STRETCHMBM, [0, 0, 0, 0, -8, 6, 3, 2]);
    compressBMB(g, dstRef, 0, 0, 3, 2, src, 0, 0, 8, 6, 1);
    // both negative: the GDI path of C, here StretchBMB with the sizes negated
    set(SYS_STRETCHBM, [2, 2, 1, 1, -4, -3, 8, 6]);
    stretchBMB(g, dstRef, 2, 2, 8, 6, src, 1, 1, 4, 3, 0);
    expect(dst.bits).toEqual(dstRef.bits);
    expect(() => {
      dwords(env, { [REG_14]: 0x1234 });
      env.call(SYS_DRAWBM);
    }).toThrow(HandleFault);
  });

  it("honours AlphaBlend and its result register", () => {
    const env = createTestEnv();
    env.cpu.setRegU8(REG_95, 100);
    env.call(SYS_ALPHABLEND);
    expect(env.cpu.getRegU8(REG_95)).toBe(0);
    expect([env.gfx.alphaBlendD, env.gfx.alphaBlendS]).toEqual([100, 155]);
    env.call(SYS_ALPHABLEND);
    expect(env.cpu.getRegU8(REG_95)).toBe(100);
  });

  it("saves, loads and masks bitmaps through the game files", () => {
    const env = createTestEnv();
    const bm = pattern(5, 4);
    const h = register(env, bm);
    putString(env, 0x40, "TEST.BMP");
    dwords(env, { [REG_15]: h, [REG_14]: 0x40 });
    env.cpu.setRegU8(REG_94, 0);
    env.call(SYS_SAVEBM);
    expect(env.cpu.getRegU8(REG_94)).toBe(1);

    dwords(env, { [REG_15]: 0x40 });
    env.cpu.setRegU8(REG_94, 0);
    env.call(SYS_LOADBM);
    const loaded = env.gfx.bitmaps.get(env.cpu.getRegU32(REG_15));
    expect(pixels(loaded)).toEqual(pixels(bm));

    dwords(env, { [REG_15]: 0x40 });
    env.cpu.setRegU8(REG_94, 0);
    env.call(SYS_LOADLOSSYBM); // the BMP is found first
    expect(pixels(env.gfx.bitmaps.get(env.cpu.getRegU32(REG_15)))).toEqual(pixels(bm));

    putString(env, 0x80, "MISSING");
    dwords(env, { [REG_15]: 0x80 });
    env.call(SYS_LOADBM);
    expect(env.cpu.getRegU32(REG_15)).toBe(0);
    dwords(env, { [REG_15]: 0x80 });
    env.call(SYS_LOADLOSSYBM);
    expect(env.cpu.getRegU32(REG_15)).toBe(0);

    dwords(env, { [REG_15]: h, [REG_14]: 0x010203, [REG_13]: 0x0a0b0c });
    env.call(SYS_MASKBM);
    expect(bm.and).not.toBeNull();
    dwords(env, { [REG_15]: 0 });
    expect(() => {
      env.call(SYS_MASKBM);
    }).toThrow(HandleFault);
    expect(() => {
      env.call(SYS_SAVEBM);
    }).toThrow(HandleFault);
  });
});

describe("drawing", () => {
  /** An env with a 40x30 screen and a pattern bitmap `bm` of 20x16 (handle h). */
  function setup(): { env: TestEnv; bm: Bitmap; ref: Bitmap; h: number; g: Gfx } {
    const env = createTestEnv();
    env.gfx.createScreen(40, 30);
    const bm = pattern(20, 16);
    return { env, bm, ref: clone(bm), h: register(env, bm), g: new Gfx() };
  }

  it("draws rectangles, ovals, pixels and lines like the gfx functions", () => {
    const { env, bm, ref: r, h, g } = setup();
    dwords(env, { [REG_15]: h, [REG_14]: 0x0000ff, [REG_13]: 0x00ff00 });
    words(env, { [REG_39]: 2, [REG_38]: 3, [REG_37]: 9, [REG_36]: 7 });
    env.call(SYS_RECTEDGED);
    rectBMB(g, r, 2, 3, 10, 8, 0x0000ff, 0x00ff00);
    env.call(SYS_RECTSOLID);
    rectBMB(g, r, 2, 3, 10, 8, 0x0000ff, -1);
    env.call(SYS_RECTOUTLINE);
    rectBMB(g, r, 2, 3, 10, 8, -1, 0x00ff00);
    env.call(SYS_RECT);
    rectBMB(g, r, 2, 3, 11, 10, 0x0000ff, 0x00ff00);
    env.call(SYS_OVAL);
    ovalBMB(g, r, 2, 3, 11, 10, 0x0000ff, 0x00ff00);
    dwords(env, { [REG_14]: 0x123456 });
    env.call(SYS_SETPIXEL);
    pointBMB(g, r, 2, 3, 0x123456);
    expect(bm.bits).toEqual(r.bits);
    // GETPIXEL: 0x00BBGGRR, unchanged outside the bitmap
    env.call(SYS_GETPIXEL);
    expect(env.cpu.getRegU32(REG_14)).toBe(0x123456);
    words(env, { [REG_39]: 20, [REG_38]: 0 });
    dwords(env, { [REG_14]: 77 });
    env.call(SYS_GETPIXEL);
    expect(env.cpu.getRegU32(REG_14)).toBe(77);
  });

  it("gradient rectangles go to RectGradientBMB when a colour is -2", () => {
    const { env, bm, h } = setup();
    dwords(env, { [REG_15]: h, [REG_14]: 0xfffffffe, [REG_13]: 0xffffffff });
    words(env, { [REG_39]: 0, [REG_38]: 0, [REG_37]: 8, [REG_36]: 8 });
    env.cpu.setRegU8(234, 100); // R90 = hue
    env.call(SYS_RECT);
    const direct = clone(pattern(20, 16));
    expect(bm.bits).not.toEqual(direct.bits);
  });

  it("draws the polyline of SYS_LINES (n points: n-1 lines) and checks the range", () => {
    const { env, bm, ref: r, h, g } = setup();
    const base = env.cpu.getRegU32(REG_1);
    const pts = [1, 1, 15, 3, 4, 12, -2, 5];
    pts.forEach((v, i) => {
      env.cpu.space.setU16(base + 0x100 + 2 * i, v & 0xffff);
    });
    env.cpu.setRegU8(REG_95, 1);
    dwords(env, { [REG_15]: h, [REG_14]: 0x100, [REG_13]: 0xabcdef });
    words(env, { [REG_39]: 4 });
    env.call(SYS_LINES);
    lineBMB(g, r, 1, 1, 15, 3, 0xabcdef);
    lineBMB(g, r, 15, 3, 4, 12, 0xabcdef);
    lineBMB(g, r, 4, 12, -2, 5, 0xabcdef);
    expect(bm.bits).toEqual(r.bits);
    // one point or two points: 0 or 1 line; no read for one point
    words(env, { [REG_39]: 1 });
    dwords(env, { [REG_14]: 0xffffff00 }); // would fault if read
    env.call(SYS_LINES);
    // 0 points: WORD wrap, 65535 lines, reads far beyond the block
    words(env, { [REG_39]: 0 });
    dwords(env, { [REG_14]: 0x100 });
    const before = bm.bits.slice();
    expect(() => {
      env.call(SYS_LINES);
    }).toThrow(MemoryFault);
    expect(bm.bits).toEqual(before);
    // the array's end must lie inside the block
    words(env, { [REG_39]: 3 });
    dwords(env, { [REG_14]: 0x1000 - 11 });
    expect(() => {
      env.call(SYS_LINES);
    }).toThrow(MemoryFault);
    dwords(env, { [REG_14]: 0x1000 - 12 });
    env.call(SYS_LINES);
  });

  it("keeps and returns the line style", () => {
    const env = createTestEnv();
    dwords(env, { [REG_12]: 0x0f0f0f0f });
    env.call(SYS_LINESTYLE);
    expect(env.cpu.getRegU32(REG_12)).toBe(0xffffffff);
    expect(env.gfx.lineStyle).toBe(0x0f0f0f0f);
    dwords(env, { [REG_12]: 5 });
    env.call(SYS_LINESTYLE);
    expect(env.cpu.getRegU32(REG_12)).toBe(0x0f0f0f0f);
  });

  it("colorizes and grays like the gfx functions", () => {
    const { env, bm, ref: r, h, g } = setup();
    dwords(env, { [REG_15]: h });
    words(env, {
      [REG_39]: 1,
      [REG_38]: 2,
      [REG_37]: 10,
      [REG_36]: 9,
      [REG_35]: 40,
      [REG_34]: 100,
      [REG_33]: 0xfff0, // -16
      [REG_32]: 20,
    });
    env.call(SYS_COLORIZE);
    colorizeBMB(g, r, 1, 2, 10, 9, 40, 100, -16, 20);
    words(env, { [REG_34]: 0 });
    env.call(SYS_COLORIZE);
    grayBMB(g, r, 1, 2, 10, 9, -16, 20);
    expect(bm.bits).toEqual(r.bits);
  });

  it("sets and reads the clip rectangle, clamped like the original", () => {
    const { env, bm, h } = setup();
    dwords(env, { [REG_15]: h });
    words(env, { [REG_39]: 0xfffd, [REG_38]: 2, [REG_37]: 100, [REG_36]: 4 });
    env.call(SYS_CLIP);
    expect([bm.clipX1, bm.clipY1, bm.clipX2, bm.clipY2]).toEqual([0, 2, 20, 6]);
    env.call(SYS_GETCLIP);
    expect([REG_39, REG_38, REG_37, REG_36].map((r) => env.cpu.getRegU16(r))).toEqual([
      0, 2, 20, 4,
    ]);
    words(env, { [REG_39]: 0xffff });
    env.call(SYS_CLIP);
    expect([bm.clipX1, bm.clipY1, bm.clipX2, bm.clipY2]).toEqual([0, 0, 20, 16]);
  });

  it("tells the screen size index from the logical screen size", () => {
    const env = createTestEnv();
    env.host.screen = { w: 1920, h: 1080 };
    env.gfx.createScreen(3072, 2048, 1024, 768);
    env.call(SYS_GETSCREENSIZE);
    expect([REG_39, REG_38, REG_37].map((r) => env.cpu.getRegU16(r))).toEqual([1920, 1080, 2]);
    env.gfx.createScreen(3072, 2048, 1600, 1280);
    env.call(SYS_GETSCREENSIZE);
    expect(env.cpu.getRegU16(REG_37)).toBe(5);
    env.gfx.createScreen(3072, 2048, 800, 599);
    env.call(SYS_GETSCREENSIZE);
    expect(env.cpu.getRegU16(REG_37)).toBe(0);
  });
});

describe("window and screen", () => {
  it("reports the window position and ignores SYS_SETWINDOWPOS", () => {
    const env = createTestEnv();
    env.host.window = { x: -5, y: 7, w: 640, h: 480, showCmd: 3 };
    env.call(SYS_GETWINDOWPOS);
    expect(env.cpu.getRegU32(REG_15)).toBe(0xfffffffb);
    expect([REG_14, REG_13, REG_12, REG_11].map((r) => env.cpu.getRegU32(r))).toEqual([
      7, 640, 480, 3,
    ]);
    dwords(env, { [REG_15]: 1 });
    env.call(SYS_SETWINDOWPOS);
    expect(env.host.windowPos()?.x).toBe(-5);
    expect(env.warnings).toEqual([]);
  });

  it("sets only SW_SHOWNORMAL (and zeros) before the window exists", () => {
    const env = createTestEnv();
    env.host.window = null;
    dwords(env, { [REG_15]: 1, [REG_14]: 2, [REG_13]: 3, [REG_12]: 4, [REG_11]: 5 });
    env.call(SYS_GETWINDOWPOS);
    expect([REG_15, REG_14, REG_13, REG_12, REG_11].map((r) => env.cpu.getRegU32(r))).toEqual([
      0, 0, 0, 0, 1,
    ]);
  });

  it("suspends the program when the host asks to present", () => {
    const env = createTestEnv();
    env.call(SYS_FLUSHSCREEN);
    expect(env.cpu.suspended).toBe(false);
    env.host.flushScreen = () => true;
    env.call(SYS_FLUSHSCREEN);
    expect(env.cpu.suspended).toBe(true);
  });
});

describe("text", () => {
  function textEnv(): { env: TestEnv; screen: Bitmap; ref: Bitmap; g: Gfx } {
    const env = createTestEnv();
    const screen = env.gfx.createScreen(60, 30);
    if (!screen) throw new Error("no screen");
    env.gfx.fonts = tinyFonts();
    const g = new Gfx();
    g.fonts = env.gfx.fonts;
    return { env, screen, ref: clone(screen), g };
  }

  it("measures text and draws it like TextBMB with the colours of SYS_TEXTSTYLE", () => {
    const { env, screen, ref: r, g } = textEnv();
    dwords(env, { [REG_14]: 0x0000ff, [REG_13]: 0x00ff00 });
    words(env, { [REG_39]: 0 });
    env.call(SYS_TEXTSTYLE);
    expect([env.gfx.curBackColor, env.gfx.curTextColor, env.gfx.curFont]).toEqual([
      0x0000ff, 0x00ff00, 0,
    ]);
    putString(env, 0x20, "Hi!");
    dwords(env, { [REG_14]: 0x20, [REG_15]: 0 });
    env.call(SYS_GETTEXTSIZE);
    expect([REG_39, REG_38, REG_37].map((x) => env.cpu.getRegU16(x))).toEqual([33, 8, 6]);
    words(env, { [REG_39]: 3, [REG_38]: 4 });
    env.call(SYS_TEXT);
    g.curBackColor = 0x0000ff;
    g.curTextColor = 0x00ff00;
    textBMB(g, r, 3, 4, new TextEncoder().encode("Hi!"));
    expect(screen.bits).toEqual(r.bits);
    expect(screen.bits.some((b) => b !== 0)).toBe(true);
  });

  it("saves and restores the text state with BEGTEXT / ENDTEXT (a stack)", () => {
    const { env } = textEnv();
    const style = (back: number, text: number, font: number): void => {
      dwords(env, { [REG_14]: back, [REG_13]: text });
      words(env, { [REG_39]: font });
      env.call(SYS_TEXTSTYLE);
    };
    style(1, 2, 3);
    env.call(SYS_BEGTEXT);
    style(4, 5, 6);
    env.call(SYS_BEGTEXT);
    style(7, 8, 9);
    env.call(SYS_ENDTEXT);
    expect([env.gfx.curBackColor, env.gfx.curTextColor, env.gfx.curFont]).toEqual([4, 5, 6]);
    env.call(SYS_ENDTEXT);
    expect([env.gfx.curBackColor, env.gfx.curTextColor, env.gfx.curFont]).toEqual([1, 2, 3]);
    // an unbalanced ENDTEXT restores slot 0 (the last BEGTEXT's state) as C does
    env.call(SYS_ENDTEXT);
    expect([env.gfx.curBackColor, env.gfx.curTextColor, env.gfx.curFont]).toEqual([1, 2, 3]);
  });

  it("uses KINT 1's GDI text where the game has one (gfx.gdiText)", () => {
    const env = createTestEnv();
    const screen = env.gfx.createScreen(60, 30);
    if (!screen) throw new Error("no screen");
    const boxes = new BoxSysFontRenderer();
    const gdi = new GdiText(boxes, env.warn);
    env.gfx.gdiText = gdi;
    putString(env, 0x20, "W");
    dwords(env, { [REG_14]: 0x20, [REG_15]: 0 });
    words(env, { [REG_39]: 100, [REG_38]: 13, [REG_37]: 0 });
    env.call(SYS_GETFONT);
    // FitFont: 10 pixels (cell 12); R38 the extent of "W", R37 the ascent
    expect([REG_39, REG_38, REG_37].map((x) => env.cpu.getRegU16(x))).toEqual([0, 12, 9]);
    dwords(env, { [REG_14]: 0x0000ff, [REG_13]: 0x00ff00 });
    words(env, { [REG_39]: 0 });
    env.call(SYS_BEGTEXT);
    env.call(SYS_TEXTSTYLE);
    dwords(env, { [REG_14]: 0x20 });
    env.call(SYS_GETTEXTSIZE);
    expect([REG_39, REG_38, REG_37].map((x) => env.cpu.getRegU16(x))).toEqual([6, 12, 9]);
    words(env, { [REG_39]: 1, [REG_38]: 2 });
    env.call(SYS_TEXT);
    expect([...screen.bits.subarray(5 * screen.linelen + 6, 5 * screen.linelen + 9)]).toEqual([
      0, 255, 0,
    ]);
    env.call(SYS_ENDTEXT);
    words(env, { [REG_39]: 0 });
    env.call(SYS_RELFONT);
    expect(boxes.live.size).toBe(0);
    expect(env.gfx.curFont).toBe(0); // the bitmap font state is not touched
  });

  it("starts the stack with zeros like the C globals", () => {
    const { env } = textEnv();
    dwords(env, { [REG_14]: 9, [REG_13]: 9 });
    env.call(SYS_TEXTSTYLE);
    env.call(SYS_ENDTEXT);
    expect([env.gfx.curBackColor, env.gfx.curTextColor, env.gfx.curFont]).toEqual([0, 0, 0]);
  });

  it("fits a font like FitFont and fills the width table (interpreter revision 2 and up)", () => {
    const { env, g } = textEnv();
    putString(env, 0x20, "Hi!");
    env.cpu.space.setU8(env.cpu.getRegU32(0) + KHDR_MAJOR_INTERP_REV, 5);
    dwords(env, { [REG_14]: 0x20, [REG_13]: 0x200 });
    env.cpu.setRegU8(REG_94, 1);
    words(env, { [REG_39]: 100, [REG_38]: 20, [REG_37]: 0 });
    env.call(SYS_GETFONT);
    const font = fitFont(g, new TextEncoder().encode("Hi!"), 100, 20, 0);
    expect([REG_39, REG_38, REG_37].map((x) => env.cpu.getRegU16(x))).toEqual([font, 8, 6]);
    const table = env.cpu.space.getBytes(env.cpu.getRegU32(REG_1) + 0x200, 512);
    expect(table[0]).toBe(11); // control character: the DEL glyph (advance, cell width)
    expect(table[1]).toBe(10);
    expect(table.every((b, i) => b === (i % 2 === 0 ? 11 : 10))).toBe(true);
    // R38 == 0: information about font number R39; unknown fonts fault
    words(env, { [REG_39]: 0, [REG_38]: 0 });
    dwords(env, { [REG_13]: 0 });
    env.call(SYS_GETFONT);
    expect(env.cpu.getRegU16(REG_38)).toBe(8);
    words(env, { [REG_39]: 5, [REG_38]: 0 });
    expect(() => {
      env.call(SYS_GETFONT);
    }).toThrow(HandleFault);
    // before KINT 3.0, R38 == 0 is a height to fit into: font 0 (Watson's Map 1.00)
    env.cpu.space.setU8(env.cpu.getRegU32(0) + KHDR_MAJOR_INTERP_REV, 2);
    words(env, { [REG_39]: 16000, [REG_38]: 0 });
    env.call(SYS_GETFONT);
    expect(env.cpu.getRegU16(REG_39)).toBe(0);
    env.cpu.space.setU8(env.cpu.getRegU32(0) + KHDR_MAJOR_INTERP_REV, 5);
    // a width table beyond the block faults before anything is written
    words(env, { [REG_39]: 0, [REG_38]: 0 });
    dwords(env, { [REG_13]: 0xe01 });
    expect(() => {
      env.call(SYS_GETFONT);
    }).toThrow(MemoryFault);
    expect(textSizeBMB(g, new Uint8Array([72]))).toEqual({ w: 11, h: 8, a: 6 });
  });

  it("fills the width table glyph by glyph as C's four loops do", () => {
    const env = createTestEnv();
    // one font, 192 glyphs with distinct cell (byte 0) and base (byte 3) widths, no pixels
    const glyphAt = 2 + 4 + 6 + 4 * 192;
    const data = new Uint8Array(glyphAt + 4 * 192);
    const v = new DataView(data.buffer);
    v.setUint16(0, 1, true);
    v.setUint32(2, 6, true);
    v.setUint16(6, 8, true);
    v.setUint16(8, 6, true);
    const cell = (g: number): number => (g + 1) & 0xff;
    const base = (g: number): number => (3 * g + 7) & 0xff;
    for (let g = 0; g < 192; g++) {
      v.setUint32(12 + 4 * g, glyphAt + 4 * g, true);
      data.set([cell(g), 0, 0, base(g)], glyphAt + 4 * g);
    }
    env.gfx.fonts = new Fonts(data);
    env.cpu.space.setU8(env.cpu.getRegU32(0) + KHDR_MAJOR_INTERP_REV, 5);
    env.cpu.setRegU8(REG_94, 1);
    words(env, { [REG_39]: 0, [REG_38]: 0 });
    dwords(env, { [REG_13]: 0x200 });
    env.call(SYS_GETFONT);
    // pmach.c: 0-31 and 128-159 get glyph 127-32, 32-127 glyph i-32, 160-255 glyph i-64
    const glyph = (i: number): number =>
      i < 32 || (i >= 128 && i < 160) ? 95 : i < 128 ? i - 32 : i - 64;
    const expected = Array.from({ length: 256 }, (_, i) => [base(glyph(i)), cell(glyph(i))]).flat();
    expect([...env.cpu.space.getBytes(env.cpu.getRegU32(REG_1) + 0x200, 512)]).toEqual(expected);
  });

  it("throws for text without a fonts file", () => {
    const env = createTestEnv();
    putString(env, 0x20, "x");
    dwords(env, { [REG_14]: 0x20 });
    expect(() => {
      env.call(SYS_GETTEXTSIZE);
    }).toThrow();
    expect(() => {
      env.call(SYS_GETFONT);
    }).toThrow(GfxError);
  });
});
