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

  /** Port of CreateBMB(w, h, FALSE) (new bitmaps are zero filled; malloc is not). */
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
