// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// Port of PointBMB, LineBMB, RectBMB, RectGradientBMB and OvalBMB (pmach.c).
//
// Colours are DWORDs 0x00BBGGRR (as passed by the K code); the bitmap stores B, G, R bytes.
// As in the C code, `fill` / `edge` of 0xFFFFFFFF (-1) mean "none".
import type { Bitmap } from "./bitmap.ts";
import { blend } from "./blit.ts";
import type { Gfx } from "./gfx.ts";
import { setupBMD } from "./gfx.ts";

/** Stores colour bytes b, g, r at `p`, alpha blended if AlphaBlendD is set. */
function putPixel(g: Gfx, db: Uint8Array, p: number, b: number, gg: number, r: number): void {
  const ad = g.alphaBlendD;
  if (ad !== 0) {
    const as = g.alphaBlendS;
    db[p] = blend(db[p] ?? 0, b, ad, as);
    db[p + 1] = blend(db[p + 1] ?? 0, gg, ad, as);
    db[p + 2] = blend(db[p + 2] ?? 0, r, ad, as);
  } else {
    db[p] = b;
    db[p + 1] = gg;
    db[p + 2] = r;
  }
}

/** Port of PointBMB: plots a point of colour `clr`. */
export function pointBMB(g: Gfx, bmD: Bitmap | null, x: number, y: number, clr: number): void {
  const dBM = setupBMD(g, bmD);
  if (x < g.tdclipX1 || x >= g.tdclipX2 || y < g.tdclipY1 || y >= g.tdclipY2) return;
  const pDST = g.tdpbits + g.tdstepY * y + g.tdstepX * x;
  putPixel(g, g.tdbits, pDST, (clr & 0x0ff0000) >>> 16, (clr & 0x0ff00) >>> 8, clr & 0x0ff);
  g.invalidate(dBM, x, y, x + 1, y + 1);
}

/** Port of LineBMB. Honours (and advances) `LineStyle`. */
export function lineBMB(
  g: Gfx,
  bmD: Bitmap | null,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  clr: number,
): void {
  const dBM = setupBMD(g, bmD);
  const r = clr & 0x000000ff;
  const gg = (clr & 0x0000ff00) >>> 8;
  const b = (clr & 0x00ff0000) >>> 16;
  const db = g.tdbits;
  /** One dot of the line: plotted if the next LineStyle bit is set. */
  const dot = (p: number): void => {
    if ((g.lineStyle & 0x80000000) !== 0) {
      putPixel(g, db, p, b, gg, r);
      g.lineStyle = ((g.lineStyle << 1) | 1) >>> 0;
    } else {
      g.lineStyle = (g.lineStyle << 1) >>> 0;
    }
  };
  let w: number;
  let s = 0;
  if (x1 === x2) {
    // VERTICAL line
    if (x1 < g.tdclipX1 || x1 >= g.tdclipX2) return;
    if (y1 < y2) {
      if (y1 >= g.tdclipY2 || y2 < g.tdclipY1) return;
      if (y1 < g.tdclipY1) y1 = g.tdclipY1;
      if (y2 >= g.tdclipY2) y2 = g.tdclipY2 - 1;
      w = y2 - y1 + 1;
      s = g.tdstepY;
    } else if (y1 > y2) {
      if (y2 >= g.tdclipY2 || y1 < g.tdclipY1) return;
      if (y2 < g.tdclipY1) y2 = g.tdclipY1;
      if (y1 >= g.tdclipY2) y1 = g.tdclipY2 - 1;
      w = y1 - y2 + 1;
      s = -g.tdstepY;
    } else w = 0;
    // With an inverted clip rectangle (SYS_CLIP quirk) w is negative and the C code runs off
    // the bitmap; draw nothing instead.
    if (w < 0) return;
    if (w === 0) {
      // if end-points are same, just plot single point
      pointBMB(g, bmD, x1, y1, clr);
      return;
    }
    let pDST = g.tdpbits + g.tdstepY * y1 + g.tdstepX * x1;
    while (w-- !== 0) {
      dot(pDST);
      pDST += s;
    }
    ++x2; // for invalidate
  } else if (y1 === y2) {
    // HORIZONTAL line
    if (y1 < g.tdclipY1 || y1 >= g.tdclipY2) return;
    if (x1 < x2) {
      if (x1 >= g.tdclipX2 || x2 < g.tdclipX1) return;
      if (x1 < g.tdclipX1) x1 = g.tdclipX1;
      if (x2 >= g.tdclipX2) x2 = g.tdclipX2 - 1;
      w = x2 - x1 + 1;
      s = g.tdstepX;
    } else if (x1 > x2) {
      if (x2 >= g.tdclipX2 || x1 < g.tdclipX1) return;
      if (x2 < g.tdclipX1) x2 = g.tdclipX1;
      if (x1 >= g.tdclipX2) x1 = g.tdclipX2 - 1;
      w = x1 - x2 + 1;
      s = -g.tdstepX;
    } else w = 0;
    // With an inverted clip rectangle (SYS_CLIP quirk) w is negative and the C code runs off
    // the bitmap; draw nothing instead.
    if (w < 0) return;
    if (w === 0) {
      pointBMB(g, bmD, x1, y1, clr);
      return;
    }
    let pDST = g.tdpbits + g.tdstepY * y1 + g.tdstepX * x1;
    while (w-- !== 0) {
      dot(pDST);
      pDST += s;
    }
    ++y2; // for invalidate
  } else {
    // DIAGONAL line
    let pDST = g.tdpbits + g.tdstepY * y1 + g.tdstepX * x1;
    let Xincr: number;
    let Yincr: number;
    if (x1 > x2) {
      Xincr = -1;
      g.tdstepX = -g.tdstepX; // (the C code leaves the negated steps in its globals)
    } else Xincr = 1;
    if (y1 > y2) {
      Yincr = -1;
      g.tdstepY = -g.tdstepY;
    } else Yincr = 1;
    let Ax = x1;
    let Ay = y1;
    let dX = Math.abs(x2 - x1);
    let dY = Math.abs(y2 - y1);
    const inClip = (): boolean =>
      Ax >= g.tdclipX1 && Ax < g.tdclipX2 && Ay >= g.tdclipY1 && Ay < g.tdclipY2;
    if (dX >= dY) {
      const dPr = dY << 1;
      const dPru = dPr - (dX << 1);
      let P = dPr - dX;
      for (; dX >= 0; dX--) {
        if (inClip()) dot(pDST);
        if (P > 0) {
          Ay += Yincr;
          pDST += g.tdstepY;
          P += dPru;
        } else P += dPr;
        Ax += Xincr;
        pDST += g.tdstepX;
      }
    } else {
      const dPr = dX << 1;
      const dPru = dPr - (dY << 1);
      let P = dPr - dY;
      for (; dY >= 0; dY--) {
        if (inClip()) dot(pDST);
        if (P > 0) {
          Ax += Xincr;
          pDST += g.tdstepX;
          P += dPru;
        } else P += dPr;
        Ay += Yincr;
        pDST += g.tdstepY;
      }
    }
  }
  g.invalidate(dBM, x1, y1, x2, y2);
}

/**
 * Port of RectBMB: a rectangle, filled with `fill` (unless -1) and outlined with `edge`
 * (unless -1). x2/y2 are exclusive.
 */
export function rectBMB(
  g: Gfx,
  bmD: Bitmap | null,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  fill: number,
  edge: number,
): void {
  fill >>>= 0;
  edge >>>= 0;
  let x: number;
  let y: number;
  if (x1 > x2) {
    x = x1;
    x1 = x2;
    x2 = x;
  }
  if (y1 > y2) {
    y = y1;
    y1 = y2;
    y2 = y;
  }
  const dBM = setupBMD(g, bmD);
  const edged = edge === 0xffffffff ? 0 : 1;
  if (fill !== 0xffffffff) {
    x = Math.max(g.tdclipX1, x1 + edged);
    y = Math.max(g.tdclipY1, y1 + edged);
    const w = Math.min(g.tdclipX2, x2 - edged) - x;
    let h = Math.min(g.tdclipY2, y2 - edged) - y;
    if (w > 0 && h > 0) {
      const r = fill & 0x000000ff;
      const gg = (fill & 0x0000ff00) >>> 8;
      const b = (fill & 0x00ff0000) >>> 16;
      let pD = g.tdpbits + g.tdstepY * y + g.tdstepX * x;
      while (h-- !== 0) {
        let pDST = pD;
        for (let ww = w; ww-- !== 0;) {
          putPixel(g, g.tdbits, pDST, b, gg, r);
          pDST += g.tdstepX;
        }
        pD += g.tdstepY;
      }
    }
  }
  if (edged !== 0) {
    --x2;
    --y2;
    lineBMB(g, bmD, x1, y1, x2, y1, edge);
    lineBMB(g, bmD, x2, y1, x2, y2, edge);
    lineBMB(g, bmD, x2, y2, x1, y2, edge);
    lineBMB(g, bmD, x1, y2, x1, y1, edge);
    ++x2;
    ++y2;
  }
  g.invalidate(dBM, x1, y1, x2, y2);
}

/** `(BYTE)(255.0*v)` */
function b255(v: number): number {
  return Math.trunc(255.0 * v) & 0xff;
}

/**
 * Port of RectGradientBMB: fills a rectangle with a gradient of `hue`, lightness running
 * vertically and saturation horizontally (negative `wo` / `ho` reverse the direction).
 * `satmin`, `satmax`, `lightmin`, `lightmax` are unused by the original.
 */
export function rectGradientBMB(
  g: Gfx,
  bmD: Bitmap | null,
  xo: number,
  yo: number,
  wo: number,
  ho: number,
  hue: number,
): void {
  const dBM = setupBMD(g, bmD);
  hue &= 0xff;
  let hs: number;
  let ws: number;
  if (ho < 0) {
    ho = -ho;
    hs = 1;
  } else hs = 0;
  if (wo < 0) {
    wo = -wo;
    ws = 1;
  } else ws = 0;
  const w = wo;
  const h = ho;
  if (w > 0 && h > 0) {
    let pD = g.tdpbits + g.tdstepY * yo + g.tdstepX * xo;
    const db = g.tdbits;
    // the alpha-blended branch of the C code uses 360/255, the plain one 360/256
    // TODO(re-check later): possibly a typo in KINT 5.0; kept as is (user decision 2026-12-12).
    // Compare against real game screens once rendering works.
    const huScale = g.alphaBlendD !== 0 ? 360.0 / 255.0 : 360.0 / 256.0;
    for (let cy = 0; cy < h; cy++) {
      let pDST = pD;
      const li = (hs ? h - cy - 1 : cy) / (h - 1);
      for (let cx = 0; cx < w; cx++) {
        if (
          xo + cx >= g.tdclipX1 &&
          xo + cx < g.tdclipX2 &&
          yo + cy >= g.tdclipY1 &&
          yo + cy < g.tdclipY2
        ) {
          const sa = (ws ? w - cx - 1 : cx) / (w - 1);
          let hu = (255 - hue) * huScale;
          let r: number;
          let gg: number;
          let b: number;
          if (sa === 0) r = gg = b = b255(li);
          else {
            hu /= 60.0;
            const i = Math.floor(hu);
            const f = hu - i;
            const p = li * (1.0 - sa);
            const q = li * (1.0 - sa * f);
            const t = li * (1.0 - sa * (1.0 - f));
            switch (i | 0) {
              case 0:
                r = b255(li);
                b = b255(t);
                gg = b255(p);
                break;
              case 1:
                r = b255(q);
                b = b255(li);
                gg = b255(p);
                break;
              case 2:
                r = b255(p);
                b = b255(li);
                gg = b255(t);
                break;
              case 3:
                r = b255(p);
                b = b255(q);
                gg = b255(li);
                break;
              case 4:
                r = b255(t);
                b = b255(p);
                gg = b255(li);
                break;
              default:
                r = b255(li);
                b = b255(p);
                gg = b255(q);
                break;
            }
          }
          putPixel(g, db, pDST, b, gg, r);
        }
        pDST += g.tdstepX;
      }
      pD += g.tdstepY;
    }
  }
  g.invalidate(dBM, xo, yo, xo + wo, yo + ho);
}

/** Port of OvalBMB: an ellipse in the rectangle x1,y1 - x2,y2, filled and/or outlined. */
export function ovalBMB(
  g: Gfx,
  bmD: Bitmap | null,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  fill: number,
  edge: number,
): void {
  fill >>>= 0;
  edge >>>= 0;
  const edgeColor = edge === 0xffffffff ? fill : edge;
  if (x1 === x2 || y1 === y2) {
    lineBMB(g, bmD, x1, y1, x2, y2, edgeColor);
    return;
  }
  let t: number;
  if (x1 > x2) {
    t = x1;
    x1 = x2;
    x2 = t;
  }
  if (y1 > y2) {
    t = y1;
    y1 = y2;
    y2 = t;
  }
  const dBM = setupBMD(g, bmD);
  const db = g.tdbits;

  const dx = x2 - x1;
  const dy = y2 - y1;
  const xo = (dx + 1) & 1; // whether to add an extra line down center of ellipse
  const yo = (dy + 1) & 1; // whether to add an extra line across center of ellipse
  const x = x1 + Math.trunc((dx - xo) / 2); // center of ellipse
  const y = y1 + Math.trunc((dy - yo) / 2);
  const as4 = Math.imul(dx - 1 - xo, dx - 1 - xo); // 4*A^2
  const as2 = Math.trunc(as4 / 2); // 2*A^2
  const as = Math.trunc(as2 / 2); // A^2
  const bs4 = Math.imul(dy - 1 - yo, dy - 1 - yo); // 4*B^2
  const bs2 = Math.trunc(bs4 / 2); // 2*B^2
  const bs = Math.trunc(bs2 / 2); // B^2
  const bs6 = (bs4 + bs2) | 0;
  const as6 = (as4 + as2) | 0;

  let row = Math.trunc((dy - yo) / 2); // starting y-offset from center
  let a_mul = Math.imul(as4, row); // amount to adjust decision variable when step in Y
  let b_mul = 0; // amount to adjust decision variable when step in X
  let dd = (as - Math.imul(as2, row) + bs2) | 0; // initial value of decision variable
  let tt = (bs - Math.imul(as4, row) + as2) | 0;

  const rf = fill & 0x000000ff;
  const gf = (fill & 0x0000ff00) >>> 8;
  const bf = (fill & 0x00ff0000) >>> 16;
  const re = edgeColor & 0x000000ff;
  const ge = (edgeColor & 0x0000ff00) >>> 8;
  const be = (edgeColor & 0x00ff0000) >>> 16;

  let xw = x;
  let xe = x + xo;
  let yn = y - row;
  let ys = y + row + yo;
  let pDSTnw = g.tdpbits + g.tdstepY * yn + g.tdstepX * xw;
  let pDSTne = g.tdpbits + g.tdstepY * yn + g.tdstepX * xe;
  let pDSTsw = g.tdpbits + g.tdstepY * ys + g.tdstepX * xw;
  let pDSTse = g.tdpbits + g.tdstepY * ys + g.tdstepX * xe;

  /** The OvalPoint macro. */
  const ovalPoint = (p: number, px: number, py: number, r: number, gg: number, b: number): void => {
    if (px >= g.tdclipX1 && px < g.tdclipX2 && py >= g.tdclipY1 && py < g.tdclipY2) {
      putPixel(g, db, p, b, gg, r);
    }
  };

  ovalPoint(pDSTnw, xw, yn, re, ge, be);
  if (xw !== xe) ovalPoint(pDSTne, xe, yn, re, ge, be);
  if (yn !== ys) {
    ovalPoint(pDSTsw, xw, ys, re, ge, be);
    if (xw !== xe) ovalPoint(pDSTse, xe, ys, re, ge, be);
  }
  do {
    if (dd < 0) {
      dd = (dd + b_mul + bs6) | 0;
      tt = (tt + b_mul + bs4) | 0;
      b_mul = (b_mul + bs4) | 0;
      pDSTnw -= g.tdstepX;
      pDSTne += g.tdstepX;
      pDSTsw -= g.tdstepX;
      pDSTse += g.tdstepX;
      --xw;
      ++xe;
    } else if (tt < 0) {
      dd = (dd + b_mul + bs6 - a_mul + as4) | 0;
      tt = (tt + b_mul + bs4 - a_mul + as6) | 0;
      a_mul = (a_mul - as4) | 0;
      b_mul = (b_mul + bs4) | 0;
      --row;
      ++yn;
      --ys;
      let xf = xw;
      --xw;
      ++xe;
      pDSTnw += g.tdstepY - g.tdstepX;
      pDSTne += g.tdstepY + g.tdstepX;
      pDSTsw -= g.tdstepY + g.tdstepX;
      pDSTse -= g.tdstepY - g.tdstepX;

      let pDfn = pDSTnw + g.tdstepX;
      let pDfs = pDSTsw + g.tdstepX;
      if (fill !== 0xffffffff) {
        while (pDfn !== pDSTne) {
          ovalPoint(pDfn, xf, yn, rf, gf, bf);
          if (yn !== ys) ovalPoint(pDfs, xf, ys, rf, gf, bf);
          pDfn += g.tdstepX;
          pDfs += g.tdstepX;
          ++xf;
        }
      }
    } else {
      dd = (dd - (a_mul - as4)) | 0;
      tt = (tt - (a_mul - as6)) | 0;
      a_mul = (a_mul - as4) | 0;
      --row;
      ++yn;
      --ys;
      let xf = xw + 1;
      pDSTnw += g.tdstepY;
      pDSTne += g.tdstepY;
      pDSTsw -= g.tdstepY;
      pDSTse -= g.tdstepY;

      let pDfn = pDSTnw + g.tdstepX;
      let pDfs = pDSTsw + g.tdstepX;
      if (fill !== 0xffffffff && ys >= yn) {
        while (xf < xe) {
          ovalPoint(pDfn, xf, yn, rf, gf, bf);
          if (yn !== ys) ovalPoint(pDfs, xf, ys, rf, gf, bf);
          pDfn += g.tdstepX;
          pDfs += g.tdstepX;
          ++xf;
        }
      }
    }
    if (ys >= yn) {
      // never write the same dot twice in case AlphaBlend is active
      ovalPoint(pDSTnw, xw, yn, re, ge, be);
      if (xw !== xe) ovalPoint(pDSTne, xe, yn, re, ge, be);
      if (ys > yn) {
        ovalPoint(pDSTsw, xw, ys, re, ge, be);
        if (xw !== xe) ovalPoint(pDSTse, xe, ys, re, ge, be);
      }
    }
  } while (ys > yn);

  g.invalidate(dBM, x1, y1, x2 + 1, y2 + 1);
}
