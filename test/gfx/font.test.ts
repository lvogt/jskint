// Differential tests: the bitmap font functions (TextSizeBMB, TextBMB, FitFont) and loading the
// `fonts` file, against the original C. Run with a synthetic fonts file (covering glyph widths
// of every chunk size) and, if available, the real KINT `fonts` file (KINT_FONTS, KINT_VENDOR
// or vendor/kint50/bin/fonts).
import { readFileSync } from "node:fs";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { fitFont, Fonts, loadFonts, textBMB, textSizeBMB } from "../../src/core/gfx/font.ts";
import type { Gfx } from "../../src/core/gfx/gfx.ts";
import { KFiles } from "../../src/core/vfs/kfiles.ts";
import { MemFS } from "../../src/core/vfs/memfs.ts";
import { prng } from "../cpu/differential.ts";
import { createRefGfx, realFontsPath, type RefGfx } from "../reference/ref-gfx.ts";
import { bmIdx, bmSpecArb, fuzz, FUZZ_RUNS, runDifferential, worldArb } from "./diff.ts";

const r = createRefGfx();

/** Bytes per pixel line of a glyph with `cw` columns, as TextBMB consumes them. */
function lineBytes(cw: number): number {
  let n = 0;
  while (cw > 24) {
    const m = Math.min(32, cw);
    cw -= m;
    n += 4;
  }
  while (cw > 8) {
    const m = Math.min(16, cw);
    cw -= m;
    n += 2;
  }
  return n + (cw ? 1 : 0);
}

/** A random but structurally valid `fonts` file. */
function syntheticFonts(seed: number): Uint8Array {
  const rand = prng(seed);
  const numFonts = 1 + (rand() % 3);
  const out: number[] = [];
  const u16 = (v: number): void => void out.push(v & 0xff, (v >>> 8) & 0xff);
  const u32 = (v: number): void =>
    void out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24);
  const set32 = (at: number, v: number): void => {
    for (let i = 0; i < 4; i++) out[at + i] = (v >>> (8 * i)) & 0xff;
  };
  u16(numFonts);
  const tableAt = out.length;
  for (let i = 0; i < numFonts; i++) u32(0);
  for (let f = 0; f < numFonts; f++) {
    set32(tableAt + 4 * f, out.length);
    const height = 6 + (rand() % 10);
    u16(height);
    u16(1 + (rand() % height));
    u16(rand() % 8);
    const glyphTable = out.length;
    for (let c = 0; c < 192; c++) u32(0);
    for (let c = 0; c < 192; c++) {
      set32(glyphTable + 4 * c, out.length);
      const cw = rand() % 4 === 0 ? rand() % 49 : rand() % 12;
      const ch = rand() % (height + 1);
      const toppad = rand() % (height - ch + 1);
      out.push(cw, toppad, ch, cw + (rand() % 4));
      for (let i = 0; i < ch * lineBytes(cw); i++) out.push(rand() & 0xff);
    }
  }
  return Uint8Array.from(out);
}

const textArb = fc.uint8Array({ minLength: 0, maxLength: 8 }).map((a) => a.map((v) => v || 0x41));

function fontTests(label: string, getData: () => Uint8Array): void {
  describe(label, () => {
    if (!r) return;
    const data = getData();
    const numFonts = new Fonts(data).numFonts;
    const setup = (g: Gfx, ref: RefGfx): void => {
      g.fonts = new Fonts(data);
      ref.loadFonts(data);
    };
    const world = worldArb(fc.array(bmSpecArb(), { minLength: 1, maxLength: 1 })).chain((w) =>
      fc.integer({ min: 0, max: numFonts - 1 }).map((font) => ({ ...w, font })),
    );

    it("TextSizeBMB", () => {
      fuzz(
        r,
        "TextSizeBMB",
        world,
        () => textArb,
        (str) => ({
          ts: (s) => {
            const size = textSizeBMB(s.g, str);
            const ref = r.textSize(str);
            expect(size).toEqual(ref);
          },
          ref: () => undefined,
        }),
        setup,
      );
    });

    it("FitFont", () => {
      fuzz(
        r,
        "FitFont",
        world,
        () =>
          fc.tuple(
            textArb,
            fc.integer({ min: 0, max: 200 }),
            fc.integer({ min: 0, max: 40 }),
            fc.integer({ min: 0, max: 7 }),
          ),
        ([str, w, h, flags]) => ({
          ts: (s) => {
            expect(fitFont(s.g, str, w, h, flags)).toBe(r.x.fitFont(r.bytes(str), w, h, flags));
          },
          ref: () => undefined,
        }),
        setup,
      );
    });

    it("TextBMB", () => {
      fuzz(
        r,
        "TextBMB",
        world,
        (w) =>
          fc.tuple(
            bmIdx(w.bms.length),
            fc.integer({ min: -30, max: 60 }),
            fc.integer({ min: -20, max: 45 }),
            textArb,
          ),
        ([i, x, y, str]) => ({
          ts: (s) => {
            textBMB(s.g, s.ts(i), x, y, str);
          },
          ref: (s) => {
            r.x.text(s.ref(i), x, y, r.bytes(str));
          },
        }),
        setup,
      );
    });
  });
}

describe.skipIf(!r)("bitmap fonts vs. reference", () => {
  fontTests("synthetic fonts", () => syntheticFonts(12345));
  fontTests("synthetic fonts 2", () => syntheticFonts(777));
  const real = realFontsPath();
  if (real) fontTests("real fonts file", () => new Uint8Array(readFileSync(real)));
  else it.skip("real fonts file (not found: set KINT_FONTS)", () => undefined);

  it("loadFonts reads the file from the game folder", () => {
    const data = syntheticFonts(5);
    const install = new MemFS();
    install.mkdir("GAME");
    install.writeFile("GAME/fonts", data);
    const files = new KFiles({ install, userData: new MemFS(), game: "GAME" });
    const fonts = loadFonts(files);
    expect(fonts?.numFonts).toBe(new Fonts(data).numFonts);
    expect(Array.from(fonts?.data ?? [])).toEqual(Array.from(data));
    install.remove("GAME/fonts");
    expect(loadFonts(new KFiles({ install, userData: new MemFS(), game: "GAME" }))).toBeNull();
  });

  it("text drawn with every font and clip combination", () => {
    // a deterministic sweep over clip positions for one string
    if (!r) return;
    const data = syntheticFonts(99);
    const str = Uint8Array.from([72, 105, 0xe9, 0x85, 33]);
    for (let seed = 0; seed < Math.min(FUZZ_RUNS, 50); seed++) {
      const world = {
        bms: [{ w: 30, h: 20, orient: seed % 8, seed, mask: false, clip: null, palette: 3 }],
        screen: 0,
        alphaD: seed % 3 === 0 ? 100 : 0,
        lineStyle: 0xffffffff,
        textColor: 0x123456,
        backColor: seed % 2 ? 0xffffffff : 0x654321,
        font: 0,
      };
      runDifferential(
        r,
        world,
        {
          ts: (s) => {
            textBMB(s.g, s.ts(0), seed - 20, seed % 15, str);
          },
          ref: (s) => {
            r.x.text(s.ref(0), seed - 20, seed % 15, r.bytes(str));
          },
        },
        (g, ref) => {
          g.fonts = new Fonts(data);
          ref.loadFonts(data);
        },
      );
    }
  });
});
