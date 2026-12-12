# Porting SysFunc() to TypeScript

`SysFunc()` in KINT 5.0's `pmach.c` (the 0xFA opcode) is ported case by case. The source of
truth is the original C: `vendor/kint50/src/pmach.c` (SysFunc() and the functions it calls)
and `main.c` (the Windows side: `Kopen`, `KPlaySound`, `KSleep`, ...). Where the result
depends only on registers and K memory, the port is compared against the original cases
compiled to WebAssembly (see "Testing"), so it must be **bit-identical**, quirks included.

## Layout

| File            | C source / content                                                                   |
| --------------- | ------------------------------------------------------------------------------------ |
| `dispatch.ts`   | `createSysFunc`: builds `cpu.sysFunc` from the groups; warns once for unhandled ones |
| `env.ts`        | `SysEnv` (cpu, gfx, files, jpeg, sysFontRenderer, host, warn), `SysGroup` types      |
| `host.ts`       | `Host`: the main.c / midi.c functions that talk to Windows; `NullHost` for tests     |
| `args.ts`       | register/pointer helpers (`memblkPtr`, `kodePtr`), `RegisterFault`, `HandleFault`    |
| `cmem.ts`       | C library string/memory functions on K memory (msvcrt behaviour)                     |
| `string-mem.ts` | SYS_STRCAT ... SYS_MEMCMP, SYS_MEMSET2/4, the `00` variants (the worked example)     |
| `files.ts`      | files, folders, SYS_ALLOCMEM/FREEMEM, printing                                       |
| `graphics.ts`   | bitmaps, drawing, colours, text, screen and window                                   |
| `system.ts`     | SYS_GETSYSTEMDATA, time, sound/music, timer, cursor, title, mouse, EOL, messages     |

A group is a `SysGroup`: a function of the `SysEnv` returning `{ [SYS_xxx]: (ke) => ... }`.
Group state (C globals such as the INI buffer or the find handle) lives in its closure, so
it belongs to one running program. A group may be split over several files; every group
function must be listed in `SYS_GROUPS` (`index.ts`). Every C `case` label needs a handler,
also the ones that do nothing here (printing): `test/sys/coverage.test.ts` lists the ones
still missing in `PENDING`. Remove your numbers from it as you port them.

## Translation rules

The register and arithmetic rules of `src/core/cpu/PORTING.md` apply: `GETREGB/W/D/Q(o)` →
`cpu.getRegU8/U16/U32/U64(o)` (signed getters for `(char)`, `(short)`, `(long)` casts),
`SETREG*` → `cpu.setRegU8/U16/U32/U64` (they truncate like the C assignment), `DWORD` /
`WORD` / `BYTE` locals truncate on assignment (`>>> 0`, `& 0xffff`, `& 0xff`), `int` locals
are `| 0`. Keep the order of register reads and writes as in C: a case may read a register
it has already written (R95 is often both a selector and a result).

**Pointers.** K pointers are absolute addresses in `cpu.space` (an `AddressSpace`). R0 is
the running .KE's block, R1 and R2 point to memblks.

| C                                                             | TS                                                          |
| ------------------------------------------------------------- | ----------------------------------------------------------- |
| `(BYTE *)GETREGD(4*(DWORD)GETREGB(REG_95)) + GETREGD(REG_15)` | `memblkPtr(cpu, REG_95, REG_15)`                            |
| `GETREGD(4*(DWORD)GETREGB(REG_95))` alone                     | `memblkBase(cpu, REG_95)`                                   |
| `pKE->pKode + GETREGD(REG_15)`                                | `kodePtr(cpu, ke, REG_15)`                                  |
| `(char *)GETREGD(REG_0) + GETREGD(REG_15)`                    | `(cpu.getRegU32(REG_0) + cpu.getRegU32(REG_15)) >>> 0`      |
| `GETMEMB/W/D(p)`, `SETMEM*`                                   | `cpu.space.getU8/U16/U32(p)`, `setU8/...`                   |
| a buffer of `n` bytes at `p`                                  | `space.bytes(p, n)` (view) / `getBytes` (copy) / `setBytes` |
| `strlen(p)`, a C string as text                               | `space.strlen(p)`, `space.getCString(p)`                    |
| `strcpy(p, "text")`, `sprintf(p, ...)`                        | `space.setCString(p, text)`                                 |
| `memcpy`, `memmove`, `memset`, `strcpy`, `strcmp`, ...        | `cmem.ts` (`memmove`, `memset`, `strcpy`, `strcmp`, ...)    |

`memblkBase` throws `RegisterFault` for a selector byte >= 64 (C reads past `Kregs`).

**Text encodings.** The K code works with bytes; decode only where C hands text to Windows:

- File names, the window title (`Widen`: `mbstowcs` in the "C" locale): Latin-1 →
  `space.getCString(p)`. KFiles takes these strings.
- `SystemMessage` (`MultiByteToWideChar(CP_UTF8)`): UTF-8 → `decodeUtf8(space.bytes(p, space.strlen(p)))`
  from `../vfs/utf8.ts`.
- Text drawn with the bitmap fonts and the system fonts: the bytes (`Uint8Array`), as the
  gfx functions take them.

**Handles.** Bitmap handles are DWORDs from `gfx.bitmaps` (`registry.ts`): `get(h)` gives
`null` for 0 (the screen) and `undefined` for a handle the port never handed out; throw
`HandleFault` for those (C would use the DWORD as a pointer). Memory blocks from
SYS_ALLOCMEM are blocks mapped in `cpu.space` (their address is the "handle").

**C crashes.** Where the original would crash or write foreign memory, throw instead of
guessing (policy since step 6): `MemoryFault` (via the AddressSpace accessors),
`RegisterFault`, `HandleFault`, or the existing `GfxError` / `DivideFault`. Check ranges
before writing (`space.at` / `space.bytes`), so a fault leaves memory unchanged. Do not
throw for things C handles gracefully (a missing file: Kopen returns -1). Exception (user
decision): KeyMsg's scan running off the message ring wraps with a warning instead of faulting.

**Platform.** What main.c does through Windows goes through `env.host` (see the comments in
`host.ts` for each method). Files go through `env.files` (KFiles, the port of main.c's file
functions; e.g. `KPlaySound` = BuildPath(DIR_SOUNDS) + read the file, then
`host.playSound(bytes, false)`). Where the K program must wait (`KSleep`, `FlushScreen`):
`if (host.sleep(ms, cpu.canSuspend)) cpu.suspend();` – the host resumes the program later.
KINT's message queue (KINTmsgs, which KeyMsg searches) is `env.messages` (`msg-queue.ts`).

**Deliberate differences** are allowed only where C has undefined behaviour or depends on
Windows, and must be listed in the group file's header comment (like the "Deliberate
differences" of `src/core/gfx/README.md`). Assumptions about Windows/msvcrt behaviour that
cannot be checked here are marked "unverified" (see `cmem.ts`).

**Performance.** SysFuncs called per frame or per struct copy (SYS_MEMCPY00: 100+ call sites
per game; the drawing functions) must not allocate per call where avoidable: prefer
`space.at(p, n)` + `space.u8` over `space.bytes()` views, avoid closures and temporary
arrays. The rules of `src/core/cpu/PORTING.md` ("Performance shortcuts") apply: engine-neutral,
measured in browsers if in doubt.

**Core rules.** `src/core` is DOM-free and synchronous: no `window`/`document`, no Node
APIs, no `async`. Use the existing modules (gfx, vfs) instead of re-porting their C.

## Decisions (with the user, 2026-12-12)

- Printing (SYS_PRINTSTART ... SYS_PRINTRECT): no printer. SYS_PRINTSTART returns failure
  (R15 = 0; R14 ... R11 = 0), SYS_PRINTBEGPAGE / ENDPAGE return 0 in R95, the others do nothing.
- SYS_MAKESHARECOPY: returns -1 in R14 (error) for both phases; copies nothing.
- SYS_GETSYSTEMDATA 8 / 9 (clipboard): only the hooks `host.writeClipboard` /
  `host.readClipboard` (NullHost: ignore writes, no text). Sub-function 9 writes what the
  hook returns (C's length check against R39 applies); null (no text) leaves the buffer alone.
- SYS_GETSYSTEMDATA 0 / 1 / 2: virtual Windows-style strings (AppData path, program path in
  the C format, e.g. `C:\EKS\<game>\`; OS text naming JSKINT and its version).
- SYS_SETWINDOWPOS is ignored; SYS_GETWINDOWPOS reports `host.windowPos()`.
- SYS_LOADKE / UNLOADKE / MSGKE: ported separately (nested `exec()`), not part of the groups above.
- Every string and memory SysFunc is ported, also those no game uses.

## Testing

**Differential** (pure computations on registers and K memory): add the group's case names
to `SYS_REF_CASES_<GROUP>` in `scripts/build-reference.ts` (and called pmach.c functions to
`SYS_REF_FUNCTIONS`), declare/implement what they need in the group's sections of
`reference/sys.h` and `reference/sys-harness.c` (globals, stubs, extra exports), rebuild,
and write `test/sys/<group>.test.ts` with `fuzzSysFunc` (`test/sys/differential.ts`; see
`test/sys/string-mem.test.ts`). Use `prepare` to make random cases meaningful (equal
strings, valid handles, files present). Extend `RefSys` / the differential helper when a
group needs more state on both sides (files, bitmaps), keeping it generic.

**Unit tests** (`src/core/sys/*.test.ts` or `test/sys/*.test.ts` with `createTestEnv`) for
what the reference cannot run: Host calls, KFiles access, glue to the gfx functions (compare
against a direct call of the gfx function on an identical bitmap: those are already verified
against C in `test/gfx`), and fault behaviour.

```sh
PATH=~/.nvm/versions/node/v26.8.2/bin:$PATH pnpm build:reference   # after changing the case list or harness
REQUIRE_REFERENCE=1 pnpm vitest run test/sys        # differential tests must not skip
FUZZ_RUNS=2000 FUZZ_SEED=1234 pnpm vitest run test/sys -t "SYS_STRCMP"
REQUIRE_REFERENCE=1 pnpm check                     # typecheck, lint, format, all tests
```

`pnpm build:reference` regenerates `reference/build/sys-src.c` from this worktree's case
lists. Worktrees porting groups in parallel need their own copy of `reference/build/` (not a
symlink to a shared one), or one build overwrites the other's cases.
