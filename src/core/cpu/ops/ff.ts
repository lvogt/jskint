// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// 0xFF (mostly QWORD) sub-opcodes. Literal port of the corresponding ExecKE() cases (KINT 5.0).
import { REG_1, REG_2, REG_4, REG_5, REG_7 } from "../../constants.ts";
import { sx8, sx16 } from "../bits.ts";
import type { KCPU } from "../cpu.ts";
import { DivideFault } from "../fault.ts";
import { ijmp, kjmp } from "./shared.ts";
import type { OpHandler, OpMap } from "./table.ts";

const nop: OpHandler = () => undefined;
const M64 = 0xffffffffffffffffn;
const SIGN64 = 0x8000000000000000n;
const u64 = (x: bigint): bigint => BigInt.asUintN(64, x);
const i64 = (x: bigint): bigint => BigInt.asIntN(64, x);

/**
 * `setqwresult:` tail. Note: C `qw` is an unsigned QWORD, so `qw<0` is never true and the
 * negative branch is dead; reproduced as is.
 */
function setqwresult(cpu: KCPU, qw: bigint): void {
  if (qw === 0n) cpu.result = 0;
  else cpu.result = (2 | Number(qw & 1n)) >>> 0;
}

/** dr = GETMEMW(PC); ++PC; w = dr & 0xff; dr = (dr >> 8) & 0xff. Returns [dr, w]. */
function fetchDrW(cpu: KCPU): [number, number] {
  const v = cpu.space.getU16(cpu.pc);
  cpu.pc += 2;
  return [(v >> 8) & 0xff, v & 0xff];
}

/** dr = GETMEMW(PC); ++PC. */
function fetchDr(cpu: KCPU): number {
  const v = cpu.space.getU16(cpu.pc);
  cpu.pc += 2;
  return v;
}

const getD = (cpu: KCPU): number => cpu.space.getU32(cpu.pc);
const getQ = (cpu: KCPU): bigint => cpu.space.getU64(cpu.pc);

/** Register-register op: SETREGQ(dr, f(GETREGQ(dr), GETREGQ(w))). */
const rrOp =
  (f: (a: bigint, b: bigint, signed: boolean) => bigint, flags: boolean): OpHandler =>
  (cpu) => {
    const [dr, w] = fetchDrW(cpu);
    const qw = cpu.setRegU64(dr, f(cpu.getRegU64(dr), cpu.getRegU64(w), cpu.signedMath !== 0));
    if (flags) setqwresult(cpu, qw);
  };

/** Register-immediate QWORD op (`=qval`): PC += 4 after. */
const riOp =
  (f: (a: bigint, b: bigint, signed: boolean) => bigint, flags: boolean): OpHandler =>
  (cpu) => {
    const dr = fetchDr(cpu);
    const qw = cpu.setRegU64(dr, f(cpu.getRegU64(dr), getQ(cpu), cpu.signedMath !== 0));
    cpu.pc += 8;
    if (flags) setqwresult(cpu, qw);
  };

const fAdd = (a: bigint, b: bigint): bigint => a + b;
const fSub = (a: bigint, b: bigint, s: boolean): bigint => (s ? i64(a) - i64(b) : a - b);
const fMul = (a: bigint, b: bigint): bigint => a * b;
/**
 * QWORD division: by zero a DivideFault (#DE in the runtime's DIV). INT64_MIN / -1 does not
 * fault in the 32-bit original (its 64-bit division routine wraps to INT64_MIN), nor here.
 */
function qdivisor(b: bigint): bigint {
  if (b === 0n) throw new DivideFault("Integer divide error");
  return b;
}
const fDiv = (a: bigint, b: bigint, s: boolean): bigint =>
  s ? i64(a) / i64(qdivisor(b)) : a / qdivisor(b);
const fMod = (a: bigint, b: bigint, s: boolean): bigint =>
  s ? i64(a) % i64(qdivisor(b)) : a % qdivisor(b);
const fOr = (a: bigint, b: bigint): bigint => a | b;
const fAnd = (a: bigint, b: bigint): bigint => a & b;
const fXor = (a: bigint, b: bigint): bigint => a ^ b;

function shl(qw: bigint, n: number): bigint {
  return u64(qw << BigInt(n & 0x3f));
}
function shr(qw: bigint, n: number, signed: boolean): bigint {
  return u64(signed ? i64(qw) >> BigInt(n & 0x3f) : qw >> BigInt(n & 0x3f));
}
function rol(qw: bigint, count: number): bigint {
  let n = count & 0x3f;
  while (n--) {
    const qw2 = qw;
    qw = u64(qw << 1n);
    if (qw2 & SIGN64) qw |= 1n;
  }
  return qw;
}
function ror(qw: bigint, count: number): bigint {
  let n = count & 0x3f;
  while (n--) {
    const qw2 = qw;
    qw >>= 1n;
    if (qw2 & 1n) qw |= SIGN64;
  }
  return qw;
}

/** Load: SETREGQ(dr, GETMEMQ(addr(w))). `base` selects the pointer base, extra adds =dval. */
type Base = (cpu: KCPU) => number;
const base0: Base = (cpu) => cpu.kode;
const base1: Base = (cpu) => cpu.getRegU32(REG_1);
const base2: Base = (cpu) => cpu.getRegU32(REG_2);
const baseS: Base = (cpu) => (cpu.kode + cpu.getRegU32(REG_4)) >>> 0;

// LDx/STx/PU0/PO0 q,d  (0x13-0x1C) and q,d,=dval (0x1D-0x26): ordering follows the C cases.
const ldD =
  (b: Base): OpHandler =>
  (cpu) => {
    const [dr, w] = fetchDrW(cpu);
    cpu.setRegU64(dr, cpu.space.getU64(b(cpu) + cpu.getRegU32(w)));
  };
const stD =
  (b: Base): OpHandler =>
  (cpu) => {
    const [dr, w] = fetchDrW(cpu);
    cpu.space.setU64(b(cpu) + cpu.getRegU32(w), cpu.getRegU64(dr));
  };
const ldDV =
  (b: Base, plusQ: boolean): OpHandler =>
  (cpu) => {
    const [dr, w] = fetchDrW(cpu);
    if (plusQ) {
      // LD0 q,d,=dval: GETMEMQ(pKode + d) + GETMEMD(PC) (64-bit addition)
      cpu.setRegU64(dr, cpu.space.getU64(b(cpu) + cpu.getRegU32(w)) + BigInt(getD(cpu)));
    } else {
      cpu.setRegU64(dr, cpu.space.getU64(b(cpu) + cpu.getRegU32(w) + getD(cpu)));
    }
    cpu.pc += 4;
  };
const stDV =
  (b: Base): OpHandler =>
  (cpu) => {
    const [dr, w] = fetchDrW(cpu);
    cpu.space.setU64(b(cpu) + cpu.getRegU32(w) + getD(cpu), cpu.getRegU64(dr));
    cpu.pc += 4;
  };
const ldV =
  (b: Base): OpHandler =>
  (cpu) => {
    const dr = fetchDr(cpu);
    cpu.setRegU64(dr, cpu.space.getU64(b(cpu) + getD(cpu)));
    cpu.pc += 4;
  };
const stV =
  (b: Base): OpHandler =>
  (cpu) => {
    const dr = fetchDr(cpu);
    cpu.space.setU64(b(cpu) + getD(cpu), cpu.getRegU64(dr));
    cpu.pc += 4;
  };

/** Single-register unary op: C does NOT advance PC for these (INC/DEC/NOT/NEG q). */
const unary =
  (f: (a: bigint) => bigint): OpHandler =>
  (cpu) => {
    const dr = cpu.space.getU16(cpu.pc);
    setqwresult(cpu, cpu.setRegU64(dr, f(cpu.getRegU64(dr))));
  };

/**
 * Effective address for the five memory operand modes (pMem = pKode + ...), advancing PC as
 * the C cases do: 0 [r], 1 [r+x], 2 [x], 3 [r+x+y], 4 [r+r].
 */
function ea(cpu: KCPU, mode: number): number {
  const s = cpu.space;
  let dw2: number;
  switch (mode) {
    case 0: {
      const p = cpu.k(cpu.getRegU32(s.getU16(cpu.pc)));
      cpu.pc += 2;
      return p;
    }
    case 1: {
      dw2 = cpu.getRegU32(s.getU16(cpu.pc));
      cpu.pc += 2;
      const p = cpu.k(dw2 + s.getU32(cpu.pc));
      cpu.pc += 4;
      return p;
    }
    case 2: {
      const p = cpu.k(s.getU32(cpu.pc));
      cpu.pc += 4;
      return p;
    }
    case 3: {
      dw2 = cpu.getRegU32(s.getU16(cpu.pc));
      cpu.pc += 2;
      dw2 = (dw2 + s.getU32(cpu.pc)) >>> 0;
      cpu.pc += 4;
      const p = cpu.k(dw2 + s.getU32(cpu.pc));
      cpu.pc += 4;
      return p;
    }
    default: {
      const w = s.getU16(cpu.pc);
      cpu.pc += 2;
      return cpu.k(cpu.getRegU32(w & 0xff) + cpu.getRegU32((w >> 8) & 0xff));
    }
  }
}

const reg7Sub: (cpu: KCPU) => void = (cpu) => {
  cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 8);
};
const reg7Add: (cpu: KCPU) => void = (cpu) => {
  cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) + 8);
};

const pushMem =
  (mode: number): OpHandler =>
  (cpu) => {
    reg7Sub(cpu);
    const src = ea(cpu, mode);
    cpu.space.setU64(cpu.k(cpu.getRegU32(REG_7)), cpu.space.getU64(src));
  };
const popMem =
  (mode: number): OpHandler =>
  (cpu) => {
    const dst = ea(cpu, mode);
    cpu.space.setU64(dst, cpu.space.getU64(cpu.k(cpu.getRegU32(REG_7))));
    reg7Add(cpu);
  };
const modMem =
  (mode: number, f: (a: bigint) => bigint): OpHandler =>
  (cpu) => {
    const p = ea(cpu, mode);
    cpu.space.setU64(p, u64(f(cpu.space.getU64(p))));
  };
const tstMem =
  (mode: number): OpHandler =>
  (cpu) => {
    const p = ea(cpu, mode);
    setqwresult(cpu, cpu.space.getU64(p));
  };

const inc = (a: bigint): bigint => a + 1n;
const dec = (a: bigint): bigint => a - 1n;
const neg = (a: bigint): bigint => -i64(a);
const not = (a: bigint): bigint => ~a & M64;

const retQ =
  (value: bigint): OpHandler =>
  (cpu) => {
    cpu.setRegU32(REG_5, cpu.getRegU32(REG_5) - 4); // pop return address
    cpu.pc = cpu.k(cpu.space.getU32(cpu.k(cpu.getRegU32(REG_5))));
    const dr = cpu.space.getU16(cpu.pc);
    cpu.result = Number(cpu.setRegU64(dr, value) & 0xffffffffn);
  };

export const ff00toFf: OpMap = {
  0x00: (cpu) => {
    // SHL q,b  (high byte = target, low byte = count register)
    const [w, dr] = fetchDrW(cpu);
    setqwresult(cpu, cpu.setRegU64(w, shl(cpu.getRegU64(w), cpu.getRegU8(dr))));
  },
  0x01: (cpu) => {
    // SHR q,b
    const [w, dr] = fetchDrW(cpu);
    const n = cpu.getRegU8(dr);
    setqwresult(cpu, cpu.setRegU64(w, shr(cpu.getRegU64(w), n, cpu.signedMath !== 0)));
  },
  0x02: (cpu) => {
    // ROL q,b
    const [dr, src] = fetchDrW(cpu);
    const w = cpu.getRegU8(src) & 0x3f;
    setqwresult(cpu, cpu.setRegU64(dr, rol(cpu.getRegU64(dr), w)));
  },
  0x03: (cpu) => {
    // ROR q,b
    const [dr, src] = fetchDrW(cpu);
    const w = cpu.getRegU8(src) & 0x3f;
    setqwresult(cpu, cpu.setRegU64(dr, ror(cpu.getRegU64(dr), w)));
  },
  0x04: rrOp(fAdd, false), // ADD q,q
  0x05: rrOp(fSub, true), // SUB q,q
  0x06: rrOp(fMul, false), // MUL q,q
  0x07: rrOp(fDiv, false), // DIV q,q
  0x08: rrOp(fMod, false), // MOD q,q
  0x09: rrOp(fOr, false), // OR q,q
  0x0a: rrOp(fAnd, false), // AND q,q
  0x0b: rrOp(fXor, false), // XOR q,q
  0x0c: (cpu) => {
    // CMP q,q
    const [dr, w] = fetchDrW(cpu);
    const a = cpu.getRegU64(dr);
    const b = cpu.getRegU64(w);
    setqwresult(cpu, u64(cpu.signedMath ? i64(a) - i64(b) : a - b));
  },
  0x0d: (cpu) => {
    // TST q,q
    const [dr, w] = fetchDrW(cpu);
    setqwresult(cpu, cpu.getRegU64(dr) & cpu.getRegU64(w));
  },
  0x0e: (cpu) => {
    // XCH q,q
    const [dr, w] = fetchDrW(cpu);
    const qw = cpu.getRegU64(dr);
    cpu.setRegU64(dr, cpu.getRegU64(w));
    cpu.setRegU64(w, qw);
  },
  0x0f: (cpu) => {
    // LDR q,q
    const [dr, w] = fetchDrW(cpu);
    cpu.setRegU64(dr, cpu.getRegU64(w));
  },
  0x10: (cpu) => {
    // LDE q,b
    const [dr, w] = fetchDrW(cpu);
    cpu.setRegU64(dr, BigInt(cpu.getRegU8(w)));
  },
  0x11: (cpu) => {
    // LDE q,w
    const [dr, w] = fetchDrW(cpu);
    cpu.setRegU64(dr, BigInt(cpu.getRegU16(w)));
  },
  0x12: (cpu) => {
    // LDE q,d
    const [dr, w] = fetchDrW(cpu);
    cpu.setRegU64(dr, BigInt(cpu.getRegU32(w)));
  },
  0x13: ldD(base0), // LD0 q,d
  0x14: ldD(base1), // LD1 q,d
  0x15: ldD(base2), // LD2 q,d
  0x16: ldD(baseS), // LDS q,d
  0x17: stD(base0), // ST0 q,d
  0x18: stD(base1), // ST1 q,d
  0x19: stD(base2), // ST2 q,d
  0x1a: stD(baseS), // STS q,d
  0x1b: (cpu) => {
    // PU0 q,d
    const [dr, w] = fetchDrW(cpu);
    cpu.space.setU64(cpu.k(cpu.getRegU32(w)), cpu.getRegU64(dr));
    cpu.setRegU32(w, cpu.getRegU32(w) + 8);
  },
  0x1c: (cpu) => {
    // PO0 q,d
    const [dr, w] = fetchDrW(cpu);
    cpu.setRegU32(w, cpu.getRegU32(w) - 8);
    cpu.setRegU64(dr, cpu.space.getU64(cpu.k(cpu.getRegU32(w))));
  },
  0x1d: ldDV(base0, true), // LD0 q,d,=dval
  0x1e: ldDV(base1, false), // LD1 q,d,=dval
  0x1f: ldDV(base2, false), // LD2 q,d,=dval
  0x20: ldDV(baseS, false), // LDS q,d,=dval
  0x21: stDV(base0), // ST0 q,d,=dval
  0x22: stDV(base1), // ST1 q,d,=dval
  0x23: stDV(base2), // ST2 q,d,=dval
  0x24: stDV(baseS), // STS q,d,=dval
  0x25: (cpu) => {
    // PU0 q,d,=dval
    const [dr, w] = fetchDrW(cpu);
    cpu.space.setU64(cpu.k(cpu.getRegU32(w) + getD(cpu)), cpu.getRegU64(dr));
    cpu.pc += 4;
    cpu.setRegU32(w, cpu.getRegU32(w) + 8);
  },
  0x26: (cpu) => {
    // PO0 q,d,=dval
    const [dr, w] = fetchDrW(cpu);
    cpu.setRegU32(w, cpu.getRegU32(w) - 8);
    cpu.setRegU64(dr, cpu.space.getU64(cpu.k(cpu.getRegU32(w) + getD(cpu))));
    cpu.pc += 4;
  },
  0x27: retQ(0n), // RET q,=0
  0x28: retQ(1n), // RET q,=1
  // INC/DEC/NOT/NEG q: the C code does not advance PC (quirk reproduced).
  0x29: unary((a) => a + 1n), // INC q
  0x2a: unary((a) => a - 1n), // DEC q
  0x2b: unary(not), // NOT q
  0x2c: unary(neg), // NEG q
  0x2d: (cpu) => {
    // PUSH q
    cpu.space.setU64(cpu.k(cpu.getRegU32(REG_5)), cpu.getRegU64(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
    cpu.setRegU32(REG_5, cpu.getRegU32(REG_5) + 8);
  },
  0x2e: (cpu) => {
    // POP q
    cpu.setRegU32(REG_5, cpu.getRegU32(REG_5) - 8);
    cpu.setRegU64(cpu.space.getU16(cpu.pc), cpu.space.getU64(cpu.k(cpu.getRegU32(REG_5))));
    cpu.pc += 2;
  },
  0x2f: ldV(base0), // LD0 q,=dval
  0x30: ldV(base1), // LD1 q,=dval
  0x31: ldV(base2), // LD2 q,=dval
  0x32: ldV(baseS), // LDS q,=dval
  0x33: stV(base0), // ST0 q,=dval
  0x34: stV(base1), // ST1 q,=dval
  0x35: stV(base2), // ST2 q,=dval
  0x36: stV(baseS), // STS q,=dval
  0x37: (cpu) => {
    // IJMP q,=dval
    const dw2 = cpu.getRegU32(cpu.space.getU16(cpu.pc));
    cpu.pc += 2;
    ijmp(cpu, dw2);
  },
  0x38: (cpu) => {
    // KJMP q,=dval
    const dw2 = cpu.getRegU32(cpu.space.getU16(cpu.pc));
    cpu.pc += 2;
    kjmp(cpu, dw2);
  },
  0x39: (cpu) => {
    // CBQ q
    const dr = fetchDr(cpu);
    cpu.setRegU64(dr, BigInt(sx8(cpu.getRegU8(dr))));
  },
  0x3a: (cpu) => {
    // CWQ q
    const dr = fetchDr(cpu);
    cpu.setRegU64(dr, BigInt(sx16(cpu.getRegU16(dr))));
  },
  0x3b: (cpu) => {
    // CDQ q
    const dr = fetchDr(cpu);
    cpu.setRegU64(dr, BigInt(cpu.getReg32(dr)));
  },
  0x3c: (cpu) => {
    // LDI q,=qval
    const dr = fetchDr(cpu);
    cpu.setRegU64(dr, getQ(cpu));
    cpu.pc += 8;
  },
  0x3d: (cpu) => {
    // SHL q,=wval
    const dr = fetchDr(cpu);
    const n = cpu.space.getU16(cpu.pc) & 0xff;
    const qw = cpu.setRegU64(dr, shl(cpu.getRegU64(dr), n));
    cpu.pc += 2;
    setqwresult(cpu, qw);
  },
  0x3e: (cpu) => {
    // SHR q,=wval
    const dr = fetchDr(cpu);
    const n = cpu.space.getU16(cpu.pc) & 0xff;
    const qw = cpu.setRegU64(dr, shr(cpu.getRegU64(dr), n, cpu.signedMath !== 0));
    cpu.pc += 2;
    setqwresult(cpu, qw);
  },
  0x3f: (cpu) => {
    // ROL q,=wval
    const dr = fetchDr(cpu);
    const w = cpu.space.getU16(cpu.pc) & 0x3f;
    cpu.pc += 2;
    setqwresult(cpu, cpu.setRegU64(dr, rol(cpu.getRegU64(dr), w)));
  },
  0x40: (cpu) => {
    // ROR q,=wval
    const dr = fetchDr(cpu);
    const w = cpu.space.getU16(cpu.pc) & 0x3f;
    cpu.pc += 2;
    setqwresult(cpu, cpu.setRegU64(dr, ror(cpu.getRegU64(dr), w)));
  },
  0x41: riOp(fAdd, false), // ADD q,=qval
  0x42: riOp(fSub, true), // SUB q,=dval
  0x43: riOp(fMul, false), // MUL q,=dval
  0x44: riOp(fDiv, true), // DIV q,=dval
  0x45: riOp(fMod, false), // MOD q,=dval
  0x46: riOp(fOr, false), // OR q,=dval
  0x47: riOp(fAnd, false), // AND q,=dval
  0x48: riOp(fXor, false), // XOR q,=dval
  0x49: (cpu) => {
    // CMP q,=dval
    const dr = fetchDr(cpu);
    const a = cpu.getRegU64(dr);
    const b = getQ(cpu);
    const qw = u64(cpu.signedMath ? i64(a) - i64(b) : a - b);
    cpu.pc += 8;
    setqwresult(cpu, qw);
  },
  0x4a: (cpu) => {
    // TST q,=dval
    const dr = fetchDr(cpu);
    const qw = cpu.getRegU64(dr) & getQ(cpu);
    cpu.pc += 8;
    setqwresult(cpu, qw);
  },
  0x4b: nop, // LDCM q,b
  0x4c: nop, // LDC q,b
  0x4d: nop, // LDCP q,b
  0x4e: nop, // STCM q,b
  0x4f: nop, // STC q,b
  0x50: nop, // STCP q,b
  0x51: (cpu) => {
    // PUQ qval (r7): C uses SETMEMD, so only the low DWORD of the value is stored
    reg7Sub(cpu);
    cpu.space.setU32(cpu.k(cpu.getRegU32(REG_7)), Number(getQ(cpu) & 0xffffffffn));
    cpu.pc += 8;
  },
  0x52: pushMem(0), // PUSH [r]q (r7)
  0x53: pushMem(1), // PUSH [r+x]q (r7)
  0x54: pushMem(2), // PUSH [x]q (r7)
  0x55: pushMem(3), // PUSH [r+x+y]q (r7)
  0x56: pushMem(4), // PUSH [r+r]q (r7)
  0x57: popMem(0), // POP [r]q (r7)
  0x58: popMem(1), // POP [r+x]q (r7)
  0x59: (cpu) => {
    // POP [x]q (r7): C reads GETMEMD, so the value is the zero-extended low DWORD
    const dst = ea(cpu, 2);
    cpu.space.setU64(dst, BigInt(cpu.space.getU32(cpu.k(cpu.getRegU32(REG_7)))));
    reg7Add(cpu);
  },
  0x5a: popMem(3), // POP [r+x+y]q (r7)
  0x5b: popMem(4), // POP [r+r]q (r7)
  0x5c: modMem(0, inc), // INC [r]q
  0x5d: modMem(1, inc),
  0x5e: modMem(2, inc),
  0x5f: modMem(3, inc),
  0x60: modMem(4, inc),
  0x61: modMem(0, dec), // DEC [r]q
  0x62: modMem(1, dec),
  0x63: modMem(2, dec),
  0x64: modMem(3, dec),
  0x65: modMem(4, dec),
  0x66: modMem(0, neg), // NEG [r]q
  0x67: modMem(1, neg),
  0x68: modMem(2, neg),
  0x69: modMem(3, neg),
  0x6a: modMem(4, neg),
  0x6b: modMem(0, not), // NOT [r]q
  0x6c: modMem(1, not),
  0x6d: modMem(2, not),
  0x6e: modMem(3, not),
  0x6f: modMem(4, not),
  0x70: tstMem(0), // TST [r]q
  0x71: tstMem(1),
  0x72: tstMem(2),
  0x73: tstMem(3),
  0x74: tstMem(4),
};
