// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// Port of BltBMB, StretchBMB and CompressBMB (pmach.c).
//
// The C code repeats every loop for alpha blending on/off, masked/unmasked and inverted/not
// "to be fast"; the copies differ only in the pixel store, so they are folded into one loop
// with the pixel store inlined as a branch.
import { Bitmap } from "./bitmap.ts";
import type { Gfx } from "./gfx.ts";
import { GfxError, setupBMD, setupBMS } from "./gfx.ts";

/** ((WORD)d * AlphaBlendD + (WORD)s * AlphaBlendS + 127) / 255, as stored into a BYTE. */
export function blend(d: number, s: number, ad: number, as: number): number {
  return ((d * ad + s * as + 127) / 255) | 0;
}

/** Port of BltBMB. `bmD` / `bmS` null mean the screen bitmap. */
export function bltBMB(
  g: Gfx,
  bmD: Bitmap | null,
  xd: number,
  yd: number,
  bmS: Bitmap | null,
  xs: number,
  ys: number,
  ws: number,
  hs: number,
  masked: number,
  invert: number,
): void {
  const dBM = setupBMD(g, bmD);
  const sBM = setupBMS(g, bmS);
  if (sBM.and === null) masked = 0; // if no mask, don't try to use it

  if (xs < g.tsclipX1) {
    if ((ws -= g.tsclipX1 - xs) <= 0) return; // src is clear off the left of source bitmap
    xd += g.tsclipX1 - xs;
    xs = g.tsclipX1;
  }
  let ix = xs + ws - g.tsclipX2;
  if (ix > 0) {
    if ((ws -= ix) <= 0) return;
  }
  if (xd < g.tdclipX1) {
    if ((ws -= g.tdclipX1 - xd) <= 0) return;
    xs += g.tdclipX1 - xd;
    xd = g.tdclipX1;
  }
  ix = xd + ws - g.tdclipX2;
  if (ix > 0) {
    if ((ws -= ix) <= 0) return;
  }
  if (ys < g.tsclipY1) {
    if ((hs -= g.tsclipY1 - ys) <= 0) return;
    yd += g.tsclipY1 - ys;
    ys = g.tsclipY1;
  }
  ix = ys + hs - g.tsclipY2;
  if (ix > 0) {
    if ((hs -= ix) <= 0) return;
  }
  if (yd < g.tdclipY1) {
    if ((hs -= g.tdclipY1 - yd) <= 0) return;
    ys += g.tdclipY1 - yd;
    yd = g.tdclipY1;
  }
  ix = yd + hs - g.tdclipY2;
  if (ix > 0) {
    if ((hs -= ix) <= 0) return;
  }
  const sb = g.tsbits;
  const db = g.tdbits;
  const ab = g.tabits;
  const stepSX = g.tsstepX;
  const stepDX = g.tdstepX;
  const stepAX = g.tastepX;
  const ad = g.alphaBlendD;
  const as = g.alphaBlendS;
  const inv = invert !== 0 ? 0xff : 0;
  let pS = g.tspbits + g.tsstepY * ys + g.tsstepX * xs;
  let pD = g.tdpbits + g.tdstepY * yd + g.tdstepX * xd;
  let pA = g.tapbits + g.tastepY * ys + g.tastepX * xs;
  for (let y = 0; y < hs; y++) {
    let pAND = pA;
    let pSRC = pS;
    let pDST = pD;
    for (let x = 0; x < ws; x++) {
      if (masked === 0 || (ab[pAND] ?? 0) === 0) {
        const c0 = inv ^ (sb[pSRC] ?? 0);
        const c1 = inv ^ (sb[pSRC + 1] ?? 0);
        const c2 = inv ^ (sb[pSRC + 2] ?? 0);
        if (ad !== 0) {
          db[pDST] = blend(db[pDST] ?? 0, c0, ad, as);
          db[pDST + 1] = blend(db[pDST + 1] ?? 0, c1, ad, as);
          db[pDST + 2] = blend(db[pDST + 2] ?? 0, c2, ad, as);
        } else {
          db[pDST] = c0;
          db[pDST + 1] = c1;
          db[pDST + 2] = c2;
        }
      }
      pSRC += stepSX;
      pAND += stepAX;
      pDST += stepDX;
    }
    pA += g.tastepY;
    pS += g.tsstepY;
    pD += g.tdstepY;
  }
  g.invalidate(dBM, xd, yd, xd + ws, yd + hs);
}

/**
 * A StretchBMB loop count. The original counts `for (n = size; n; n--)`: a negative count runs
 * ~2^32 times, and the coordinates wrap back into the clip with the pointers far outside the
 * bitmap, so it hangs and then crashes. Throws instead.
 */
function loopCount(n: number): number {
  if (n < 0) throw new GfxError(`StretchBMB: negative size ${String(n)}`);
  return n;
}

/** Port of StretchBMB: pixel-duplicating / pixel-dropping resize. */
export function stretchBMB(
  g: Gfx,
  bmD: Bitmap | null,
  xd: number,
  yd: number,
  wd: number,
  hd: number,
  bmS: Bitmap | null,
  xs: number,
  ys: number,
  ws: number,
  hs: number,
  masked: number,
): void {
  if (wd === 0 || hd === 0 || ws === 0 || hs === 0) return;
  if (wd === ws && hd === hs) {
    bltBMB(g, bmD, xd, yd, bmS, xs, ys, ws, hs, masked, 0);
    return;
  }
  const dBM = setupBMD(g, bmD);
  const sBM = setupBMS(g, bmS ?? g.kBuf);
  if (sBM.and === null) masked = 0;

  const sb = g.tsbits;
  const db = g.tdbits;
  const ab = g.tabits;
  const ad = g.alphaBlendD;
  const as = g.alphaBlendS;
  const stepDX = g.tdstepX;
  const stepDY = g.tdstepY;
  const stepSX = g.tsstepX;
  const stepSY = g.tsstepY;
  const stepAX = g.tastepX;
  const stepAY = g.tastepY;
  const clipX1 = g.tdclipX1;
  const clipX2 = g.tdclipX2;
  const clipY1 = g.tdclipY1;
  const clipY2 = g.tdclipY2;

  const put = (pDST: number, pSRC: number): void => {
    if (ad !== 0) {
      db[pDST] = blend(db[pDST] ?? 0, sb[pSRC] ?? 0, ad, as);
      db[pDST + 1] = blend(db[pDST + 1] ?? 0, sb[pSRC + 1] ?? 0, ad, as);
      db[pDST + 2] = blend(db[pDST + 2] ?? 0, sb[pSRC + 2] ?? 0, ad, as);
    } else {
      db[pDST] = sb[pSRC] ?? 0;
      db[pDST + 1] = sb[pSRC + 1] ?? 0;
      db[pDST + 2] = sb[pSRC + 2] ?? 0;
    }
  };
  const draw = (Ydest: number, pAND: number): boolean =>
    Ydest >= clipY1 && Ydest < clipY2 && (masked === 0 || (ab[pAND] ?? 0) === 0);

  let pD = g.tdpbits + stepDY * yd + stepDX * xd;
  let pS = g.tspbits + stepSY * ys + stepSX * xs;
  let pA = g.tapbits + stepAY * ys + stepAX * xs;
  let Xdest = xd;
  let ErrX = ws >> 1;

  if (wd >= ws && hd >= hs) {
    // stretch X and stretch Y
    for (let Xcnt = loopCount(wd); Xcnt !== 0; Xcnt--) {
      if (Xdest >= clipX1 && Xdest < clipX2) {
        let Ydest = yd;
        let ErrY = hs >> 1;
        let pDST = pD;
        let pSRC = pS;
        let pAND = pA;
        for (let Ycnt = loopCount(hd); Ycnt !== 0; Ycnt--) {
          if (draw(Ydest, pAND)) put(pDST, pSRC);
          ErrY += hs;
          if (ErrY > hd) {
            pSRC += stepSY;
            pAND += stepAY;
            ErrY -= hd;
          }
          ++Ydest;
          pDST += stepDY;
        }
      }
      ErrX += ws;
      if (ErrX > wd) {
        pS += stepSX;
        pA += stepAX;
        ErrX -= wd;
      }
      ++Xdest;
      pD += stepDX;
    }
  } else if (ws >= wd && hs >= hd) {
    // compress X and compress Y
    for (let Xcnt = loopCount(ws); Xcnt !== 0; Xcnt--) {
      ErrX += wd;
      if (ErrX > ws) {
        if (Xdest >= clipX1 && Xdest < clipX2) {
          let Ydest = yd;
          let ErrY = hs >> 1;
          let pDST = pD;
          let pSRC = pS;
          let pAND = pA;
          for (let Ycnt = loopCount(hs); Ycnt !== 0; Ycnt--) {
            ErrY += hd;
            if (ErrY > hs) {
              if (draw(Ydest, pAND)) put(pDST, pSRC);
              ErrY -= hs;
              ++Ydest;
              pDST += stepDY;
            }
            pSRC += stepSY;
            pAND += stepAY;
          }
        }
        ErrX -= ws;
        ++Xdest;
        pD += stepDX;
      }
      pS += stepSX;
      pA += stepAX;
    }
  } else if (wd >= ws && hd <= hs) {
    // stretch X and compress Y
    for (let Xcnt = loopCount(wd); Xcnt !== 0; Xcnt--) {
      if (Xdest >= clipX1 && Xdest < clipX2) {
        let Ydest = yd;
        let ErrY = hs >> 1;
        let pDST = pD;
        let pSRC = pS;
        let pAND = pA;
        for (let Ycnt = loopCount(hs); Ycnt !== 0; Ycnt--) {
          ErrY += hd;
          if (ErrY > hs) {
            if (draw(Ydest, pAND)) put(pDST, pSRC);
            ErrY -= hs;
            ++Ydest;
            pDST += stepDY;
          }
          pSRC += stepSY;
          pAND += stepAY;
        }
      }
      ErrX += ws;
      if (ErrX > wd) {
        pS += stepSX;
        pA += stepAX;
        ErrX -= wd;
      }
      ++Xdest;
      pD += stepDX;
    }
  } else if (ws >= wd && hs <= hd) {
    // compress X and stretch Y
    for (let Xcnt = loopCount(ws); Xcnt !== 0; Xcnt--) {
      ErrX += wd;
      if (ErrX > ws) {
        if (Xdest >= clipX1 && Xdest < clipX2) {
          let Ydest = yd;
          let ErrY = hs >> 1;
          let pDST = pD;
          let pSRC = pS;
          const pAND = pA;
          for (let Ycnt = loopCount(hd); Ycnt !== 0; Ycnt--) {
            if (draw(Ydest, pAND)) put(pDST, pSRC);
            ErrY += hs;
            if (ErrY > hd) {
              pSRC += stepSY;
              // C quirk: advances pA (not pAND) here, so the mask lookup stays on the
              // first row and pA drifts for the following columns.
              pA += stepAY;
              ErrY -= hd;
            }
            ++Ydest;
            pDST += stepDY;
          }
        }
        ErrX -= ws;
        ++Xdest;
        pD += stepDX;
      }
      pS += stepSX;
      pA += stepAX;
    }
  }
  g.invalidate(dBM, xd, yd, xd + wd, yd + hd);
}

/** TRANPOINT in CompressBMB. */
const TRANPOINT = 0.5;

/** `(BYTE)double` */
function toByte(v: number): number {
  return Math.trunc(v) & 0xff;
}

/** "don't allow stretching to generate mask color": 0x818181 becomes 0x808080. */
function noMaskColor(db: Uint8Array, p: number): void {
  if (db[p] === 0x81 && db[p + 1] === 0x81 && db[p + 2] === 0x81) {
    db[p] = 0x80;
    db[p + 1] = 0x80;
    db[p + 2] = 0x80;
  }
}

/**
 * Port of CompressBMB: smooth (averaging) resize. Does not alpha blend; masks are honoured
 * only partly (see the C comments). A temporary bitmap is used for mixed stretch/compress.
 */
export function compressBMB(
  g: Gfx,
  bmD: Bitmap | null,
  xd: number,
  yd: number,
  wd: number,
  hd: number,
  bmS: Bitmap | null,
  xs: number,
  ys: number,
  ws: number,
  hs: number,
  masked: number,
): void {
  if (wd <= 0 || hd <= 0 || ws <= 0 || hs <= 0) return;
  if (wd < ws && hd > hs) {
    const tmp = new Bitmap(wd, hs);
    compressBMB(g, tmp, 0, 0, wd, hs, bmS, xs, ys, ws, hs, masked);
    compressBMB(g, bmD, xd, yd, wd, hd, tmp, 0, 0, wd, hs, masked);
    return;
  } else if (wd > ws && hd < hs) {
    const tmp = new Bitmap(ws, hd);
    compressBMB(g, tmp, 0, 0, ws, hd, bmS, xs, ys, ws, hs, masked);
    compressBMB(g, bmD, xd, yd, wd, hd, tmp, 0, 0, ws, hd, masked);
    return;
  }
  if (wd === ws && hd === hs) {
    bltBMB(g, bmD, xd, yd, bmS, xs, ys, ws, hs, masked, 0);
    return;
  }
  const dBM = setupBMD(g, bmD);
  const sBM = setupBMS(g, bmS ?? g.kBuf);
  if (sBM.and === null) masked = 0;

  const sb = g.tsbits;
  const db = g.tdbits;
  const ab = g.tabits;
  const stepDX = g.tdstepX;
  const stepDY = g.tdstepY;
  const stepSX = g.tsstepX;
  const stepSY = g.tsstepY;
  const stepAX = g.tastepX;
  const stepAY = g.tastepY;
  const clipX1 = g.tdclipX1;
  const clipX2 = g.tdclipX2;
  const clipY1 = g.tdclipY1;
  const clipY2 = g.tdclipY2;
  const S = (p: number): number => sb[p] ?? 0;
  const A = (p: number): number => ab[p] ?? 0;
  const m = masked !== 0;

  const pD = g.tdpbits + stepDY * yd + stepDX * xd;
  let pS = g.tspbits + stepSY * ys + stepSX * xs;
  let pA: number | null = m ? g.tapbits + stepAY * ys + stepAX * xs : null;

  if (wd >= ws && hd >= hs) {
    // stretch X and stretch Y
    const wPPP = ws / wd;
    const hPPP = hs / hd;
    const wMag = wd / ws;
    const hMag = hd / hs;
    let hP = 0;
    let srcYcnt = 0;
    let Ydest = yd;
    for (let Ycnt = 0; Ycnt < hd; Ycnt++, Ydest++) {
      while (hP >= 1.0) {
        hP -= 1.0;
        pS += stepSY;
        if (pA !== null) pA += stepAY;
        ++srcYcnt;
      }
      let fY2 = hP + hPPP - 1.0;
      let fYfirst: number;
      if (fY2 <= 0) {
        fYfirst = hPPP * hMag;
        fY2 = 0;
      } else {
        fYfirst = (hPPP - fY2) * hMag;
        fY2 *= hMag;
      }

      let pDST = pD + stepDY * Ycnt;
      let pSRC = pS;
      let pAND = pA;

      let wP = 0;
      if (Ydest >= clipY1 && Ydest < clipY2) {
        let srcXcnt = 0;
        let Xdest = xd;
        for (let Xcnt = 0; Xcnt < wd; Xcnt++, Xdest++) {
          while (wP >= 1.0) {
            wP -= 1.0;
            pSRC += stepSX;
            if (pAND !== null) pAND += stepAX;
            ++srcXcnt;
          }
          let fX2 = wP + wPPP - 1.0;
          let fXfirst: number;
          if (fX2 <= 0) {
            fXfirst = wPPP * wMag;
            fX2 = 0;
          } else {
            fXfirst = (wPPP - fX2) * wMag;
            fX2 *= wMag;
          }

          if (Xdest >= clipX1 && Xdest < clipX2) {
            // pixel of source `p` at c (0..2) mixed from two source pixels `p` and `p + sx`
            if (fY2 === 0 || srcYcnt + 1 >= hs) {
              // Y dst is controlled entirely by 1 src row
              if (fX2 === 0 || srcXcnt + 1 >= ws) {
                // controlled entirely by 1 src pixel
                if (!m || pAND === null || A(pAND) === 0) {
                  db[pDST] = S(pSRC);
                  db[pDST + 1] = S(pSRC + 1);
                  db[pDST + 2] = S(pSRC + 2);
                  noMaskColor(db, pDST);
                }
              } else {
                // controlled by 2 src cols (pixels) on same src row
                const mix2 = (): void => {
                  for (let c = 0; c < 3; c++) {
                    db[pDST + c] = toByte(S(pSRC + c) * fXfirst + S(pSRC + stepSX + c) * fX2);
                  }
                };
                if (!m || pAND === null) {
                  mix2();
                  noMaskColor(db, pDST);
                } else if (A(pAND) + A(pAND + stepAX) === 0) {
                  let r = 1.0;
                  let s = 0;
                  if (srcYcnt) {
                    s += A(pAND - stepAY) ? 0.5 * fXfirst : 0;
                    s += A(pAND - stepAY + stepAX) ? 0.5 * fX2 : 0;
                    r += 0.5;
                  }
                  if (srcYcnt < hs - 1) {
                    s += A(pAND + stepAY) ? 0.5 * fXfirst : 0;
                    s += A(pAND + stepAY + stepAX) ? 0.5 * fX2 : 0;
                    r += 0.5;
                  }
                  if (s / r <= TRANPOINT) {
                    mix2();
                    noMaskColor(db, pDST);
                  }
                } else {
                  let r = 1.0;
                  let s = 0;
                  if (srcYcnt) {
                    s += A(pAND - stepAY) ? 0.5 * fXfirst : 0;
                    s += A(pAND - stepAY + stepAX) ? 0.5 * fX2 : 0;
                    r += 0.5;
                  }
                  if (srcYcnt < hs - 1) {
                    s += A(pAND + stepAY) ? 0.5 * fXfirst : 0;
                    s += A(pAND + stepAY + stepAX) ? 0.5 * fX2 : 0;
                    r += 0.5;
                  }
                  s += A(pAND) ? fXfirst : 0;
                  s += A(pAND + stepAX) ? fX2 : 0;
                  if (s / r <= TRANPOINT) {
                    if (A(pAND) === 0) {
                      for (let c = 0; c < 3; c++) db[pDST + c] = toByte(S(pSRC + c) * fXfirst);
                      noMaskColor(db, pDST);
                    } else if (A(pAND + stepAX) === 0) {
                      for (let c = 0; c < 3; c++) db[pDST + c] = toByte(S(pSRC + stepSX + c) * fX2);
                      noMaskColor(db, pDST);
                    }
                  }
                }
              }
            } else {
              // fY2 != 0.  "|| (srcXcnt+1)>=ws" was added by Kaser on 10-3-15 to avoid
              // fetching from outside the right of the bitmap.
              if (fX2 === 0 || srcXcnt + 1 >= ws) {
                const mixY = (): void => {
                  for (let c = 0; c < 3; c++) {
                    db[pDST + c] = toByte(S(pSRC + c) * fYfirst + S(pSRC + stepSY + c) * fY2);
                  }
                };
                if (!m || pAND === null) {
                  // (no mask-colour fix here in the C code)
                  mixY();
                } else if (A(pAND) + A(pAND + stepAY) === 0) {
                  let r = 1.0;
                  let s = 0;
                  if (srcXcnt) {
                    s += A(pAND - stepAX) ? 0.5 * fYfirst : 0;
                    s += A(pAND + stepAY - stepAX) ? 0.5 * fY2 : 0;
                    r += 0.5;
                  }
                  if (srcXcnt < ws - 1) {
                    s += A(pAND + stepAX) ? 0.5 * fYfirst : 0;
                    s += A(pAND + stepAY + stepAX) ? 0.5 * fY2 : 0;
                    r += 0.5;
                  }
                  if (s / r <= TRANPOINT) {
                    mixY();
                    noMaskColor(db, pDST);
                  }
                } else {
                  let r = 1.0;
                  let s = 0;
                  if (srcXcnt) {
                    s += A(pAND - stepAX) ? 0.5 * fYfirst : 0;
                    s += A(pAND + stepAY - stepAX) ? 0.5 * fY2 : 0;
                    r += 0.5;
                  }
                  if (srcXcnt < ws - 1) {
                    s += A(pAND + stepAX) ? 0.5 * fYfirst : 0;
                    s += A(pAND + stepAY + stepAX) ? 0.5 * fY2 : 0;
                    r += 0.5;
                  }
                  s += A(pAND) ? fYfirst : 0;
                  s += A(pAND + stepAY) ? fY2 : 0;
                  if (s / r <= TRANPOINT) {
                    if (A(pAND) === 0) {
                      for (let c = 0; c < 3; c++) db[pDST + c] = toByte(S(pSRC + c) * fYfirst);
                      noMaskColor(db, pDST);
                    } else if (A(pAND + stepAY) === 0) {
                      for (let c = 0; c < 3; c++) db[pDST + c] = toByte(S(pSRC + stepSY + c) * fY2);
                      noMaskColor(db, pDST);
                    }
                  }
                }
              } else {
                // fY2 != 0 && fX2 != 0
                let r = fXfirst * fYfirst; // top-left piece
                let gg = fX2 * fYfirst; // top-right piece
                let b = fXfirst * fY2; // bottom-left piece
                let mm = fX2 * fY2; // bottom-right piece
                let s = 0;
                const mix4 = (): void => {
                  for (let c = 0; c < 3; c++) {
                    db[pDST + c] = toByte(
                      S(pSRC + c) * r +
                        S(pSRC + stepSY + c) * b +
                        S(pSRC + stepSX + c) * gg +
                        S(pSRC + stepSY + stepSX + c) * mm,
                    );
                  }
                  noMaskColor(db, pDST);
                };
                if (m && pAND !== null) {
                  if (A(pAND)) {
                    s += r;
                    r = 0;
                  }
                  if (srcYcnt + 1 < hs && A(pAND + stepAY)) {
                    s += b;
                    b = 0;
                  }
                  if (srcXcnt + 1 < ws && A(pAND + stepAX)) {
                    s += gg;
                    gg = 0;
                  }
                  if (srcXcnt + 1 < ws && srcYcnt + 1 < hs && A(pAND + stepAY + stepAX)) {
                    s += mm;
                    mm = 0;
                  }
                  if (s <= TRANPOINT) mix4();
                } else {
                  mix4();
                }
              }
            }
          }
          wP += wPPP;
          pDST += stepDX;
        }
      }
      hP += hPPP;
    }
  } else if (ws >= wd && hs >= hd) {
    // compress X and compress Y
    const wPPP = ws / wd;
    const hPPP = hs / hd;
    let Ydest = yd;
    for (let Ycnt = 0; Ycnt < hd; Ycnt++, Ydest++) {
      let pDST = pD + stepDY * Ycnt;
      if (Ydest >= clipY1 && Ydest < clipY2) {
        const srcYcnt = Math.floor(hPPP * Ycnt);
        let Xdest = xd;
        for (let Xcnt = 0; Xcnt < wd; Xcnt++, Xdest++) {
          const yq = hPPP * Ycnt;
          let fYfirst = 1.0 - (yq - Math.trunc(yq)); // 1.0 - modf(yq, &fysoff)
          const srcXcnt = Math.floor(wPPP * Xcnt);
          let pSRC = pS + stepSY * srcYcnt + stepSX * srcXcnt;
          let pAND: number | null = pA;
          if (pAND !== null) pAND += stepAY * srcYcnt + stepAX * srcXcnt;
          let a = 0;
          let r = 0;
          let gg = 0;
          let b = 0;
          let d = 0;
          let transd = 0;
          let srcYcnt2 = srcYcnt;
          let hP = hPPP;
          let fXfirst: number;
          for (; hP > 0 && srcYcnt2 < hs;) {
            const xq = wPPP * Xcnt;
            fXfirst = 1.0 - (xq - Math.trunc(xq));
            let pSS = pSRC;
            let pAA: number | null = pAND;
            let srcXcnt2 = srcXcnt;
            for (let wP = wPPP; wP > 0 && srcXcnt2 < ws;) {
              const mm = fYfirst * fXfirst;
              if (!m || pAA === null || A(pAA) === 0) {
                b += S(pSS) * mm;
                gg += S(pSS + 1) * mm;
                r += S(pSS + 2) * mm;
                if (m && pAA !== null) a += A(pAA) * mm;
                d += mm;
              } else {
                transd += mm;
              }
              pSS += stepSX;
              if (pAA !== null) pAA += stepAX;
              ++srcXcnt2;
              wP -= fXfirst;
              if (wP >= 1.0) fXfirst = 1.0;
              else fXfirst = wP;
            }
            pSRC += stepSY;
            if (pAND !== null) pAND += stepAY;
            ++srcYcnt2;
            hP -= fYfirst;
            if (hP >= 1.0) fYfirst = 1.0;
            else fYfirst = hP;
          }
          if (Xdest >= clipX1 && Xdest < clipX2) {
            if (d > transd && (!m || toByte(a / d) < 128)) {
              db[pDST] = toByte(b / d);
              db[pDST + 1] = toByte(gg / d);
              db[pDST + 2] = toByte(r / d);
              noMaskColor(db, pDST);
            }
          }
          pDST += stepDX;
        }
      }
    }
  }
  g.invalidate(dBM, xd, yd, xd + wd, yd + hd);
}
