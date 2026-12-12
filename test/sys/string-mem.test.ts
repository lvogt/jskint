// The string and memory SysFuncs against the original SysFunc() cases (reference/sys-harness.c).
import { describe, expect, it } from "vitest";

import {
  REG_13,
  REG_14,
  REG_15,
  REG_94,
  REG_95,
  SYS_MEMCMP,
  SYS_MEMCMP00,
  SYS_MEMCPY,
  SYS_MEMCPY00,
  SYS_MEMMOVE,
  SYS_MEMMOVE00,
  SYS_MEMSET,
  SYS_MEMSET00,
  SYS_MEMSET2,
  SYS_MEMSET4,
  SYS_MEMSET200,
  SYS_MEMSET400,
  SYS_STRCAT,
  SYS_STRCAT00,
  SYS_STRCMP,
  SYS_STRCMP00,
  SYS_STRCPY,
  SYS_STRCPY00,
  SYS_STRICMP,
  SYS_STRICMP00,
  SYS_STRLEN,
  SYS_STRLEN00,
} from "../../src/core/constants.ts";
import { sysLabel } from "../../src/core/sys/dispatch.ts";
import { createRefSys } from "../reference/ref-sys.ts";
import { fuzzSysFunc, locate, memblkAddress, type Rng, type SysCase } from "./differential.ts";

const ref = createRefSys();

/** Pointers of a compare: memblk[R95]:R15 / memblk[R94]:R14, or the .KE's R15 / R14. */
type Operands = (c: SysCase) => [number | null, number | null];
const memblkOperands: Operands = (c) => [
  memblkAddress(c, REG_95, REG_15),
  memblkAddress(c, REG_94, REG_14),
];
const kodeOperands: Operands = (c) => [
  ((c.bases[0] ?? 0) + c.view.getUint32(REG_15, true)) >>> 0,
  ((c.bases[0] ?? 0) + c.view.getUint32(REG_14, true)) >>> 0,
];

/**
 * Makes the second operand a copy of (a prefix of) the first in most cases, with letters
 * changed in case for _stricmp, sometimes one byte changed, and a count inside the copy.
 */
function similar(operands: Operands, flipCase: boolean) {
  return (c: SysCase, r: Rng): void => {
    if (r.chance(0.3)) return;
    const [a, b] = operands(c);
    const pa = a === null ? null : locate(c, a);
    const pb = b === null ? null : locate(c, b);
    if (!pa || !pb) return;
    const src = c.blocks[pa.block];
    const dst = c.blocks[pb.block];
    if (!src || !dst) return;
    const n = Math.min(1 + r.int(40), src.length - pa.offset, dst.length - pb.offset);
    const copy = src.slice(pa.offset, pa.offset + n);
    if (flipCase) {
      copy.forEach((x, i) => {
        if (((x >= 0x41 && x <= 0x5a) || (x >= 0x61 && x <= 0x7a)) && r.chance(0.5)) {
          copy[i] = x ^ 0x20;
        }
      });
    }
    if (r.chance(0.3)) copy[r.int(n)] = r.int(256);
    dst.set(copy, pb.offset);
    if (r.chance(0.7)) c.view.setUint32(REG_13, r.int(n + 2), true);
  };
}

const CASES: [number, Parameters<typeof fuzzSysFunc>[2]?][] = [
  [SYS_STRCAT],
  [SYS_MEMCPY],
  [SYS_MEMMOVE],
  [SYS_STRCPY],
  [SYS_STRCMP, { prepare: similar(memblkOperands, false) }],
  [SYS_STRICMP, { prepare: similar(memblkOperands, true) }],
  [SYS_STRLEN],
  [SYS_MEMSET],
  [SYS_MEMSET2],
  [SYS_MEMSET4],
  [SYS_MEMCMP, { prepare: similar(memblkOperands, false) }],
  [SYS_STRCAT00],
  [SYS_MEMCPY00],
  [SYS_MEMMOVE00],
  [SYS_STRCPY00],
  [SYS_STRCMP00, { prepare: similar(kodeOperands, false) }],
  [SYS_STRICMP00, { prepare: similar(kodeOperands, true) }],
  [SYS_STRLEN00],
  [SYS_MEMSET00],
  [SYS_MEMSET200],
  [SYS_MEMSET400],
  [SYS_MEMCMP00, { prepare: similar(kodeOperands, false) }],
];

describe.skipIf(!ref)("string and memory SysFuncs vs. the original", () => {
  for (const [fn, options] of CASES) {
    it(sysLabel(fn), () => {
      if (!ref) return;
      expect(fuzzSysFunc(ref, fn, options)).toBeGreaterThan(0);
    });
  }

  it("covers a selector pointing at another register (R94 = 5: R5 as the base)", () => {
    if (!ref) return;
    fuzzSysFunc(ref, SYS_STRLEN, {
      prepare: (c, r) => {
        c.regs[REG_95] = 5;
        c.view.setUint32(20, c.bases[r.int(c.bases.length)] ?? 0, true);
      },
    });
  });

  it("keeps C's MEMSET2/4 quirk: only the low byte of the value, every 2nd/4th byte", () => {
    if (!ref) return;
    fuzzSysFunc(ref, SYS_MEMSET4, {
      prepare: (c, r) => {
        c.regs[REG_95] = r.int(3);
        c.regs[REG_94] = 0;
        c.view.setUint32(REG_13, 1 + r.int(16), true);
        c.view.setUint32(REG_15, r.int(1000), true);
      },
    });
  });
});
