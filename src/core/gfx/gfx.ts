// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// Graphics context: the global state of KINT's graphics layer (pmach.c globals) and
// SetupBMD / SetupBMS.
import {
  type Bitmap,
  BMO_90,
  BMO_180,
  BMO_270,
  BMO_F90,
  BMO_F180,
  BMO_F270,
  BMO_FNORMAL,
  BMO_NORMAL,
} from "./bitmap.ts";
import type { Fonts } from "./font.ts";
import type { GdiText } from "./gdi-text.ts";
import { BitmapRegistry } from "./registry.ts";
import type { SysFonts } from "./sysfont.ts";

export class GfxError extends Error {}

const NO_BYTES = new Uint8Array(0);

/**
 * The state the C code keeps in globals: the screen bitmap (`kBuf`), alpha blending, line
 * style, text colours and font, and the per-call transform set up by SetupBMD / SetupBMS.
 *
 * C pointers into pixel memory (`Tdpbits`, ...) are a byte array plus an offset here
 * (`tdbits` / `tdpbits`, ...). Offsets may leave the array while stepping (as C pointers may
 * leave the bitmap); only accesses inside it count.
 */
export class Gfx {
  /** The screen bitmap, used where a bitmap handle is NULL. */
  kBuf: Bitmap | null = null;
  /** Every live bitmap and the handles K code holds (CreateBMB / DeleteBMB, see registry.ts). */
  readonly bitmaps = new BitmapRegistry();
  /** The system font state (InitSysFonts ... FreeSysFonts), see sysfont.ts. */
  sysFonts: SysFonts | null = null;
  private blendD = 0;
  private blendS = 255;
  /** SYS_LINESTYLE: DWORD pattern, bit 31 is the next dot. */
  lineStyle = 0xffffffff;
  curTextColor = 0;
  curBackColor = 0;
  curFont = 0;
  /** The loaded `fonts` file (SysStartup), see font.ts. */
  fonts: Fonts | null = null;
  /** KINT 1 games: text in GDI fonts in place of the `fonts` file, see gdi-text.ts. */
  gdiText: GdiText | null = null;
  /**
   * Called where the C code calls InvalidateRect() in InvalidateScreen(): with the changed
   * rectangle of the screen bitmap in physical pixels (`left, top` inclusive, `right, bottom`
   * exclusive; see `screenRect`).
   */
  onInvalidate: ((left: number, top: number, right: number, bottom: number) => void) | null = null;
  /** Called where the C code calls SystemMessage(). */
  onSystemMessage: ((msg: string) => void) | null = null;

  tdBMW = 0;
  tdBMH = 0;
  tsBMW = 0;
  tsBMH = 0;
  tdclipX1 = 0;
  tdclipX2 = 0;
  tdclipY1 = 0;
  tdclipY2 = 0;
  tsclipX1 = 0;
  tsclipX2 = 0;
  tsclipY1 = 0;
  tsclipY2 = 0;
  tdstepX = 0;
  tdstepY = 0;
  tsstepX = 0;
  tsstepY = 0;
  tastepX = 0;
  tastepY = 0;
  tdbits: Uint8Array = NO_BYTES;
  tdpbits = 0;
  tsbits: Uint8Array = NO_BYTES;
  tspbits = 0;
  tabits: Uint8Array = NO_BYTES;
  tapbits = 0;

  /**
   * Creates the screen bitmap: deletes the old `kBuf` and creates a new one, a system bitmap
   * (zero = black) of physW x physH pixels whose logical size is then set to logW x logH (as
   * WORDs). As in InitScreen, only `logW`/`logH` change: the clip rectangle stays the
   * physical size. Returns null if the bitmap cannot be created (C: "Failed creating screen
   * BITMAP" and exit), leaving `kBuf` null. See `initScreen` for the sizes C chooses.
   */
  createScreen(physW: number, physH: number, logW = physW, logH = physH): Bitmap | null {
    this.deleteBitmap(this.kBuf);
    const screen = this.bitmaps.create(physW, physH, true);
    this.kBuf = screen;
    if (screen) {
      screen.logW = logW & 0xffff;
      screen.logH = logH & 0xffff;
    }
    return screen;
  }

  /**
   * The bitmap part of InitScreen(minW, minH) (main.c). The physical size is the largest of
   * the display size (`displayW` x `displayH`, GetDeviceCaps HORZRES / VERTRES), the
   * requested size and 3072 x 2048; the logical size is the requested size (WORDs: at
   * start-up InitScreen(0, 0) gives 0 x 0 until K code sets it). minW = -1 keeps the old
   * screen's logical size (C dereferences `kBuf`: there must be one).
   *
   * Left to the caller: if there was a screen before, C posts KHDR_SCREEN_CHANGE to the K
   * program. PhysicalScreenSizeIndex, which C derives here from the physical size (always 5
   * then), is not computed.
   */
  initScreen(displayW: number, displayH: number, minW: number, minH: number): Bitmap | null {
    let ow: number;
    let oh: number;
    if (minW === -1) {
      if (!this.kBuf) throw new GfxError("InitScreen(-1, -1) without a screen");
      ow = this.kBuf.logW;
      oh = this.kBuf.logH;
      minW = minH = 0;
    } else {
      ow = minW;
      oh = minH;
    }
    const physW = Math.max(displayW, minW, 3 * 1024);
    const physH = Math.max(displayH, minH, 2 * 1024);
    return this.createScreen(physW, physH, ow, oh);
  }

  /**
   * DeleteBMB() with the screen taken into account: deleting the screen bitmap leaves C with
   * a dangling `kBuf`; here `kBuf` becomes null (drawing to the screen then throws).
   */
  deleteBitmap(bm: Bitmap | null): void {
    if (bm && bm === this.kBuf) this.kBuf = null;
    this.bitmaps.delete(bm);
  }

  /** SysCleanup(): deletes all bitmaps including the screen. */
  deleteAllBitmaps(): void {
    this.bitmaps.deleteAll();
    this.kBuf = null;
  }

  /** SYS_ALPHABLEND's AlphaBlendD: the destination share 0-255, 0 disables blending. */
  get alphaBlendD(): number {
    return this.blendD;
  }

  /** AlphaBlendS, always 255 - AlphaBlendD. */
  get alphaBlendS(): number {
    return this.blendS;
  }

  /** The SYS_ALPHABLEND handler: sets AlphaBlendD (a BYTE) and AlphaBlendS, returns the old D. */
  setAlphaBlend(d: number): number {
    const old = this.blendD;
    this.blendD = d & 0xff;
    this.blendS = 255 - this.blendD;
    return old;
  }

  /**
   * `bm == kBuf` followed by InvalidateScreen(x1, y1, x2, y2). For an invalid screen
   * orientation C reports SOerr() and invalidates an uninitialised RECT; here the whole screen.
   */
  invalidate(bm: Bitmap, x1: number, y1: number, x2: number, y2: number): void {
    if (bm !== this.kBuf) return;
    const rect = screenRect(bm, x1, y1, x2, y2);
    if (!rect) this.soErr(bm);
    const [left, top, right, bottom] = rect ?? [0, 0, bm.physW, bm.physH];
    this.onInvalidate?.(left, top, right, bottom);
  }

  /** Port of SOerr(): reports an invalid orientation. */
  soErr(bm: Bitmap): GfxError {
    const msg = `ERR SO: ${bm.orient}`;
    this.onSystemMessage?.(msg);
    return new GfxError(msg);
  }

  /** `if (bm == 0) bm = kBuf` */
  resolve(bm: Bitmap | null): Bitmap {
    const b = bm ?? this.kBuf;
    if (!b) throw new GfxError("no screen bitmap");
    return b;
  }
}

/**
 * The rectangle InvalidateScreen() passes to InvalidateRect(): the logical rectangle
 * (x1, y1)-(x2, y2) of the screen bitmap with its corners sorted, mapped to physical pixels by
 * the screen's orientation. Undefined for an invalid orientation.
 */
export function screenRect(
  screen: Bitmap,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): [left: number, top: number, right: number, bottom: number] | undefined {
  if (x1 > x2) [x1, x2] = [x2, x1];
  if (y1 > y2) [y1, y2] = [y2, y1];
  const { logW, logH } = screen;
  switch (screen.orient) {
    case BMO_NORMAL:
      return [x1, y1, x2, y2];
    case BMO_180:
      return [logW - x2, logH - y2, logW - x1, logH - y1];
    case BMO_90:
      return [y1, logW - x2, y2, logW - x1];
    case BMO_270:
      return [logH - y2, x1, logH - y1, x2];
    case BMO_FNORMAL:
      return [logW - x2, y1, logW - x1, y2];
    case BMO_F180:
      return [x1, logH - y2, x2, logH - y1];
    case BMO_F90:
      return [logH - y2, logW - x2, logH - y1, logW - x1];
    case BMO_F270:
      return [y1, x1, y2, x2];
    default:
      return undefined;
  }
}

/**
 * Port of SetupBMD: sets the destination transform for `bmD` (null = screen) and returns the
 * bitmap. The C code reports an invalid orientation with SOerr() and carries on with
 * unusable state; here it throws.
 */
export function setupBMD(g: Gfx, bmD: Bitmap | null): Bitmap {
  const bD = g.resolve(bmD);
  g.tdBMW = bD.logW;
  g.tdBMH = bD.logH;
  g.tdclipX1 = bD.clipX1;
  g.tdclipY1 = bD.clipY1;
  g.tdclipX2 = bD.clipX2;
  g.tdclipY2 = bD.clipY2;
  const W = g.tdBMW;
  const H = g.tdBMH;
  const ll = bD.linelen;
  switch (bD.orient) {
    case 0: // BMO_NORMAL
      g.tdstepX = 3;
      g.tdstepY = ll;
      g.tdpbits = 0;
      break;
    case 1: // BMO_90
      g.tdstepX = -ll;
      g.tdstepY = 3;
      g.tdpbits = (W - 1) * ll;
      break;
    case 2: // BMO_180
      g.tdstepX = -3;
      g.tdstepY = -ll;
      g.tdpbits = (W - 1) * 3 + (H - 1) * ll;
      break;
    case 3: // BMO_270
      g.tdstepX = ll;
      g.tdstepY = -3;
      g.tdpbits = (H - 1) * 3;
      break;
    case 4: // BMO_FNORMAL
      g.tdstepX = -3;
      g.tdstepY = ll;
      g.tdpbits = (W - 1) * 3;
      break;
    case 5: // BMO_F90
      g.tdstepX = -ll;
      g.tdstepY = -3;
      g.tdpbits = (H - 1) * 3 + (W - 1) * ll;
      break;
    case 6: // BMO_F180
      g.tdstepX = 3;
      g.tdstepY = -ll;
      g.tdpbits = (H - 1) * ll;
      break;
    case 7: // BMO_F270
      g.tdstepX = ll;
      g.tdstepY = 3;
      g.tdpbits = 0;
      break;
    default:
      throw g.soErr(bD);
  }
  g.tdbits = bD.bits;
  return bD;
}

/** Port of SetupBMS: the same for the source bitmap, including its mask (`and`). */
export function setupBMS(g: Gfx, bmS: Bitmap | null): Bitmap {
  const bS = g.resolve(bmS);
  g.tsBMW = bS.logW;
  g.tsBMH = bS.logH;
  g.tsclipX1 = bS.clipX1;
  g.tsclipY1 = bS.clipY1;
  g.tsclipX2 = bS.clipX2;
  g.tsclipY2 = bS.clipY2;
  const W = g.tsBMW;
  const H = g.tsBMH;
  const ll = bS.linelen;
  const pw = bS.physW;
  switch (bS.orient) {
    case 0: // BMO_NORMAL
      g.tsstepX = 3;
      g.tsstepY = ll;
      g.tspbits = 0;
      g.tastepX = 1;
      g.tastepY = pw;
      g.tapbits = 0;
      break;
    case 2: // BMO_180
      g.tsstepX = -3;
      g.tsstepY = -ll;
      g.tspbits = (W - 1) * 3 + (H - 1) * ll;
      g.tastepX = -1;
      g.tastepY = -pw;
      g.tapbits = W - 1 + (H - 1) * pw;
      break;
    case 1: // BMO_90
      g.tsstepX = -ll;
      g.tsstepY = 3;
      g.tspbits = (W - 1) * ll;
      g.tastepX = -pw;
      g.tastepY = 1;
      g.tapbits = (W - 1) * pw;
      break;
    case 3: // BMO_270
      g.tsstepX = ll;
      g.tsstepY = -3;
      g.tspbits = (H - 1) * 3;
      g.tastepX = pw;
      g.tastepY = -1;
      g.tapbits = H - 1;
      break;
    case 4: // BMO_FNORMAL
      g.tsstepX = -3;
      g.tsstepY = ll;
      g.tspbits = (W - 1) * 3;
      g.tastepX = -1;
      g.tastepY = pw;
      g.tapbits = W - 1;
      break;
    case 5: // BMO_F90
      g.tsstepX = -ll;
      g.tsstepY = -3;
      g.tspbits = (H - 1) * 3 + (W - 1) * ll;
      g.tastepX = pw;
      g.tastepY = -1;
      g.tapbits = H - 1 + (W - 1) * pw;
      break;
    case 6: // BMO_F180
      g.tsstepX = 3;
      g.tsstepY = -ll;
      g.tspbits = (H - 1) * ll;
      g.tastepX = 1;
      g.tastepY = -pw;
      g.tapbits = (H - 1) * pw;
      break;
    case 7: // BMO_F270
      g.tsstepX = ll;
      g.tsstepY = 3;
      g.tspbits = 0;
      g.tastepX = pw;
      g.tastepY = 1;
      g.tapbits = 0;
      break;
    default:
      throw g.soErr(bS);
  }
  g.tsbits = bS.bits;
  // With no mask the C code computes pointers from NULL that are never dereferenced.
  g.tabits = bS.and ?? NO_BYTES;
  return bS;
}
