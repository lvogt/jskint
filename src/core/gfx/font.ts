// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// KINT's built-in bitmap fonts: the `fonts` file (SysStartup), FitFont, TextSizeBMB, TextBMB.
//
// File layout (little endian): WORD numFonts; DWORD offsets of the fonts (from the start of
// the file). Each font: WORD cell height, WORD ascent, WORD flags (1 = fixed pitch, 2 = bold,
// 4 = italic), then 192 DWORD offsets of glyphs (characters 32-127 and 160-255). Each glyph:
// BYTE columns of pixel data, BYTE blank lines at top, BYTE lines of pixel data, BYTE advance
// width, then per line ceil(columns / 8) bytes of bits (least significant bit = left),
// grouped in DWORDs for 25+ columns and WORDs for 9+ columns as the C code reads them.
import { DIR_GAME, O_RDBIN, SEEK_END, SEEK_SET } from "../constants.ts";
import type { KFiles } from "../vfs/kfiles.ts";
import type { Bitmap } from "./bitmap.ts";
import { blend } from "./blit.ts";
import { rectBMB } from "./draw.ts";
import type { Gfx } from "./gfx.ts";
import { GfxError, setupBMD } from "./gfx.ts";

/** The contents of the `fonts` file. */
export class Fonts {
  readonly data: Uint8Array;
  readonly numFonts: number;

  constructor(data: Uint8Array) {
    this.data = data;
    this.numFonts = this.u16(0);
  }

  /** Unaligned little-endian reads; out-of-range bytes read as 0. */
  u8(o: number): number {
    return this.data[o] ?? 0;
  }
  u16(o: number): number {
    return this.u8(o) | (this.u8(o + 1) << 8);
  }
  u32(o: number): number {
    return (
      (this.u8(o) | (this.u8(o + 1) << 8) | (this.u8(o + 2) << 16) | (this.u8(o + 3) << 24)) >>> 0
    );
  }

  /** pFontTable[i]: offset of font `i`. */
  fontOffset(i: number): number {
    return this.u32(2 + 4 * i);
  }

  /** Cell height of font `i` (SYS_GETFONT R38). */
  height(i: number): number {
    return this.u16(this.fontOffset(i));
  }
  /** Ascending (non-descending) height of font `i` (SYS_GETFONT R37). */
  ascent(i: number): number {
    return this.u16(this.fontOffset(i) + 2);
  }
  /** Offset of the glyph of table index `c` (0-191) in font `i`. */
  glyphOffset(i: number, c: number): number {
    return this.u32(this.fontOffset(i) + 6 + 4 * c);
  }
}

/** Number of glyph table entries per font (characters 32-127 and 160-255). */
const GLYPHS = 192;

/** Bytes of pixel data per glyph line, chunked like TextBMB reads them. */
function glyphLineBytes(columns: number): number {
  let bytes = 0;
  let c = columns;
  while (c > 24) {
    c -= Math.min(32, c);
    bytes += 4;
  }
  while (c > 8) {
    c -= Math.min(16, c);
    bytes += 2;
  }
  return c ? bytes + 1 : bytes;
}

/**
 * Checks that a `fonts` file is complete: the font table, every font header and glyph table,
 * and every glyph's pixel data lie inside the file. Returns a description of the first
 * problem, or null if the file is usable. (The C code trusts the file and would read
 * garbage; here a broken file is rejected when it is loaded.)
 */
export function checkFonts(data: Uint8Array): string | null {
  const f = new Fonts(data);
  if (data.length < 2) return "file too short";
  if (f.numFonts === 0) return "no fonts";
  if (2 + 4 * f.numFonts > data.length) return `font table of ${f.numFonts} fonts is truncated`;
  for (let i = 0; i < f.numFonts; i++) {
    const font = f.fontOffset(i);
    if (font + 6 + 4 * GLYPHS > data.length) return `font ${i} header is outside the file`;
    for (let c = 0; c < GLYPHS; c++) {
      const glyph = f.glyphOffset(i, c);
      if (glyph + 4 > data.length) return `font ${i} glyph ${c} is outside the file`;
      const end = glyph + 4 + f.u8(glyph + 2) * glyphLineBytes(f.u8(glyph));
      if (end > data.length) return `font ${i} glyph ${c} pixel data is truncated`;
    }
  }
  return null;
}

export class FontsError extends Error {
  override name = "FontsError";
}

/**
 * The font part of SysStartup: loads the `fonts` file from the game folder. The C code shows
 * "FONTS file missing" and exits when it is absent; here null is returned in that case.
 * Throws a FontsError if the file is unreadable or fails `checkFonts`.
 */
export function loadFonts(files: KFiles): Fonts | null {
  const hFile = files.open("fonts", O_RDBIN, DIR_GAME);
  if (hFile === -1) return null;
  const fileSize = files.seek(hFile, 0, SEEK_END);
  files.seek(hFile, 0, SEEK_SET);
  const data = new Uint8Array(fileSize);
  const bytesRead = files.read(hFile, data);
  files.close(hFile);
  if (bytesRead !== fileSize) throw new FontsError("FONTS file could not be read");
  const problem = checkFonts(data);
  if (problem) throw new FontsError(`FONTS file is damaged: ${problem}`);
  return new Fonts(data);
}

/** Maps a character to its glyph table index (0-191), as TextSizeBMB / TextBMB do. */
function glyphIndex(c: number): number {
  if ((c & 0x60) === 0) c = 127; // map non-printing CTL characters into 127
  return c - ((c & 0x80) !== 0 ? 64 : 32); // map characters 32-127 and 160-255 into 0-191
}

export interface TextSize {
  /** Width in pixels. */
  w: number;
  /** Cell height. */
  h: number;
  /** Ascending height. */
  a: number;
}

/** Number of bytes up to the terminating 0 (K strings are NUL terminated). */
function strEnd(str: Uint8Array): number {
  const n = str.indexOf(0);
  return n < 0 ? str.length : n;
}

/**
 * Port of TextSizeBMB: width, cell height and ascending height of `str` in the current font
 * (`g.curFont`).
 */
export function textSizeBMB(g: Gfx, str: Uint8Array): TextSize {
  const f = g.fonts;
  if (!f) throw new GfxError("fonts not loaded");
  const fo = f.fontOffset(g.curFont);
  const h = f.u16(fo); // height of cells
  const a = f.u16(fo + 2); // AscendingHeight of cells
  const italic = f.u16(fo + 4) & 4; // italic?
  let w = 0;
  const end = strEnd(str);
  for (let i = 0; i < end;) {
    const c = glyphIndex(str[i++] ?? 0);
    const glyph = f.glyphOffset(g.curFont, c);
    if (!italic || i < end) {
      w = (w + f.u8(glyph + 3)) & 0xffff; // character width on non-italic and italic-non-last characters
    } else {
      w = (w + f.u8(glyph)) & 0xffff; // cell width on italic-last characters
    }
  }
  return { w, h, a };
}

/** Port of FitFont: the largest font in which `text` fits in w x h with the given flags. */
export function fitFont(g: Gfx, text: Uint8Array, w: number, h: number, flags: number): number {
  const f = g.fonts;
  if (!f || f.numFonts === 0) return 0;
  const selection = new Uint8Array(f.numFonts);
  const saveCF = g.curFont;
  for (let i = 0; i < f.numFonts; i++) {
    selection[i] = 0;
    const fo = f.fontOffset(i);
    if (f.u16(fo) <= h) {
      // if height is <= desired height
      const th = f.u16(fo + 4);
      if (((th ^ flags) & 1) === 0) {
        // if correct FIXED/VARIABLE pitch
        selection[i] = 1; // mark as a possibility
        if (((th ^ flags) & 6) === 0) selection[i] = 2; // if correct BOLD/ITALICS
        g.curFont = i;
        if (textSizeBMB(g, text).w > w) selection[i] = 0;
      }
    }
  }
  g.curFont = saveCF;

  // Fonts are assumed to be sorted in order of increasing height.
  let i1 = 0;
  for (let i = f.numFonts - 1; i >= 0; i--) {
    if (selection[i] === 2) return i;
    if (i1 === 0 && selection[i] === 1) i1 = i;
  }
  if (i1) return i1;
  return 0;
}

/** Port of TextBMB: draws `str` at x, y (top left) in the current font and colours. */
export function textBMB(g: Gfx, bmD: Bitmap | null, x: number, y: number, str: Uint8Array): void {
  const f = g.fonts;
  if (!f) throw new GfxError("fonts not loaded");
  const dBM = setupBMD(g, bmD);
  // `CurBackColor>=0` is always true for a DWORD: the background is always "filled"
  // (a fill colour of 0xFFFFFFFF draws nothing).
  const size = textSizeBMB(g, str);
  if (size.w && size.h) {
    const sx0 = Math.max(x, g.tdclipX1); // clip background rectangle
    const cw0 = Math.min(x + size.w, g.tdclipX2);
    const ch0 = Math.max(y, g.tdclipY1);
    const ey0 = Math.min(y + size.h, g.tdclipY2);
    if (sx0 < cw0 && ch0 < ey0) rectBMB(g, bmD, sx0, ch0, cw0, ey0, g.curBackColor, 0xffffffff);
  }
  const sx = x; // starting x for InvalidateScreen()
  const fo = f.fontOffset(g.curFont);
  const cellH = f.u16(fo); // height of cells
  const ey = y + cellH;

  const r = g.curTextColor & 0x000000ff;
  const gg = (g.curTextColor & 0x0000ff00) >>> 8;
  const b = (g.curTextColor & 0x00ff0000) >>> 16;
  const ad = g.alphaBlendD;
  const as = g.alphaBlendS;
  const db = g.tdbits;
  const stepX = g.tdstepX;
  const stepY = g.tdstepY;
  const clipX1 = g.tdclipX1;
  const clipX2 = g.tdclipX2;
  const clipY1 = g.tdclipY1;
  const clipY2 = g.tdclipY2;

  /** Draws the text pixel at `p`. */
  const plot = (p: number): void => {
    if (ad !== 0) {
      db[p] = blend(db[p] ?? 0, b, ad, as);
      db[p + 1] = blend(db[p + 1] ?? 0, gg, ad, as);
      db[p + 2] = blend(db[p + 2] ?? 0, r, ad, as);
    } else {
      db[p] = b;
      db[p + 1] = gg;
      db[p + 2] = r;
    }
  };

  const end = strEnd(str);
  // eslint-disable-next-line no-useless-assignment -- the loop increment reads it after the first pass
  let charw = 0;
  for (let si = 0; si < end; x += charw) {
    // charw gets set a few lines further down
    let pCsx = g.tdpbits + stepY * y + stepX * x;
    const c = glyphIndex(str[si++] ?? 0);
    let pC = f.glyphOffset(g.curFont, c); // font data for this character
    const cw = f.u8(pC++); // # of non-space columns of pixels in char
    const toppad = f.u8(pC++); // # of blank lines of pixels at top of char
    let ch = f.u8(pC++); // # of non-blank lines of pixel data
    charw = f.u8(pC++); // # of non-space AND space columns of pixels in char

    pCsx += stepY * toppad;
    let pDST = pCsx;

    if (x >= clipX1 && x + charw <= clipX2 && y >= clipY1 && ey <= clipY2) {
      // character is NOT clipped
      while (ch-- !== 0) {
        let cwtmp = cw;
        while (cwtmp > 24) {
          let cwmax = Math.min(32, cwtmp);
          cwtmp -= cwmax;
          let dwbits = f.u32(pC);
          pC += 4;
          while (cwmax-- !== 0) {
            if ((dwbits & 1) !== 0) plot(pDST);
            pDST += stepX;
            dwbits >>>= 1;
          }
        }
        while (cwtmp > 8) {
          let cwmax = Math.min(16, cwtmp);
          cwtmp -= cwmax;
          let wbits = f.u16(pC);
          pC += 2;
          while (cwmax-- !== 0) {
            if ((wbits & 1) !== 0) plot(pDST);
            pDST += stepX;
            wbits >>>= 1;
          }
        }
        if (cwtmp) {
          let bbits = f.u8(pC++);
          while (cwtmp-- !== 0) {
            if ((bbits & 1) !== 0) plot(pDST);
            pDST += stepX;
            bbits >>>= 1;
          }
        }
        pCsx += stepY;
        pDST = pCsx;
      }
    } else {
      // character is at least partially clipped
      if (x + charw <= clipX1 || x >= clipX2 || ey <= clipY1 || y >= clipY2) continue; // completely clipped
      let ty = y + toppad;
      while (ty < clipY2 && ch-- !== 0) {
        if (ty >= clipY1) {
          let tx = x;
          let cwtmp = cw;
          while (cwtmp > 24) {
            let cwmax = Math.min(32, cwtmp);
            cwtmp -= cwmax;
            let dwbits = f.u32(pC);
            pC += 4;
            while (cwmax-- !== 0) {
              if ((dwbits & 1) !== 0 && tx >= clipX1 && tx < clipX2) plot(pDST);
              ++tx;
              pDST += stepX;
              dwbits >>>= 1;
            }
          }
          while (cwtmp > 8) {
            let cwmax = Math.min(16, cwtmp);
            cwtmp -= cwmax;
            let wbits = f.u16(pC);
            pC += 2;
            while (cwmax-- !== 0) {
              if ((wbits & 1) !== 0 && tx >= clipX1 && tx < clipX2) plot(pDST);
              ++tx;
              pDST += stepX;
              wbits >>>= 1;
            }
          }
          if (cwtmp) {
            let bbits = f.u8(pC++);
            while (cwtmp-- !== 0) {
              if ((bbits & 1) !== 0 && tx >= clipX1 && tx < clipX2) plot(pDST);
              ++tx;
              pDST += stepX;
              bbits >>>= 1;
            }
          }
        } else pC += (cw + 7) >> 3;
        ++ty;
        pCsx += stepY;
        pDST = pCsx;
      }
    }
  }
  g.invalidate(dBM, sx, y, x, ey);
}
