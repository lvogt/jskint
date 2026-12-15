// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// Port of LoadBMB, SaveBMB and CreateMaskBMB (pmach.c): Windows .BMP files through KFiles.
import { DIR_GAME, O_RDBIN, O_WRBINNEW, SEEK_CUR, SEEK_END, SEEK_SET } from "../constants.ts";
import type { KFiles } from "../vfs/kfiles.ts";
import { type Bitmap, createBitmap } from "./bitmap.ts";

const BITMAPFILEHEADER_SIZE = 14;
const BITMAPINFOHEADER_SIZE = 40;
/** sizeof(BITMAPINFO): the header plus one RGBQUAD. */
const BITMAPINFO_SIZE = 44;

/** Largest .BMP pixel block LoadBMB attempts (malloc of more would fail in the 32 bit original). */
const MAX_BITS_SIZE = 0x7fffffff;

/**
 * Reads `n` bytes (malloc + Kread); null where the C code would fail or read fewer. Checks the
 * bytes left in the file first, so a damaged header cannot make it allocate gigabytes.
 */
function readExact(files: KFiles, fd: number, n: number): Uint8Array | null {
  if (n > MAX_BITS_SIZE) return null;
  const pos = files.seek(fd, 0, SEEK_CUR);
  const end = files.seek(fd, 0, SEEK_END);
  files.seek(fd, pos, SEEK_SET);
  if (n > end - pos) return null;
  const buf = new Uint8Array(n);
  return files.read(fd, buf) === n ? buf : null;
}

/**
 * Port of LoadBMB: loads an uncompressed 8 bit (palette) or 24 bit .BMP, bottom-up.
 *
 * `transX1/transY1` name a pixel whose colour becomes transparent (mask 255); `transX2/transY2`
 * optionally a second colour (-1, -1 for none). With `transX1`/`transY1` outside the bitmap
 * (e.g. -1) there is no mask. If the file is not found and `dir` is DIR_GAME, ".BMP" is
 * appended and the load retried. Returns null on any failure.
 *
 * Differences from the C code, which would crash or read garbage: a height of 0 or less
 * fails; palette indices beyond the palette and short pixel data read as 0; a width whose
 * `linelen` does not fit a WORD fails (see `createBitmap`).
 */
export function loadBMB(
  files: KFiles,
  fname: string,
  transX1: number,
  transY1: number,
  transX2: number,
  transY2: number,
  dir: number,
): Bitmap | null {
  let hFile = files.open(fname, O_RDBIN, dir);
  if (hFile === -1) {
    if (dir === DIR_GAME) hFile = files.open(fname + ".BMP", O_RDBIN, dir);
    if (hFile === -1) return null;
  }

  // Read in the BITMAPFILEHEADER
  const fh = new Uint8Array(BITMAPFILEHEADER_SIZE);
  const bytesRead = files.read(hFile, fh);
  const fhv = new DataView(fh.buffer);
  if (bytesRead !== BITMAPFILEHEADER_SIZE || fhv.getUint16(0, true) !== 0x4d42) {
    files.close(hFile);
    return null;
  }
  const bfSize = fhv.getUint32(2, true);
  const bfOffBits = fhv.getUint32(10, true);
  // Read the information structure (header + palette)
  const dwInfoSize = (bfOffBits - BITMAPFILEHEADER_SIZE) >>> 0;
  const info = readExact(files, hFile, dwInfoSize);
  if (info === null || info.length < BITMAPINFOHEADER_SIZE) {
    files.close(hFile);
    return null;
  }
  const iv = new DataView(info.buffer);
  const biBitCount = iv.getUint16(14, true);
  const biCompression = iv.getUint32(16, true);
  if (biBitCount < 8 || biCompression !== 0) {
    // don't handle < 256 color bitmaps OR compressed bitmaps
    files.close(hFile);
    return null;
  }
  const w = iv.getInt32(4, true);
  const h = iv.getInt32(8, true);
  if (h <= 0) {
    files.close(hFile);
    return null;
  }

  const pX = createBitmap(w, h);
  if (pX === null) {
    files.close(hFile);
    return null;
  }
  let tran: boolean;
  if (transX1 >= 0 && transX1 < pX.physW && transY1 >= 0 && transY1 < pX.physH) {
    pX.and = new Uint8Array(pX.physW * pX.physH);
    tran = true; // we're doing a transparent (masked) bitmap
  } else tran = false;

  // temp storage for the .BMP file RGB/palette-index bytes
  const dwBitsSize = (bfSize - bfOffBits) >>> 0;
  const pB = readExact(files, hFile, dwBitsSize);
  files.close(hFile);
  if (pB === null) return null;

  const bitcnt = biBitCount - 8; // it's either 8 or 24, so 0 or non-0
  let biSizeImage = iv.getUint32(20, true);
  if (biSizeImage === 0) {
    biSizeImage = (4 * Math.trunc((w * (bitcnt ? 3 : 1) + 3) / 4) * h) >>> 0;
  }
  const linlen = Math.trunc(biSizeImage / h);
  const px = (i: number): number => pB[i] ?? 0;
  /** Palette entry `ci` (RGBQUAD: B, G, R, 0) after the 40 byte header. */
  const pal = (ci: number, c: number): number => info[BITMAPINFOHEADER_SIZE + 4 * ci + c] ?? 0;
  let tR1 = 0;
  let tG1 = 0;
  let tB1 = 0;
  let tR2 = 0;
  let tG2 = 0;
  let tB2 = 0;
  if (tran) {
    const second = transX2 >= 0 && transX2 < pX.physW && transY2 >= 0 && transY2 < pX.physH;
    if (bitcnt) {
      // 24-bit bitmap
      const p1 = linlen * (h - transY1 - 1) + 3 * transX1;
      tB1 = px(p1);
      tG1 = px(p1 + 1);
      tR1 = px(p1 + 2);
      if (second) {
        const p2 = linlen * (h - transY2 - 1) + 3 * transX2;
        tB2 = px(p2);
        tG2 = px(p2 + 1);
        tR2 = px(p2 + 2);
      } else {
        tB2 = tB1;
        tG2 = tG1;
        tR2 = tR1;
      }
    } else {
      // 8-bit bitmap
      let ci = px(linlen * (h - transY1 - 1) + transX1);
      tR1 = pal(ci, 2);
      tG1 = pal(ci, 1);
      tB1 = pal(ci, 0);
      if (second) {
        ci = px(linlen * (h - transY2 - 1) + transX2);
        tR2 = pal(ci, 2);
        tG2 = pal(ci, 1);
        tB2 = pal(ci, 0);
      } else {
        tB2 = tB1;
        tG2 = tG1;
        tR2 = tR1;
      }
    }
  }
  const bits = pX.bits;
  const and = pX.and;
  for (let y = 0; y < h; y++) {
    let pL = linlen * (h - y - 1); // common .BMPs are inverted vertically
    let pO = pX.linelen * y;
    let pA = pX.physW * y;
    for (let x = 0; x < w; x++) {
      let r: number;
      let g: number;
      let b: number;
      if (bitcnt) {
        // 24-bit
        b = px(pL++);
        g = px(pL++);
        r = px(pL++);
      } else {
        // 8-bit
        const ci = px(pL++);
        b = pal(ci, 0);
        g = pal(ci, 1);
        r = pal(ci, 2);
      }
      // convert any 0x00818181 (middle-gray) pixels to 0x00808080 so that 0x00818181 is
      // guaranteed to never be used in customer-created bitmaps
      if (
        (tR1 !== 0x81 || tG1 !== 0x81 || tB1 !== 0x81) &&
        r === 0x81 &&
        g === 0x81 &&
        b === 0x81
      ) {
        r = g = b = 0x80;
      }
      bits[pO++] = b;
      bits[pO++] = g;
      bits[pO++] = r;
      if (and) {
        and[pA++] =
          (r === tR1 && g === tG1 && b === tB1) || (r === tR2 && g === tG2 && b === tB2) ? 255 : 0;
      }
    }
  }
  return pX;
}

/** Port of SaveBMB: writes the physical pixels as a 24 bit bottom-up .BMP. */
export function saveBMB(files: KFiles, bm: Bitmap, fname: string, dir: number): boolean {
  const hFile = files.open(fname, O_WRBINNEW, dir);
  if (hFile === -1) return false;

  const bmw = 4 * Math.trunc((3 * bm.physW + 3) / 4);
  const head = new Uint8Array(BITMAPFILEHEADER_SIZE + BITMAPINFOHEADER_SIZE);
  const v = new DataView(head.buffer);
  // BITMAPFILEHEADER
  v.setUint16(0, 0x4d42, true); // 'BM'
  v.setUint32(2, (BITMAPFILEHEADER_SIZE + BITMAPINFO_SIZE + bmw * bm.physH - 4) >>> 0, true);
  v.setUint32(10, BITMAPFILEHEADER_SIZE + BITMAPINFOHEADER_SIZE, true);
  // BITMAPINFOHEADER
  v.setUint32(14, BITMAPINFOHEADER_SIZE, true);
  v.setInt32(18, bm.physW, true);
  v.setInt32(22, bm.physH, true);
  v.setUint16(26, 1, true);
  v.setUint16(28, 24, true);
  v.setUint32(34, (bmw * bm.physH) >>> 0, true);
  v.setUint32(38, 2947, true);
  v.setUint32(42, 2947, true);

  if (files.write(hFile, head.subarray(0, BITMAPFILEHEADER_SIZE)) !== BITMAPFILEHEADER_SIZE) {
    files.close(hFile);
    return false;
  }
  if (files.write(hFile, head.subarray(BITMAPFILEHEADER_SIZE)) !== BITMAPINFOHEADER_SIZE) {
    files.close(hFile);
    return false;
  }
  let pB = (bm.physH - 1) * bm.linelen;
  for (let h = 0; h < bm.physH; h++) {
    if (files.write(hFile, bm.bits.subarray(pB, pB + bm.linelen)) !== bm.linelen) {
      files.close(hFile);
      return false;
    }
    pB -= bm.linelen;
  }
  files.close(hFile);
  return true;
}

/**
 * Port of CreateMaskBMB: (re)builds the mask so pixels equal to `trans1` or `trans2`
 * (0x00BBGGRR) are transparent (255).
 */
export function createMaskBMB(bm: Bitmap, trans1: number, trans2: number): void {
  bm.and ??= new Uint8Array(bm.physW * bm.physH);
  const tR1 = trans1 & 0xff;
  const tG1 = (trans1 >>> 8) & 0xff;
  const tB1 = (trans1 >>> 16) & 0xff;
  const tR2 = trans2 & 0xff;
  const tG2 = (trans2 >>> 8) & 0xff;
  const tB2 = (trans2 >>> 16) & 0xff;
  let pD = 0;
  let pA = 0;
  for (let h = bm.physH; h; pD += bm.linelen, --h) {
    let pDST = pD;
    for (let w = bm.physW; w; --w) {
      const b = bm.bits[pDST++] ?? 0;
      const g = bm.bits[pDST++] ?? 0;
      const r = bm.bits[pDST++] ?? 0;
      bm.and[pA++] =
        (r === tR1 && g === tG1 && b === tB1) || (r === tR2 && g === tG2 && b === tB2) ? 255 : 0;
    }
  }
}
