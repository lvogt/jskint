import { describe, expect, it } from "vitest";

import { encodeUtf8 } from "../vfs/utf8.ts";
import { Bitmap } from "./bitmap.ts";
import { Gfx } from "./gfx.ts";
import {
  CLR_NONE,
  drawSysFontText,
  fitSysFont,
  freeSysFonts,
  initSysFonts,
  ST_BOLD,
  ST_BRK_CHAR,
  ST_BRK_SPACE,
  ST_CALC_LEN,
  ST_CENTER,
  ST_FIXED,
  ST_ITALIC,
  ST_RIGHT,
  ST_ROTATE,
  ST_SERIF,
  ST_UNDERLINED,
  type SysFontStyle,
} from "./sysfont.ts";
import { BoxSysFontRenderer } from "./sysfont-box.ts";

const BLUE_BG = 0xff0000; // COLORREF 0x00BBGGRR
const RED_FG = 0x0000ff;

function setup(w = 300, h = 60) {
  const g = new Gfx();
  const r = new BoxSysFontRenderer();
  g.createScreen(w, h);
  initSysFonts(g, r, 2048, 64);
  return { g, r, screen: must(g.kBuf) };
}

const str = (s: string): Uint8Array => Uint8Array.from([...encodeUtf8(s), 0]);

/** BGR of the pixel (x, y). */
function px(bm: Bitmap, x: number, y: number): number[] {
  const o = y * bm.linelen + 3 * x;
  return [bm.bits[o] ?? 0, bm.bits[o + 1] ?? 0, bm.bits[o + 2] ?? 0];
}

function must<T>(v: T | null | undefined): T {
  if (v === null || v === undefined) throw new Error("unexpected null");
  return v;
}

const BG = [255, 0, 0];
const FG = [0, 0, 255];

describe("fitSysFont", () => {
  it("picks the largest size that still fits", () => {
    const r = new BoxSysFontRenderer();
    // box cell = ceil(1.2 * em), em = trunc(pt * 96 / 72): the largest pt with cell < h
    for (const [h, em] of [
      [10, 6], // 5 pt
      [16, 12], // 9 pt
      [20, 14], // 11 pt
      [33, 26], // 20 pt
      [60, 49], // 37 pt
    ] as const) {
      const { font, size } = fitSysFont(r, "\u040dy", 2048, h, 0);
      expect((font as SysFontStyle).height).toBe(em);
      expect(size.cy).toBeLessThan(h);
    }
    // the width limits too: 10 'x' of ceil(0.6 em) each must stay below w = 100
    const narrow = fitSysFont(r, "xxxxxxxxxx", 100, 1000, 0).font as SysFontStyle;
    expect(narrow.height).toBe(14); // 11 pt; at 12 pt (16 px) 10 * ceil(9.6) = 100 is not < 100
  });

  it("selects family and style from the flags", () => {
    const r = new BoxSysFontRenderer();
    const style = (flags: number): SysFontStyle =>
      fitSysFont(r, "x", 100, 30, flags).font as SysFontStyle;
    expect(style(ST_FIXED).family).toBe("Courier New");
    expect(style(ST_SERIF).family).toBe("Times New Roman");
    expect(style(ST_FIXED | ST_SERIF).family).toBe("Courier New");
    expect(style(0).family).toBe("Tahoma");
    expect(style(ST_BOLD | ST_ITALIC | ST_UNDERLINED)).toMatchObject({
      bold: true,
      italic: true,
      underline: true,
    });
  });

  it("stops at 4 pt for impossible sizes and at 8 pt for empty text", () => {
    const r = new BoxSysFontRenderer();
    const tiny = fitSysFont(r, "xxxx", 1, 1, 0).font as SysFontStyle;
    expect(tiny.height).toBe(Math.trunc((4 * 96) / 72));
    const empty = fitSysFont(r, "", 100, 100, 0).font as SysFontStyle;
    expect(empty.height).toBe(Math.trunc((8 * 96) / 72));
    expect(r.live.size).toBe(2); // no font leaked
  });
});

describe("drawSysFontText", () => {
  it("does nothing without InitSysFonts, or for empty input", () => {
    const g = new Gfx();
    g.createScreen(10, 10);
    expect(drawSysFontText(g, null, str("a"), 0, 0, 10, 10, 0, 0, 0)).toBe(0);
    const { g: g2 } = setup();
    expect(drawSysFontText(g2, null, str(""), 0, 0, 100, 20, 0, 0, 0)).toBe(0);
    expect(drawSysFontText(g2, null, str("a"), 0, 0, 0, 20, 0, 0, 0)).toBe(0);
    expect(drawSysFontText(g2, null, str("a"), 0, 0, 100, 0, 0, 0, 0)).toBe(0);
  });

  it("fills the background, draws left-justified text and returns length and width", () => {
    const { g, r, screen } = setup();
    const ret = drawSysFontText(g, null, str("Hello"), 10, 5, 200, 24, 0, BLUE_BG, RED_FG);
    const font = fitSysFont(r, "Ѝy", 2048, 24, 0).font;
    const ww = r.measure(font, "Hello").cx;
    expect(ret >>> 16).toBe(ww);
    expect(ret & 0xffff).toBe(5);
    expect(px(screen, 10, 5)).toEqual(BG); // top row of the cell is empty (box starts at 1)
    expect(px(screen, 10, 6)).toEqual(FG);
    expect(px(screen, 10 + ww - 2, 6)).toEqual(FG);
    expect(px(screen, 9, 6)).toEqual([0, 0, 0]); // outside the rectangle
    expect(px(screen, 10, 5 + 24)).toEqual([0, 0, 0]);
    // only min(w, ww) pixels are copied: the right part of the rectangle stays black
    expect(px(screen, 10 + ww, 6)).toEqual([0, 0, 0]);
  });

  it("centers and right-justifies", () => {
    const { g, r, screen } = setup();
    const font = fitSysFont(r, "Ѝy", 2048, 24, 0).font;
    const ww = r.measure(font, "ab").cx;
    drawSysFontText(g, null, str("ab"), 0, 0, 200, 24, ST_CENTER, BLUE_BG, RED_FG);
    const left = Math.trunc((200 - ww) / 2);
    expect(px(screen, left, 6)).toEqual(FG);
    expect(px(screen, left - 1, 6)).toEqual([0, 0, 0]); // only ww pixels are copied
    drawSysFontText(g, null, str("ab"), 0, 30, 200, 24, ST_RIGHT, BLUE_BG, RED_FG);
    expect(px(screen, 200 - ww, 36)).toEqual(FG);
    expect(px(screen, 200 - ww - 1, 36)).toEqual([0, 0, 0]);
    expect(px(screen, 199, 36)).toEqual(BG); // the box has a gap column at its right
  });

  it("keeps the background for CLR_NONE and blends partial coverage", () => {
    const { g, screen } = setup();
    // gray screen
    screen.bits.fill(100);
    drawSysFontText(g, null, str("a"), 0, 0, 100, 24, 0, CLR_NONE, RED_FG);
    expect(px(screen, 0, 6)).toEqual(FG);
    expect(px(screen, 50, 6)).toEqual([100, 100, 100]);
    expect(px(screen, 0, 0)).toEqual([100, 100, 100]);
  });

  it("only measures with ST_CALC_LEN", () => {
    const { g, screen } = setup();
    const ret = drawSysFontText(g, null, str("Hello"), 0, 0, 200, 24, ST_CALC_LEN, BLUE_BG, RED_FG);
    expect(ret >>> 16).toBeGreaterThan(0);
    expect(ret & 0xffff).toBe(5);
    expect(screen.bits.every((b) => b === 0)).toBe(true);
  });

  it("counts UTF-8 bytes, not characters", () => {
    const { g } = setup();
    const ret = drawSysFontText(g, null, str("aä€\u{1F600}b"), 0, 0, 280, 24, 0, 0, 0);
    expect(ret & 0xffff).toBe(11); // 1 + 2 + 3 + 4 + 1 bytes (the surrogate pair counts as 2 units)
  });

  it("breaks on spaces and on characters, and fails if nothing fits", () => {
    const { g, r } = setup();
    const font = fitSysFont(r, "Ѝy", 2048, 24, 0).font;
    const adv = r.measure(font, "x").cx;
    const text = "xx xx xx";
    // room for 4 characters: break at the space before the second word
    const bySpace = drawSysFontText(g, null, str(text), 0, 0, 4 * adv, 24, ST_BRK_SPACE, 0, 0);
    expect(bySpace & 0xffff).toBe(2);
    // any character: the original drops one more character than fits (k - 1)
    const byChar = drawSysFontText(g, null, str(text), 0, 0, 4 * adv, 24, ST_BRK_CHAR, 0, 0);
    expect(byChar & 0xffff).toBe(3);
    // no space within the first 4 characters and ST_BRK_CHAR as well: falls back to characters
    const both = drawSysFontText(
      g,
      null,
      str("xxxxxxxx"),
      0,
      0,
      4 * adv,
      24,
      ST_BRK_SPACE | ST_BRK_CHAR,
      0,
      0,
    );
    expect(both & 0xffff).toBe(3);
    // without a space and without ST_BRK_CHAR nothing is drawn but the call succeeds
    const none = drawSysFontText(g, null, str("xxxxxxxx"), 0, 0, 4 * adv, 24, ST_BRK_SPACE, 0, 0);
    expect(none & 0xffff).toBe(0);
    expect(drawSysFontText(g, null, str("xxxx"), 0, 0, adv - 1, 24, ST_BRK_CHAR, 0, 0)).toBe(0);
    // no break flags: the text overflows and is cut by the rectangle
    const over = drawSysFontText(g, null, str(text), 0, 0, 4 * adv, 24, 0, 0, 0);
    expect(over & 0xffff).toBe(8);
  });

  it("adds slop for italics", () => {
    const { g, r } = setup();
    const font = fitSysFont(r, "Ѝy", 2048, 24, ST_ITALIC).font;
    const ret = drawSysFontText(g, null, str("ab"), 0, 0, 200, 24, ST_ITALIC, BLUE_BG, RED_FG);
    expect(ret >>> 16).toBe(r.measure(font, "ab").cx + 4);
  });

  it("rotates the text counterclockwise into the target", () => {
    const { g, r, screen } = setup(100, 100);
    const font = fitSysFont(r, "Ѝy", 2048, 12, 0).font;
    const ww = r.measure(font, "ab").cx;
    // text line of w = 60 (running upward), h = 12: the text starts at the bottom left
    drawSysFontText(g, null, str("ab"), 10, 5, 60, 12, ST_ROTATE, BLUE_BG, RED_FG);
    const bottom = 5 + 60 - 1;
    // first glyph column (x = 0 of the text), cell row 1 (y = 1) maps to (10 + 1, bottom)
    expect(px(screen, 11, bottom)).toEqual(FG);
    expect(px(screen, 10, bottom)).toEqual(BG);
    expect(px(screen, 11, bottom - ww + 1)).toEqual(BG); // the last (gap) column of the text
    expect(px(screen, 11, bottom - ww)).toEqual([0, 0, 0]); // not copied
    // the work bitmap is back to normal afterwards
    const work = must(g.sysFonts?.work);
    expect([work.orient, work.logW, work.logH, work.clipX2, work.clipY2]).toEqual([
      0,
      work.physW,
      work.physH,
      work.physW,
      work.physH,
    ]);
  });

  it("does not rotate without a background colour", () => {
    const { g } = setup(100, 100);
    drawSysFontText(g, null, str("ab"), 0, 0, 60, 12, ST_ROTATE, CLR_NONE, RED_FG);
    expect(px(must(g.kBuf), 1, 1)).toEqual(FG);
  });

  it("draws into a bitmap other than the screen", () => {
    const { g, screen } = setup();
    const bm = new Bitmap(100, 30);
    drawSysFontText(g, bm, str("a"), 0, 0, 50, 24, 0, BLUE_BG, RED_FG);
    expect(px(bm, 0, 6)).toEqual(FG);
    expect(screen.bits.every((b) => b === 0)).toBe(true);
  });

  it("caches fonts per height and flags (most recently used first)", () => {
    const { g, r } = setup();
    const draw = (h: number, flags = 0): number =>
      drawSysFontText(g, null, str("a"), 0, 0, 50, h, flags, 0, 0);
    draw(20);
    draw(20);
    draw(22);
    draw(20, ST_BOLD);
    expect(r.live.size).toBe(3);
    const sf = g.sysFonts;
    expect(sf?.first).toBe(2); // (20, bold) was created last
    draw(20); // moves to the front
    expect(sf?.slots[sf.first]?.h).toBe(20);
    expect(sf?.slots[sf.first]?.flags).toBe(0);
    expect(r.live.size).toBe(3);
    // flags that do not select the font do not create another one
    draw(20, ST_CENTER | ST_RIGHT | ST_BRK_CHAR);
    expect(r.live.size).toBe(3);
  });

  it("evicts the least recently used font when all 100 slots are taken", () => {
    const { g, r } = setup();
    for (let h = 10; h < 110; h++) drawSysFontText(g, null, str("a"), 0, 0, 50, h, 0, 0, 0);
    expect(r.live.size).toBe(100);
    drawSysFontText(g, null, str("a"), 0, 0, 50, 200, 0, 0, 0);
    expect(r.live.size).toBe(100);
    const sf = g.sysFonts;
    expect(sf?.slots.some((s) => s.h === 10)).toBe(false);
    expect(sf?.slots.some((s) => s.h === 200)).toBe(true);
  });

  it("redraws centered and right-justified text over the background it lands on (CLR_NONE)", () => {
    const { g, r, screen } = setup();
    // a background that differs in every column
    for (let y = 0; y < screen.physH; y++) {
      for (let x = 0; x < screen.physW; x++)
        screen.bits.fill(x & 0xff, y * screen.linelen + 3 * x, y * screen.linelen + 3 * x + 3);
    }
    const before = Uint8Array.from(screen.bits);
    const font = fitSysFont(r, "\u040dy", 2048, 24, 0).font;
    const ww = r.measure(font, "ab").cx;
    const left = Math.trunc((200 - ww) / 2);
    drawSysFontText(g, null, str("ab"), 0, 0, 200, 24, ST_CENTER, CLR_NONE, RED_FG);
    expect(px(screen, left, 6)).toEqual(FG);
    // row 0 of the cell has no glyph pixels: it must still show the screen's own columns
    for (let x = left; x < left + ww; x++) expect(px(screen, x, 0)).toEqual([x, x, x]);
    drawSysFontText(g, null, str("ab"), 0, 30, 200, 24, ST_RIGHT, CLR_NONE, RED_FG);
    expect(px(screen, 200 - ww, 36)).toEqual(FG);
    for (let x = 200 - ww; x < 200; x++) expect(px(screen, x, 30)).toEqual([x, x, x]);
    // nothing outside the text was touched
    expect(px(screen, left - 1, 6)).toEqual(
      Array.from(
        before.subarray(6 * screen.linelen + 3 * (left - 1), 6 * screen.linelen + 3 * left),
      ),
    );
  });

  it("rotates centered and right-justified text", () => {
    const { g, r, screen } = setup(100, 100);
    const font = fitSysFont(r, "\u040dy", 2048, 12, 0).font;
    const ww = r.measure(font, "ab").cx;
    // w = 60 runs upward from y + 59; the text's first column is its lowest row
    drawSysFontText(g, null, str("ab"), 10, 5, 60, 12, ST_ROTATE | ST_CENTER, BLUE_BG, RED_FG);
    const lowest = 5 + Math.trunc((60 - ww) / 2) + ww - 1;
    expect(px(screen, 11, lowest)).toEqual(FG);
    expect(px(screen, 11, lowest + 1)).toEqual([0, 0, 0]);
    expect(px(screen, 11, lowest - ww)).toEqual([0, 0, 0]);
    screen.bits.fill(0);
    drawSysFontText(g, null, str("ab"), 10, 5, 60, 12, ST_ROTATE | ST_RIGHT, BLUE_BG, RED_FG);
    expect(px(screen, 11, 5 + ww - 1)).toEqual(FG); // right-justified = at the top
    expect(px(screen, 11, 5 + ww)).toEqual([0, 0, 0]);
    expect(px(screen, 11, 4)).toEqual([0, 0, 0]);
  });

  it("moves a font from the middle of the cache list to the front", () => {
    const { g, r } = setup();
    const heights = (): number[] => {
      const sf = must(g.sysFonts);
      const out: number[] = [];
      for (let i = sf.first; i >= 0; i = sf.slots[i]?.next ?? -1) {
        out.push(sf.slots[i]?.h ?? 0);
        const next = sf.slots[i]?.next ?? -1;
        if (next >= 0) expect(sf.slots[next]?.prev).toBe(i);
      }
      return out;
    };
    for (const h of [20, 22, 24]) drawSysFontText(g, null, str("a"), 0, 0, 50, h, 0, 0, 0);
    expect(heights()).toEqual([24, 22, 20]);
    drawSysFontText(g, null, str("a"), 0, 0, 50, 22, 0, 0, 0);
    expect(heights()).toEqual([22, 24, 20]);
    expect(r.live.size).toBe(3);
  });

  it("draws nothing when breaking on spaces and not even one character fits", () => {
    const { g, r } = setup();
    const adv = r.measure(fitSysFont(r, "\u040dy", 2048, 24, 0).font, "x").cx;
    expect(drawSysFontText(g, null, str("x x"), 0, 0, adv - 1, 24, ST_BRK_SPACE, 0, 0)).toBe(0);
  });

  it("counts UTF-8 bytes like the original for broken input and partial lines", () => {
    const { g, r } = setup();
    const raw = (...b: number[]): Uint8Array => Uint8Array.from([...b, 0]);
    const draw = (t: Uint8Array, w = 280, flags = 0): number =>
      drawSysFontText(g, null, t, 0, 0, w, 24, flags, 0, 0) & 0xffff;
    expect(draw(raw(0xc3, 0x41))).toBe(2); // lead byte without continuation: one byte each
    expect(draw(raw(0x80, 0x41))).toBe(0); // a stray continuation byte stops the count (C)
    const adv = r.measure(fitSysFont(r, "\u040dy", 2048, 24, 0).font, "x").cx;
    // ST_BRK_CHAR keeps one character fewer than fits: 3 fit -> "ab", 4 fit -> "ab€"
    expect(draw(str("ab\u20accd"), 3 * adv, ST_BRK_CHAR)).toBe(2);
    expect(draw(str("ab\u20accd"), 4 * adv, ST_BRK_CHAR)).toBe(5);
  });

  it("InitSysFonts creates a registered system bitmap of at least 2048 pixels width", () => {
    const g = new Gfx();
    g.createScreen(10, 10);
    const sf = initSysFonts(g, new BoxSysFontRenderer(), 100, 50);
    expect([sf.work?.physW, sf.work?.physH]).toEqual([2048, 50]);
    expect(g.bitmaps.isSystem(must(sf.work))).toBe(true);
    expect(g.bitmaps.size).toBe(2);
  });

  it("FreeSysFonts releases fonts and the work bitmap", () => {
    const { g, r } = setup();
    drawSysFontText(g, null, str("a"), 0, 0, 50, 20, 0, 0, 0);
    drawSysFontText(g, null, str("a"), 0, 0, 50, 22, 0, 0, 0);
    freeSysFonts(g);
    expect(r.live.size).toBe(0);
    expect(g.sysFonts).toBeNull();
    expect(g.bitmaps.size).toBe(1);
    expect(drawSysFontText(g, null, str("a"), 0, 0, 50, 20, 0, 0, 0)).toBe(0);
    freeSysFonts(g); // harmless twice
  });

  it("InitSysFonts a second time frees the previous state", () => {
    const { g, r } = setup();
    drawSysFontText(g, null, str("a"), 0, 0, 50, 20, 0, 0, 0);
    const oldWork = g.sysFonts?.work;
    initSysFonts(g, r, 100, 30);
    expect(r.live.size).toBe(0);
    expect(g.bitmaps.list()).not.toContain(oldWork);
    expect(g.bitmaps.size).toBe(2); // screen + new work bitmap
  });
});
