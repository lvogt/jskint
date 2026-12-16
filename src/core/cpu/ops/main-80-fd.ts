// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// Main opcodes 0x80-0xFD: RET, INC/DEC/NOT/NEG, PUSH/POP, memory loads/stores with immediates,
// IJMP/KJMP, JSR/JSI, immediate arithmetic, conditional jumps, SysFunc, 0xFB (JSR/LJxx/JMP[]),
// JSI, RET. Literal port of the corresponding ExecKE() cases (KINT 5.0).
import { KHDR_MAJOR_INTERP_REV, REG_1, REG_2, REG_4, REG_5 } from "../../constants.ts";
import { sx8, sx16 } from "../bits.ts";
import type { KCPU } from "../cpu.ts";
import { idiv, imod } from "../fault.ts";
import { ijmp, kjmp } from "./shared.ts";
import type { OpHandler, OpMap } from "./table.ts";

/**
 * Deviation: PUSH b and POP b of code made for KINT 1 (major interpreter revision below 2)
 * move one byte, as in KINT 1.04; KINT 2.0 made them move a WORD, and KINT 5.0 does so for
 * all code. Code that reads the stack at offsets (locals, arguments) sees the layout it was
 * written for. The revision byte's top bit is ignored, as for 0xFB.
 */
function byteStack(cpu: KCPU): boolean {
  return (cpu.space.getU8(cpu.k(KHDR_MAJOR_INTERP_REV)) & 0x7f) < 2;
}

/** `result |= (result << 24)` after a `(DWORD)(char)` cast of `x`. */
const dupB = (x: number): number => {
  const r = sx8(x) >>> 0;
  return (r | (r << 24)) >>> 0;
};
/** `result |= (result << 16)` after a `(DWORD)(short)` cast of `x`. */
const dupW = (x: number): number => {
  const r = sx16(x) >>> 0;
  return (r | (r << 16)) >>> 0;
};
/** `result |= (result << 16)` without a sign-extending cast. */
const dupWU = (x: number): number => (x | (x << 16)) >>> 0;

/** RET tail: pop return address into PC. */
function pop(cpu: KCPU): void {
  cpu.setRegU32(REG_5, cpu.getRegU32(REG_5) - 4);
  cpu.pc = cpu.k(cpu.space.getU32(cpu.k(cpu.getRegU32(REG_5))));
}

/** JSR/JSI tail: push return address (PC already advanced), jump to `dw`. */
function push(cpu: KCPU, dw: number): void {
  cpu.space.setU32(cpu.k(cpu.getRegU32(REG_5)), cpu.pc - cpu.kode);
  cpu.setRegU32(REG_5, cpu.getRegU32(REG_5) + 4);
  cpu.pc = cpu.k(dw);
}

const retSet =
  (size: 8 | 16 | 32, value: number): OpHandler =>
  (cpu, opcode) => {
    pop(cpu);
    const dr = opcode & 0xff;
    cpu.result =
      size === 8
        ? cpu.setRegU8(dr, value)
        : size === 16
          ? cpu.setRegU16(dr, value)
          : cpu.setRegU32(dr, value);
  };

const wordImm = (cpu: KCPU): number => cpu.space.getU16(cpu.pc);
const dwordImm = (cpu: KCPU): number => cpu.space.getU32(cpu.pc);
/** `(DWORD)(long)(short)GETMEMW(PC)` */
const sImm = (cpu: KCPU): number => sx16(cpu.space.getU16(cpu.pc));

/** Conditional relative jump; `neg` selects the `| 0xFFFFFE00` variant. */
function rel(cpu: KCPU, opcode: number, neg: boolean): void {
  const off = neg ? (opcode & 0x01ff) - 512 : opcode & 0x01ff;
  cpu.pc = (cpu.pc + 2 * off) >>> 0;
}

/** Long jump condition tests by the 0xFB low byte / conditional jump pair. */
const conds: ((r: number) => boolean)[] = [
  (r) => !r, // E
  (r) => !!r, // NE
  (r) => (r & 0x80000000) !== 0, // L
  (r) => !r || (r & 0x80000000) !== 0, // LE
  (r) => !!r && !(r & 0x80000000), // G
  (r) => !(r & 0x80000000), // GE
  (r) => !(r & 1), // EV
  (r) => (r & 1) !== 0, // OD
];

const ops: Record<number, OpHandler> = {
  0x80: retSet(16, 0), // RET w,=0
  0x81: retSet(32, 0), // RET d,=0
  0x82: retSet(8, 1), // RET b,=1
  0x83: retSet(16, 1), // RET w,=1
  0x84: retSet(32, 1), // RET d,=1

  0x85: (cpu, opcode) => {
    // INC b
    const dr = opcode & 0xff;
    cpu.result = dupB(cpu.setRegU8(dr, cpu.getRegU8(dr) + 1));
  },
  0x86: (cpu, opcode) => {
    // INC w
    const dr = opcode & 0xff;
    cpu.result = dupW(cpu.setRegU16(dr, cpu.getRegU16(dr) + 1));
  },
  0x87: (cpu, opcode) => {
    // INC d
    const dr = opcode & 0xff;
    cpu.result = cpu.setRegU32(dr, cpu.getRegU32(dr) + 1);
  },
  0x88: (cpu, opcode) => {
    // DEC b
    const dr = opcode & 0xff;
    cpu.result = dupB(cpu.setRegU8(dr, cpu.getRegU8(dr) - 1));
  },
  0x89: (cpu, opcode) => {
    // DEC w
    const dr = opcode & 0xff;
    cpu.result = dupW(cpu.setRegU16(dr, cpu.getRegU16(dr) - 1));
  },
  0x8a: (cpu, opcode) => {
    // DEC d
    const dr = opcode & 0xff;
    cpu.result = cpu.setRegU32(dr, cpu.getRegU32(dr) - 1);
  },
  0x8b: (cpu, opcode) => {
    // NOT b
    const dr = opcode & 0xff;
    cpu.result = dupB(cpu.setRegU8(dr, ~cpu.getRegU8(dr)));
  },
  0x8c: (cpu, opcode) => {
    // NOT w
    const dr = opcode & 0xff;
    cpu.result = dupW(cpu.setRegU16(dr, ~cpu.getRegU16(dr)));
  },
  0x8d: (cpu, opcode) => {
    // NOT d
    const dr = opcode & 0xff;
    cpu.result = cpu.setRegU32(dr, ~cpu.getRegU32(dr));
  },
  0x8e: (cpu, opcode) => {
    // NEG b
    const dr = opcode & 0xff;
    cpu.result = dupB(cpu.setRegU8(dr, -cpu.getReg8(dr)));
  },
  0x8f: (cpu, opcode) => {
    // NEG w
    const dr = opcode & 0xff;
    cpu.result = dupW(cpu.setRegU16(dr, -cpu.getReg16(dr)));
  },
  0x90: (cpu, opcode) => {
    // NEG d
    const dr = opcode & 0xff;
    cpu.result = cpu.setRegU32(dr, -cpu.getReg32(dr));
  },
  0x91: (cpu, opcode) => {
    // PUSH b (pushes a WORD; a byte in KINT 1, see byteStack)
    if (byteStack(cpu)) {
      cpu.space.setU8(cpu.k(cpu.getRegU32(REG_5)), cpu.getRegU8(opcode & 0xff));
      cpu.setRegU32(REG_5, cpu.getRegU32(REG_5) + 1);
      return;
    }
    cpu.space.setU16(cpu.k(cpu.getRegU32(REG_5)), cpu.getRegU8(opcode & 0xff));
    cpu.setRegU32(REG_5, cpu.getRegU32(REG_5) + 2);
  },
  0x92: (cpu, opcode) => {
    // PUSH w
    cpu.space.setU16(cpu.k(cpu.getRegU32(REG_5)), cpu.getRegU16(opcode & 0xff));
    cpu.setRegU32(REG_5, cpu.getRegU32(REG_5) + 2);
  },
  0x93: (cpu, opcode) => {
    // PUSH d
    cpu.space.setU32(cpu.k(cpu.getRegU32(REG_5)), cpu.getRegU32(opcode & 0xff));
    cpu.setRegU32(REG_5, cpu.getRegU32(REG_5) + 4);
  },
  0x94: (cpu, opcode) => {
    // POP b (pops a WORD; a byte in KINT 1, see byteStack)
    cpu.setRegU32(REG_5, cpu.getRegU32(REG_5) - (byteStack(cpu) ? 1 : 2));
    cpu.setRegU8(opcode & 0xff, cpu.space.getU8(cpu.k(cpu.getRegU32(REG_5))));
  },
  0x95: (cpu, opcode) => {
    // POP w
    cpu.setRegU32(REG_5, cpu.getRegU32(REG_5) - 2);
    cpu.setRegU16(opcode & 0xff, cpu.space.getU16(cpu.k(cpu.getRegU32(REG_5))));
  },
  0x96: (cpu, opcode) => {
    // POP d
    cpu.setRegU32(REG_5, cpu.getRegU32(REG_5) - 4);
    cpu.setRegU32(opcode & 0xff, cpu.space.getU32(cpu.k(cpu.getRegU32(REG_5))));
  },
  0x97: (cpu, opcode) => {
    // CBW w
    cpu.setRegU16(opcode & 0xff, cpu.getReg8(opcode & 0xff));
  },
  0x98: (cpu, opcode) => {
    // LD0 b,=dval
    cpu.setRegU8(opcode & 0xff, cpu.space.getU8(cpu.k(dwordImm(cpu))));
    cpu.pc += 4;
  },
  0x99: (cpu, opcode) => {
    // LD0 w,=dval
    cpu.setRegU16(opcode & 0xff, cpu.space.getU16(cpu.k(dwordImm(cpu))));
    cpu.pc += 4;
  },
  0x9a: (cpu, opcode) => {
    // LD0 d,=dval
    cpu.setRegU32(opcode & 0xff, cpu.space.getU32(cpu.k(dwordImm(cpu))));
    cpu.pc += 4;
  },
  0x9b: (cpu, opcode) => {
    // LD1 b,=dval
    cpu.setRegU8(opcode & 0xff, cpu.space.getU8(cpu.getRegU32(REG_1) + dwordImm(cpu)));
    cpu.pc += 4;
  },
  0x9c: (cpu, opcode) => {
    // LD1 w,=dval
    cpu.setRegU16(opcode & 0xff, cpu.space.getU16(cpu.getRegU32(REG_1) + dwordImm(cpu)));
    cpu.pc += 4;
  },
  0x9d: (cpu, opcode) => {
    // LD1 d,=dval
    cpu.setRegU32(opcode & 0xff, cpu.space.getU32(cpu.getRegU32(REG_1) + dwordImm(cpu)));
    cpu.pc += 4;
  },
  0x9e: (cpu, opcode) => {
    // LD2 b,=dval
    cpu.setRegU8(opcode & 0xff, cpu.space.getU8(cpu.getRegU32(REG_2) + dwordImm(cpu)));
    cpu.pc += 4;
  },
  0x9f: (cpu, opcode) => {
    // LD2 w,=dval
    cpu.setRegU16(opcode & 0xff, cpu.space.getU16(cpu.getRegU32(REG_2) + dwordImm(cpu)));
    cpu.pc += 4;
  },
  0xa0: (cpu, opcode) => {
    // LD2 d,=dval
    cpu.setRegU32(opcode & 0xff, cpu.space.getU32(cpu.getRegU32(REG_2) + dwordImm(cpu)));
    cpu.pc += 4;
  },
  0xa1: (cpu, opcode) => {
    // LDS b,=dval
    cpu.setRegU8(opcode & 0xff, cpu.space.getU8(cpu.kode + cpu.getRegU32(REG_4) + sImm(cpu)));
    cpu.pc += 2;
  },
  0xa2: (cpu, opcode) => {
    // LDS w,=dval
    cpu.setRegU16(opcode & 0xff, cpu.space.getU16(cpu.kode + cpu.getRegU32(REG_4) + sImm(cpu)));
    cpu.pc += 2;
  },
  0xa3: (cpu, opcode) => {
    // LDS d,=dval
    cpu.setRegU32(opcode & 0xff, cpu.space.getU32(cpu.kode + cpu.getRegU32(REG_4) + sImm(cpu)));
    cpu.pc += 2;
  },
  0xa4: (cpu, opcode) => {
    // ST0 b,=dval
    cpu.space.setU8(cpu.k(dwordImm(cpu)), cpu.getRegU8(opcode & 0xff));
    cpu.pc += 4;
  },
  0xa5: (cpu, opcode) => {
    // ST0 w,=dval
    cpu.space.setU16(cpu.k(dwordImm(cpu)), cpu.getRegU16(opcode & 0xff));
    cpu.pc += 4;
  },
  0xa6: (cpu, opcode) => {
    // ST0 d,=dval
    cpu.space.setU32(cpu.k(dwordImm(cpu)), cpu.getRegU32(opcode & 0xff));
    cpu.pc += 4;
  },
  0xa7: (cpu, opcode) => {
    // ST1 b,=dval
    cpu.space.setU8(cpu.getRegU32(REG_1) + dwordImm(cpu), cpu.getRegU8(opcode & 0xff));
    cpu.pc += 4;
  },
  0xa8: (cpu, opcode) => {
    // ST1 w,=dval
    cpu.space.setU16(cpu.getRegU32(REG_1) + dwordImm(cpu), cpu.getRegU16(opcode & 0xff));
    cpu.pc += 4;
  },
  0xa9: (cpu, opcode) => {
    // ST1 d,=dval
    cpu.space.setU32(cpu.getRegU32(REG_1) + dwordImm(cpu), cpu.getRegU32(opcode & 0xff));
    cpu.pc += 4;
  },
  0xaa: (cpu, opcode) => {
    // ST2 b,=dval
    cpu.space.setU8(cpu.getRegU32(REG_2) + dwordImm(cpu), cpu.getRegU8(opcode & 0xff));
    cpu.pc += 4;
  },
  0xab: (cpu, opcode) => {
    // ST2 w,=dval
    cpu.space.setU16(cpu.getRegU32(REG_2) + dwordImm(cpu), cpu.getRegU16(opcode & 0xff));
    cpu.pc += 4;
  },
  0xac: (cpu, opcode) => {
    // ST2 d,=dval
    cpu.space.setU32(cpu.getRegU32(REG_2) + dwordImm(cpu), cpu.getRegU32(opcode & 0xff));
    cpu.pc += 4;
  },
  0xad: (cpu, opcode) => {
    // STS b,=dval
    cpu.space.setU8(cpu.kode + cpu.getRegU32(REG_4) + sImm(cpu), cpu.getRegU8(opcode & 0xff));
    cpu.pc += 2;
  },
  0xae: (cpu, opcode) => {
    // STS w,=dval
    cpu.space.setU16(cpu.kode + cpu.getRegU32(REG_4) + sImm(cpu), cpu.getRegU16(opcode & 0xff));
    cpu.pc += 2;
  },
  0xaf: (cpu, opcode) => {
    // STS d,=dval
    cpu.space.setU32(cpu.kode + cpu.getRegU32(REG_4) + sImm(cpu), cpu.getRegU32(opcode & 0xff));
    cpu.pc += 2;
  },
  0xb0: (cpu, opcode) => {
    ijmp(cpu, cpu.getRegU8(opcode & 0xff));
  }, // IJMP b
  0xb1: (cpu, opcode) => {
    ijmp(cpu, cpu.getRegU16(opcode & 0xff));
  }, // IJMP w
  0xb2: (cpu, opcode) => {
    ijmp(cpu, cpu.getRegU32(opcode & 0xff));
  }, // IJMP d
  0xb3: (cpu, opcode) => {
    kjmp(cpu, cpu.getRegU8(opcode & 0xff));
  }, // KJMP b
  0xb4: (cpu, opcode) => {
    kjmp(cpu, cpu.getRegU16(opcode & 0xff));
  }, // KJMP w
  0xb5: (cpu, opcode) => {
    kjmp(cpu, cpu.getRegU32(opcode & 0xff));
  }, // KJMP d
  0xb6: (cpu, opcode) => {
    // JSR d,=dval
    const dw = (cpu.getRegU32(opcode & 0xff) + dwordImm(cpu)) >>> 0;
    cpu.pc += 4;
    push(cpu, dw);
  },
  0xb7: (cpu, opcode) => {
    // JSI d,=dval
    const dw = cpu.space.getU32(cpu.k(cpu.getRegU32(opcode & 0xff) + dwordImm(cpu)));
    cpu.pc += 4;
    push(cpu, dw);
  },
  0xb8: (cpu, opcode) => {
    // CBD d
    cpu.setRegU32(opcode & 0xff, cpu.getReg8(opcode & 0xff));
  },
  0xb9: (cpu, opcode) => {
    // CWD d
    cpu.setRegU32(opcode & 0xff, cpu.getReg16(opcode & 0xff));
  },
  0xba: (cpu, opcode) => {
    // LDI b,=wval
    cpu.setRegU8(opcode & 0xff, wordImm(cpu));
    cpu.pc += 2;
  },
  0xbb: (cpu, opcode) => {
    // LDI w,=wval
    cpu.setRegU16(opcode & 0xff, wordImm(cpu));
    cpu.pc += 2;
  },
  0xbc: (cpu, opcode) => {
    // LDI d,=dval
    cpu.setRegU32(opcode & 0xff, dwordImm(cpu));
    cpu.pc += 4;
  },
  0xbd: (cpu, opcode) => {
    // SHL b,=wval
    const dr = opcode & 0xff;
    const r = cpu.setRegU8(dr, cpu.getRegU8(dr) << (wordImm(cpu) & 0x07));
    cpu.pc += 2;
    cpu.result = dupB(r);
  },
  0xbe: (cpu, opcode) => {
    // SHL w,=wval
    const dr = opcode & 0xff;
    const r = cpu.setRegU16(dr, cpu.getRegU16(dr) << (wordImm(cpu) & 0x0f));
    cpu.pc += 2;
    cpu.result = dupWU(r);
  },
  0xbf: (cpu, opcode) => {
    // SHL d,=wval
    const dr = opcode & 0xff;
    cpu.result = cpu.setRegU32(dr, cpu.getRegU32(dr) << (wordImm(cpu) & 0x1f));
    cpu.pc += 2;
  },
  0xc0: (cpu, opcode) => {
    // SHR b,=wval
    const dr = opcode & 0xff;
    const n = wordImm(cpu) & 0x07;
    const r = cpu.setRegU8(dr, cpu.signedMath ? cpu.getReg8(dr) >> n : cpu.getRegU8(dr) >> n);
    cpu.pc += 2;
    cpu.result = dupB(r);
  },
  0xc1: (cpu, opcode) => {
    // SHR w,=wval
    const dr = opcode & 0xff;
    const n = wordImm(cpu) & 0x0f;
    const r = cpu.setRegU16(dr, cpu.signedMath ? cpu.getReg16(dr) >> n : cpu.getRegU16(dr) >> n);
    cpu.pc += 2;
    cpu.result = dupW(r);
  },
  0xc2: (cpu, opcode) => {
    // SHR d,=wval
    const dr = opcode & 0xff;
    const n = wordImm(cpu) & 0x1f;
    cpu.result = cpu.setRegU32(
      dr,
      cpu.signedMath ? cpu.getReg32(dr) >> n : cpu.getRegU32(dr) >>> n,
    );
    cpu.pc += 2;
  },
  0xc3: (cpu, opcode) => {
    // ROL b,=wval
    const dr = opcode & 0xff;
    let w = wordImm(cpu) & 0x07;
    cpu.pc += 2;
    let b = cpu.getRegU8(dr);
    while (w--) {
      b = b & 0x80 ? ((b << 1) | 1) & 0xff : (b << 1) & 0xff;
    }
    cpu.result = dupB(cpu.setRegU8(dr, b));
  },
  0xc4: (cpu, opcode) => {
    // ROL w,=wval
    const dr = opcode & 0xff;
    let b = wordImm(cpu) & 0x1f;
    cpu.pc += 2;
    let w = cpu.getRegU16(dr);
    while (b--) {
      w = w & 0x8000 ? ((w << 1) | 1) & 0xffff : (w << 1) & 0xffff;
    }
    cpu.result = dupW(cpu.setRegU16(dr, w));
  },
  0xc5: (cpu, opcode) => {
    // ROL d,=wval
    const dr = opcode & 0xff;
    let dw = cpu.getRegU32(dr);
    let w = wordImm(cpu) & 0x1f;
    cpu.pc += 2;
    while (w--) {
      const dw2 = dw;
      dw = (dw << 1) >>> 0;
      if (dw2 & 0x80000000) dw = (dw | 1) >>> 0;
    }
    cpu.result = cpu.setRegU32(dr, dw);
  },
  0xc6: (cpu, opcode) => {
    // ROR b,=wval
    const dr = opcode & 0xff;
    let w = wordImm(cpu) & 0x07;
    cpu.pc += 2;
    let b = cpu.getRegU8(dr);
    while (w--) {
      b = b & 1 ? (b >> 1) | 0x80 : b >> 1;
    }
    cpu.result = dupB(cpu.setRegU8(dr, b));
  },
  0xc7: (cpu, opcode) => {
    // ROR w,=wval
    const dr = opcode & 0xff;
    let b = wordImm(cpu) & 0x1f;
    cpu.pc += 2;
    let w = cpu.getRegU16(dr);
    while (b--) {
      w = w & 1 ? (w >> 1) | 0x8000 : w >> 1;
    }
    cpu.result = dupW(cpu.setRegU16(dr, w));
  },
  0xc8: (cpu, opcode) => {
    // ROR d,=wval
    const dr = opcode & 0xff;
    let dw = cpu.getRegU32(dr);
    let w = wordImm(cpu) & 0x1f;
    cpu.pc += 2;
    while (w--) {
      const dw2 = dw;
      dw = dw >>> 1;
      if (dw2 & 1) dw = (dw | 0x80000000) >>> 0;
    }
    cpu.result = cpu.setRegU32(dr, dw);
  },
  0xc9: (cpu, opcode) => {
    // ADD b,=val
    const dr = opcode & 0xff;
    cpu.setRegU8(dr, cpu.getRegU8(dr) + (wordImm(cpu) & 0xff));
    cpu.pc += 2;
  },
  0xca: (cpu, opcode) => {
    // ADD w,=val
    const dr = opcode & 0xff;
    cpu.setRegU16(dr, cpu.getRegU16(dr) + wordImm(cpu));
    cpu.pc += 2;
  },
  0xcb: (cpu, opcode) => {
    // ADD d,=val
    const dr = opcode & 0xff;
    cpu.setRegU32(dr, cpu.getRegU32(dr) + dwordImm(cpu));
    cpu.pc += 4;
  },
  0xcc: (cpu, opcode) => {
    // SUB b,=val
    const dr = opcode & 0xff;
    const v = wordImm(cpu) & 0xff;
    const result = cpu.signedMath ? (cpu.getReg8(dr) - sx8(v)) >>> 0 : (cpu.getRegU8(dr) - v) >>> 0;
    cpu.result = result;
    cpu.pc += 2;
    cpu.setRegU8(dr, result);
  },
  0xcd: (cpu, opcode) => {
    // SUB w,=val
    const dr = opcode & 0xff;
    const v = wordImm(cpu);
    const result = cpu.signedMath
      ? (cpu.getReg16(dr) - sx16(v)) >>> 0
      : (cpu.getRegU16(dr) - v) >>> 0;
    cpu.result = result;
    cpu.pc += 2;
    cpu.setRegU16(dr, result);
  },
  0xce: (cpu, opcode) => {
    // SUB d,=val (signed and unsigned give the same bits)
    const dr = opcode & 0xff;
    cpu.result = cpu.setRegU32(dr, cpu.getRegU32(dr) - dwordImm(cpu));
    cpu.pc += 4;
  },
  0xcf: (cpu, opcode) => {
    // MUL b,=val
    const dr = opcode & 0xff;
    const b = wordImm(cpu) & 0xff;
    cpu.pc += 2;
    cpu.setRegU8(dr, cpu.getRegU8(dr) * b);
  },
  0xd0: (cpu, opcode) => {
    // MUL w,=val
    const dr = opcode & 0xff;
    cpu.setRegU16(dr, Math.imul(cpu.getRegU16(dr), wordImm(cpu)));
    cpu.pc += 2;
  },
  0xd1: (cpu, opcode) => {
    // MUL d,=val
    const dr = opcode & 0xff;
    cpu.setRegU32(dr, Math.imul(cpu.getRegU32(dr), dwordImm(cpu)));
    cpu.pc += 4;
  },
  0xd2: (cpu, opcode) => {
    // DIV b,=val
    const dr = opcode & 0xff;
    const b = wordImm(cpu) & 0xff;
    cpu.pc += 2;
    cpu.setRegU8(dr, cpu.signedMath ? idiv(cpu.getReg8(dr), sx8(b)) : idiv(cpu.getRegU8(dr), b));
  },
  0xd3: (cpu, opcode) => {
    // DIV w,=val
    const dr = opcode & 0xff;
    const w2 = wordImm(cpu);
    cpu.pc += 2;
    cpu.setRegU16(
      dr,
      cpu.signedMath ? idiv(cpu.getReg16(dr), sx16(w2)) : idiv(cpu.getRegU16(dr), w2),
    );
  },
  0xd4: (cpu, opcode) => {
    // DIV d,=val
    const dr = opcode & 0xff;
    cpu.setRegU32(
      dr,
      cpu.signedMath
        ? idiv(cpu.getReg32(dr), dwordImm(cpu) | 0)
        : idiv(cpu.getRegU32(dr), dwordImm(cpu)),
    );
    cpu.pc += 4;
  },
  0xd5: (cpu, opcode) => {
    // MOD b,=val
    const dr = opcode & 0xff;
    const b = wordImm(cpu) & 0xff;
    cpu.setRegU8(dr, cpu.signedMath ? imod(cpu.getReg8(dr), sx8(b)) : imod(cpu.getRegU8(dr), b));
    cpu.pc += 2;
  },
  0xd6: (cpu, opcode) => {
    // MOD w,=val
    const dr = opcode & 0xff;
    const w = wordImm(cpu);
    cpu.setRegU16(
      dr,
      cpu.signedMath ? imod(cpu.getReg16(dr), sx16(w)) : imod(cpu.getRegU16(dr), w),
    );
    cpu.pc += 2;
  },
  0xd7: (cpu, opcode) => {
    // MOD d,=val
    const dr = opcode & 0xff;
    cpu.setRegU32(
      dr,
      cpu.signedMath
        ? imod(cpu.getReg32(dr), dwordImm(cpu) | 0)
        : imod(cpu.getRegU32(dr), dwordImm(cpu)),
    );
    cpu.pc += 4;
  },
  0xd8: (cpu, opcode) => {
    // OR b,=val
    const dr = opcode & 0xff;
    cpu.setRegU8(dr, cpu.getRegU8(dr) | (wordImm(cpu) & 0xff));
    cpu.pc += 2;
  },
  0xd9: (cpu, opcode) => {
    // OR w,=val
    const dr = opcode & 0xff;
    cpu.setRegU16(dr, cpu.getRegU16(dr) | wordImm(cpu));
    cpu.pc += 2;
  },
  0xda: (cpu, opcode) => {
    // OR d,=val
    const dr = opcode & 0xff;
    cpu.setRegU32(dr, cpu.getRegU32(dr) | dwordImm(cpu));
    cpu.pc += 4;
  },
  0xdb: (cpu, opcode) => {
    // AND b,=val
    const dr = opcode & 0xff;
    const r = cpu.setRegU8(dr, cpu.getRegU8(dr) & (wordImm(cpu) & 0xff));
    cpu.pc += 2;
    cpu.result = dupB(r);
  },
  0xdc: (cpu, opcode) => {
    // AND w,=val
    const dr = opcode & 0xff;
    const r = cpu.setRegU16(dr, cpu.getRegU16(dr) & wordImm(cpu));
    cpu.pc += 2;
    cpu.result = dupW(r);
  },
  0xdd: (cpu, opcode) => {
    // AND d,=val
    const dr = opcode & 0xff;
    cpu.result = cpu.setRegU32(dr, cpu.getRegU32(dr) & dwordImm(cpu));
    cpu.pc += 4;
  },
  0xde: (cpu, opcode) => {
    // XOR b,=val
    const dr = opcode & 0xff;
    const r = cpu.setRegU8(dr, cpu.getRegU8(dr) ^ (wordImm(cpu) & 0xff));
    cpu.pc += 2;
    cpu.result = dupB(r);
  },
  0xdf: (cpu, opcode) => {
    // XOR w,=val
    const dr = opcode & 0xff;
    const r = cpu.setRegU16(dr, cpu.getRegU16(dr) ^ wordImm(cpu));
    cpu.pc += 2;
    cpu.result = dupW(r);
  },
  0xe0: (cpu, opcode) => {
    // XOR d,=val
    const dr = opcode & 0xff;
    cpu.result = cpu.setRegU32(dr, cpu.getRegU32(dr) ^ dwordImm(cpu));
    cpu.pc += 4;
  },
  0xe1: (cpu, opcode) => {
    // CMP b,=val
    const v = wordImm(cpu) & 0xff;
    cpu.result = cpu.signedMath
      ? (cpu.getReg8(opcode & 0xff) - sx8(v)) >>> 0
      : (cpu.getRegU8(opcode & 0xff) - v) >>> 0;
    cpu.pc += 2;
  },
  0xe2: (cpu, opcode) => {
    // CMP w,=val
    const v = wordImm(cpu);
    cpu.result = cpu.signedMath
      ? (cpu.getReg16(opcode & 0xff) - sx16(v)) >>> 0
      : (cpu.getRegU16(opcode & 0xff) - v) >>> 0;
    cpu.pc += 2;
  },
  0xe3: (cpu, opcode) => {
    // CMP d,=val (signed and unsigned give the same bits)
    cpu.result = (cpu.getRegU32(opcode & 0xff) - dwordImm(cpu)) >>> 0;
    cpu.pc += 4;
  },
  0xe4: (cpu, opcode) => {
    // TST b,=val
    const r = cpu.getRegU8(opcode & 0xff) & (wordImm(cpu) & 0xff);
    cpu.pc += 2;
    cpu.result = dupB(r);
  },
  0xe5: (cpu, opcode) => {
    // TST w,=val
    const r = cpu.getRegU16(opcode & 0xff) & wordImm(cpu);
    cpu.pc += 2;
    cpu.result = dupW(r);
  },
  0xe6: (cpu, opcode) => {
    // TST d,=val
    cpu.result = (cpu.getRegU32(opcode & 0xff) & dwordImm(cpu)) >>> 0;
    cpu.pc += 4;
  },
  0xe7: (cpu) => {
    // JMP =val
    cpu.pc = cpu.k(dwordImm(cpu));
  },
  0xf8: (cpu, opcode) => {
    rel(cpu, opcode, false);
  }, // JMP +offset
  0xf9: (cpu, opcode) => {
    rel(cpu, opcode, true);
  }, // JMP -offset
  0xfa: (cpu, opcode) => {
    // SysFunc
    cpu.callSysFunc(opcode & 0xff);
  },
  0xfb: (cpu, opcode) => {
    // JSR =dval and LJxx =dval and JMP[]
    let rev = cpu.space.getU8(cpu.k(KHDR_MAJOR_INTERP_REV));
    if (rev & 0x80) rev &= 0x7f;
    if (rev < 3) opcode &= 0xff00; // code assembled for < 3.0 KINT
    const dw = dwordImm(cpu);
    cpu.pc += 4;
    const sub = opcode & 0xff;
    switch (sub) {
      case 0x00: // JSR =dval
        push(cpu, dw);
        break;
      case 0x02: {
        // JMP [reg]
        cpu.pc -= 4;
        cpu.pc = cpu.k(cpu.space.getU32(cpu.k(cpu.getRegU32(wordImm(cpu)))));
        break;
      }
      case 0x03: {
        // JMP [reg+off]
        cpu.pc -= 4;
        const dw2 = cpu.getRegU32(wordImm(cpu));
        cpu.pc += 2;
        cpu.pc = cpu.k(cpu.space.getU32(cpu.kode + dw2 + dwordImm(cpu)));
        break;
      }
      case 0x04: // JMP [off]
        cpu.pc -= 4;
        cpu.pc = cpu.k(cpu.space.getU32(cpu.k(dwordImm(cpu))));
        break;
      case 0x05: {
        // JMP [reg+off+off]
        cpu.pc -= 4;
        let dw2 = cpu.getRegU32(wordImm(cpu));
        cpu.pc += 2;
        dw2 = (dw2 + dwordImm(cpu)) >>> 0;
        cpu.pc += 4;
        cpu.pc = cpu.k(cpu.space.getU32(cpu.kode + dw2 + dwordImm(cpu)));
        break;
      }
      case 0x06: {
        // JMP [reg+reg]
        cpu.pc -= 4;
        const w = wordImm(cpu);
        cpu.pc = cpu.k(
          cpu.space.getU32(cpu.kode + cpu.getRegU32(w & 0xff) + cpu.getRegU32((w >> 8) & 0xff)),
        );
        break;
      }
      default:
        if (sub >= 0x08 && sub <= 0x0f && conds[sub - 8]?.(cpu.result)) cpu.pc = cpu.k(dw);
    }
  },
  0xfc: (cpu) => {
    // JSI =dval
    const dw = cpu.space.getU32(cpu.k(dwordImm(cpu)));
    cpu.pc += 4;
    push(cpu, dw);
  },
  0xfd: (cpu) => {
    // RET
    pop(cpu);
  },
};

// Conditional short jumps 0xE8-0xF7: E, NE, L, LE, G, GE, EV, OD, each as +offset / -offset.
conds.forEach((test, i) => {
  ops[0xe8 + 2 * i] = (cpu, opcode) => {
    if (test(cpu.result)) rel(cpu, opcode, false);
  };
  ops[0xe9 + 2 * i] = (cpu, opcode) => {
    if (test(cpu.result)) rel(cpu, opcode, true);
  };
});

export const main80toFd: OpMap = ops;
