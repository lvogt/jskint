import type { Bitmap } from "../../core/gfx/bitmap.ts";
import type { Rect } from "../../core/program/program.ts";

/** `rect` limited to the bitmap and to a `w` x `h` view; null if nothing is left. */
export function clipRect(rect: Rect, screen: Bitmap, w: number, h: number): Rect | null {
  const left = Math.max(0, rect.left);
  const top = Math.max(0, rect.top);
  const right = Math.min(rect.right, screen.physW, w);
  const bottom = Math.min(rect.bottom, screen.physH, h);
  return left < right && top < bottom ? { left, top, right, bottom } : null;
}

/**
 * Copies a rectangle of the screen bitmap (24 bit B, G, R rows) into `out`, opaque RGBA rows
 * of the rectangle's width (`out.length` = 4 * width * height). `rect` must be clipped.
 */
export function copyToRgba(screen: Bitmap, rect: Rect, out: Uint8ClampedArray): void {
  const w = rect.right - rect.left;
  const bits = screen.bits;
  const out32 = new Uint32Array(out.buffer, out.byteOffset, out.length >> 2);
  let o = 0;
  for (let y = rect.top; y < rect.bottom; y++) {
    let p = y * screen.linelen + rect.left * 3;
    for (let x = 0; x < w; x++, p += 3) {
      // little-endian RGBA: R in the low byte
      out32[o++] =
        (bits[p + 2] ?? 0) | ((bits[p + 1] ?? 0) << 8) | ((bits[p] ?? 0) << 16) | 0xff000000;
    }
  }
}
