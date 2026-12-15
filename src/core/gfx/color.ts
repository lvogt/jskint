// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// Port of GrayBMB and ColorizeBMB (pmach.c), and the RGB/HSL conversions of the
// SYS_RGB2HSL / SYS_HSL2RGB handlers. All integer divisions truncate towards zero as in C.
import type { Bitmap } from "./bitmap.ts";
import type { Gfx } from "./gfx.ts";
import { setupBMS } from "./gfx.ts";

/** C `a / b` on ints. */
const div = (a: number, b: number): number => Math.trunc(a / b);

/** The clipping prologue shared by GrayBMB and ColorizeBMB; null if nothing is left. */
function clipRegion(
  g: Gfx,
  x: number,
  y: number,
  w: number,
  h: number,
): { x: number; y: number; w: number; h: number } | null {
  if (x < g.tsclipX1) {
    w -= g.tsclipX1 - x;
    x = g.tsclipX1;
  }
  if (y < g.tsclipY1) {
    h -= g.tsclipY1 - y;
    y = g.tsclipY1;
  }
  if (x + w >= g.tsclipX2) w = g.tsclipX2 - x;
  if (y + h >= g.tsclipY2) h = g.tsclipY2 - y;
  if (w <= 0 || h <= 0) return null;
  return { x, y, w, h };
}

/**
 * Port of GrayBMB: converts the region to gray (29.9% R, 58.7% G, 11.4% B), adjusting
 * contrast and lightness (-255..255). Pixels where the mask is not 0 are left alone.
 */
export function grayBMB(
  g: Gfx,
  bm: Bitmap | null,
  x: number,
  y: number,
  w: number,
  h: number,
  light: number,
  contrast: number,
): void {
  const bmp = setupBMS(g, bm);
  const r = clipRegion(g, x, y, w, h);
  if (!r) return;
  ({ x, y, w, h } = r);
  const sb = g.tsbits;
  const ab = g.tabits;
  let pD = g.tspbits + g.tsstepY * y + g.tsstepX * x;
  let pA = bmp.and ? g.tapbits + g.tastepY * y + g.tastepX * x : null;
  for (let th = h; th !== 0; pD += g.tsstepY, --th) {
    let pDST = pD;
    let pAND = pA;
    for (let tw = w; tw !== 0; pDST += g.tsstepX, --tw) {
      if (bmp.and === null || (ab[pAND ?? 0] ?? 0) === 0) {
        let v = div(
          (sb[pDST] ?? 0) * 114 + (sb[pDST + 1] ?? 0) * 587 + (sb[pDST + 2] ?? 0) * 299,
          1000,
        );
        if (contrast) {
          v += div((v - 128) * contrast, 255);
        }
        if (light) {
          v += div(light * v, 255);
          if (v > 255) v = 255;
          if (v < 0) v = 0;
        }
        sb[pDST] = sb[pDST + 1] = sb[pDST + 2] = v;
      }
      if (pAND !== null) pAND += g.tastepX;
    }
    if (pA !== null) pA += g.tastepY;
  }
  g.invalidate(bmp, x, y, x + w, y + h);
}

/**
 * Port of ColorizeBMB. `hue` and `sat` (0-255) replace the pixels' values if >= 0; `light`
 * (-255..255) and `contrast` adjust the value channel.
 */
export function colorizeBMB(
  g: Gfx,
  bm: Bitmap | null,
  x: number,
  y: number,
  w: number,
  h: number,
  hue: number,
  sat: number,
  light: number,
  contrast: number,
): void {
  const bmp = setupBMS(g, bm);
  const cr = clipRegion(g, x, y, w, h);
  if (!cr) return;
  ({ x, y, w, h } = cr);
  const sb = g.tsbits;
  const ab = g.tabits;
  let pD = g.tspbits + g.tsstepY * y + g.tsstepX * x;
  let pA = bmp.and ? g.tapbits + g.tastepY * y + g.tastepX * x : null;
  for (let th = h; th !== 0; pD += g.tsstepY, --th) {
    let pDST = pD;
    let pAND = pA;
    for (let tw = w; tw !== 0; pDST += g.tsstepX, --tw) {
      if (bmp.and === null || (ab[pAND ?? 0] ?? 0) === 0) {
        const r = sb[pDST + 2] ?? 0;
        const gr = sb[pDST + 1] ?? 0;
        const b = sb[pDST] ?? 0;
        const mx = r >= gr && r >= b ? r : gr >= r && gr >= b ? gr : b;
        const mn = r <= gr && r <= b ? r : gr <= r && gr <= b ? gr : b;
        let v = mx; // value
        let s = mx ? div(255 * (mx - mn), mx) : 0; // saturation
        let hh: number;
        if (s === 0) hh = 0;
        else {
          const rc = div(255 * (mx - r), mx - mn);
          const gc = div(255 * (mx - gr), mx - mn);
          const bc = div(255 * (mx - b), mx - mn);
          if (r === mx) hh = div(bc - gc, 6);
          else if (gr === mx) hh = 85 + div(rc - bc, 6);
          else hh = 171 + div(gc - rc, 6);
        }
        if (hue >= 0) hh = hue;
        hh &= 255;

        if (sat >= 0) s = sat;
        if (s < 0) s = 0;
        s &= 255;

        if (contrast) {
          v += div((v - 128) * contrast, 255);
        }
        if (light) {
          v += div(light * v, 255);
        }
        if (v > 255) v = 255;
        else if (v < 0) v = 0;

        if (s === 0) {
          sb[pDST + 2] = sb[pDST + 1] = sb[pDST] = v;
        } else {
          const [rr, gg, bb] = hsvToRgb(hh, s, v);
          sb[pDST + 2] = rr;
          sb[pDST + 1] = gg;
          sb[pDST] = bb;
        }
      }
      if (pAND !== null) pAND += g.tastepX;
    }
    if (pA !== null) pA += g.tastepY;
  }
  g.invalidate(bmp, x, y, x + w, y + h);
}

/**
 * The hue/saturation/value to RGB formula shared by ColorizeBMB and SYS_HSL2RGB (hh, s and v
 * are ints; results are BYTEs).
 */
function hsvToRgb(hh: number, s: number, v: number): [number, number, number] {
  if (hh > 255) hh = 0;
  const f = 6 * (hh % 42);
  hh = div(hh, 42);
  if (hh > 5 || hh < 0) hh = 0;
  const p = div(v * (255 - s), 255);
  const q = f === 0 ? v : div(v * (255 * 246 - s * f), 255 * 246);
  const t = div(v * (255 * 246 - s * (246 - f)), 255 * 266);
  switch (hh) {
    case 0:
      return [v & 0xff, t & 0xff, p & 0xff];
    case 1:
      return [q & 0xff, v & 0xff, p & 0xff];
    case 2:
      return [p & 0xff, v & 0xff, t & 0xff];
    case 3:
      return [p & 0xff, q & 0xff, v & 0xff];
    case 4:
      return [t & 0xff, p & 0xff, v & 0xff];
    default:
      return [v & 0xff, p & 0xff, q & 0xff];
  }
}

/** SYS_RGB2HSL: r, g, b (0-255) to hue, saturation, lightness (0-255 each). */
export function rgb2hsl(r: number, g: number, b: number): [number, number, number] {
  const mx = r >= g && r >= b ? r : g >= r && g >= b ? g : b;
  const mn = r <= g && r <= b ? r : g <= r && g <= b ? g : b;
  let v = mx; // lightness
  let s = mx ? div(255 * (mx - mn), mx) : 0; // saturation
  let hh: number;
  if (s === 0) hh = 0;
  else {
    const rc = div(255 * (mx - r), mx - mn);
    const gc = div(255 * (mx - g), mx - mn);
    const bc = div(255 * (mx - b), mx - mn);
    if (r === mx) hh = div(bc - gc, 6);
    else if (g === mx) hh = 85 + div(rc - bc, 6);
    else hh = 171 + div(gc - rc, 6);
  }
  if (s < 0) s = 0;
  else if (s > 255) s = 255;
  if (v > 255) v = 255;
  else if (v < 0) v = 0;
  return [hh & 0xff, s & 0xff, v & 0xff];
}

/** SYS_HSL2RGB: hue, saturation, lightness (0-255 each) to r, g, b. */
export function hsl2rgb(hh: number, s: number, v: number): [number, number, number] {
  if (s === 0) return [v, v, v];
  return hsvToRgb(hh, s, v);
}
