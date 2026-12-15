// Translated from KINT 1.04, © 2000–2002 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// Text of KINT 1 games (SYSFUNCS.CPP FitFont, GetDefaultFont, SYS_GETTEXTSIZE ... SYS_TEXT).
// KINT 1 had no `fonts` file: it drew text with Windows GDI fonts (CreateFont, TextOut) in
// the device context `ddc`. KINT 2.0 replaced that with the bitmap fonts of the `fonts`
// file, so KINT 1 games ship none. Here the GDI calls go to a `SysFontRenderer`, as for the
// system fonts of KINT 5 (sysfont.ts).
import type { Bitmap } from "./bitmap.ts";
import { type Gfx, setupBMD } from "./gfx.ts";
import type { SysFontHandle, SysFontRenderer } from "./sysfont.ts";

/** C `MAXFONTS` of KINT 1.04: the size of its font table. */
export const GDI_MAXFONTS = 30;

/** SYS_GETFONT flags (R37). */
const FIXED = 1;
const BOLD = 2;
const ITALIC = 4;

/** GDI's text state of `ddc`, saved by SYS_BEGTEXT and restored by SYS_ENDTEXT. */
interface TextModes {
  /** -1 (TRANSPARENT) or the COLORREF of an OPAQUE background. */
  back: number;
  text: number;
  font: number;
}

/** Windows-1252 0x80-0x9F (the rest is Latin-1); unassigned bytes stay as they are. */
const CP1252_80 =
  "\u20ac\x81\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\x8d\u017d\x8f" +
  "\x90\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\x9d\u017e\u0178";

/** TextOutA's string: the bytes up to the NUL, in the ANSI code page (Windows-1252). */
export function decodeAnsi(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) {
    if (b === 0) break;
    s += b >= 0x80 && b < 0xa0 ? CP1252_80.charAt(b - 0x80) : String.fromCharCode(b);
  }
  return s;
}

export class GdiText {
  private readonly renderer: SysFontRenderer;
  private readonly warn: (message: string) => void;
  /** Fonts[]: the GDI font of each handle, null where the slot is free. */
  private readonly fonts: (SysFontHandle | null)[] = [];
  /** The font of a new BEGTEXT (GetDefaultFont), -1 before InitScreen. */
  private defFont = -1;
  /** A new device context: opaque white background, black text, the system font. */
  private modes: TextModes = { back: 0xffffff, text: 0, font: -1 };
  private readonly saved: TextModes[] = [];

  constructor(renderer: SysFontRenderer, warn: (message: string) => void) {
    this.renderer = renderer;
    this.warn = warn;
    for (let i = 0; i < GDI_MAXFONTS; i++) this.fonts.push(null);
  }

  /** GetDefaultFont, part of InitScreen: the font that fits "Wy" into 1/40 of the display. */
  initScreen(screenW: number, screenH: number): void {
    const old = this.font(this.defFont);
    if (old !== null) {
      this.renderer.deleteFont(old);
      this.fonts[this.defFont] = null;
    }
    this.defFont = this.fitFont("Wy", screenW, Math.trunc(screenH / 40), 0).handle;
  }

  /** CreateFont(-height, ...) as KINT 1 asks for it. */
  private create(height: number, flags: number): SysFontHandle {
    const fixed = (flags & FIXED) !== 0;
    return this.renderer.createFont({
      family: fixed ? "Courier New" : "Arial",
      fixedPitch: fixed,
      serif: false,
      bold: (flags & BOLD) !== 0,
      italic: (flags & ITALIC) !== 0,
      underline: false,
      height,
    });
  }

  /**
   * Port of FitFont: the largest font, from 10 pixels up in steps of 2, in which `text` is
   * smaller than w x h (at least 4 pixels; for an empty text or one that never fits, 8),
   * put into a free slot. Returns the handle and the extent of "W" in it.
   */
  fitFont(
    text: string,
    w: number,
    h: number,
    flags: number,
  ): { handle: number; size: { cx: number; cy: number } } {
    const r = this.renderer;
    const len = text.length;
    let i = 8;
    let font: SysFontHandle;
    let siz: { cx: number; cy: number };
    for (;;) {
      i += 2;
      font = this.create(i, flags);
      siz = r.measure(font, text);
      r.deleteFont(font);
      if (len === 0 || siz.cx >= w || siz.cy >= h) break;
    }
    for (;;) {
      i -= 2;
      font = this.create(i, flags);
      siz = r.measure(font, text);
      if (i <= 4 || (siz.cx < w && siz.cy < h)) break;
      r.deleteFont(font);
    }
    if (len === 0 || siz.cx >= w || siz.cy >= h) {
      r.deleteFont(font);
      font = this.create(8, flags);
    }
    const size = r.measure(font, "W");
    const handle = this.fonts.indexOf(null);
    if (handle < 0) {
      // C shows "Too many FONTS created by .KE" and hands out the handle MAXFONTS
      this.warn("Too many FONTS created by .KE");
      r.deleteFont(font);
      return { handle: GDI_MAXFONTS, size };
    }
    this.fonts[handle] = font;
    return { handle, size };
  }

  /** The font of a handle, null for a free or invalid one. */
  private font(handle: number): SysFontHandle | null {
    return handle >= 0 && handle < GDI_MAXFONTS ? (this.fonts[handle] ?? null) : null;
  }

  /** The font selected into `ddc` (GDI's system font before any: the default font). */
  private current(): SysFontHandle {
    const font = this.font(this.modes.font) ?? this.font(this.defFont);
    if (font !== null) return font;
    this.defFont = this.fitFont("Wy", 640, 12, 0).handle; // no InitScreen yet
    return this.current();
  }

  /** GetTextMetrics' tmAscent of a font (of the current one for an invalid handle). */
  ascent(handle: number): number {
    return this.renderer.ascent(this.font(handle) ?? this.current());
  }

  /** SYS_RELFONT */
  release(handle: number): void {
    const font = this.font(handle);
    if (font === null) return;
    this.renderer.deleteFont(font);
    this.fonts[handle] = null;
  }

  /** SYS_BEGTEXT: saves the text state and selects the default font. */
  begin(): void {
    this.saved.push({ ...this.modes });
    this.modes.font = this.defFont;
  }

  /** SYS_ENDTEXT */
  end(): void {
    // C reads Moldie[-1] for an ENDTEXT without BEGTEXT: keep the state instead
    const m = this.saved.pop();
    if (m) this.modes = m;
  }

  /** SYS_TEXTSTYLE: `back` -1 for a transparent background; an invalid font is ignored. */
  style(back: number, text: number, font: number): void {
    this.modes.back = back === 0xffffffff ? -1 : back;
    this.modes.text = text;
    if (this.font(font) !== null) this.modes.font = font;
  }

  /** SYS_GETTEXTSIZE: GetTextExtentPoint32 and tmAscent of the current font. */
  textSize(bytes: Uint8Array): { w: number; h: number; a: number } {
    const font = this.current();
    const { cx, cy } = this.renderer.measure(font, decodeAnsi(bytes));
    return { w: cx, h: cy, a: this.renderer.ascent(font) };
  }

  /** SYS_TEXT: TextOut at (x, y), the top left of the text, into `bm` (null: the screen). */
  text(g: Gfx, bm: Bitmap | null, x: number, y: number, bytes: Uint8Array): void {
    const s = decodeAnsi(bytes);
    if (s.length === 0) return;
    const font = this.current();
    const r = this.renderer;
    const { cx, cy } = r.measure(font, s);
    const dBM = setupBMD(g, bm);
    // the glyphs may reach past the advance (italics, overhangs)
    const width = Math.max(0, cx) + cy;
    const height = cy;
    if (width <= 0 || height <= 0) return;
    const x1 = Math.max(x, g.tdclipX1);
    const y1 = Math.max(y, g.tdclipY1);
    const x2 = Math.min(x + width, g.tdclipX2);
    const y2 = Math.min(y + height, g.tdclipY2);
    if (x1 >= x2 || y1 >= y2) return;
    const cov = r.render(font, s, width, height);
    const bits = g.tdbits;
    const stepX = g.tdstepX;
    const stepY = g.tdstepY;
    const back = this.modes.back;
    const opaqueRight = Math.min(x + cx, x2); // OPAQUE fills the text's cell, cx x cy
    const tb = (this.modes.text >>> 16) & 0xff;
    const tg = (this.modes.text >>> 8) & 0xff;
    const tr = this.modes.text & 0xff;
    for (let py = y1; py < y2; py++) {
      let p = g.tdpbits + stepY * py + stepX * x1;
      let c = (py - y) * width + (x1 - x);
      for (let px = x1; px < x2; px++, p += stepX, c++) {
        if (back >= 0 && px < opaqueRight) {
          bits[p] = (back >>> 16) & 0xff;
          bits[p + 1] = (back >>> 8) & 0xff;
          bits[p + 2] = back & 0xff;
        }
        const a = cov[c] ?? 0;
        if (a === 0) continue;
        bits[p] = Math.trunc(((bits[p] ?? 0) * (255 - a) + tb * a + 127) / 255);
        bits[p + 1] = Math.trunc(((bits[p + 1] ?? 0) * (255 - a) + tg * a + 127) / 255);
        bits[p + 2] = Math.trunc(((bits[p + 2] ?? 0) * (255 - a) + tr * a + 127) / 255);
      }
    }
    g.invalidate(dBM, x1, y1, x2, y2);
  }

  /** Frees every font (the end of the program). */
  free(): void {
    for (let i = 0; i < GDI_MAXFONTS; i++) this.release(i);
    this.defFont = -1;
  }
}
