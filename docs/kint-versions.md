# KINT versions

What changed between the KINT interpreter versions, and what that means for JSKINT, which
follows KINT 5.0. Compiled in December 2026 from the interpreter archives published on
kaser.com, kept locally in `vendor/` (gitignored):

| Archive                             | Version                                     | Sources                                                    |
| ----------------------------------- | ------------------------------------------- | ---------------------------------------------------------- |
| `mskint104.zip`                     | 1.04 (2002-07-15)                           | C++ (`PMACH.CPP`, `SYSFUNCS.CPP`, …), `REVS.TXT` (1.1–1.4) |
| `mskint24.zip` … `mskint45.zip`     | 2.4, 3.0, 3.3, 3.4, 3.5, 4.0, 4.2, 4.4, 4.5 | `src/main.c`, `src/pmach.c`, `doc/revs.txt`                |
| `kint50/` (`mskint50.zip`)          | 5.0                                         | what JSKINT is translated from                             |
| `kint_6_0_19.zip`, `kint_6_3_0.zip` | 6.0.19, 6.3.0                               | `src/kint/…`, `doc/KINT_CPU_Design.txt`                    |

Versions 2.0, 2.2, 2.3, 3.1, 4.6 and 4.9 are known only from the change logs (`revs.txt`;
5.0's ends with 4.9); versions missing from the logs (1.5–1.9, 2.1, 3.2, 4.1, 4.3, 4.7,
4.8) were not released or not logged. File and line references below are to these archives.

## History

- **1.1–1.4 (2002):** SHR B,B fixed for unsigned math (1.1); SysLoadBM/SysLoadMBM try the
  name without `.BMP` first (1.2); SysPrintGetTextSize returns DWORDs, BACK/FWD mouse
  buttons as keys 0x8001/0x8002 (1.3); opcodes LDC, LDCP, LDCM, STC, STCP, STCM (1.4).
  Text is drawn with Windows fonts (`CreateFont`/`TextOut`, 1.04 `SYSFUNCS.CPP`); there is
  no FONTS file. The KE memory is one `malloc` block, registers hold host pointers.
- **2.0 (2003-04-15):** "LOTS of changes" (described only in its MANUAL.DOC). Visible in
  the later code:
  - SysFuncs 0x15 and 0x22–0x5E (SysLoadKE/UnloadKE/MsgKE 0x50–0x52, SysPrintFont 0x47,
    SysRect, SysOval, SysSaveBM, SysMakeFolder, SysClip, …);
  - `PUSH b`/`POP b` move a WORD (1.04 `PMACH.CPP` 0x91 moves one byte; 5.0 `pmach.c:1722`
    "we actually push a WORD to keep the stack WORD aligned"), with no version check;
  - the bitmap **FONTS file is required**: SysStartup shows "FONTS file missing" and exits
    without it (2.4 `pmach.c:5460-5478`, unchanged in 5.0 `pmach.c:10218-10237`);
  - SysGetFont returns a width table in R13 for games of major version 2 or higher.
- **2.2 (2003-11):** DIR_GAME_IMG (6), SysPrintRect, SysPrintFont's R38 becomes a point
  size, RGB2HSL/HSL2RGB register changes, SysSetWindowPos R10 flags, gradient SysRect.
- **2.3 (2004-06):** SysInvDrawBM/SysInvDrawMBM; SysStretchBM smooths when R35 < 0.
- **2.4 (2004-11):** fixes to SysPrintBM, LineBMB clipping, CompressBMB.
- **3.0 (2005-11):** "LOTS of changes": SysLoadLossyBM (JPEG), SysCaptureMouse, the
  memory/string SysFuncs 0x63–0x6D; JSR, LJxx and JMP[] move into opcode 0xFB.
- **3.1 (2006-05):** floating-point opcodes, SysSleep (0x61), printing fixes.
- **3.3 (2006-11):** screen-bitmap resizing fixes, smooth stretching of masked bitmaps.
- **3.4 (2007-06):** SysPlaySound plays a WAV from memory; SysFileSize also returns the
  modification time (R14).
- **3.5 (2007-12):** message-box title, print dialog.
- **4.0 (2008-05):** writes go to the AppData folder (reads try AppData first, then the
  program folder; a file is copied to AppData before it is written: 5.0 `main.c:1830-1900`);
  SysGetSystemData (0x62); SYS_LINES reads memory through GETMEMW; SYS_CLIP limited to the
  physical bitmap.
- **4.2 (2009-04):** tilting mouse wheel as key 0x8004.
- **4.4 (2009-11):** LoadBMB transparency fix (gray 0x00818181); `&&` → `&` in LEA (a 4.3
  bug).
- **4.5 (2016-11):** MIDI rewrite (`midi.c`), DPI awareness, current monitor's size,
  Pocket PC code removed.
- **4.6 (2017-04):** ini functions in SysGetSystemData; message-handling races fixed.
- **4.9 (2018-11):** UTF-8 system-font text in SysGetSystemData (selectors 30–32).
- **5.0 (2022):** no technical changes in `revs.txt`; the SYS\_ list equals 4.5's.
  KHDR_FOCUS (header offset 56) exists only here and is sent only in an `#if hlb` build.
- **6.0–6.3 (2022–2025):** a new machine, see below.

The KE header is the same from 1.04 to 5.0: "KASMB" at 0, required version at 6 (major)
and 7 (minor), code size at 8, zero-data size at 12, stack size at 16, event vectors from
56 to 124 (1.04 `PMACH.H:44-76` = 5.0 `pmach.h:57-90`). Directory numbers: 1.04 knows 0–5;
5.0 adds DIR_GAME_IMG (6), DIR_UI_COMMON (7, `..\COMMONUI\`) and flags 0x40 (JPG) and 0x80
(no extension). Every archive from 1.04 on has small KINT 1.0 sample programs (sample1,
sample2; sample3 from 3.4 on is KINT 3.0): handy test cases.

No fix after 5.0 applies to 5.0 games: every fix in the logs is already in 5.0.

## Version checks in KINT 5.0

All in `vendor/kint50/src/pmach.c`; JSKINT follows them:

- load (233-237): refused if the major version has bit 0x80 set, is above 5, or is 5 with
  a minor above 0 ("This .KE file requires a newer KINT.EXE");
- JSR/LJxx/JMP[] (2265-2270): for major < 3 the low byte of opcode 0xFB is taken as 0
  (always a plain `JSR =dval`);
- SYS_LOADMBM (8226): for major < 2 the second transparent colour is -1 (R36/R37 ignored);
- SYS_SETWINDOWPOS (9054): the R10 flags are ignored below 2.2;
- SYS_GETFONT (9492): the width table in R13 only for major ≥ 2;
- comments only (7615, 7681): before 2.0 (1.6) R37 was the printing font handle; 5.0
  ignores R37 when printing.

## Games made for KINT 1

KINT 1 games (KE major version 1, e.g. Sherlock 5.0 from 2002) ship no FONTS file, so the
original KINT 5.0 stops at start-up with "FONTS file missing". Opcodes and SysFunc numbers
of 1.04 are all still there in 5.0 (5.0 only fills slots 1.04 left unused: 0x56, 0x57, 0x97,
0xB8, 0xB9, 0xFF).

JSKINT runs them (Sherlock 5.0's shareware demo plays) with these changes:

1. **Text with browser fonts** (`src/core/gfx/gdi-text.ts`). For a MAIN.KE of major version
   1, JSKINT does not load a FONTS file. SYS_GETFONT, SYS_RELFONT, SYS_BEGTEXT,
   SYS_TEXTSTYLE, SYS_TEXT, SYS_ENDTEXT and SYS_GETTEXTSIZE work as in 1.04 (SYSFUNCS.CPP
   FitFont and GDI's CreateFont / TextOut): Arial or Courier New fitted from 10 pixels up
   in steps of 2, at most 30 fonts, BEGTEXT selects a default font fitted to "Wy" in 1/40
   of the screen height, and opaque or transparent backgrounds. Text is Windows-1252.
2. **Reads just around memory blocks** (`READ_SLACK_*` in `src/core/address-space.ts`).
   Starting a puzzle runs `LD0 d,=0xFFFFFFFF` (MAIN.KE code offset 0x14880), a load from
   code base − 1. In the C, the pointer wraps to the bytes just before the KE's `malloc`
   block (heap bookkeeping): garbage, no crash. JSKINT reads 0 there, for any block, up to
   32 bytes before and 4 KiB after.

3. **One-byte `PUSH b`/`POP b`** (`byteStack` in `src/core/cpu/ops/main-80-fd.ts`). They
   move one byte in 1.x and a WORD from 2.0 on; 5.0 moves a WORD without a version check.
   JSKINT moves one byte for code of major version 1, so code that reads the stack at
   offsets sees the 1.x layout. Sherlock 5.0 uses `PUSH b`/`POP b` (about 440 times in a
   short session) but only in matched pairs: a session of start, name entry, help and 300
   random clicks on the board gives the same screens and values with either width.

An earlier experiment had used Baker Street's FONTS file instead: the game then gets bitmap
fonts through 5.0's FitFont, which works but needs another game's file.

## KINT 6

`doc/KINT_CPU_Design.txt:4`: "COMPLETELY incompatible with the earlier KINT machine".

- KE: header 0x000–0x1FF with the marker "KINT6" at 0xD0, revision at 0xDA/0xDB, sizes at
  0xE0–0xFF; one EventProc at 0x200 called with (msg, arg1, arg2, arg3) instead of a vector
  table; layout CODE, ZERO, STACK, HEAP with a handle-based heap of fixed size
  (`MAIN_KE_File_Structure.txt:33-60`). Bytes 6/7 of a KINT 6 file belong to its NULLPTR
  marker (0x23, 0x01), so KINT 5.0 (and JSKINT) refuses it as needing a newer KINT.
- CPU: 8-byte registers (stored in the KE image), 4-byte addresses, 32-bit instructions
  with immediates, flags in memory at 0xC0.
- SysFuncs: 111 in 10 groups (FILE, PRINT, TIME, STRMEM, WINDOW, GRAPH, SOUND, SYSTEM,
  CFG, HEAP; `main.h:235-374`); images via SYS_LOADIMG/SAVEIMG/CREATEBM, text via
  SYS_DRAWTEXTBM, settings via SYS_INI\* instead of .CFG files.
- Graphics: ARGB with alpha, PNG (spng + miniz), text with system fonts (no FONTS file).
- Sound: DirectSound and a rewritten MCI/MIDI layer.
- 6.0.21 SYS_GETPATHDIVIDER; 6.0.24 PAUSE opcode + KMSG_RESUME, SYS_SLEEP; 6.3.0
  SYS_MEMSRCH, SYS_SOUNDMILLI, SYS_INIGETNUMQ.

A KINT 6 port would be a separate VM: about 8.2k lines of C (`pmach.c` 2953, `graph.c`
2582, `main.c` 2320), estimated at 5–8k lines of TypeScript. JSKINT's file layer, input,
timers, sound and music playback and drawing primitives could be reused. Crocotile
(`src/crocotile`) is the only KINT 6 game material in the archives. JSKINT does not run KINT 6
games, and no port is planned.

## Installers packed with 7-Zip

Sherlock 6 (6.22) is a KINT 5 game, but its installer is a 7-Zip
self-extractor (the 7z archive starts at byte 128000) instead of a WinZip one. Inside are
the usual SETUP.EXE, SETUP.CTL and EPK packages, compressed with LZMA2, SETUP.EXE with the
x86 filter on top. JSKINT reads them (`src/core/vfs/seven-zip.ts`, `lzma.ts`). Sherlock 7's
installer is a 7-Zip one too, but it is a KINT 6 game and refused as such.

## Open items

- **KINT 1 games:** only Sherlock 5.0 is tested.
