# Graphics

Platform-free software framebuffer and the "HARDWARE-INDEPENDENT GRAPHICS FUNCTIONS" of KINT
5.0 `pmach.c`, ported literally (like the CPU) and fuzzed against the original C compiled to
WebAssembly (`test/gfx`, see below).

## Structure

| File             | C source                                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------------- |
| `bitmap.ts`      | `BMB` (Main.h), `CreateBMB`, and the platform-free parts of SYS_ORIENTBM/CLIP                       |
| `gfx.ts`         | pmach.c globals (`kBuf`, `AlphaBlendD/S`, `LineStyle`, `T*` transform), `SetupBMD/S`                |
| `blit.ts`        | `BltBMB`, `StretchBMB`, `CompressBMB`                                                               |
| `draw.ts`        | `PointBMB`, `LineBMB`, `RectBMB`, `OvalBMB`, `RectGradientBMB`                                      |
| `color.ts`       | `GrayBMB`, `ColorizeBMB`, the SYS_RGB2HSL / SYS_HSL2RGB formulas                                    |
| `bmp.ts`         | `LoadBMB`, `SaveBMB`, `CreateMaskBMB` (through `KFiles`)                                            |
| `font.ts`        | `fonts` file loading (SysStartup), `FitFont`, `TextSizeBMB`, `TextBMB`                              |
| `registry.ts`    | `CreateBMB` / `DeleteBMB`, the `pbFirst` bitmap list and the handle table                           |
| `jpeg.ts`        | `LoadJPEG` (the KINT wrapper of djpeg.c), `JpegDecoder`, `JpegCache`                                |
| `sysfont.ts`     | `FitSysFont`, `InitSysFonts`, `FreeSysFonts`, `DrawSysFontText` (GDI replaced by `SysFontRenderer`) |
| `sysfont-box.ts` | `BoxSysFontRenderer`, a deterministic stand-in renderer                                             |
| `gdi-text.ts`    | KINT 1.04's text (`FitFont`, `SYS_GETFONT` ... `SYS_TEXT` with GDI fonts) through `SysFontRenderer` |

A `Bitmap` holds 24 bit pixels in B, G, R order (`bits`, `linelen` bytes per row, a multiple of 4) and an optional mask `and` (1 byte per pixel, 255 = transparent). Orientations
(`BMO_*`, rotation/flip) are handled by `setupBMD/setupBMS`; drawing coordinates are logical.
Colours passed to the drawing functions are `0x00BBGGRR` DWORDs (as in the K code), `0xFFFFFFFF`
means "none" for fill/edge. A `Gfx` object carries the C globals (one per running game); every
function takes it as the first argument and a `Bitmap | null` where null is the screen
(`gfx.kBuf`). Where C calls `InvalidateScreen(x1, y1, x2, y2)` for the screen bitmap,
`gfx.onInvalidate(left, top, right, bottom)` gets the rectangle InvalidateScreen passes to
InvalidateRect: corners sorted, in physical pixels of `kBuf` (mapped by its orientation, see
`screenRect`), right/bottom exclusive. SYS_ALPHABLEND is `gfx.setAlphaBlend(d)`, which keeps
`alphaBlendS = 255 - alphaBlendD`.

C pointers into pixel memory (`Tdpbits`, `pD`, ...) are byte offsets into `Bitmap.bits` /
`.and`. They may leave the array while stepping; only dereferences matter, and out-of-range
reads give 0 (writes are dropped) where the C code would read neighbouring memory.

## Deliberate differences

- The C code repeats every loop for alpha blending on/off, masked/unmasked, inverted/not; these
  copies differ only in the pixel store and are folded into one loop (same results).
- `SetupBMD/S` throw `GfxError` for an invalid orientation (C: `SOerr()` message, then
  undefined behaviour). `LineBMB` returns early where the clip rectangle is inverted (C
  loops with a negative count and runs off the bitmap).
- `CreateBMB` fails for bitmaps wider than 21845 pixels (WORD `linelen`, see "Bitmap
  lifecycle"); bitmap handles are table entries, not pointers.
- `LoadBMB` fails (null) for a bitmap height <= 0 or an info block smaller than the header
  (C: division by zero / garbage); palette indices beyond the stored palette read colour 0.
- `RectGradientBMB` drops the unused `satmin/satmax/lightmin/lightmax` parameters.
- `StretchBMB` throws `GfxError` where one of its loops would start with a negative count
  (both destination and source widths, or both heights, negative): C loops ~4 billion times,
  wraps back into the clip with pointers far off the bitmap and crashes. Other negative sizes
  behave as in C (the differential tests cover them). `CompressBMB` returns for sizes <= 0,
  like the original.
- `loadFonts` rejects a damaged `fonts` file with `FontsError` (`checkFonts`: font table,
  headers, glyph tables and pixel data must lie inside the file); C trusts it and reads
  whatever follows.
- Malloc'd bitmaps in C are uninitialised; `new Bitmap()` is zero-filled.

C quirks kept on purpose: the `pA += TastepY` (instead of `pAND`) in StretchBMB's compress-X /
stretch-Y case, which makes the mask lookup drift; `CurBackColor>=0` being always true in
`TextBMB` (the background is drawn unless the colour is `0xFFFFFFFF`); `(BYTE)` truncation of
out-of-range blend sums when `AlphaBlendD` > 255; the `SYS_CLIP` clamp of logical coordinates
against the physical size; `LineBMB` consuming line-style bits only for plotted dots.

## Bitmap lifecycle and handles

`gfx.bitmaps` (`BitmapRegistry`) is main.c's `CreateBMB` / `DeleteBMB` and the `pbFirst` list.
K programs hold bitmap handles as DWORDs (C: the `PBMB` pointer); the registry is the table
behind them, for the step 7 syscalls:

- `create(w, h, sysBM)` returns a `Bitmap` linked at the front of the list; `createHandle(w,
h)` returns its handle (SYS_CREBM: R15 = handle, 0 on failure). `add(bitmap)` links a bitmap
  made elsewhere (`loadBMB`, `loadJPEG`: C calls CreateBMB inside them) and returns the handle.
- Handles are nonzero, handed out in increasing order and not reused soon (a stale handle does
  not alias a newer bitmap). `get(handle)` returns `null` for 0 (the screen: pass it on as
  `null` to the drawing functions, they use `gfx.kBuf`), the bitmap, or `undefined` for an
  invalid or deleted handle; the syscall layer decides what to do (C: undefined behaviour).
  Handles are read as DWORDs.
- `delete(bitmap)` / `deleteHandle(handle)` unlink (SYS_DELBM); `list()` is the list newest
  first; `deleteAll()` is the loop of SysCleanup.
- `sysBM = TRUE` (the screen and the system font work bitmap; `CreateDIBSection`) creates an
  ordinary framebuffer-backed `Bitmap` that is in the list but gets **no handle** (`add`
  returns 0): K code never sees their pointers in C, so here no handle value reaches them and
  SYS_DELBM cannot delete the screen. `isSystem()` tells them apart.
- `gfx.initScreen(displayW, displayH, minW, minH)` is the bitmap part of InitScreen: physical
  size = the largest of the display size, the requested size and 3072 x 2048; logical size =
  the requested size (0 x 0 for the start-up call InitScreen(0, 0)), or the old screen's for
  `minW = -1`. As in C only `logW`/`logH` are set afterwards, so the clip rectangle stays the
  physical size. `gfx.createScreen(physW, physH, logW, logH)` is the step below (exact sizes,
  e.g. for tests). Posting KHDR_SCREEN_CHANGE when a screen existed before, and
  `PhysicalScreenSizeIndex`, stay with the caller. `gfx.deleteBitmap()` also clears `kBuf`
  if the screen is deleted (C: dangling pointer). Presenting the screen and reading the
  display size are the platform's job (step 8). The temporary bitmaps of
  `StretchBMB`/`CompressBMB` are not registered (C links and unlinks them within the call,
  invisible to K).
- Failure: `createBitmap(w, h)` (used by `create`, `loadBMB` and `loadJPEG`) returns null
  for sizes whose `linelen` does not fit a WORD (width 21845 and up; C wraps `linelen` and
  corrupts memory) or that cannot be allocated; the registry then hands out handle 0.

## JPEG

`loadJPEG(files, decoder, name, dir, registry?)` is `LoadJPEG` exactly: `Kopen(name,
O_RDBIN, dir | DIR_LOSSY)` (KFiles appends ".JPG" outside the game folder), read the whole
file, decode, `CreateBMB`, copy. djpeg.c's scanline loop reads the decoder's output as three
bytes `b, g, r` and stores `r, g, b`: libjpeg's `JCS_RGB` output is R, G, B, so the bitmap
(B, G, R in memory, like a DIB) gets the colours the right way round. The pure wrapper is
verified against the C (compiled with stand-ins for the libjpeg calls).

libjpeg itself (rest of djpeg.c, IJG 6b) is not ported. Core only knows the interface

    interface JpegDecoder { decode(bytes: Uint8Array): DecodedImage | null }   // synchronous

(`width`, `height`, `data` = RGB or RGBA samples, `channels` 3 or 4), because `LoadJPEG` is
synchronous (called from `SYS_LOADLOSSYBM` in the middle of K code, which cannot wait) while
every browser decoder (`createImageBitmap`, `ImageDecoder`, `Image.decode()`) is asynchronous.

Decision: the platform layer (step 8) pre-decodes with `JpegCache`. When a game is imported
or started, it finds every `.JPG` in the install and user data, decodes each through the
browser (`createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" })`,
draw on an `OffscreenCanvas`, `getImageData` gives RGBA; JPEGs are opaque) and calls
`cache.prime(bytes, decode)`; `cache` is passed as the `JpegDecoder`. Lookups are by file
content (length + FNV-1a hash, bytes compared), so game folders and names do not matter, and
files that fail to decode are remembered as failures (LoadJPEG returns NULL, like for a
corrupt file). Alternatives rejected: a pure-TS decoder in core (a baseline-only decoder is
easy but progressive/arithmetic/restart/ subsampling variants are not, and bit-exactness with
libjpeg's integer IDCT and fancy upsampling would need a careful port of jidctint/jdsample/
jdmerge, a larger job than its value; Chromium and Firefox use libjpeg-turbo, which
implements the same default algorithms, Safari its own decoder), blocking on the async decoder (impossible on the main thread; with the
CPU in a worker `Atomics.wait` would work but ties core to threading), and decoding lazily
with a retry (changes program behaviour). The one cost is up-front decode time and memory
(RGBA of every picture); a platform may prime lazily per scene by listing the files a game's
folders hold, or keep only the compressed bytes and decode ahead of the K program's
`SYS_LOADLOSSYBM` if it can predict it. No pure-TS decoder is provided.

What the decoder must reject to match KINT: djpeg.c's libjpeg is cut down and always outputs
RGB. It decodes grayscale (converted to RGB), YCbCr and RGB JPEGs with Huffman coding
(baseline, extended and progressive: SOF0-2), but fails on CMYK / YCCK (four components), on
arithmetic coding (SOF9, SOF10; not in the free libjpeg 6b) and on the lossless and
hierarchical types (SOF3, SOF5-7, SOF11, SOF13-15): LoadJPEG returns NULL. Browsers decode
some of these, so the platform decoder should return null for a frame header of another
SOF type or with four components. Pixel values are not expected to match libjpeg 6b exactly.

## System fonts

`FitSysFont`, `InitSysFonts`, `FreeSysFonts` and `DrawSysFontText` are ported against an
injected `SysFontRenderer` (`gfx.sysFonts` holds the state; the SysFunc cases are step 7):

| SysFunc | C                                                                                                                                                                                        | Port                                                                                                   |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 30      | `InitSysFonts(R32 = w, R33 = h)`                                                                                                                                                         | `initSysFonts(gfx, renderer, w, h)`                                                                    |
| 31      | `FreeSysFonts()`                                                                                                                                                                         | `freeSysFonts(gfx)`                                                                                    |
| 32      | `R16 = DrawSysFontText(R14 = bitmap handle, R15 = text offset in R0, R32 = x (signed 16 bit), R33 = y (signed 16 bit), R34 = w, R35 = h, R36 = flags, R17 = bclr, R18 = fclr, R19 = pW)` | `drawSysFontText(gfx, bitmap \| null, textBytes, x, y, w, h, flags, bclr, fclr)` returns the R16 DWORD |

The return value is `(pixelWidth << 16) + utf8BytesUsed` (0 if nothing was drawn); `pW` (R19) is
never written by the original (the code that does is commented out), so it is not part of
the port and R19 can be ignored. Text is UTF-8 and NUL terminated, colours are `0x00BBGGRR`
COLORREFs with `CLR_NONE = 0xFFFFFFFF` for a transparent background (rotation is then
switched off). Flags are `ST_FIXED/BOLD/ITALIC/UNDERLINED/SERIF` (select the font),
`ST_CENTER/RIGHT/ROTATE/BRK_CHAR/BRK_SPACE` (layout) and `ST_CALC_LEN` (measure only).

Ported literally: the font cache (100 slots, most recently used list, eviction of the least
recently used), the sizing loops of `FitSysFont` (9 pt upwards until too big, back down, at
least 4 pt, the text "U+040D y" for the cell height), the flag handling, both line
breaking modes (including the original's "one character fewer than fits" for
`ST_BRK_CHAR`), italic slop (`h / 6`), fill rectangle (`min(w + h, 2048)` for italics), the
work bitmap (`max(w, 2048)` x `h`, a system bitmap that keeps stale pixels between calls
exactly as the DIB section does), the copy to the target with `BltBMB` (so clipping,
orientation and `AlphaBlendD` of the target apply) and the rotated copy.

What the renderer provides, and what cannot match GDI byte for byte:

- `logPixelsY`: 96 on Windows; point sizes become `trunc(pt * logPixelsY / 72)` pixels, the
  height of the em box (`lfHeight` is negative: character height without internal leading).
- `measure()` replaces `GetTextExtentPoint32W`: the advance and cell height `cy` depend on
  the font. The cell height (and so the chosen point size) and every width, and with them
  the line breaks and the returned pixel width, are those of the platform font, not
  Tahoma / Times New Roman / Courier New hinted by GDI at `PROOF_QUALITY`. With a different
  face or font metrics the layout differs by pixels; K code that stores the returned
  width/length is unaffected as long as it asks the same renderer.
- `render()` replaces `TextOutW` into the DIB: only coverage is requested (grayscale
  anti-aliasing) and blended with the text colour onto the work bitmap; GDI's ClearType
  or bilevel output and its hinting cannot be reproduced. The blend rounds as
  `(d * (255 - a) + s * a + 127) / 255`.
- GDI's font fallback (the Cyrillic height probe, other scripts) and font mapping of
  `lfPitchAndFamily` are the platform's business; `SysFontStyle` carries the face name
  and the flags.
- `SetTextColor(CLR_NONE)` is assumed to be rejected by GDI (keeping the previous colour)
  and mirrored that way; not verified on Windows yet (Wine may differ). If GDI accepts it,
  text drawn (not just measured) with `fclr = CLR_NONE` gets another colour; left as is
  unless a step-9 trace shows a game doing that.
- `initSysFonts` a second time frees the previous fonts and work bitmap first; C leaks them
  (the old work bitmap stays in the bitmap list).
- With `ST_CALC_LEN` and `CLR_NONE` the C copies from `pBM` (which may be invalid) into the
  work bitmap before measuring; that copy is skipped.
- UTF-8 is converted with the replacement character for invalid input (like
  `MultiByteToWideChar` without flags); the returned byte count follows the original's
  per-code-point loop, so text beyond U+FFFF (two UTF-16 units) is counted by units while
  walking code points (as in C).

`BoxSysFontRenderer` (every glyph is a box; advance 60% of the em, cell 120%) gives tests and
a fallback deterministic output. A browser renderer implements `measure` with
`OffscreenCanvasRenderingContext2D.measureText` (width, and `fontBoundingBoxAscent +
fontBoundingBoxDescent` for `cy`) and `render` with `fillText` at `textBaseline = "top"`
(or `alphabetic` at the ascent), reading the alpha channel of white text on a transparent
canvas as coverage.

## Not ported (platform layer, step 8 / syscalls, step 7)

- `KPrintBMB` (printing is deferred).
- `InvalidateRect` and the window: the platform presents `gfx.kBuf` (e.g. on a canvas) and
  repaints what `onInvalidate` reports.
- SYS_STRETCHBM with both source width and height negative: GDI `StretchBlt` on the bitmaps'
  `hBitmap`s, outside the software renderer; step 7 decides what to do with it.
- The SYS_ handlers (register decoding, handle validation): step 7. `Bitmap.setOrient()` and
  `setClip()` are the bodies of SYS_ORIENTBM / SYS_CLIP.

## Differential tests

`pnpm build:reference` also compiles the original graphics functions (extracted from
`pmach.c` by `scripts/build-reference.ts`, with the harness `reference/gfx-harness.c`) into
`reference/build/gfx-ref.wasm`, next to the CPU module. `test/gfx/*.test.ts` create random
bitmaps (all 8 orientations, masks, random clip rectangles), colours, coordinates and strings,
run the same call on both implementations and compare every pixel and mask byte, the line
style and the `InvalidateScreen` rectangles. The harness gives every allocation zeroed guard
zones so that the original's reads slightly outside a bitmap are comparable. Cases where the
reference traps are discarded (and the module re-instantiated). `FUZZ_RUNS`, `FUZZ_SEED`,
`FUZZ_STATS=1` work as for the CPU. The `CreateBMB` fields and the `LoadJPEG` wrapper
(djpeg.c's function extracted with stand-ins for the libjpeg calls, a made-up "JPEG" format:
WORD w, WORD h, RGB rows) are compared the same way. The system font code and the registry's
list/handle logic have unit tests only (the original needs GDI / has no testable surface).
Font tests also use the real `fonts` file if found (`KINT_FONTS=<path>`,
`KINT_VENDOR=<kint50 dir>` or `vendor/kint50/bin/fonts`).

## Decisions

- `RectGradientBMB` scales hue by 360/255 with alpha blending on and by 360/256 with it off,
  as the source does. It looks like a typo, but the released `kint.exe` 5.0 does the same: a
  test program run in it shows hue 0 yellow with blending and red without, and JSKINT draws
  the same picture. No demo draws a gradient on its first screens.
- Some gradient pixels differ from `kint.exe` by one level in one channel (about 5 % of them).
  `kint.exe` computes in the x87's 80-bit precision and truncates `255.0 * v`, JS uses
  doubles. Kept: matching would mean copying which values the compiled code keeps at 80 bits,
  and the differential tests (doubles too) could no longer compare exactly.

- Handles are small increasing integers, not reused soon; 0 = failure / screen. System bitmaps
  have no handle.
- `loadBMB` returns an unregistered bitmap, `loadJPEG` one unless given a registry; the syscall
  layer calls `bitmaps.add()` (the list order only differs for bitmaps C creates and deletes
  inside one call). Both size-check through `createBitmap` like `create`.
- JPEG decoding is injected and synchronous; the browser side pre-decodes into `JpegCache`.
  No JPEG decoder in core.
- System fonts are a renderer interface; `pW` is not ported (never written by the original).
- Screen sizing (`initScreen`, InitScreen's rule) is in `Gfx`; the display size and
  presenting the screen are step 8.

## KINT 1 text

KINT 1 games have no `fonts` file: KINT 1.04 drew their text with GDI fonts. For a MAIN.KE
of major version 1, `gfx.gdiText` (`gdi-text.ts`) takes over SYS_GETFONT, SYS_RELFONT,
SYS_BEGTEXT, SYS_TEXTSTYLE, SYS_TEXT, SYS_ENDTEXT and SYS_GETTEXTSIZE, ported from 1.04's
SYSFUNCS.CPP against the same `SysFontRenderer`: FitFont (Arial or Courier New from 10
pixels up in steps of 2, then down to one that fits, at least 4; 8 for an empty text or
one that never fits; R38 gets the extent of "W"), a table of 30 fonts ("Too many FONTS"
gives handle 30, which selects nothing), the default font of BEGTEXT ("Wy" fitted into
1/40 of the display height), and TextOut with TA_LEFT | TA_TOP in an opaque or transparent
background. Text is Windows-1252. Drawing goes straight into the bitmap (clipped and
oriented as `setupBMD` sets up) and invalidates the screen as TextBMB does; GDI itself
would not, but KINT 5.0 does for all text.
