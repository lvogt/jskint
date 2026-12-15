// The file, memory and printing SysFuncs: differential tests against the original cases on an
// empty file system (register and memory handling), unit tests for everything else.
import { describe, expect, it } from "vitest";

import { MemoryFault } from "../../src/core/address-space.ts";
import {
  DIR_GAME,
  DIR_IMAGES,
  O_RDBIN,
  O_WRBINNEW,
  REG_0,
  REG_1,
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
} from "../../src/core/constants.ts";
import { HandleFault } from "../../src/core/sys/args.ts";
import { sysLabel } from "../../src/core/sys/dispatch.ts";
import { MAX_ALLOC } from "../../src/core/sys/files.ts";
import { createRefSys } from "../reference/ref-sys.ts";
import { fuzzSysFunc } from "./differential.ts";
import { createTestEnv, type TestEnv } from "./env.ts";

const ref = createRefSys();

const bytes = (...v: number[]): Uint8Array => Uint8Array.from(v);
const latin1 = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** A test env with the name in R1's block at offset 0x100 (R15 = 0x100, R95 = 1). */
function setup(): TestEnv & { put(text: string, at?: number): void; base1: number } {
  const env = createTestEnv();
  const base1 = env.cpu.getRegU32(REG_1);
  const put = (text: string, at = 0x100): void => {
    env.cpu.space.setCString(base1 + at, text);
  };
  env.cpu.setRegU32(REG_15, 0x100);
  env.cpu.setRegU8(REG_95, 1);
  return Object.assign(env, { put, base1 });
}

describe.skipIf(!ref)("file SysFuncs vs. the original (empty file system)", () => {
  const CASES = [
    SYS_FILESIZE,
    SYS_FOPEN,
    SYS_FEOF,
    SYS_FREAD,
    SYS_FWRITE,
    SYS_FSEEK,
    SYS_FCLOSE,
    SYS_FFINDCLOSE,
    SYS_DELETE,
    SYS_DELFOLDER,
  ];
  for (const fn of CASES) {
    it(sysLabel(fn), () => {
      if (!ref) return;
      expect(
        fuzzSysFunc(ref, fn, {
          prepare: (c) => {
            // read-only opens only: a random create flag would make a file on the TS side
            c.view.setUint16(REG_39, O_RDBIN, true);
          },
        }),
      ).toBeGreaterThan(0);
    });
  }
});

describe("SYS_FILESIZE", () => {
  it("reports size, time and type of a file, folder from R94", () => {
    const env = setup();
    env.files.install.writeFile(["GAME", "IMAGES", "PIC.BMP"], new Uint8Array(1234), {
      mtime: 1_000_000,
    });
    env.put("PIC");
    env.cpu.setRegU8(REG_94, DIR_IMAGES);
    env.call(SYS_FILESIZE);
    expect(env.cpu.getRegU32(REG_13)).toBe(1234);
    expect(env.cpu.getRegU32(REG_14)).toBe(1_000_000);
    expect(env.cpu.getRegU8(REG_93)).toBe(1);
  });

  it("gives -1, 0, 0 for a missing file or a folder", () => {
    const env = setup();
    env.files.install.mkdir(["GAME", "SUB"]);
    for (const name of ["NOPE.TXT", "SUB"]) {
      env.put(name);
      env.cpu.setRegU32(REG_14, 77);
      env.cpu.setRegU8(REG_93, 9);
      env.call(SYS_FILESIZE);
      expect(env.cpu.getRegU32(REG_13)).toBe(0xffffffff);
      expect(env.cpu.getRegU32(REG_14)).toBe(0);
      expect(env.cpu.getRegU8(REG_93)).toBe(0);
    }
  });

  it("faults on an unterminated name", () => {
    const env = setup();
    env.mems[1]?.bytes.fill(0x41);
    expect(() => {
      env.call(SYS_FILESIZE);
    }).toThrow(MemoryFault);
  });
});

describe("files: open, read, write, seek, eof, close", () => {
  it("reads a file in R14's buffer of memblk R95", () => {
    const env = setup();
    env.files.install.writeFile(["GAME", "A.TXT"], latin1("hello world"));
    env.put("A.TXT");
    env.cpu.setRegU16(REG_39, O_RDBIN);
    env.cpu.setRegU8(REG_94, DIR_GAME);
    env.call(SYS_FOPEN);
    const fh = env.cpu.getRegU32(REG_15);
    expect(fh).toBe(3);
    expect(env.files.openCount).toBe(1);

    env.cpu.setRegU32(REG_14, 0x200);
    env.cpu.setRegU32(REG_13, 5);
    env.call(SYS_FREAD);
    expect(env.cpu.getRegU32(REG_12)).toBe(5);
    expect(env.mems[1]?.bytes.slice(0x200, 0x206)).toEqual(bytes(104, 101, 108, 108, 111, 0));

    env.call(SYS_FEOF);
    expect(env.cpu.getRegU32(REG_12)).toBe(0);
    env.cpu.setRegU32(REG_13, 100); // more than there is
    env.call(SYS_FREAD);
    expect(env.cpu.getRegU32(REG_12)).toBe(6);
    env.call(SYS_FEOF);
    expect(env.cpu.getRegU32(REG_12)).toBe(1);

    env.cpu.setRegU32(REG_14, 2); // R95 is the origin for SEEK, not a memblk
    env.cpu.setRegU8(REG_95, 0);
    env.call(SYS_FSEEK);
    expect(env.cpu.getRegU32(REG_12)).toBe(2);
    env.cpu.setRegU32(REG_14, 0xfffffffe); // -2 from the end
    env.cpu.setRegU8(REG_95, 2);
    env.call(SYS_FSEEK);
    expect(env.cpu.getRegU32(REG_12)).toBe(9);
    env.cpu.setRegU32(REG_14, 0xffffffff);
    env.cpu.setRegU8(REG_95, 0);
    env.call(SYS_FSEEK);
    expect(env.cpu.getRegU32(REG_12)).toBe(0xffffffff);

    env.call(SYS_FCLOSE);
    expect(env.files.openCount).toBe(0);
    env.call(SYS_FEOF);
    expect(env.cpu.getRegU32(REG_12)).toBe(0xffffffff);
  });

  it("creates and writes a file in the user data volume", () => {
    const env = setup();
    env.put("OUT.DAT");
    env.cpu.setRegU16(REG_39, O_WRBINNEW);
    env.call(SYS_FOPEN);
    const fh = env.cpu.getRegU32(REG_15);
    expect(fh).not.toBe(0xffffffff);
    env.mems[1]?.bytes.set(bytes(1, 2, 3, 4), 0x300);
    env.cpu.setRegU32(REG_15, fh);
    env.cpu.setRegU8(REG_95, 1);
    env.cpu.setRegU32(REG_14, 0x300);
    env.cpu.setRegU32(REG_13, 4);
    env.call(SYS_FWRITE);
    expect(env.cpu.getRegU32(REG_12)).toBe(4);
    env.call(SYS_FCLOSE);
    expect(env.files.userData.readFile(["GAME", "OUT.DAT"])).toEqual(bytes(1, 2, 3, 4));
    expect(env.files.install.readFile(["GAME", "OUT.DAT"])).toBeNull();
  });

  it("gives -1 for FOPEN of a missing file, and for unknown handles", () => {
    const env = setup();
    env.put("MISSING");
    env.cpu.setRegU16(REG_39, O_RDBIN);
    env.call(SYS_FOPEN);
    expect(env.cpu.getRegU32(REG_15)).toBe(0xffffffff);
    env.cpu.setRegU32(REG_13, 4);
    env.cpu.setRegU32(REG_14, 0x300);
    env.call(SYS_FREAD);
    expect(env.cpu.getRegU32(REG_12)).toBe(0xffffffff);
    env.call(SYS_FWRITE);
    expect(env.cpu.getRegU32(REG_12)).toBe(0xffffffff);
  });

  it("returns 0 for a count of 0 whatever the handle (C never calls _read / _write)", () => {
    const env = setup();
    env.cpu.setRegU32(REG_15, 99);
    env.cpu.setRegU32(REG_13, 0);
    env.cpu.setRegU32(REG_14, 0xdead0000); // not even a valid buffer
    env.cpu.setRegU32(REG_12, 5);
    env.call(SYS_FREAD);
    expect(env.cpu.getRegU32(REG_12)).toBe(0);
    env.cpu.setRegU32(REG_12, 5);
    env.call(SYS_FWRITE);
    expect(env.cpu.getRegU32(REG_12)).toBe(0);
  });

  it("does not touch the buffer for an unknown handle, even outside memory", () => {
    const env = setup();
    env.cpu.setRegU32(REG_15, 99);
    env.cpu.setRegU32(REG_13, 100);
    env.cpu.setRegU32(REG_14, 0xdead0000);
    env.call(SYS_FREAD);
    expect(env.cpu.getRegU32(REG_12)).toBe(0xffffffff);
    env.call(SYS_FWRITE);
    expect(env.cpu.getRegU32(REG_12)).toBe(0xffffffff);
  });

  it("faults on a buffer outside memory for a valid handle", () => {
    const env = setup();
    env.files.install.writeFile(["GAME", "B.BIN"], new Uint8Array(100));
    env.put("B.BIN");
    env.cpu.setRegU16(REG_39, O_RDBIN);
    env.call(SYS_FOPEN);
    env.cpu.setRegU32(REG_14, 0xfff0); // 16 bytes left in the block, 100 requested
    env.cpu.setRegU32(REG_13, 100);
    expect(() => {
      env.call(SYS_FREAD);
    }).toThrow(MemoryFault);
    // a read-only handle: _write fails before it looks at the buffer
    env.call(SYS_FWRITE);
    expect(env.cpu.getRegU32(REG_12)).toBe(0xffffffff);
    env.cpu.setRegU32(REG_15, 0x100);
    env.put("W.BIN");
    env.cpu.setRegU16(REG_39, O_WRBINNEW);
    env.call(SYS_FOPEN);
    env.cpu.setRegU32(REG_14, 0xdead0000);
    env.cpu.setRegU32(REG_13, 100);
    expect(() => {
      env.call(SYS_FWRITE);
    }).toThrow(MemoryFault);
  });

  it("reads a short file into a buffer that is larger than its block", () => {
    const env = setup();
    env.files.install.writeFile(["GAME", "B.BIN"], bytes(9, 8, 7));
    env.put("B.BIN");
    env.cpu.setRegU16(REG_39, O_RDBIN);
    env.call(SYS_FOPEN);
    env.cpu.setRegU32(REG_14, 0x1000 - 3);
    env.cpu.setRegU32(REG_13, 0x20000);
    env.call(SYS_FREAD);
    expect(env.cpu.getRegU32(REG_12)).toBe(3);
    expect(env.mems[1]?.bytes.slice(-3)).toEqual(bytes(9, 8, 7));
  });
});

describe("file finding", () => {
  it("lists names into the R94 buffer with attribute and layer; -1 at the end", () => {
    const env = setup();
    env.files.install.writeFile(["GAME", "A.CSV"], new Uint8Array(1));
    env.files.userData.writeFile(["GAME", "B.CSV"], new Uint8Array(1));
    env.put("*.CSV");
    env.cpu.setRegU8(REG_94, 2);
    env.cpu.setRegU32(REG_14, 0x400);
    env.cpu.setRegU8(REG_93, DIR_GAME);
    env.call(SYS_FFINDFIRST);
    expect(env.cpu.getRegU32(REG_15)).toBe(0);
    expect(env.cpu.space.getCString(env.cpu.getRegU32(2 * 4) + 0x400)).toBe("B.CSV");
    expect(env.cpu.getRegU8(REG_96)).toBe(1);
    expect(env.cpu.getRegU8(REG_95)).toBe(0x20);

    env.call(SYS_FFINDNEXT);
    expect(env.cpu.getRegU32(REG_15)).toBe(0);
    expect(env.cpu.space.getCString(env.cpu.getRegU32(2 * 4) + 0x400)).toBe("A.CSV");
    expect(env.cpu.getRegU8(REG_96)).toBe(0);

    env.cpu.setRegU8(REG_95, 0x55);
    env.cpu.setRegU8(REG_96, 0x66);
    env.call(SYS_FFINDNEXT);
    expect(env.cpu.getRegU32(REG_15)).toBe(0xffffffff);
    // C stores uninitialized locals here; the port leaves the registers alone
    expect(env.cpu.getRegU8(REG_95)).toBe(0x55);
    expect(env.cpu.getRegU8(REG_96)).toBe(0x66);
  });

  it("reports folders with _A_SUBDIR, strips extensions outside DIR_GAME, restarts", () => {
    const env = setup();
    env.files.install.mkdir(["GAME", "IMAGES"]);
    env.files.install.writeFile(["GAME", "IMAGES", "ONE.BMP"], new Uint8Array(1));
    env.put("*");
    env.cpu.setRegU8(REG_94, 2);
    env.cpu.setRegU32(REG_14, 0x400);
    env.cpu.setRegU8(REG_93, DIR_IMAGES);
    env.call(SYS_FFINDFIRST);
    const names: string[] = [];
    const base2 = env.cpu.getRegU32(2 * 4);
    while (env.cpu.getRegU32(REG_15) === 0) {
      names.push(env.cpu.space.getCString(base2 + 0x400));
      env.call(SYS_FFINDNEXT);
    }
    expect(names).toContain("ONE");
    env.call(SYS_FFINDCLOSE);
    env.call(SYS_FFINDNEXT);
    expect(env.cpu.getRegU32(REG_15)).toBe(0xffffffff);
  });

  it("gives -1 when nothing matches", () => {
    const env = setup();
    env.put("*.NONE");
    env.cpu.setRegU8(REG_94, 2);
    env.cpu.setRegU8(REG_93, DIR_GAME);
    env.cpu.setRegU32(REG_14, 0x400);
    env.call(SYS_FFINDFIRST);
    expect(env.cpu.getRegU32(REG_15)).toBe(0xffffffff);
  });
});

describe("SYS_DELETE, folders", () => {
  it("deletes from the user data volume: memblk R95 < 3 with DIR_GAME", () => {
    const env = setup();
    env.files.userData.writeFile(["GAME", "X.TXT"], new Uint8Array(1));
    env.put("X.TXT");
    env.call(SYS_DELETE);
    expect(env.files.userData.stat(["GAME", "X.TXT"])).toBeNull();
  });

  it("R95 >= 3: the name is in R0's block, folder R95 - 3", () => {
    const env = setup();
    env.files.userData.mkdir(["GAME", "IMAGES"]);
    env.files.userData.writeFile(["GAME", "IMAGES", "X.BMP"], new Uint8Array(1));
    env.cpu.space.setCString(env.cpu.getRegU32(REG_0) + 0x80, "X");
    env.cpu.setRegU32(REG_15, 0x80);
    env.cpu.setRegU8(REG_95, 3 + DIR_IMAGES);
    env.call(SYS_DELETE);
    expect(env.files.userData.stat(["GAME", "IMAGES", "X.BMP"])).toBeNull();
  });

  it("MAKEFOLDER gives 1 or 0, DELFOLDER removes an empty folder only", () => {
    const env = setup();
    env.put("SAVES");
    env.call(SYS_MAKEFOLDER);
    expect(env.cpu.getRegU32(REG_15)).toBe(1);
    expect(env.files.userData.stat(["GAME", "SAVES"])?.kind).toBe("dir");
    env.cpu.setRegU32(REG_15, 0x100);
    env.call(SYS_MAKEFOLDER); // exists
    expect(env.cpu.getRegU32(REG_15)).toBe(0);
    env.cpu.setRegU32(REG_15, 0x100);
    env.files.userData.writeFile(["GAME", "SAVES", "F"], new Uint8Array(1));
    env.call(SYS_DELFOLDER);
    expect(env.files.userData.stat(["GAME", "SAVES"])).not.toBeNull();
    env.files.userData.remove(["GAME", "SAVES", "F"]);
    env.call(SYS_DELFOLDER);
    expect(env.files.userData.stat(["GAME", "SAVES"])).toBeNull();
  });

  it("MAKEFOLDER ../COMMONUI makes the shared folder", () => {
    const env = setup();
    env.put("../COMMONUI");
    env.call(SYS_MAKEFOLDER);
    expect(env.cpu.getRegU32(REG_15)).toBe(1);
    expect(env.files.userData.stat(["COMMONUI"])?.kind).toBe("dir");
  });
});

describe("SYS_ALLOCMEM / SYS_FREEMEM", () => {
  it("maps a zero-filled block of the requested size", () => {
    const env = setup();
    env.cpu.setRegU32(REG_15, 5000);
    env.call(SYS_ALLOCMEM);
    const p = env.cpu.getRegU32(REG_15);
    expect(p).not.toBe(0);
    expect(env.cpu.space.bytes(p, 5000).every((b) => b === 0)).toBe(true);
    env.cpu.space.setU8(p + 4999, 7);
    expect(env.cpu.space.getU8(p + 5000)).toBe(0); // read slack, as around a C heap block
    expect(() => {
      env.cpu.space.setU8(p + 5000, 0);
    }).toThrow(MemoryFault);
    env.cpu.setRegU32(REG_15, p);
    env.call(SYS_FREEMEM);
    expect(() => env.cpu.space.getU8(p)).toThrow(MemoryFault);
  });

  it("gives distinct blocks, also for size 0", () => {
    const env = setup();
    const ptrs = [0, 0, 100].map((n) => {
      env.cpu.setRegU32(REG_15, n);
      env.call(SYS_ALLOCMEM);
      return env.cpu.getRegU32(REG_15);
    });
    expect(new Set(ptrs).size).toBe(3);
    expect(ptrs.every((p) => p !== 0)).toBe(true);
    env.cpu.space.setU8(ptrs[0] ?? 0, 1);
  });

  it("gives 0 above the size limit and for a full address space", () => {
    const env = setup();
    env.cpu.setRegU32(REG_15, MAX_ALLOC + 1);
    env.call(SYS_ALLOCMEM);
    expect(env.cpu.getRegU32(REG_15)).toBe(0);
    env.cpu.setRegU32(REG_15, 0xffffffff);
    env.call(SYS_ALLOCMEM);
    expect(env.cpu.getRegU32(REG_15)).toBe(0);
    // no free slot left (AddressSpace.map throws)
    env.cpu.space.map = () => {
      throw new Error("Address space exhausted");
    };
    env.cpu.setRegU32(REG_15, 16);
    env.call(SYS_ALLOCMEM);
    expect(env.cpu.getRegU32(REG_15)).toBe(0);
  });

  it("FREEMEM of 0 does nothing; anything else that is not a block faults", () => {
    const env = setup();
    env.cpu.setRegU32(REG_15, 0);
    env.call(SYS_FREEMEM);
    env.cpu.setRegU32(REG_15, 123);
    expect(() => {
      env.call(SYS_FREEMEM);
    }).toThrow(HandleFault);
    // the .KE's block and R1's block are not this group's to free
    for (const reg of [REG_0, REG_1]) {
      const base = env.cpu.getRegU32(reg);
      env.cpu.setRegU32(REG_15, base);
      expect(() => {
        env.call(SYS_FREEMEM);
      }).toThrow(HandleFault);
      expect(env.cpu.space.getU8(base)).toBe(0);
    }
    // double free
    env.cpu.setRegU32(REG_15, 10);
    env.call(SYS_ALLOCMEM);
    const p = env.cpu.getRegU32(REG_15);
    env.call(SYS_FREEMEM);
    expect(() => {
      env.call(SYS_FREEMEM);
    }).toThrow(HandleFault);
    expect(p).not.toBe(0);
  });
});

describe("printing (no printer) and SYS_MAKESHARECOPY", () => {
  it("PRINTSTART fails with all outputs 0", () => {
    const env = setup();
    for (const r of [REG_11, REG_12, REG_13, REG_14, REG_15]) env.cpu.setRegU32(r, 0x1234);
    env.call(SYS_PRINTSTART);
    for (const r of [REG_11, REG_12, REG_13, REG_14, REG_15]) {
      expect(env.cpu.getRegU32(r)).toBe(0);
    }
  });

  it("BEGPAGE and ENDPAGE give 0 in R95", () => {
    const env = setup();
    for (const fn of [SYS_PRINTBEGPAGE, SYS_PRINTENDPAGE]) {
      env.cpu.setRegU8(REG_95, 1);
      env.call(fn);
      expect(env.cpu.getRegU8(REG_95)).toBe(0);
    }
  });

  it("PRINTFONT and PRINTGETTEXTSIZE give 0s", () => {
    const env = setup();
    env.cpu.setRegU16(REG_38, 12);
    env.cpu.setRegU16(REG_37, 3);
    env.call(SYS_PRINTFONT);
    expect(env.cpu.getRegU16(REG_38)).toBe(0);
    expect(env.cpu.getRegU16(REG_37)).toBe(0);
    for (const r of [REG_13, REG_14, REG_15]) env.cpu.setRegU32(r, 9);
    env.call(SYS_PRINTGETTEXTSIZE);
    for (const r of [REG_13, REG_14, REG_15]) expect(env.cpu.getRegU32(r)).toBe(0);
  });

  it("the drawing functions do nothing and read no memory", () => {
    const env = setup();
    env.cpu.regBytes.fill(0xaa);
    const before = env.cpu.regBytes.slice();
    for (const fn of [SYS_PRINTSTOP, SYS_PRINTTEXT, SYS_PRINTBM, SYS_PRINTRECT, SYS_PRINTLINES]) {
      env.call(fn);
    }
    expect(env.cpu.regBytes).toEqual(before);
    expect(env.warnings).toEqual([]);
  });

  it("MAKESHARECOPY gives -1 in R14 for both phases", () => {
    const env = setup();
    for (const phase of [0, 1]) {
      env.cpu.setRegU8(REG_95, phase);
      env.cpu.setRegU32(REG_14, 5);
      env.call(SYS_MAKESHARECOPY);
      expect(env.cpu.getRegU32(REG_14)).toBe(0xffffffff);
    }
  });
});
