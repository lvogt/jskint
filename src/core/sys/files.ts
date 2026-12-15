// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

/**
 * SysFunc() file, memory and printing functions (pmach.c): SYS_FILESIZE ... SYS_DELETE,
 * SYS_MAKESHARECOPY, SYS_MAKEFOLDER, SYS_DELFOLDER, SYS_ALLOCMEM, SYS_FREEMEM and the
 * SYS_PRINT* functions ("no printer", see PORTING.md). The file functions are thin wrappers
 * over KFiles (src/core/vfs/kfiles.ts, the port of main.c's Kopen ... Kdelete).
 *
 * Deliberate differences from the C code:
 * - SYS_FREAD / SYS_FWRITE: a buffer outside the mapped blocks throws MemoryFault where C
 *   would crash or write foreign memory. As in C, an unknown handle gives -1 without touching
 *   the buffer, and a count of 0 gives 0 for any handle (Kread / Kwrite never call `_read`).
 *   A read whose count exceeds the buffer but whose file ends inside it works, as in C. A
 *   buffer that ends inside a block but beyond which the file continues throws only when
 *   the chunk that crosses the end is stored (the chunks before it are already read/written,
 *   as in C where they would have been written before the crash).
 * - SYS_FFINDFIRST / SYS_FFINDNEXT: when nothing is found C stores the uninitialized locals
 *   `a` and `b` of SysFunc() into R95 and R96 (undefined behaviour). The port leaves R95
 *   and R96 unchanged then. The found name is stored with its terminating NUL (a name is at
 *   most 259 bytes, like the C buffer); the buffer must lie inside one block (MemoryFault).
 * - SYS_ALLOCMEM: malloc is replaced by mapping a new zero-filled block into the address
 *   space (C's malloc contents are undefined). Its address (64 KiB aligned, never 0) is the
 *   "handle". malloc(0) returns a unique block (msvcrt: a non-NULL pointer; unverified), here
 *   a block of 1 byte. Returns 0 (malloc failure) for a size above MAX_ALLOC (1 GiB, chosen:
 *   a 32-bit msvcrt heap cannot hold much more), when the ArrayBuffer cannot be created or
 *   when the address space is full.
 * - SYS_FREEMEM: free(0) does nothing. An address that is not the base of a block SYS_ALLOCMEM
 *   returned (and has not freed yet: a double free) throws HandleFault, where the msvcrt
 *   heap would be corrupted or abort. Only blocks of this group are ever unmapped.
 * - Printing ("no printer", decision of 2026-12-12): KPrintStart would show PrintDlg; the
 *   port behaves as if the user cancelled it (R15 = 0). C then stores the uninitialized
 *   outputs R14 ... R11; the port stores 0. KPrintBeginPage / KPrintEndPage return 0 without
 *   a printer DC (StartPage/EndPage on a NULL HDC fail), as here. KPrintFont and
 *   KPrintGetTextSize would store uninitialized locals without a DC (GetTextMetrics fails);
 *   the port stores 0 in R38, R37 (PRINTFONT) and R15, R14, R13 (PRINTGETTEXTSIZE). The other
 *   printing functions draw on a NULL DC in C, which draws nothing, and do nothing here.
 *   C still reads their K arguments (PRINTTEXT / PRINTGETTEXTSIZE convert the string,
 *   PRINTLINES reads the points, PRINTBM blits the bitmap R14 into a temporary one) and
 *   would crash on bad ones; the port skips those reads, so it never faults there.
 * - SYS_MAKESHARECOPY ("sharing a copy" of the game's files to a setup program is not
 *   supported, decision of 2026-12-12): R14 = 0xFFFFFFFF (error) for both phases, no file is
 *   touched. (The phases after an error would find pNxtSrc NULL in C and crash.)
 *
 * Assumptions about Windows / msvcrt that cannot be verified here are marked "unverified":
 * malloc(0) (above); free of an address that is not a block (heap corruption in C).
 */
import {
  DIR_GAME,
  REG_0,
  REG_11,
  REG_12,
  REG_13,
  REG_14,
  REG_15,
  REG_37,
  REG_38,
  REG_39,
  REG_93,
  REG_94,
  REG_95,
  REG_96,
  SYS_ALLOCMEM,
  SYS_DELETE,
  SYS_DELFOLDER,
  SYS_FCLOSE,
  SYS_FEOF,
  SYS_FFINDCLOSE,
  SYS_FFINDFIRST,
  SYS_FFINDNEXT,
  SYS_FILESIZE,
  SYS_FOPEN,
  SYS_FREAD,
  SYS_FREEMEM,
  SYS_FSEEK,
  SYS_FWRITE,
  SYS_MAKEFOLDER,
  SYS_MAKESHARECOPY,
  SYS_PRINTBEGPAGE,
  SYS_PRINTBM,
  SYS_PRINTENDPAGE,
  SYS_PRINTFONT,
  SYS_PRINTGETTEXTSIZE,
  SYS_PRINTLINES,
  SYS_PRINTRECT,
  SYS_PRINTSTART,
  SYS_PRINTSTOP,
  SYS_PRINTTEXT,
} from "../constants.ts";
import { KMemory } from "../memory.ts";
import type { KFound } from "../vfs/kfiles.ts";
import { HandleFault, memblkPtr } from "./args.ts";
import type { SysGroup } from "./env.ts";

/** Largest block SYS_ALLOCMEM maps (a request above it fails with 0, like a failed malloc). */
export const MAX_ALLOC = 0x40000000;

/** Kread / Kwrite transfer at most this many bytes per `_read` / `_write` call. */
const CHUNK = 16384;

const NO_BYTES = new Uint8Array(0);

/** A printing function that draws on a NULL printer DC in C: draws nothing. */
function noPrinter(): void {
  // no printer
}

export const fileSysFuncs: SysGroup = ({ cpu, files }) => {
  const space = cpu.space;
  /** Bases of the blocks SYS_ALLOCMEM handed out and SYS_FREEMEM has not freed yet. */
  const allocated = new Set<number>();
  let scratch: Uint8Array | undefined;

  /** The name at memblk[R95]:R15 (Latin-1). */
  const nameAt95 = (): string => space.getCString(memblkPtr(cpu, REG_95, REG_15));

  /** Kread(fh, p, n): C's loop of `_read` calls of at most 16384 bytes. */
  const read = (fh: number, p: number, n: number): number => {
    if (n === 0) return 0;
    const o = space.locate(p, n);
    if (o >= 0) return files.read(fh | 0, space.u8.subarray(o, o + n)) >>> 0;
    // The buffer leaves its block (C would crash once it reads that far): read chunk by chunk
    scratch ??= new Uint8Array(CHUNK);
    let total = 0;
    while (n > 0) {
      const need = Math.min(n, CHUNK);
      const got = files.read(fh | 0, scratch.subarray(0, need));
      if (got === -1) return 0xffffffff;
      if (got === 0) break;
      space.setBytes((p + total) >>> 0, scratch.subarray(0, got));
      total += got;
      n -= got;
    }
    return total >>> 0;
  };

  /** Kwrite(fh, p, n): C's loop of `_write` calls of at most 16384 bytes. */
  const write = (fh: number, p: number, n: number): number => {
    if (n === 0) return 0;
    const o = space.locate(p, n);
    if (o >= 0) return files.write(fh | 0, space.u8.subarray(o, o + n)) >>> 0;
    // An unknown handle fails before C touches the buffer
    if (files.write(fh | 0, NO_BYTES) === -1) return 0xffffffff;
    let total = 0;
    while (n > 0) {
      const need = Math.min(n, CHUNK);
      const done = files.write(fh | 0, space.bytes((p + total) >>> 0, need));
      if (done === -1) return 0xffffffff;
      total += done;
      n -= done;
    }
    return total >>> 0;
  };

  /** The Kfindfirst / Kfindnext tail: name to memblk[R94]:R14, R95 = attributes, R96 = layer. */
  const found = (hit: KFound | null): void => {
    if (hit === null) {
      cpu.setRegU32(REG_15, 0xffffffff);
      return;
    }
    space.setCString(memblkPtr(cpu, REG_94, REG_14), hit.name);
    cpu.setRegU32(REG_15, 0);
    cpu.setRegU8(REG_95, hit.attrib);
    cpu.setRegU8(REG_96, hit.layer === "appData" ? 1 : 0);
  };

  return {
    [SYS_FILESIZE]: () => {
      const stat = files.stat(nameAt95(), cpu.getRegU8(REG_94));
      if (stat === null) {
        cpu.setRegU32(REG_13, 0xffffffff);
        cpu.setRegU32(REG_14, 0);
        cpu.setRegU8(REG_93, 0);
      } else {
        cpu.setRegU32(REG_13, stat.size);
        cpu.setRegU32(REG_14, stat.mtime);
        cpu.setRegU8(REG_93, stat.type);
      }
    },
    [SYS_MAKEFOLDER]: () => {
      cpu.setRegU32(REG_15, files.makeFolder(nameAt95()) ? 1 : 0);
    },
    [SYS_DELFOLDER]: () => {
      files.delFolder(nameAt95());
    },
    [SYS_FOPEN]: () => {
      const name = nameAt95();
      cpu.setRegU32(REG_15, files.open(name, cpu.getRegU16(REG_39), cpu.getRegU8(REG_94)) >>> 0);
    },
    [SYS_FEOF]: () => {
      cpu.setRegU32(REG_12, files.eof(cpu.getRegU32(REG_15) | 0) >>> 0);
    },
    [SYS_FREAD]: () => {
      const p = memblkPtr(cpu, REG_95, REG_14);
      cpu.setRegU32(REG_12, read(cpu.getRegU32(REG_15), p, cpu.getRegU32(REG_13)));
    },
    [SYS_FWRITE]: () => {
      const p = memblkPtr(cpu, REG_95, REG_14);
      cpu.setRegU32(REG_12, write(cpu.getRegU32(REG_15), p, cpu.getRegU32(REG_13)));
    },
    [SYS_FSEEK]: () => {
      const r = files.seek(cpu.getRegU32(REG_15) | 0, cpu.getRegU32(REG_14), cpu.getRegU8(REG_95));
      cpu.setRegU32(REG_12, r >>> 0);
    },
    [SYS_FCLOSE]: () => {
      files.close(cpu.getRegU32(REG_15) | 0);
    },
    [SYS_FFINDFIRST]: () => {
      const spec = nameAt95();
      found(files.findFirst(spec, cpu.getRegU8(REG_93)));
    },
    [SYS_FFINDNEXT]: () => {
      found(files.findNext());
    },
    [SYS_FFINDCLOSE]: () => {
      files.findClose();
    },
    [SYS_DELETE]: () => {
      const dw = cpu.getRegU8(REG_95);
      if (dw >= 3) {
        const name = space.getCString((cpu.getRegU32(REG_0) + cpu.getRegU32(REG_15)) >>> 0);
        files.delete(name, (dw - 3) & 0xff);
      } else {
        // GETREGD(4*dw): R0, R1 or R2
        files.delete(
          space.getCString((cpu.getRegU32(4 * dw) + cpu.getRegU32(REG_15)) >>> 0),
          DIR_GAME,
        );
      }
    },
    [SYS_MAKESHARECOPY]: () => {
      cpu.setRegU32(REG_14, 0xffffffff);
    },

    [SYS_PRINTSTART]: () => {
      cpu.setRegU32(REG_14, 0);
      cpu.setRegU32(REG_13, 0);
      cpu.setRegU32(REG_12, 0);
      cpu.setRegU32(REG_11, 0);
      cpu.setRegU32(REG_15, 0);
    },
    [SYS_PRINTBEGPAGE]: () => {
      cpu.setRegU8(REG_95, 0);
    },
    [SYS_PRINTENDPAGE]: () => {
      cpu.setRegU8(REG_95, 0);
    },
    [SYS_PRINTSTOP]: noPrinter,
    [SYS_PRINTTEXT]: noPrinter,
    [SYS_PRINTFONT]: () => {
      cpu.setRegU16(REG_38, 0);
      cpu.setRegU16(REG_37, 0);
    },
    [SYS_PRINTBM]: noPrinter,
    [SYS_PRINTRECT]: noPrinter,
    [SYS_PRINTLINES]: noPrinter,
    [SYS_PRINTGETTEXTSIZE]: () => {
      cpu.setRegU32(REG_15, 0);
      cpu.setRegU32(REG_14, 0);
      cpu.setRegU32(REG_13, 0);
    },

    [SYS_ALLOCMEM]: () => {
      const size = cpu.getRegU32(REG_15);
      let base = 0;
      if (size <= MAX_ALLOC) {
        try {
          base = space.map(new KMemory(Math.max(size, 1)));
          allocated.add(base);
        } catch {
          base = 0; // out of memory or address space
        }
      }
      cpu.setRegU32(REG_15, base);
    },
    [SYS_FREEMEM]: () => {
      const handle = cpu.getRegU32(REG_15);
      if (handle === 0) return;
      if (!allocated.delete(handle)) {
        throw new HandleFault(`SYS_FREEMEM of 0x${handle.toString(16)}: not an allocated block`);
      }
      space.unmap(handle);
    },
  };
};
