// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

/**
 * SysFunc() string and memory functions: SYS_STRCAT ... SYS_MEMCMP, SYS_MEMSET2/4 and the
 * `00` variants on the running .KE's block (pmach.c, "SYS_STRCAT" ... "SYS_MEMCMP00").
 */
import type { AddressSpace } from "../address-space.ts";
import {
  REG_13,
  REG_14,
  REG_15,
  REG_39,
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
} from "../constants.ts";
import { kodePtr, memblkPtr } from "./args.ts";
import { memcmp, memmove, memset, strcat, strcmp, strcpy, stricmp } from "./cmem.ts";
import type { SysGroup } from "./env.ts";

/**
 * SYS_MEMSET2/4 and SYS_MEMSET200/400: `pMem` is a BYTE pointer, so C stores only the low
 * byte of the value, at every `step`-th byte, `count` times (the other bytes keep their
 * values). Kept as in C.
 */
function memsetLowByte(
  space: AddressSpace,
  dst: number,
  value: number,
  count: number,
  step: number,
): void {
  if (count === 0) return;
  const d = space.at(dst, step * (count - 1) + 1);
  const bytes = space.u8;
  const b = value & 0xff;
  for (let i = 0; i < count; i++) bytes[d + i * step] = b;
}

/** C `(BYTE)((i==0)?0:((i & 0x80000000)?0xFF:0x01))` for a memcmp result. */
function memcmpByte(i: number): number {
  return i === 0 ? 0 : i < 0 ? 0xff : 1;
}

export const stringMemSysFuncs: SysGroup = ({ cpu }) => {
  const space = cpu.space;
  // memblk[R95]:R15 and memblk[R94]:R14
  const p95 = (): number => memblkPtr(cpu, REG_95, REG_15);
  const p94 = (): number => memblkPtr(cpu, REG_94, REG_14);

  return {
    [SYS_STRCAT]: () => {
      strcat(space, p95(), p94());
    },
    [SYS_MEMCPY]: () => {
      memmove(space, p95(), p94(), cpu.getRegU32(REG_13));
    },
    [SYS_MEMMOVE]: () => {
      memmove(space, p95(), p94(), cpu.getRegU32(REG_13));
    },
    [SYS_STRCPY]: () => {
      strcpy(space, p95(), p94());
    },
    [SYS_STRCMP]: () => {
      cpu.setRegU8(REG_95, strcmp(space, p95(), p94()));
    },
    [SYS_STRICMP]: () => {
      cpu.setRegU8(REG_95, stricmp(space, p95(), p94()));
    },
    [SYS_STRLEN]: () => {
      cpu.setRegU16(REG_39, space.strlen(p95()));
    },
    [SYS_MEMSET]: () => {
      memset(space, p95(), cpu.getRegU8(REG_94), cpu.getRegU32(REG_13));
    },
    [SYS_MEMSET2]: () => {
      memsetLowByte(space, p95(), cpu.getRegU16(REG_14), cpu.getRegU32(REG_13), 2);
    },
    [SYS_MEMSET4]: () => {
      memsetLowByte(space, p95(), cpu.getRegU32(REG_14), cpu.getRegU32(REG_13), 4);
    },
    [SYS_MEMCMP]: () => {
      cpu.setRegU8(REG_95, memcmpByte(memcmp(space, p95(), p94(), cpu.getRegU32(REG_13))));
    },

    [SYS_STRCAT00]: (ke) => {
      strcat(space, kodePtr(cpu, ke, REG_15), kodePtr(cpu, ke, REG_14));
    },
    [SYS_MEMCPY00]: (ke) => {
      memmove(space, kodePtr(cpu, ke, REG_15), kodePtr(cpu, ke, REG_14), cpu.getRegU32(REG_13));
    },
    [SYS_MEMMOVE00]: (ke) => {
      memmove(space, kodePtr(cpu, ke, REG_15), kodePtr(cpu, ke, REG_14), cpu.getRegU32(REG_13));
    },
    [SYS_STRCPY00]: (ke) => {
      strcpy(space, kodePtr(cpu, ke, REG_15), kodePtr(cpu, ke, REG_14));
    },
    [SYS_STRCMP00]: (ke) => {
      cpu.setRegU8(REG_95, strcmp(space, kodePtr(cpu, ke, REG_15), kodePtr(cpu, ke, REG_14)));
    },
    [SYS_STRICMP00]: (ke) => {
      cpu.setRegU8(REG_95, stricmp(space, kodePtr(cpu, ke, REG_15), kodePtr(cpu, ke, REG_14)));
    },
    [SYS_STRLEN00]: (ke) => {
      cpu.setRegU16(REG_39, space.strlen(kodePtr(cpu, ke, REG_15)));
    },
    [SYS_MEMSET00]: (ke) => {
      memset(space, kodePtr(cpu, ke, REG_15), cpu.getRegU8(REG_94), cpu.getRegU32(REG_13));
    },
    [SYS_MEMSET200]: (ke) => {
      const dst = kodePtr(cpu, ke, REG_15);
      memsetLowByte(space, dst, cpu.getRegU16(REG_14), cpu.getRegU32(REG_13), 2);
    },
    [SYS_MEMSET400]: (ke) => {
      const dst = kodePtr(cpu, ke, REG_15);
      memsetLowByte(space, dst, cpu.getRegU32(REG_14), cpu.getRegU32(REG_13), 4);
    },
    [SYS_MEMCMP00]: (ke) => {
      const i = memcmp(
        space,
        kodePtr(cpu, ke, REG_15),
        kodePtr(cpu, ke, REG_14),
        cpu.getRegU32(REG_13),
      );
      cpu.setRegU8(REG_95, memcmpByte(i));
    },
  };
};
