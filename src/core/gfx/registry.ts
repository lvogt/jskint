// The bitmap list of main.c (CreateBMB / DeleteBMB, the `pbFirst` chain) plus the handle table
// the K program sees: in C a "bitmap handle" is the PBMB pointer itself.
import { Bitmap } from "./bitmap.ts";

/** A bitmap handle as held by K code (a DWORD). 0 is the NULL handle: failure, or the screen. */
export type BitmapHandle = number;

/**
 * Largest bitmap CreateBMB attempts, in bytes (the 32 bit original cannot malloc more).
 * `linelen` is a WORD in the C structure, so a bitmap wider than 21845 pixels cannot exist.
 */
const MAX_BITMAP_BYTES = 0x7fffffff;
const MAX_LINELEN = 0xffff;

/**
 * Port of CreateBMB() / DeleteBMB() and the `pbFirst` doubly linked list of all bitmaps.
 *
 * - Handles are nonzero integers handed out in increasing order (modulo 2^32, skipping 0 and
 *   live handles). Unlike C pointers they are not reused right after a delete, so a stale
 *   handle stays invalid (`get()` returns undefined) instead of aliasing a newer bitmap.
 * - `list()` is the C list: newest bitmap first.
 * - `sysBM = TRUE` (a Windows DIB section for the screen and GDI work bitmaps) gives an
 *   ordinary framebuffer-backed {@link Bitmap}: there is no GDI. The flag is only remembered
 *   (`isSystem`).
 * - Where C `malloc` fails, or the size does not fit the structure (see below), `create`
 *   returns 0 / null.
 */
export class BitmapRegistry {
  /** Insertion ordered: oldest first. */
  private readonly byHandle = new Map<BitmapHandle, Bitmap>();
  private readonly handleOf = new Map<Bitmap, BitmapHandle>();
  private readonly system = new Set<Bitmap>();
  private nextHandle = 1;

  /** Number of live bitmaps. */
  get size(): number {
    return this.byHandle.size;
  }

  /**
   * Port of CreateBMB(w, h, sysBM): creates a zero-filled bitmap, links it at the front of
   * the list and returns it, or null on failure. `w` and `h` are truncated to 16 bits (WORD).
   *
   * Deviation: C stores `linelen` in a WORD, so for w > 21845 it wraps and the pixel
   * block is smaller than the bitmap (memory corruption); here creation fails instead.
   */
  create(w: number, h: number, sysBM = false): Bitmap | null {
    w &= 0xffff;
    h &= 0xffff;
    const linelen = 4 * Math.trunc((3 * w + 3) / 4);
    if (linelen > MAX_LINELEN || linelen * h > MAX_BITMAP_BYTES) return null;
    let bm: Bitmap;
    try {
      bm = new Bitmap(w, h);
    } catch (e) {
      if (e instanceof RangeError) return null; // out of memory
      throw e;
    }
    this.add(bm, sysBM);
    return bm;
  }

  /** `create`, returning the handle (0 on failure) as SYS_CREBM hands it to the K program. */
  createHandle(w: number, h: number, sysBM = false): BitmapHandle {
    return this.handle(this.create(w, h, sysBM));
  }

  /**
   * Links a bitmap created elsewhere (LoadBMB, LoadJPEG, ...) at the front of the list
   * (C: these functions call CreateBMB themselves) and returns its handle; the handle of a
   * bitmap that is already linked.
   */
  add(bm: Bitmap, sysBM = false): BitmapHandle {
    const known = this.handleOf.get(bm);
    if (known !== undefined) return known;
    let h = this.nextHandle;
    while (h === 0 || this.byHandle.has(h)) h = (h + 1) >>> 0;
    this.nextHandle = (h + 1) >>> 0;
    this.byHandle.set(h, bm);
    this.handleOf.set(bm, h);
    if (sysBM) this.system.add(bm);
    return h;
  }

  /** The handle of a linked bitmap, 0 if it is not (or no longer) in the list. */
  handle(bm: Bitmap | null): BitmapHandle {
    return (bm ? this.handleOf.get(bm) : undefined) ?? 0;
  }

  /**
   * The bitmap for a handle: `null` for the NULL handle 0 (which the graphics functions take
   * to mean the screen, `Gfx.kBuf`), `undefined` for a handle that is not (or no longer)
   * valid (C: undefined behaviour; the caller decides what to do).
   */
  get(handle: BitmapHandle): Bitmap | null | undefined {
    if (handle === 0) return null;
    return this.byHandle.get(handle >>> 0);
  }

  isSystem(bm: Bitmap): boolean {
    return this.system.has(bm);
  }

  /** Port of DeleteBMB(): unlinks the bitmap. False if it was not linked (C: NULL is a no-op). */
  delete(bm: Bitmap | null): boolean {
    if (!bm) return false;
    const h = this.handleOf.get(bm);
    if (h === undefined) return false;
    this.byHandle.delete(h);
    this.handleOf.delete(bm);
    this.system.delete(bm);
    return true;
  }

  /** DeleteBMB((PBMB)handle), as SYS_DELBM does. False for 0 and for invalid handles. */
  deleteHandle(handle: BitmapHandle): boolean {
    return this.delete(this.get(handle) ?? null);
  }

  /** The bitmaps newest first, as walking `pbFirst`->`pNext` visits them. */
  list(): Bitmap[] {
    return [...this.byHandle.values()].reverse();
  }

  /** The loop of SysCleanup(): deletes every bitmap, newest first. */
  deleteAll(): void {
    this.byHandle.clear();
    this.handleOf.clear();
    this.system.clear();
  }
}
