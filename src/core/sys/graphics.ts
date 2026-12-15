// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

/**
 * SysFunc() graphics and text functions (pmach.c): bitmaps (SYS_CREBM ... SYS_STRETCHMBM,
 * SYS_LOADLOSSYBM, SYS_INVDRAW*, SYS_MASKBM, SYS_SAVEBM, SYS_ORIENTBM), drawing (SYS_RECT*,
 * SYS_LINES, SYS_OVAL, SYS_*PIXEL, SYS_COLORIZE, SYS_LINESTYLE, SYS_CLIP, SYS_GETCLIP),
 * colours (SYS_RGB2HSL, SYS_HSL2RGB), text (SYS_GETTEXTSIZE ... SYS_ENDTEXT) and the screen
 * and window (SYS_GETWINDOWPOS ... SYS_FLUSHSCREEN).
 *
 * These are glue between the registers / K memory and the C-verified functions of
 * src/core/gfx; the drawing itself is not ported here.
 *
 * Deliberate differences:
 * - Bitmap handles that the port never handed out (or that were deleted) throw `HandleFault`
 *   where C uses the DWORD as a pointer. Handle 0 means the screen where C substitutes
 *   `kBuf` or hands NULL to a function that does; SYS_SAVEBM and SYS_MASKBM dereference
 *   their bitmap without that substitution in C (a NULL crash): HandleFault for 0, too.
 *   A missing screen (`kBuf` null) throws `GfxError` (C: NULL dereference).
 * - SYS_STRETCHBM with R35 and R34 both negative: C calls GDI StretchBlt (see the case):
 *   here `stretchBMB` with the sizes negated. See the comment at the handler.
 * - SYS_LINES checks that the point array lies inside one memory block before it draws
 *   anything (C reads whatever follows).
 * - SYS_GETFONT with a font number the `fonts` file does not have (C reads beyond
 *   `pFontTable`) throws HandleFault; without a loaded `fonts` file the text functions
 *   throw `GfxError`.
 * - KINT 1 games (`gfx.gdiText`) get the text functions of KINT 1.04, which drew with GDI
 *   fonts (gdi-text.ts): KINT 5.0 has only the bitmap fonts of the `fonts` file, which
 *   these games do not have.
 * - SYS_SETWINDOWPOS does nothing (a page cannot move its window); SYS_GETWINDOWPOS and
 *   SYS_GETSCREENSIZE report what `env.host` says. Before the window exists (start-up, until
 *   CreateWindow) C's KINT_GetWindowPos sets only R11 = SW_SHOWNORMAL; R12-R15 get
 *   uninitialized locals, here 0. The `GetMonitorInfo` failure path with its stale globals
 *   is not reproduced.
 * - SYS_FLUSHSCREEN: `host.flushScreen()`, the host presents and resumes the program (not in
 *   a run nested by SYS_MSGKE etc., which cannot be suspended: see `cpu.canSuspend`).
 */
import {
  KHDR_MAJOR_INTERP_REV,
  REG_11,
  REG_12,
  REG_13,
  REG_14,
  REG_15,
  REG_32,
  REG_33,
  REG_34,
  REG_35,
  REG_36,
  REG_37,
  REG_38,
  REG_39,
  REG_80,
  REG_81,
  REG_82,
  REG_83,
  REG_84,
  REG_85,
  REG_86,
  REG_87,
  REG_90,
  REG_94,
  REG_95,
  SYS_ALPHABLEND,
  SYS_BEGTEXT,
  SYS_CLIP,
  SYS_COLORIZE,
  SYS_CREBM,
  SYS_DELBM,
  SYS_DRAWBM,
  SYS_DRAWMBM,
  SYS_ENDTEXT,
  SYS_FLUSHSCREEN,
  SYS_GETCLIP,
  SYS_GETFONT,
  SYS_GETPIXEL,
  SYS_GETSCREENSIZE,
  SYS_GETTEXTSIZE,
  SYS_GETVIEWSIZE,
  SYS_GETWINDOWPOS,
  SYS_HSL2RGB,
  SYS_INVDRAWBM,
  SYS_INVDRAWMBM,
  SYS_LINES,
  SYS_LINESTYLE,
  SYS_LOADBM,
  SYS_LOADLOSSYBM,
  SYS_LOADMBM,
  SYS_MASKBM,
  SYS_ORIENTBM,
  SYS_OVAL,
  SYS_RECT,
  SYS_RECTEDGED,
  SYS_RECTOUTLINE,
  SYS_RECTSOLID,
  SYS_RELFONT,
  SYS_RGB2HSL,
  SYS_SAVEBM,
  SYS_SETPIXEL,
  SYS_SETWINDOWPOS,
  SYS_SIZEBM,
  SYS_STRETCHBM,
  SYS_STRETCHMBM,
  SYS_TEXT,
  SYS_TEXTSTYLE,
} from "../constants.ts";
import { type Bitmap } from "../gfx/bitmap.ts";
import { bltBMB, compressBMB, stretchBMB } from "../gfx/blit.ts";
import { createMaskBMB, loadBMB, saveBMB } from "../gfx/bmp.ts";
import { colorizeBMB, grayBMB, hsl2rgb, rgb2hsl } from "../gfx/color.ts";
import { lineBMB, ovalBMB, pointBMB, rectBMB, rectGradientBMB } from "../gfx/draw.ts";
import { fitFont, textBMB, textSizeBMB } from "../gfx/font.ts";
import { decodeAnsi } from "../gfx/gdi-text.ts";
import { GfxError, setupBMD } from "../gfx/gfx.ts";
import { loadJPEG } from "../gfx/jpeg.ts";
import { HandleFault, memblkBase, memblkPtr } from "./args.ts";
import type { SysGroup } from "./env.ts";
import { SW_SHOWNORMAL } from "./host.ts";

/** C `MAXFONTS`: the size of the BEGTEXT / ENDTEXT stack. */
const MAXFONTS = 100;
/** `-2` compared with a DWORD: the "gradient" colour of SYS_RECT. */
const CLR_GRADIENT = 0xfffffffe;
/** `-1`: no fill / no edge. */
const CLR_NONE = 0xffffffff;

export const graphicsSysFuncs: SysGroup = ({ cpu, gfx, files, jpeg, host }) => {
  const space = cpu.space;
  const bitmaps = gfx.bitmaps;

  // BEGTEXT / ENDTEXT: C's Moldie[] and MoldCnt (zero at start, as C globals).
  const moldBack = new Uint32Array(MAXFONTS);
  const moldText = new Uint32Array(MAXFONTS);
  const moldFont = new Uint16Array(MAXFONTS);
  let moldCnt = 0;

  /** `(PBMB)handle` for the functions that take NULL as the screen: null for 0. */
  const handleBM = (handle: number): Bitmap | null => {
    const bm = bitmaps.get(handle);
    if (bm === undefined) {
      throw new HandleFault(`bitmap handle 0x${(handle >>> 0).toString(16)} is not valid`);
    }
    return bm;
  };
  /** `pKB = (PBMB)handle; if( pKB==NULL ) pKB = kBuf;` */
  const resolveBM = (handle: number): Bitmap => gfx.resolve(handleBM(handle));
  /** A bitmap C dereferences without the `kBuf` substitution: 0 is a fault, too. */
  const requireBM = (handle: number): Bitmap => {
    const bm = handleBM(handle);
    if (!bm) throw new HandleFault("NULL bitmap handle");
    return bm;
  };

  const rev = (ke: { base: number }): number => space.getU8(ke.base + KHDR_MAJOR_INTERP_REV) & 0x7f;

  /** The NUL-terminated K string at `memblk[R95] + off` as bytes (a view, no copy). */
  const textAt = (off: number): Uint8Array => {
    const p = (memblkBase(cpu, REG_95) + cpu.getRegU32(off)) >>> 0;
    return space.bytes(p, space.strlen(p));
  };

  /** SYS_DRAWBM and its variants. */
  const blt = (masked: number, invert: number) => (): void => {
    bltBMB(
      gfx,
      handleBM(cpu.getRegU32(REG_15)),
      cpu.getReg16(REG_39),
      cpu.getReg16(REG_38),
      handleBM(cpu.getRegU32(REG_14)),
      cpu.getReg16(REG_37),
      cpu.getReg16(REG_36),
      cpu.getReg16(REG_35),
      cpu.getReg16(REG_34),
      masked,
      invert,
    );
  };

  /** The handle of a loaded bitmap (0 for none), linked into the registry. */
  const linked = (bm: Bitmap | null): number => (bm ? bitmaps.add(bm) : 0);

  const fontsOf = (): NonNullable<typeof gfx.fonts> => {
    if (!gfx.fonts) throw new GfxError("fonts not loaded");
    return gfx.fonts;
  };

  return {
    [SYS_CREBM]: () => {
      cpu.setRegU32(REG_15, bitmaps.createHandle(cpu.getRegU16(REG_39), cpu.getRegU16(REG_38)));
    },
    [SYS_DELBM]: () => {
      const handle = cpu.getRegU32(REG_15);
      if (handle !== 0) gfx.deleteBitmap(handleBM(handle)); // DeleteBMB(NULL) does nothing
    },
    [SYS_SIZEBM]: () => {
      const bm = resolveBM(cpu.getRegU32(REG_15));
      cpu.setRegU16(REG_39, bm.logW);
      cpu.setRegU16(REG_38, bm.logH);
      cpu.setRegU16(REG_37, bm.orient);
    },
    [SYS_ALPHABLEND]: () => {
      cpu.setRegU8(REG_95, gfx.setAlphaBlend(cpu.getRegU8(REG_95)));
    },
    [SYS_DRAWBM]: blt(0, 0),
    [SYS_INVDRAWBM]: blt(0, 1),
    [SYS_DRAWMBM]: blt(1, 0),
    [SYS_INVDRAWMBM]: blt(1, 1),
    [SYS_STRETCHBM]: () => {
      // CHANGED at REV 2.3 of KINT: CompressBMB when R35 is negative.
      const w = cpu.getReg16(REG_35);
      const h = cpu.getReg16(REG_34);
      const dst = handleBM(cpu.getRegU32(REG_15));
      const src = handleBM(cpu.getRegU32(REG_14));
      const xd = cpu.getReg16(REG_39);
      const yd = cpu.getReg16(REG_38);
      const wd = cpu.getReg16(REG_33);
      const hd = cpu.getReg16(REG_32);
      const xs = cpu.getReg16(REG_37);
      const ys = cpu.getReg16(REG_36);
      if (w < 0) {
        if (h < 0) {
          // C: GDI. The destination bitmap's DIB section goes into a memory DC, the source
          // bitmap is "selected" into the DC of the whole screen (GetDC(NULL)), which fails
          // for a bitmap, so StretchBlt (SRCCOPY) takes its source pixels from the desktop
          // at (xs, ys), -w x -h, and scales them to wd x hd. That cannot work here (and is
          // surely not what the author meant: the source bitmap was meant). Chosen: the
          // intended copy of the source rectangle (-w x -h) stretched to wd x hd, with
          // StretchBMB (pixel duplicating / dropping, like StretchBlt's default modes for
          // enlarging). Unverified: StretchBlt's BLACKONWHITE mode for shrinking differs.
          stretchBMB(gfx, dst, xd, yd, wd, hd, src, xs, ys, -w, -h, 0);
        } else compressBMB(gfx, dst, xd, yd, wd, hd, src, xs, ys, -w, h, 0);
      } else stretchBMB(gfx, dst, xd, yd, wd, hd, src, xs, ys, w, h, 0);
    },
    [SYS_STRETCHMBM]: () => {
      // modified at KINT 3.2: smooth stretching of masked bitmaps (when R35 is negative)
      const w = cpu.getReg16(REG_35);
      const h = cpu.getReg16(REG_34);
      const dst = handleBM(cpu.getRegU32(REG_15));
      const src = handleBM(cpu.getRegU32(REG_14));
      const xd = cpu.getReg16(REG_39);
      const yd = cpu.getReg16(REG_38);
      const wd = cpu.getReg16(REG_33);
      const hd = cpu.getReg16(REG_32);
      const xs = cpu.getReg16(REG_37);
      const ys = cpu.getReg16(REG_36);
      if (w < 0) compressBMB(gfx, dst, xd, yd, wd, hd, src, xs, ys, -w, h, 1);
      else stretchBMB(gfx, dst, xd, yd, wd, hd, src, xs, ys, w, h, 1);
    },
    [SYS_LOADBM]: () => {
      const name = space.getCString(memblkPtr(cpu, REG_95, REG_15));
      const bm = loadBMB(files, name, -1, -1, -1, -1, cpu.getRegU8(REG_94));
      cpu.setRegU32(REG_15, linked(bm));
    },
    [SYS_LOADMBM]: (ke) => {
      let x = -1;
      let y = -1;
      if (rev(ke) >= 2) {
        x = cpu.getReg16(REG_37);
        y = cpu.getReg16(REG_36);
      }
      const name = space.getCString(memblkPtr(cpu, REG_95, REG_15));
      // the first two coordinates are passed as WORDs (not sign extended), as in C
      const bm = loadBMB(
        files,
        name,
        cpu.getRegU16(REG_39),
        cpu.getRegU16(REG_38),
        x,
        y,
        cpu.getRegU8(REG_94),
      );
      cpu.setRegU32(REG_15, linked(bm));
    },
    [SYS_SAVEBM]: () => {
      const bm = requireBM(cpu.getRegU32(REG_15));
      const name = space.getCString(memblkPtr(cpu, REG_95, REG_14));
      cpu.setRegU8(REG_94, saveBMB(files, bm, name, cpu.getRegU8(REG_94)) ? 1 : 0);
    },
    [SYS_MASKBM]: () => {
      createMaskBMB(requireBM(cpu.getRegU32(REG_15)), cpu.getRegU32(REG_14), cpu.getRegU32(REG_13));
    },
    [SYS_LOADLOSSYBM]: () => {
      // try lossless (BMP) first, then lossy (JPG)
      const name = space.getCString(memblkPtr(cpu, REG_95, REG_15));
      const dir = cpu.getRegU8(REG_94);
      let handle = linked(loadBMB(files, name, -1, -1, -1, -1, dir));
      if (handle === 0) {
        handle = bitmaps.handle(loadJPEG(files, jpeg, name, dir, bitmaps));
      }
      cpu.setRegU32(REG_15, handle);
    },
    [SYS_GETWINDOWPOS]: () => {
      // no window yet: C sets only R11 and copies uninitialized locals into R12-R15
      const pos = host.windowPos() ?? { x: 0, y: 0, w: 0, h: 0, showCmd: SW_SHOWNORMAL };
      cpu.setRegU32(REG_15, pos.x);
      cpu.setRegU32(REG_14, pos.y);
      cpu.setRegU32(REG_13, pos.w);
      cpu.setRegU32(REG_12, pos.h);
      cpu.setRegU32(REG_11, pos.showCmd);
    },
    [SYS_SETWINDOWPOS]: () => {
      // ignored: a page cannot move its window
    },
    [SYS_GETVIEWSIZE]: () => {
      const screen = gfx.resolve(null);
      cpu.setRegU16(REG_39, screen.logW);
      cpu.setRegU16(REG_38, screen.logH);
    },
    [SYS_ORIENTBM]: () => {
      resolveBM(cpu.getRegU32(REG_15)).setOrient(cpu.getRegU16(REG_39));
    },
    [SYS_GETSCREENSIZE]: () => {
      const size = host.screenSize();
      const { logW, logH } = gfx.resolve(null);
      let index: number;
      if (logW < 800 || logH < 600) index = 0;
      else if (logW < 1024 || logH < 768) index = 1;
      else if (logW < 1152 || logH < 864) index = 2;
      else if (logW < 1280 || logH < 1024) index = 3;
      else if (logW < 1600 || logH < 1280) index = 4;
      else index = 5;
      cpu.setRegU16(REG_39, size.w);
      cpu.setRegU16(REG_38, size.h);
      cpu.setRegU16(REG_37, index);
    },
    [SYS_FLUSHSCREEN]: () => {
      if (host.flushScreen(cpu.canSuspend)) cpu.suspend();
    },
    [SYS_RECTEDGED]: () => {
      rectBMB(
        gfx,
        handleBM(cpu.getRegU32(REG_15)),
        cpu.getReg16(REG_39),
        cpu.getReg16(REG_38),
        cpu.getReg16(REG_37) + 1,
        cpu.getReg16(REG_36) + 1,
        cpu.getRegU32(REG_14),
        cpu.getRegU32(REG_13),
      );
    },
    [SYS_RECTSOLID]: () => {
      rectBMB(
        gfx,
        handleBM(cpu.getRegU32(REG_15)),
        cpu.getReg16(REG_39),
        cpu.getReg16(REG_38),
        cpu.getReg16(REG_37) + 1,
        cpu.getReg16(REG_36) + 1,
        cpu.getRegU32(REG_14),
        CLR_NONE,
      );
    },
    [SYS_RECTOUTLINE]: () => {
      rectBMB(
        gfx,
        handleBM(cpu.getRegU32(REG_15)),
        cpu.getReg16(REG_39),
        cpu.getReg16(REG_38),
        cpu.getReg16(REG_37) + 1,
        cpu.getReg16(REG_36) + 1,
        CLR_NONE,
        cpu.getRegU32(REG_13),
      );
    },
    [SYS_RECT]: () => {
      const x = cpu.getReg16(REG_39);
      const y = cpu.getReg16(REG_38);
      const edge = cpu.getRegU32(REG_13);
      const fill = cpu.getRegU32(REG_14);
      const bm = handleBM(cpu.getRegU32(REG_15));
      if (edge === CLR_GRADIENT || fill === CLR_GRADIENT) {
        rectGradientBMB(
          gfx,
          bm,
          x,
          y,
          cpu.getReg16(REG_37),
          cpu.getReg16(REG_36),
          cpu.getRegU8(REG_90),
        );
      } else {
        rectBMB(gfx, bm, x, y, x + cpu.getReg16(REG_37), y + cpu.getReg16(REG_36), fill, edge);
      }
    },
    [SYS_OVAL]: () => {
      const x = cpu.getReg16(REG_39);
      const y = cpu.getReg16(REG_38);
      ovalBMB(
        gfx,
        handleBM(cpu.getRegU32(REG_15)),
        x,
        y,
        x + cpu.getReg16(REG_37),
        y + cpu.getReg16(REG_36),
        cpu.getRegU32(REG_14),
        cpu.getRegU32(REG_13),
      );
    },
    [SYS_LINES]: () => {
      // `while( --w )` on a WORD: n points draw n-1 lines, 0 points 65535
      const lines = (cpu.getRegU16(REG_39) - 1) & 0xffff;
      if (lines === 0) return;
      const p = (memblkBase(cpu, REG_95) + cpu.getRegU32(REG_14)) >>> 0;
      const bm = handleBM(cpu.getRegU32(REG_15));
      const color = cpu.getRegU32(REG_13);
      // line i runs from the WORD pair i*2 to the pair after it: 2 * lines + 2 WORDs
      const o = space.at(p, 4 * (lines + 1));
      const view = space.view;
      for (let i = 0; i < lines; i++) {
        const q = o + 4 * i;
        lineBMB(
          gfx,
          bm,
          view.getInt16(q, true),
          view.getInt16(q + 2, true),
          view.getInt16(q + 4, true),
          view.getInt16(q + 6, true),
          color,
        );
      }
    },
    [SYS_LINESTYLE]: () => {
      const old = gfx.lineStyle;
      gfx.lineStyle = cpu.getRegU32(REG_12);
      cpu.setRegU32(REG_12, old);
    },
    [SYS_SETPIXEL]: () => {
      pointBMB(
        gfx,
        handleBM(cpu.getRegU32(REG_15)),
        cpu.getReg16(REG_39),
        cpu.getReg16(REG_38),
        cpu.getRegU32(REG_14),
      );
    },
    [SYS_GETPIXEL]: () => {
      const bm = resolveBM(cpu.getRegU32(REG_15));
      const x = cpu.getReg16(REG_39);
      const y = cpu.getReg16(REG_38);
      setupBMD(gfx, bm);
      if (x >= 0 && x < bm.logW && y >= 0 && y < bm.logH) {
        const p = gfx.tdpbits + gfx.tdstepY * y + gfx.tdstepX * x;
        const bits = gfx.tdbits;
        const dw = ((bits[p] ?? 0) << 16) | ((bits[p + 1] ?? 0) << 8) | (bits[p + 2] ?? 0);
        cpu.setRegU32(REG_14, dw);
      }
    },
    [SYS_CLIP]: () => {
      const bm = resolveBM(cpu.getRegU32(REG_15));
      bm.setClip(
        cpu.getReg16(REG_39),
        cpu.getReg16(REG_38),
        cpu.getReg16(REG_37),
        cpu.getReg16(REG_36),
      );
    },
    [SYS_GETCLIP]: () => {
      const bm = resolveBM(cpu.getRegU32(REG_15));
      cpu.setRegU16(REG_39, bm.clipX1);
      cpu.setRegU16(REG_38, bm.clipY1);
      cpu.setRegU16(REG_37, bm.clipX2 - bm.clipX1);
      cpu.setRegU16(REG_36, bm.clipY2 - bm.clipY1);
    },
    [SYS_COLORIZE]: () => {
      const bm = handleBM(cpu.getRegU32(REG_15));
      const x = cpu.getReg16(REG_39);
      const y = cpu.getReg16(REG_38);
      const w = cpu.getReg16(REG_37);
      const h = cpu.getReg16(REG_36);
      if (cpu.getRegU16(REG_34) === 0) {
        grayBMB(gfx, bm, x, y, w, h, cpu.getReg16(REG_33), cpu.getReg16(REG_32));
      } else {
        colorizeBMB(
          gfx,
          bm,
          x,
          y,
          w,
          h,
          cpu.getReg16(REG_35),
          cpu.getReg16(REG_34),
          cpu.getReg16(REG_33),
          cpu.getReg16(REG_32),
        );
      }
    },
    [SYS_RGB2HSL]: () => {
      const [h, s, l] = rgb2hsl(cpu.getRegU8(REG_80), cpu.getRegU8(REG_81), cpu.getRegU8(REG_82));
      cpu.setRegU8(REG_84, h);
      cpu.setRegU8(REG_85, s);
      cpu.setRegU8(REG_86, l);
      cpu.setRegU8(REG_87, 0);
    },
    [SYS_HSL2RGB]: () => {
      const [r, g, b] = hsl2rgb(cpu.getRegU8(REG_84), cpu.getRegU8(REG_85), cpu.getRegU8(REG_86));
      cpu.setRegU8(REG_80, r);
      cpu.setRegU8(REG_81, g);
      cpu.setRegU8(REG_82, b);
      cpu.setRegU8(REG_83, 0);
    },
    [SYS_GETTEXTSIZE]: () => {
      const size = gfx.gdiText?.textSize(textAt(REG_14)) ?? textSizeBMB(gfx, textAt(REG_14));
      cpu.setRegU16(REG_39, size.w);
      cpu.setRegU16(REG_38, size.h);
      cpu.setRegU16(REG_37, size.a);
    },
    [SYS_GETFONT]: (ke) => {
      const gdi = gfx.gdiText;
      if (gdi) {
        const { handle, size } = gdi.fitFont(
          decodeAnsi(textAt(REG_14)),
          cpu.getRegU16(REG_39),
          cpu.getRegU16(REG_38),
          cpu.getRegU16(REG_37),
        );
        cpu.setRegU16(REG_39, handle);
        cpu.setRegU16(REG_38, size.cy);
        cpu.setRegU16(REG_37, gdi.ascent(handle));
        return;
      }
      const fonts = fontsOf();
      let w: number;
      if (cpu.getRegU16(REG_38) === 0 && rev(ke) >= 3) {
        // info for font number R39: added in KINT 3.0. KINT 5.0 does not check the revision
        // and reads past its font table for older games (Watson's Map 1.00 asks to fit into
        // 16000 x 0 pixels: font 0).
        w = cpu.getRegU16(REG_39);
      } else {
        w =
          fitFont(
            gfx,
            textAt(REG_14),
            cpu.getRegU16(REG_39),
            cpu.getRegU16(REG_38),
            cpu.getRegU16(REG_37),
          ) & 0xffff;
      }
      if (w >= fonts.numFonts) throw new HandleFault(`font ${String(w)} does not exist`);
      let widths = -1;
      if (rev(ke) >= 2 && cpu.getRegU32(REG_13) !== 0) {
        // where to put the widths: 256 byte pairs, checked before anything is written
        widths = space.at((memblkBase(cpu, REG_94) + cpu.getRegU32(REG_13)) >>> 0, 512);
      }
      cpu.setRegU16(REG_39, w);
      cpu.setRegU16(REG_38, fonts.height(w));
      cpu.setRegU16(REG_37, fonts.ascent(w));
      if (widths >= 0) {
        const out = space.u8;
        // base width (byte 3) and cell width (byte 0) of the glyph at table index `g`
        const base = (g: number): number => fonts.u8(fonts.glyphOffset(w, g) + 3);
        const cell = (g: number): number => fonts.u8(fonts.glyphOffset(w, g));
        const a = cell(127 - 32);
        const b = base(127 - 32);
        let o = widths;
        let i = 0;
        for (; i < 32; i++) {
          out[o++] = b;
          out[o++] = a;
        }
        for (; i < 128; i++) {
          out[o++] = base(i - 32);
          out[o++] = cell(i - 32);
        }
        for (; i < 160; i++) {
          out[o++] = b;
          out[o++] = a;
        }
        for (; i < 256; i++) {
          out[o++] = base(i - 64);
          out[o++] = cell(i - 64);
        }
      }
    },
    [SYS_RELFONT]: () => {
      // nothing to do with "internal" fonts
      gfx.gdiText?.release(cpu.getRegU16(REG_39));
    },
    [SYS_BEGTEXT]: () => {
      if (gfx.gdiText) {
        gfx.gdiText.begin();
        return;
      }
      moldBack[moldCnt] = gfx.curBackColor;
      moldText[moldCnt] = gfx.curTextColor;
      moldFont[moldCnt] = gfx.curFont;
      if (moldCnt < MAXFONTS - 1) ++moldCnt;
    },
    [SYS_ENDTEXT]: () => {
      if (gfx.gdiText) {
        gfx.gdiText.end();
        return;
      }
      if (moldCnt) --moldCnt;
      gfx.curBackColor = moldBack[moldCnt] ?? 0;
      gfx.curTextColor = moldText[moldCnt] ?? 0;
      gfx.curFont = moldFont[moldCnt] ?? 0;
    },
    [SYS_TEXTSTYLE]: () => {
      if (gfx.gdiText) {
        gfx.gdiText.style(cpu.getRegU32(REG_14), cpu.getRegU32(REG_13), cpu.getRegU16(REG_39));
        return;
      }
      gfx.curBackColor = cpu.getRegU32(REG_14);
      gfx.curTextColor = cpu.getRegU32(REG_13);
      gfx.curFont = cpu.getRegU16(REG_39);
    },
    [SYS_TEXT]: () => {
      const bm = handleBM(cpu.getRegU32(REG_15));
      if (gfx.gdiText) {
        gfx.gdiText.text(gfx, bm, cpu.getReg16(REG_39), cpu.getReg16(REG_38), textAt(REG_14));
        return;
      }
      textBMB(gfx, bm, cpu.getReg16(REG_39), cpu.getReg16(REG_38), textAt(REG_14));
    },
  };
};
