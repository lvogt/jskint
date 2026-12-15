// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// KINT bitmaps (Main.h BMB / PBMB) and the platform-free parts of main.c CreateBMB and of
// the SYS_ORIENTBM / SYS_CLIP handlers.

/** BMB rotation/flip orient values (Main.h). */
export const BMO_NORMAL = 0;
export const BMO_90 = 1;
export const BMO_180 = 2;
export const BMO_270 = 3;
export const BMO_FNORMAL = 4;
export const BMO_F90 = 5;
export const BMO_F180 = 6;
export const BMO_F270 = 7;

/** Largest pixel block CreateBMB attempts, in bytes (the 32 bit original cannot malloc more). */
const MAX_BITMAP_BYTES = 0x7fffffff;
/** `linelen` is a WORD in the C structure. */
const MAX_LINELEN = 0xffff;

/**
 * The allocation part of CreateBMB(w, h, sysBM): a new zero-filled bitmap of (WORD) w x
 * (WORD) h, or null where the original fails (more than 2 GiB, or out of memory). Use this
 * (or `BitmapRegistry.create`) wherever C calls CreateBMB, rather than `new Bitmap`.
 *
 * Deviation: C stores `linelen` in a WORD, so from w = 21845 on it wraps and the pixel block
 * is smaller than the bitmap (memory corruption); here creation fails instead.
 */
export function createBitmap(w: number, h: number): Bitmap | null {
  w &= 0xffff;
  h &= 0xffff;
  const linelen = 4 * Math.trunc((3 * w + 3) / 4);
  if (linelen > MAX_LINELEN || linelen * h > MAX_BITMAP_BYTES) return null;
  try {
    return new Bitmap(w, h);
  } catch (e) {
    if (e instanceof RangeError) return null; // out of memory
    throw e;
  }
}

/**
 * A KINT bitmap. `bits` holds 24-bit pixels in B, G, R byte order (the DIB layout), `linelen`
 * bytes per row (a multiple of 4), `physW` x `physH` pixels in memory order. The logical
 * size `logW` x `logH` (what drawing coordinates refer to) is the physical size, swapped for
 * orientations that rotate by 90 degrees. `and` is the optional mask, one byte per pixel
 * (`physW` bytes per row): 255 = transparent, 0 = opaque.
 *
 * The clip rectangle is in logical coordinates, `clipX2`/`clipY2` exclusive.
 */
export class Bitmap {
  bits: Uint8Array;
  and: Uint8Array | null = null;
  linelen: number;
  orient = BMO_NORMAL;
  physW: number;
  physH: number;
  logW: number;
  logH: number;
  clipX1 = 0;
  clipX2: number;
  clipY1 = 0;
  clipY2: number;

  /**
   * A zero-filled (w & 0xffff) x (h & 0xffff) bitmap (malloc is not zero-filled), without
   * CreateBMB's size limits: for KINT's own bitmaps use {@link createBitmap}.
   */
  constructor(w: number, h: number) {
    w &= 0xffff;
    h &= 0xffff;
    this.linelen = 4 * Math.trunc((3 * w + 3) / 4);
    this.bits = new Uint8Array(this.linelen * h);
    this.physW = w;
    this.physH = h;
    this.logW = w;
    this.logH = h;
    this.clipX2 = w;
    this.clipY2 = h;
  }

  /** The SYS_ORIENTBM handler: sets the orientation, swaps the logical size, resets the clip. */
  setOrient(orient: number): void {
    const w = orient & 0xffff;
    if (((w ^ this.orient) & BMO_90) !== 0) {
      const h = this.logH;
      this.logH = this.logW;
      this.logW = h;
    }
    this.orient = w;
    this.clipX1 = this.clipY1 = 0;
    if ((w & BMO_90) !== 0) {
      this.clipX2 = this.physH;
      this.clipY2 = this.physW;
    } else {
      this.clipX2 = this.physW;
      this.clipY2 = this.physH;
    }
  }

  /**
   * The SYS_CLIP handler. `x === -1` (as a signed 16 bit value) removes the clip; otherwise
   * the clip rectangle is x, y, w, h clamped to the bitmap.
   */
  setClip(x: number, y: number, w: number, h: number): void {
    if (x === -1) {
      this.clipX1 = 0;
      this.clipY1 = 0;
      this.clipX2 = this.logW;
      this.clipY2 = this.logH;
      return;
    }
    const x1 = Math.max(x, 0);
    const y1 = Math.max(y, 0);
    let x2 = Math.min(x + w, this.logW);
    let y2 = Math.min(y + h, this.logH);
    if (x2 > this.physW) x2 = this.physW;
    if (y2 > this.physH) y2 = this.physH;
    this.clipX1 = x1;
    this.clipY1 = y1;
    this.clipX2 = x2;
    this.clipY2 = y2;
  }
}
