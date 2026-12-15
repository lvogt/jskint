// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// 0xFE (misc) sub-opcodes 0x00-0x7F. Literal port of the corresponding ExecKE() cases (KINT 5.0).
import { REG_3, REG_4, REG_5, REG_7 } from "../../constants.ts";
import {
  F_ADD,
  F_DIV,
  F_MUL,
  F_SUB,
  f32Arith,
  f32ToU32,
  type FloatOp,
  truncToI32Bits,
  u32ToF32,
} from "../bits.ts";
import type { KCPU } from "../cpu.ts";
import type { OpHandler, OpMap } from "./table.ts";

const nop: OpHandler = () => undefined;

// Addressing modes of the PUSH/POP/INC/DEC/PUF families. Each returns the absolute address
// and advances PC exactly like the C code.

/** [reg] */
function aReg(cpu: KCPU): number {
  const a = cpu.k(cpu.getRegU32(cpu.space.getU16(cpu.pc)));
  cpu.pc += 2;
  return a;
}
/** [reg+mem/off] */
function aRegOff(cpu: KCPU): number {
  const dw2 = cpu.getRegU32(cpu.space.getU16(cpu.pc));
  cpu.pc += 2;
  const a = cpu.k(dw2 + cpu.space.getU32(cpu.pc));
  cpu.pc += 4;
  return a;
}
/** [mem] */
function aMem(cpu: KCPU): number {
  const a = cpu.k(cpu.space.getU32(cpu.pc));
  cpu.pc += 4;
  return a;
}
/** [reg+mem+off] */
function aRegMemOff(cpu: KCPU): number {
  let dw2 = cpu.getRegU32(cpu.space.getU16(cpu.pc));
  cpu.pc += 2;
  dw2 = (dw2 + cpu.space.getU32(cpu.pc)) >>> 0;
  cpu.pc += 4;
  const a = cpu.k(dw2 + cpu.space.getU32(cpu.pc));
  cpu.pc += 4;
  return a;
}
/** [reg+reg] */
function aRegReg(cpu: KCPU): number {
  const w = cpu.space.getU16(cpu.pc);
  cpu.pc += 2;
  return cpu.k(cpu.getRegU32(w & 0xff) + cpu.getRegU32((w >> 8) & 0xff));
}

type AddrMode = (cpu: KCPU) => number;
const modes: readonly AddrMode[] = [aReg, aRegOff, aMem, aRegMemOff, aRegReg];
function modeAt(i: number): AddrMode {
  const m = modes[i];
  if (!m) throw new Error("bad addressing mode");
  return m;
}

function pcOffset(cpu: KCPU): number {
  return (cpu.pc - cpu.kode) >>> 0;
}

/** C: `case 0x0003` HALT (TERM falls through into it). */
function halt(cpu: KCPU): void {
  cpu.pc -= 2; // move PC back to TERM instruction just for safety
  cpu.setRegU32(REG_3, pcOffset(cpu));
  cpu.halted = true;
}

/** Decodes the (d<<8 | b) operand word of the LDC/STC family. */
function cw(cpu: KCPU): number {
  const w = cpu.space.getU16(cpu.pc);
  cpu.pc += 2;
  return w;
}

/** Float register operations: R[w&ff] = R[w&ff] op R[w>>8&ff] (x86 NaN rules). */
function fbin(op: FloatOp): OpHandler {
  return (cpu) => {
    const w = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    const a = cpu.getRegU32(w & 0xff);
    cpu.setRegU32(w & 0xff, f32Arith(a, cpu.getRegU32((w >> 8) & 0xff), op));
  };
}

const ops: Record<number, OpHandler> = {
  0x00: nop, // BRK
  0x01: nop, // NOP
  0x02: (cpu) => {
    // TERM (falls through into HALT)
    if (cpu.isMainKE()) cpu.killPgm |= 1;
    halt(cpu);
  },
  0x03: (cpu) => {
    halt(cpu);
  }, // HALT
  0x04: (cpu) => {
    // AFR (Add stack FRame)
    cpu.space.setU32(cpu.k(cpu.getRegU32(REG_5)), cpu.getRegU32(REG_4));
    cpu.setRegU32(REG_5, cpu.getRegU32(REG_5) + 4);
    cpu.setRegU32(REG_4, cpu.getRegU32(REG_5));
    cpu.setRegU32(REG_5, cpu.getRegU32(REG_5) + cpu.space.getU16(cpu.pc));
    cpu.pc += 2;
  },
  0x05: (cpu) => {
    // DFR (Delete stack FRame)
    cpu.setRegU32(REG_5, cpu.getRegU32(REG_4) - 4);
    cpu.setRegU32(REG_4, cpu.space.getU32(cpu.k(cpu.getRegU32(REG_5))));
  },
  0x06: (cpu) => {
    cpu.signedMath = 0; // USM
  },
  0x07: (cpu) => {
    cpu.signedMath = 1; // SM
  },

  0x10: (cpu) => {
    // LDCM b,b
    const w = cw(cpu);
    cpu.setRegU8(w & 0xff, cpu.getRegU8(w & 0xff) - 1);
    cpu.setRegU8((w >> 8) & 0xff, cpu.getRegU8(cpu.getRegU8(w & 0xff)));
  },
  0x11: (cpu) => {
    // LDCM w,b
    const w = cw(cpu);
    cpu.setRegU8(w & 0xff, cpu.getRegU8(w & 0xff) - 2);
    cpu.setRegU16((w >> 8) & 0xff, cpu.getRegU16(cpu.getRegU8(w & 0xff)));
  },
  0x12: (cpu) => {
    // LDCM d,b
    const w = cw(cpu);
    cpu.setRegU8(w & 0xff, cpu.getRegU8(w & 0xff) - 4);
    cpu.setRegU32((w >> 8) & 0xff, cpu.getRegU32(cpu.getRegU8(w & 0xff)));
  },
  0x13: (cpu) => {
    // LDC b,b
    const w = cw(cpu);
    cpu.setRegU8((w >> 8) & 0xff, cpu.getRegU8(cpu.getRegU8(w & 0xff)));
  },
  0x14: (cpu) => {
    // LDC w,b
    const w = cw(cpu);
    cpu.setRegU16((w >> 8) & 0xff, cpu.getRegU16(cpu.getRegU8(w & 0xff)));
  },
  0x15: (cpu) => {
    // LDC d,b
    const w = cw(cpu);
    cpu.setRegU32((w >> 8) & 0xff, cpu.getRegU32(cpu.getRegU8(w & 0xff)));
  },
  0x16: (cpu) => {
    // LDCP b,b
    const w = cw(cpu);
    cpu.setRegU8((w >> 8) & 0xff, cpu.getRegU8(cpu.getRegU8(w & 0xff)));
    cpu.setRegU8(w & 0xff, cpu.getRegU8(w & 0xff) + 1);
  },
  0x17: (cpu) => {
    // LDCP w,b
    const w = cw(cpu);
    cpu.setRegU16((w >> 8) & 0xff, cpu.getRegU16(cpu.getRegU8(w & 0xff)));
    cpu.setRegU8(w & 0xff, cpu.getRegU8(w & 0xff) + 2);
  },
  0x18: (cpu) => {
    // LDCP d,b
    const w = cw(cpu);
    cpu.setRegU32((w >> 8) & 0xff, cpu.getRegU32(cpu.getRegU8(w & 0xff)));
    cpu.setRegU8(w & 0xff, cpu.getRegU8(w & 0xff) + 4);
  },
  0x19: (cpu) => {
    // STCM b,b
    const w = cw(cpu);
    cpu.setRegU8(w & 0xff, cpu.getRegU8(w & 0xff) - 1);
    cpu.setRegU8(cpu.getRegU8(w & 0xff), cpu.getRegU8((w >> 8) & 0xff));
  },
  0x1a: (cpu) => {
    // STCM w,b
    const w = cw(cpu);
    cpu.setRegU8(w & 0xff, cpu.getRegU8(w & 0xff) - 2);
    cpu.setRegU16(cpu.getRegU8(w & 0xff), cpu.getRegU16((w >> 8) & 0xff));
  },
  0x1b: (cpu) => {
    // STCM d,b
    const w = cw(cpu);
    cpu.setRegU8(w & 0xff, cpu.getRegU8(w & 0xff) - 4);
    cpu.setRegU32(cpu.getRegU8(w & 0xff), cpu.getRegU32((w >> 8) & 0xff));
  },
  0x1c: (cpu) => {
    // STC b,b
    const w = cw(cpu);
    cpu.setRegU8(cpu.getRegU8(w & 0xff), cpu.getRegU8((w >> 8) & 0xff));
  },
  0x1d: (cpu) => {
    // STC w,b
    const w = cw(cpu);
    cpu.setRegU16(cpu.getRegU8(w & 0xff), cpu.getRegU16((w >> 8) & 0xff));
  },
  0x1e: (cpu) => {
    // STC d,b
    const w = cw(cpu);
    cpu.setRegU32(cpu.getRegU8(w & 0xff), cpu.getRegU32((w >> 8) & 0xff));
  },
  0x1f: (cpu) => {
    // STCP b,b
    const w = cw(cpu);
    cpu.setRegU8(cpu.getRegU8(w & 0xff), cpu.getRegU8((w >> 8) & 0xff));
    cpu.setRegU8(w & 0xff, cpu.getRegU8(w & 0xff) + 1);
  },
  0x20: (cpu) => {
    // STCP w,b
    const w = cw(cpu);
    cpu.setRegU16(cpu.getRegU8(w & 0xff), cpu.getRegU16((w >> 8) & 0xff));
    cpu.setRegU8(w & 0xff, cpu.getRegU8(w & 0xff) + 2);
  },
  0x21: (cpu) => {
    // STCP d,b
    const w = cw(cpu);
    cpu.setRegU32(cpu.getRegU8(w & 0xff), cpu.getRegU32((w >> 8) & 0xff));
    cpu.setRegU8(w & 0xff, cpu.getRegU8(w & 0xff) + 4);
  },

  0x22: (cpu) => {
    // PUB imm,-R7 (pushes a WORD)
    cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 2);
    cpu.space.setU16(cpu.k(cpu.getRegU32(REG_7)), cpu.space.getU16(cpu.pc));
    cpu.pc += 2;
  },
  0x23: (cpu) => {
    // PUW imm,-R7
    cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 2);
    cpu.space.setU16(cpu.k(cpu.getRegU32(REG_7)), cpu.space.getU16(cpu.pc));
    cpu.pc += 2;
  },
  0x24: (cpu) => {
    // PUD imm,-R7
    cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 4);
    cpu.space.setU32(cpu.k(cpu.getRegU32(REG_7)), cpu.space.getU32(cpu.pc));
    cpu.pc += 4;
  },
  // 0x25-0x33 (PUSH), 0x34-0x42 (POP), 0x43-0x60 (INC/DEC): filled in below.

  0x61: (cpu) => {
    // PUSC b,-R7 (pushes a WORD to keep the stack WORD aligned)
    cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 2);
    cpu.space.setU16(cpu.k(cpu.getRegU32(REG_7)), cpu.getRegU8(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x62: (cpu) => {
    // PUSC w,-R7
    cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 2);
    cpu.space.setU16(cpu.k(cpu.getRegU32(REG_7)), cpu.getRegU16(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x63: (cpu) => {
    // PUSC d,-R7
    cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 4);
    cpu.space.setU32(cpu.k(cpu.getRegU32(REG_7)), cpu.getRegU32(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x64: (cpu) => {
    // POPC b,R7+ (pops a WORD)
    cpu.setRegU8(cpu.space.getU16(cpu.pc), cpu.space.getU8(cpu.k(cpu.getRegU32(REG_7))));
    cpu.pc += 2;
    cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) + 2);
  },
  0x65: (cpu) => {
    // POPC w,R7+
    cpu.setRegU16(cpu.space.getU16(cpu.pc), cpu.space.getU16(cpu.k(cpu.getRegU32(REG_7))));
    cpu.pc += 2;
    cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) + 2);
  },
  0x66: (cpu) => {
    // POPC d,R7+
    cpu.setRegU32(cpu.space.getU16(cpu.pc), cpu.space.getU32(cpu.k(cpu.getRegU32(REG_7))));
    cpu.pc += 2;
    cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) + 4);
  },
  0x67: (cpu) => {
    // JSRC =dval
    cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 4);
    const dw = cpu.space.getU32(cpu.pc);
    cpu.pc += 4;
    cpu.space.setU32(cpu.k(cpu.getRegU32(REG_7)), pcOffset(cpu)); // push return address
    cpu.pc = cpu.k(dw);
  },
  0x68: (cpu) => {
    // JSIC =dval
    cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 4);
    const dw = cpu.space.getU32(cpu.k(cpu.space.getU32(cpu.pc)));
    cpu.pc += 4;
    cpu.space.setU32(cpu.k(cpu.getRegU32(REG_7)), pcOffset(cpu));
    cpu.pc = cpu.k(dw);
  },
  0x69: (cpu) => {
    // JSRC d,=dval
    cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 4);
    let dw = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    dw = (cpu.getRegU32(dw) + cpu.space.getU32(cpu.pc)) >>> 0;
    cpu.pc += 4;
    cpu.space.setU32(cpu.k(cpu.getRegU32(REG_7)), pcOffset(cpu));
    cpu.pc = cpu.k(dw);
  },
  0x6a: (cpu) => {
    // JSIC d,=dval
    cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 4);
    let dw = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    dw = cpu.space.getU32(cpu.k(cpu.getRegU32(dw) + cpu.space.getU32(cpu.pc)));
    cpu.pc += 4;
    cpu.space.setU32(cpu.k(cpu.getRegU32(REG_7)), pcOffset(cpu));
    cpu.pc = cpu.k(dw);
  },
  0x6b: (cpu) => {
    // RETC
    cpu.pc = cpu.k(cpu.space.getU32(cpu.k(cpu.getRegU32(REG_7))));
    cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) + 4); // pop return address
  },
  0x6c: (cpu) => {
    // PUSC q (-r7)
    cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 8);
    cpu.space.setU64(cpu.k(cpu.getRegU32(REG_7)), cpu.getRegU64(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x6d: (cpu) => {
    // POPC q (r7+)
    cpu.setRegU64(cpu.space.getU16(cpu.pc), cpu.space.getU64(cpu.k(cpu.getRegU32(REG_7))));
    cpu.pc += 2;
    cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) + 8);
  },

  0x70: (cpu) => {
    // FNEG (flip the sign bit; JS negation need not keep a NaN payload)
    const w = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    cpu.setRegU32(w, (cpu.getRegU32(w) ^ 0x80000000) >>> 0);
  },
  0x71: fbin(F_ADD), // FADD
  0x72: fbin(F_SUB), // FSUB
  0x73: fbin(F_MUL), // FMUL
  0x74: fbin(F_DIV), // FDIV
  0x75: (cpu) => {
    // FF2I
    const w = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    cpu.setRegU32(w, truncToI32Bits(u32ToF32(cpu.getRegU32(w))));
  },
  0x76: (cpu) => {
    // FI2F
    const w = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    cpu.setRegU32(w, f32ToU32(Math.fround(cpu.getReg32(w))));
  },
  0x77: (cpu) => {
    // FCMP (only sets GT, GE, LT, LE, EQ, NEQ)
    const w = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    let f1 = u32ToF32(cpu.getRegU32(w & 0xff));
    f1 = Math.fround(f1 - u32ToF32(cpu.getRegU32((w >> 8) & 0xff)));
    cpu.result = f1 < 0 ? 0x80000000 : f1 === 0 ? 0 : 1;
  },
};

// PUSH [mode]{B,W,D},-R7: 0x25-0x33, five modes per size.
// B and W push a WORD (B zero-extended); D pushes a DWORD.
for (let size = 0; size < 3; size++) {
  for (let m = 0; m < 5; m++) {
    const mode = modeAt(m);
    const code = 0x25 + size * 5 + m;
    ops[code] = (cpu) => {
      const s = cpu.space;
      cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - (size === 2 ? 4 : 2));
      if (size === 2) {
        const a = mode(cpu);
        s.setU32(cpu.k(cpu.getRegU32(REG_7)), s.getU32(a));
      } else if (size === 1) {
        const a = mode(cpu);
        s.setU16(cpu.k(cpu.getRegU32(REG_7)), s.getU16(a));
      } else {
        const a = mode(cpu);
        s.setU16(cpu.k(cpu.getRegU32(REG_7)), s.getU8(a));
      }
    };
  }
}

// POP [mode]{B,W,D},R7+: 0x34-0x42. NOTE: the C for 0x34 (POP [reg]B) has R7-2 (a bug in the
// original, reproduced here).
for (let size = 0; size < 3; size++) {
  for (let m = 0; m < 5; m++) {
    const mode = modeAt(m);
    const code = 0x34 + size * 5 + m;
    const delta = size === 2 ? 4 : 2;
    ops[code] = (cpu) => {
      const s = cpu.space;
      const a = mode(cpu);
      const src = cpu.k(cpu.getRegU32(REG_7));
      if (size === 0) s.setU8(a, s.getU8(src));
      else if (size === 1) s.setU16(a, s.getU16(src));
      else s.setU32(a, s.getU32(src));
      cpu.setRegU32(REG_7, code === 0x34 ? cpu.getRegU32(REG_7) - 2 : cpu.getRegU32(REG_7) + delta);
    };
  }
}

// INC/DEC [mode]{B,W,D}: 0x43-0x51 INC, 0x52-0x60 DEC.
for (const [base, step] of [
  [0x43, 1],
  [0x52, -1],
] as const) {
  for (let size = 0; size < 3; size++) {
    for (let m = 0; m < 5; m++) {
      const mode = modeAt(m);
      ops[base + size * 5 + m] = (cpu) => {
        const s = cpu.space;
        const a = mode(cpu);
        if (size === 0) s.setU8(a, s.getU8(a) + step);
        else if (size === 1) s.setU16(a, s.getU16(a) + step);
        else s.setU32(a, s.getU32(a) + step);
      };
    }
  }
}

// PUF: shift the float stack at pKode+20..48 down one slot, then store a new top at pKode+48.
// 0x78 [r], 0x79 [r][off], 0x7A [mem], 0x7B [r][mem][off], 0x7C [r][r], 0x7D r, 0x7E imm, 0x7F 0.
for (let code = 0x78; code <= 0x7f; code++) {
  ops[code] = (cpu) => {
    const s = cpu.space;
    for (let o = 20; o < 48; o += 4) s.setU32(cpu.k(o), s.getU32(cpu.k(o + 4)));
    const top = cpu.k(48);
    switch (code) {
      case 0x7d:
        s.setU32(top, cpu.getRegU32(s.getU16(cpu.pc)));
        cpu.pc += 2;
        break;
      case 0x7e:
        s.setU32(top, s.getU32(cpu.pc));
        cpu.pc += 4;
        break;
      case 0x7f:
        s.setU32(top, 0);
        break;
      default:
        s.setU32(top, s.getU32(modeAt(code - 0x78)(cpu)));
    }
  };
}

export const fe00to7f: OpMap = ops;
