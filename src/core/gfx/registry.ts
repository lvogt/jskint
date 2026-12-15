// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// The bitmap list of main.c (CreateBMB / DeleteBMB, the `pbFirst` chain) plus the handle table
// the K program sees: in C a "bitmap handle" is the PBMB pointer itself.
import { type Bitmap, createBitmap } from "./bitmap.ts";

/** A bitmap handle as held by K code (a DWORD). 0 is the NULL handle: failure, or the screen. */
export type BitmapHandle = number;

/**
 * Port of CreateBMB() / DeleteBMB() and the `pbFirst` doubly linked list of all bitmaps.
 *
 * - Every bitmap is in the list; `list()` is the C list: newest bitmap first.
 * - Bitmaps K code can own (`sysBM = FALSE`: SYS_CREBM, LoadBMB, LoadJPEG) get handles:
 *   nonzero integers handed out in increasing order (modulo 2^32, skipping 0 and live
 *   handles). Unlike C pointers they are not reused right after a delete, so a stale handle
 *   stays invalid (`get()` returns undefined) instead of aliasing a newer bitmap.
 * - System bitmaps (`sysBM = TRUE`: the screen and the system font work bitmap, Windows DIB
 *   sections in C) get no handle: K code never sees their pointers, so here no handle value
 *   can reach them (SYS_DELBM with a guessed handle cannot delete the screen). Otherwise
 *   they are ordinary framebuffer-backed bitmaps; `isSystem()` tells them apart.
 * - Where C `malloc` fails, or the size does not fit the structure (see `createBitmap`),
 *   `create` returns null.
 */
export class BitmapRegistry {
  /** The list in creation order (oldest first). */
  private readonly linked = new Set<Bitmap>();
  private readonly byHandle = new Map<BitmapHandle, Bitmap>();
  private readonly handleOf = new Map<Bitmap, BitmapHandle>();
  private readonly system = new Set<Bitmap>();
  private nextHandle = 1;

  /** Number of live bitmaps (system bitmaps included). */
  get size(): number {
    return this.linked.size;
  }

  /**
   * Port of CreateBMB(w, h, sysBM): creates a zero-filled bitmap, links it at the front of
   * the list and returns it, or null on failure. `w` and `h` are truncated to 16 bits (WORD).
   */
  create(w: number, h: number, sysBM = false): Bitmap | null {
    const bm = createBitmap(w, h);
    if (bm) this.add(bm, sysBM);
    return bm;
  }

  /** CreateBMB(w, h, FALSE), returning the handle (0 on failure) as SYS_CREBM does. */
  createHandle(w: number, h: number): BitmapHandle {
    return this.handle(this.create(w, h));
  }

  /**
   * Links a bitmap created elsewhere (LoadBMB, LoadJPEG, ...: C calls CreateBMB inside them)
   * at the front of the list and returns its handle (0 for a system bitmap). A bitmap that is
   * already linked keeps its place, handle and kind.
   */
  add(bm: Bitmap, sysBM = false): BitmapHandle {
    if (this.linked.has(bm)) return this.handle(bm);
    this.linked.add(bm);
    if (sysBM) {
      this.system.add(bm);
      return 0;
    }
    let h = this.nextHandle;
    while (h === 0 || this.byHandle.has(h)) h = (h + 1) >>> 0;
    this.nextHandle = (h + 1) >>> 0;
    this.byHandle.set(h, bm);
    this.handleOf.set(bm, h);
    return h;
  }

  /** The handle of a linked bitmap; 0 for system bitmaps and bitmaps not (or no longer) linked. */
  handle(bm: Bitmap | null): BitmapHandle {
    return (bm ? this.handleOf.get(bm) : undefined) ?? 0;
  }

  /**
   * The bitmap for a handle: `null` for the NULL handle 0 (which the graphics functions take
   * to mean the screen, `Gfx.kBuf`), `undefined` for a handle that is not (or no longer)
   * valid (C: undefined behaviour; the caller decides what to do).
   */
  get(handle: BitmapHandle): Bitmap | null | undefined {
    const h = handle >>> 0;
    return h === 0 ? null : this.byHandle.get(h);
  }

  isSystem(bm: Bitmap): boolean {
    return this.system.has(bm);
  }

  /**
   * Port of DeleteBMB(): unlinks the bitmap. False if it was not linked (C: NULL is a no-op).
   * Deleting the screen goes through `Gfx.deleteBitmap`, which also clears `kBuf`.
   */
  delete(bm: Bitmap | null): boolean {
    if (!bm || !this.linked.delete(bm)) return false;
    this.system.delete(bm);
    const h = this.handleOf.get(bm);
    if (h !== undefined) {
      this.byHandle.delete(h);
      this.handleOf.delete(bm);
    }
    return true;
  }

  /** DeleteBMB((PBMB)handle), as SYS_DELBM does. False for 0 and for invalid handles. */
  deleteHandle(handle: BitmapHandle): boolean {
    return this.delete(this.get(handle) ?? null);
  }

  /** The bitmaps newest first, as walking `pbFirst`->`pNext` visits them. */
  list(): Bitmap[] {
    return [...this.linked].reverse();
  }

  /** The loop of SysCleanup(): deletes every bitmap, newest first. */
  deleteAll(): void {
    this.linked.clear();
    this.byHandle.clear();
    this.handleOf.clear();
    this.system.clear();
  }
}
