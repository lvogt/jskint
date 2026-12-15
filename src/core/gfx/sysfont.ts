// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// System fonts (pmach.c FitSysFont, InitSysFonts, FreeSysFonts, DrawSysFontText): text in
// the operating system's outline fonts, as opposed to the bitmap fonts of the `fonts` file.
// The original drives Windows GDI (CreateFontIndirectW, GetTextExtentPoint32W, TextOutW into a
// DIB section). Here the GDI calls are replaced by a `SysFontRenderer` supplied by the
// platform (e.g. OffscreenCanvas); everything else is ported literally. See README.
import { decodeUtf8 } from "../vfs/utf8.ts";
import { type Bitmap, BMO_270, BMO_NORMAL } from "./bitmap.ts";
import { bltBMB } from "./blit.ts";
import type { Gfx } from "./gfx.ts";

/** SysFont flags (pmach.c ST_*). */
export const ST_FIXED = 1;
export const ST_BOLD = 2;
export const ST_ITALIC = 4;
export const ST_UNDERLINED = 8;
export const ST_SERIF = 16;
export const ST_CENTER = 32;
export const ST_RIGHT = 64;
export const ST_ROTATE = 128;
export const ST_BRK_CHAR = 256;
export const ST_BRK_SPACE = 512;
/** Only measure: the target bitmap is not drawn to. */
export const ST_CALC_LEN = 32768;
/** The flags that select the font (the rest only affect layout). */
export const ST_FONT_CHARS = ST_FIXED | ST_BOLD | ST_ITALIC | ST_UNDERLINED | ST_SERIF;

/** COLORREF "no colour" (CLR_NONE). */
export const CLR_NONE = 0xffffffff;

const SYSFONTMINW = 2048;
const NUMSYSFONT = 100;

/** What FitSysFont asks GDI for (the LOGFONTW fields it sets). */
export interface SysFontStyle {
  /** "Courier New" (fixed), "Times New Roman" (serif) or "Tahoma". */
  family: string;
  fixedPitch: boolean;
  serif: boolean;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  /**
   * Em height in device pixels (GDI: -lfHeight, i.e. the character height without the
   * internal leading): `trunc(points * logPixelsY / 72)`.
   */
  height: number;
}

/** An opaque font object of the renderer. */
export type SysFontHandle = object | number;

/** The GDI services DrawSysFontText needs. Strings are UTF-16 (as WCHAR), without NULs. */
export interface SysFontRenderer {
  /** GetDeviceCaps(LOGPIXELSY): pixels per inch (96 on a normal Windows setup). */
  readonly logPixelsY: number;
  /** CreateFontIndirectW */
  createFont(style: SysFontStyle): SysFontHandle;
  /** DeleteObject */
  deleteFont(font: SysFontHandle): void;
  /**
   * GetTextExtentPoint32W: advance width `cx` of the string and the cell height `cy`
   * (ascent + descent, including internal leading) of the font.
   */
  measure(font: SysFontHandle, text: string): { cx: number; cy: number };
  /** GetTextMetrics' tmAscent: from the top of the cell to the baseline. */
  ascent(font: SysFontHandle): number;
  /**
   * TextOutW at (0, 0) with TA_LEFT | TA_TOP (the top left of the cell) into a `width` x
   * `height` area: returns the glyph coverage, 0 (nothing) to 255 (solid), one byte per
   * pixel, rows top to bottom. Underline is part of the glyphs. Anti-aliased where the
   * platform does so.
   */
  render(font: SysFontHandle, text: string, width: number, height: number): Uint8Array;
}

/** `LOGFONTW` setup of FitSysFont, for a given pixel size. */
function fontStyle(flags: number, height: number): SysFontStyle {
  const fixed = (flags & ST_FIXED) !== 0;
  const serif = (flags & ST_SERIF) !== 0;
  return {
    family: fixed ? "Courier New" : serif ? "Times New Roman" : "Tahoma",
    fixedPitch: fixed,
    serif: !fixed && serif,
    bold: (flags & ST_BOLD) !== 0,
    italic: (flags & ST_ITALIC) !== 0,
    underline: (flags & ST_UNDERLINED) !== 0,
    height,
  };
}

/**
 * Port of FitSysFont: creates the font (family and style from `flags`) of the largest point
 * size, starting from 9 pt, for which `text` is smaller than w x h pixels (at least 4 pt; for
 * an empty text, 8 pt). Returns the font and its extent for `text`.
 */
export function fitSysFont(
  r: SysFontRenderer,
  text: string,
  w: number,
  h: number,
  flags: number,
): { font: SysFontHandle; size: { cx: number; cy: number } } {
  const len = text.length;
  let i = 8;
  const create = (pt: number): SysFontHandle =>
    r.createFont(fontStyle(flags, Math.trunc((pt * r.logPixelsY) / 72)));
  let font: SysFontHandle;
  let siz: { cx: number; cy: number };
  for (;;) {
    ++i;
    font = create(i);
    siz = r.measure(font, text);
    r.deleteFont(font);
    if (len === 0 || siz.cx >= w || siz.cy >= h) break;
  }
  for (;;) {
    --i;
    font = create(i);
    siz = r.measure(font, text);
    if (i <= 4 || (siz.cx < w && siz.cy < h)) break;
    r.deleteFont(font);
  }
  if (len === 0 || siz.cx >= w || siz.cy >= h) {
    r.deleteFont(font);
    font = create(i);
  }
  return { font, size: r.measure(font, text) };
}

interface SysFontSlot {
  font: SysFontHandle | null;
  /** -1: slot is free. */
  h: number;
  flags: number;
  prev: number;
  next: number;
}

/**
 * The state of InitSysFonts(): the font cache (up to 100 fonts in a most-recently-used list),
 * the work bitmap `SysFontBMB` and the renderer. The work bitmap is a system bitmap of
 * `max(w, 2048)` x `h` pixels (the arguments of InitSysFonts) registered with `Gfx.bitmaps`.
 */
export class SysFonts {
  readonly renderer: SysFontRenderer;
  work: Bitmap | null;
  readonly slots: SysFontSlot[] = [];
  /** Index of the most-recently-used font, -1 for none. */
  first = -1;
  /**
   * Text colour of the (GDI) device context. SetTextColor(CLR_NONE) is assumed to be rejected
   * by GDI (unverified, see README).
   */
  textColor = 0;

  constructor(renderer: SysFontRenderer, work: Bitmap | null) {
    this.renderer = renderer;
    this.work = work;
    for (let i = 0; i < NUMSYSFONT; i++) {
      this.slots.push({ font: null, h: -1, flags: -1, prev: -1, next: -1 });
    }
  }
}

/**
 * Port of InitSysFonts(w, h) (SYS_ SysFunc 30).
 *
 * Deviation: a second call frees the previous state first (FreeSysFonts); C leaks its fonts
 * and leaves the old work bitmap in the bitmap list.
 */
export function initSysFonts(g: Gfx, renderer: SysFontRenderer, w: number, h: number): SysFonts {
  if (g.sysFonts) freeSysFonts(g);
  if (w < SYSFONTMINW) w = SYSFONTMINW;
  const work = g.bitmaps.create(w, h, true);
  g.sysFonts = new SysFonts(renderer, work);
  return g.sysFonts;
}

/** Port of FreeSysFonts() (SysFunc 31). */
export function freeSysFonts(g: Gfx): void {
  const sf = g.sysFonts;
  if (!sf) return;
  while (sf.first >= 0) {
    const s = sf.slots[sf.first];
    if (!s) break;
    const next = s.next;
    if (s.font !== null) sf.renderer.deleteFont(s.font);
    s.prev = s.next = -1;
    sf.first = next;
  }
  g.bitmaps.delete(sf.work);
  sf.work = null;
  g.sysFonts = null;
}

/**
 * MultiByteToWideChar(CP_UTF8) of the NUL terminated string at the start of `text`: the
 * UTF-16 string (a JS string already is one: indices and lengths count WCHARs).
 */
function toWide(text: Uint8Array): string {
  const nul = text.indexOf(0);
  return decodeUtf8(nul < 0 ? text : text.subarray(0, nul));
}

/** Fills the rectangle (0, 0, right, bottom) of the (normally oriented) work bitmap. */
function fillWork(work: Bitmap, right: number, bottom: number, color: number): void {
  const r = Math.min(right, work.physW);
  const b = Math.min(bottom, work.physH);
  const c0 = (color >>> 16) & 0xff; // B
  const c1 = (color >>> 8) & 0xff; // G
  const c2 = color & 0xff; // R
  for (let y = 0; y < b; y++) {
    let o = y * work.linelen;
    for (let x = 0; x < r; x++) {
      work.bits[o++] = c0;
      work.bits[o++] = c1;
      work.bits[o++] = c2;
    }
  }
}

/** TextOutW with transparent background: blends the text colour into the work bitmap. */
function textOut(sf: SysFonts, work: Bitmap, font: SysFontHandle, text: string, h: number): void {
  if (text.length === 0) return;
  const { cx } = sf.renderer.measure(font, text);
  const width = Math.min(work.physW, Math.max(0, cx) + h + 2); // room for italic overhang
  const height = Math.min(work.physH, h);
  if (width <= 0 || height <= 0) return;
  const cov = sf.renderer.render(font, text, width, height);
  const c = sf.textColor;
  const s = [(c >>> 16) & 0xff, (c >>> 8) & 0xff, c & 0xff]; // B, G, R
  for (let y = 0; y < height; y++) {
    let o = y * work.linelen;
    for (let x = 0; x < width; x++, o += 3) {
      const a = cov[y * width + x] ?? 0;
      if (a === 0) continue;
      for (let k = 0; k < 3; k++) {
        const d = work.bits[o + k] ?? 0;
        work.bits[o + k] = Math.trunc((d * (255 - a) + (s[k] ?? 0) * a + 127) / 255);
      }
    }
  }
}

/**
 * Port of DrawSysFontText(pBM, pText, x, y, w, h, flags, bclr, fclr, pW), SysFunc 32.
 *
 * Draws the UTF-8 string `text` (NUL terminated; `Uint8Array` starting at `pText`) with a
 * system font fitted to height `h` into the w x h rectangle at (x, y) of `pBM` (null: the
 * screen), through the work bitmap. Flags are the `ST_*` constants. `bclr` / `fclr` are
 * COLORREFs (0x00BBGGRR); `bclr = CLR_NONE` keeps the background. Returns the DWORD the
 * K program gets in R16: the number of UTF-8 bytes used up in the low word, the pixel
 * width of the drawn text in the high word. Returns 0 if nothing is drawn (no work bitmap,
 * w or h 0, empty text, or not even one character fits when breaking text).
 *
 * `pW` of the C signature is never written by the original (that code is commented out) and
 * is not part of this port. With ST_CALC_LEN the target is not drawn to; the original still
 * copies from `pBM` into the work bitmap for CLR_NONE, which is skipped here.
 */
export function drawSysFontText(
  g: Gfx,
  pBM: Bitmap | null,
  text: Uint8Array,
  x: number,
  y: number,
  w: number,
  h: number,
  flags: number,
  bclr: number,
  fclr: number,
): number {
  const sf = g.sysFonts;
  const work = sf?.work;
  /// bail if nothing to do
  if (!sf || !work || w === 0 || h === 0 || (text[0] ?? 0) === 0) return 0;
  bclr >>>= 0;
  fclr >>>= 0;
  if (bclr === CLR_NONE) flags &= ~ST_ROTATE; // don't allow rotate if we're not filling the background
  const slots = sf.slots;
  const slot = (i: number): SysFontSlot => {
    const s = slots[i];
    if (!s) throw new RangeError(`font slot ${i}`);
    return s;
  };

  /// find or create the desired font
  let i = sf.first;
  let j = 0;
  let fontix = 0;
  for (; i >= 0 && (slot(i).h !== h || slot(i).flags !== (flags & ST_FONT_CHARS)); j++) {
    fontix = i; // last 'good' SysFont found (the least-used one, in case we're out of slots)
    i = slot(i).next;
  }
  if (i < 0) {
    /// font doesn't already exist
    if (j >= NUMSYSFONT) {
      /// there's NO room for another: delete the least-used font
      const s = slot(fontix);
      if (s.next >= 0) slot(s.next).prev = s.prev;
      if (s.prev >= 0) slot(s.prev).next = s.next;
      if (s.font !== null) sf.renderer.deleteFont(s.font);
    } else {
      for (fontix = 0; fontix < NUMSYSFONT; fontix++) if (slot(fontix).h < 0) break;
    }
    // U+040D (Cyrillic I with grave: tallest character) and 'y' (descender) set the height
    const s = slot(fontix);
    s.font = fitSysFont(sf.renderer, String.fromCharCode(0x040d, 0x79), 2048, h, flags).font;
    s.h = h;
    s.flags = flags & ST_FONT_CHARS;
    s.prev = -1;
    s.next = sf.first;
    if (s.next >= 0) slot(s.next).prev = fontix;
    sf.first = fontix;
  } else {
    fontix = i;
    if (fontix !== sf.first) {
      const s = slot(fontix);
      const n = s.next;
      const p = s.prev;
      if (n >= 0) slot(n).prev = p;
      if (p >= 0) slot(p).next = n;
      s.prev = -1;
      if (sf.first >= 0) slot(sf.first).prev = fontix;
      s.next = sf.first;
      sf.first = fontix;
    }
  }

  /// set up for text drawing to the work bitmap
  if (fclr !== CLR_NONE) sf.textColor = fclr & 0xffffff;
  const font = slot(sf.first).font;
  if (font === null) return 0;
  const r = sf.renderer;

  const wbuf = toWide(text);
  const wcnt = wbuf.length + 1; // includes the NUL
  const measure = (n: number): number => r.measure(font, wbuf.slice(0, n)).cx;

  let curend = wcnt - 1;
  if (measure(curend) > w) {
    // if the string won't fit
    let breakAny = false;
    if ((flags & ST_BRK_SPACE) !== 0) {
      let lastSpace = 0;
      for (curend = 0; curend < wcnt; curend++) {
        if (wbuf.charCodeAt(curend) === 0x20) lastSpace = curend;
        if (measure(curend + 1) > w) {
          if (curend === 0) return 0; // not room to output even a single char
          if (lastSpace === 0 && (flags & ST_BRK_CHAR) !== 0) {
            breakAny = true;
            break;
          }
          while (curend && lastSpace >= 0 && curend > lastSpace) --curend;
          break;
        }
      }
    } else if ((flags & ST_BRK_CHAR) !== 0) {
      breakAny = true;
    }
    if (breakAny) {
      for (curend = 0; curend < wcnt; curend++) {
        if (measure(curend + 1) > w) {
          if (curend === 0) return 0; // not room to output even a single char
          --curend;
          break;
        }
      }
    }
  }

  if (bclr === CLR_NONE) {
    // the text is drawn over a copy of the target
    if ((flags & ST_CALC_LEN) === 0) bltBMB(g, work, 0, 0, pBM, x, y, w, h, 0, 0);
  } else {
    fillWork(work, (flags & ST_ITALIC) !== 0 ? Math.min(w + h, 2048) : w, h, bclr);
  }
  const shown = wbuf.slice(0, curend);
  let ww = r.measure(font, shown).cx;
  textOut(sf, work, font, shown, h);

  if (curend && (flags & ST_ITALIC) !== 0) ww += Math.trunc(h / 6); // a little slop for italics

  if ((flags & ST_CALC_LEN) === 0) {
    if ((flags & ST_ROTATE) !== 0) {
      // rotate the work bitmap
      const t = work.logH;
      work.logH = work.logW;
      work.logW = t;
      work.orient = BMO_270;
      work.clipX1 = work.clipY1 = 0;
      work.clipX2 = work.physH;
      work.clipY2 = work.physW;
    }
    const rot = (flags & ST_ROTATE) !== 0;
    if ((flags & ST_CENTER) !== 0) {
      if (bclr === CLR_NONE) {
        // redo the text on the proper background image
        bltBMB(g, work, 0, 0, pBM, x + Math.trunc((w - ww) / 2), y, ww, h, 0, 0);
        textOut(sf, work, font, shown, h);
      }
      if (rot) {
        bltBMB(g, pBM, x, y + Math.trunc((w - ww) / 2), work, 0, work.physW - ww, h, ww, 0, 0);
      } else {
        bltBMB(g, pBM, x + Math.trunc((w - ww) / 2), y, work, 0, 0, ww, h, 0, 0);
      }
    } else if ((flags & ST_RIGHT) !== 0) {
      if (bclr === CLR_NONE) {
        bltBMB(g, work, 0, 0, pBM, x + w - ww, y, ww, h, 0, 0);
        textOut(sf, work, font, shown, h);
      }
      if (rot) bltBMB(g, pBM, x, y, work, 0, work.physW - ww, h, ww, 0, 0);
      else bltBMB(g, pBM, x + w - ww, y, work, 0, 0, ww, h, 0, 0);
    } else if (rot) {
      bltBMB(
        g,
        pBM,
        x,
        y + w - ww,
        work,
        0,
        work.physW - Math.min(w, ww),
        h,
        Math.min(w, ww),
        0,
        0,
      );
    } else {
      bltBMB(g, pBM, x, y, work, 0, 0, Math.min(w, ww), h, 0, 0);
    }
    if (rot) {
      // rotate the work bitmap back
      const t = work.logH;
      work.logH = work.logW;
      work.logW = t;
      work.orient = BMO_NORMAL;
      work.clipX1 = work.clipY1 = 0;
      work.clipX2 = work.physW;
      work.clipY2 = work.physH;
    }
  }

  // number of UTF-8 bytes used by the `curend` characters (as the original counts them)
  let n = 0;
  for (let savend = curend; savend && (text[n] ?? 0) !== 0; --savend) {
    const c = text[n] ?? 0;
    if ((c & 0x80) !== 0) {
      const cont = (k: number): boolean => ((text[k] ?? 0) & 0xc0) === 0x80;
      if ((c & 0xe0) === 0xc0) {
        if (cont(++n)) ++n;
      } else if ((c & 0xf0) === 0xe0) {
        if (cont(++n) && cont(++n)) ++n;
      } else if ((c & 0xf8) === 0xf0) {
        if (cont(++n) && cont(++n) && cont(++n)) ++n;
      }
    } else {
      ++n;
    }
  }
  return ((ww << 16) + n) >>> 0;
}
