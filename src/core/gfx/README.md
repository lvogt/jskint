# Graphics

Platform-free software framebuffer and the "HARDWARE-INDEPENDENT GRAPHICS FUNCTIONS" of KINT
5.0 `pmach.c`, ported literally (like the CPU) and fuzzed against the original C compiled to
WebAssembly (`test/gfx`, see below).

## Structure

| File        | C source                                                                             |
| ----------- | ------------------------------------------------------------------------------------ |
| `bitmap.ts` | `BMB` (Main.h), `CreateBMB`, and the platform-free parts of SYS_ORIENTBM/CLIP        |
| `gfx.ts`    | pmach.c globals (`kBuf`, `AlphaBlendD/S`, `LineStyle`, `T*` transform), `SetupBMD/S` |
| `blit.ts`   | `BltBMB`, `StretchBMB`, `CompressBMB`                                                |
| `draw.ts`   | `PointBMB`, `LineBMB`, `RectBMB`, `OvalBMB`, `RectGradientBMB`                       |
| `color.ts`  | `GrayBMB`, `ColorizeBMB`, the SYS_RGB2HSL / SYS_HSL2RGB formulas                     |
| `bmp.ts`    | `LoadBMB`, `SaveBMB`, `CreateMaskBMB` (through `KFiles`)                             |
| `font.ts`   | `fonts` file loading (SysStartup), `FitFont`, `TextSizeBMB`, `TextBMB`               |

A `Bitmap` holds 24 bit pixels in B, G, R order (`bits`, `linelen` bytes per row, a multiple of 4) and an optional mask `and` (1 byte per pixel, 255 = transparent). Orientations
(`BMO_*`, rotation/flip) are handled by `setupBMD/setupBMS`; drawing coordinates are logical.
Colours passed to the drawing functions are `0x00BBGGRR` DWORDs (as in the K code), `0xFFFFFFFF`
means "none" for fill/edge. A `Gfx` object carries the C globals (one per running game); every
function takes it as the first argument and a `Bitmap | null` where null is the screen
(`gfx.kBuf`). Where C calls `InvalidateScreen(x1, y1, x2, y2)` for the screen bitmap,
`gfx.onInvalidate` is called with the same arguments.

C pointers into pixel memory (`Tdpbits`, `pD`, ...) are byte offsets into `Bitmap.bits` /
`.and`. They may leave the array while stepping; only dereferences matter, and out-of-range
reads give 0 (writes are dropped) where the C code would read neighbouring memory.

## Deliberate differences

- The C code repeats every loop for alpha blending on/off, masked/unmasked, inverted/not; these
  copies differ only in the pixel store and are folded into one loop (same results).
- `SetupBMD/S` throw `GfxError` for an invalid orientation (C: `SOerr()` message, then
  undefined behaviour). `LineBMB` returns early where the clip rectangle is inverted (C
  loops with a negative count and runs off the bitmap).
- `LoadBMB` fails (null) for a bitmap height <= 0 or an info block smaller than the header
  (C: division by zero / garbage); palette indices beyond the stored palette read colour 0.
- `RectGradientBMB` drops the unused `satmin/satmax/lightmin/lightmax` parameters.
- `StretchBMB` and `CompressBMB` assume sizes >= 0 (negative sizes make the C code loop
  ~4 billion times).
- Malloc'd bitmaps in C are uninitialised; `new Bitmap()` is zero-filled.

C quirks kept on purpose: the `pA += TastepY` (instead of `pAND`) in StretchBMB's compress-X /
stretch-Y case, which makes the mask lookup drift; `CurBackColor>=0` being always true in
`TextBMB` (the background is drawn unless the colour is `0xFFFFFFFF`); `(BYTE)` truncation of
out-of-range blend sums when `AlphaBlendD` > 255; the `SYS_CLIP` clamp of logical coordinates
against the physical size; `LineBMB` consuming line-style bits only for plotted dots.

## Not ported (platform layer, step 8 / syscalls, step 7)

- `LoadJPEG`/djpeg: JPEG decoding is injected by the platform (e.g. a `decodeJpeg` hook
  returning RGB pixels that is copied into a `Bitmap`).
- `DrawSysFontText`, `FitSysFont`, `InitSysFonts` (Windows GDI system fonts), `KPrintBMB`.
- `CreateBMB(sysBM = TRUE)` (DIB sections), the bitmap list and `InvalidateScreen` itself:
  the platform presents `gfx.kBuf` (e.g. on a canvas) and listens to `onInvalidate`.
- The SYS_ handlers (register decoding, bitmap handles): step 7. `Bitmap.setOrient()` and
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
`FUZZ_STATS=1` work as for the CPU; font tests also use the real `fonts` file if found
(`KINT_FONTS=<path>`, `KINT_VENDOR=<kint50 dir>` or `vendor/kint50/bin/fonts`).

## To re-check later

- `RectGradientBMB` scales hue by 360/255 with alpha blending on and by 360/256 with it off
  (as in KINT 5.0, kept on purpose). Possibly a typo in the original: compare with real game
  screens once rendering works (`TODO(re-check later)` in `draw.ts`).
