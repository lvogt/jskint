// 0xFE (misc) sub-opcodes 0x80-0xFF. Literal port of the corresponding ExecKE() cases (KINT 5.0).
import { REG_14, REG_15, REG_16 } from "../../constants.ts";
import {
  F_ADD,
  F_DIV,
  F_MUL,
  F_SUB,
  f32Arith,
  f32BitsToF64Bits,
  f32ToU32,
  f64Arith,
  f64BitsToF32Bits,
  f64ToU64,
  type FloatOp,
  floatOp,
  isNaNHiLo,
  sx8,
  sx16,
  truncToI32Bits,
  truncToI64Bits,
  u32ToF32,
  u64ToF64,
} from "../bits.ts";
import type { KCPU } from "../cpu.ts";
import { kfAdd, kfDiv, kfMul, kfNeg, kfSqr, kfSub } from "../kfloat.ts";
import type { OpHandler, OpMap } from "./table.ts";

// Addressing modes shared by the PU/PO/NEG/NOT/TST families, in C order of operand fetches.
// Each returns pMem (absolute address) and advances PC past the operands.
const Mode = { Reg: 0, RegOff: 1, Mem: 2, RegMemOff: 3, RegReg: 4 } as const;
type Mode = number;

function operandAddress(cpu: KCPU, mode: Mode): number {
  const s = cpu.space;
  switch (mode) {
    case Mode.Reg: {
      const pMem = cpu.k(cpu.getRegU32(s.getU16(cpu.pc)));
      cpu.pc += 2;
      return pMem;
    }
    case Mode.RegOff: {
      const dw2 = cpu.getRegU32(s.getU16(cpu.pc));
      cpu.pc += 2;
      const pMem = cpu.k(dw2 + s.getU32(cpu.pc));
      cpu.pc += 4;
      return pMem;
    }
    case Mode.Mem: {
      const pMem = cpu.k(s.getU32(cpu.pc));
      cpu.pc += 4;
      return pMem;
    }
    case Mode.RegMemOff: {
      let dw2 = cpu.getRegU32(s.getU16(cpu.pc));
      cpu.pc += 2;
      dw2 = (dw2 + s.getU32(cpu.pc)) >>> 0;
      cpu.pc += 4;
      const pMem = cpu.k(dw2 + s.getU32(cpu.pc));
      cpu.pc += 4;
      return pMem;
    }
    default: {
      const w = s.getU16(cpu.pc);
      cpu.pc += 2;
      return cpu.k(cpu.getRegU32(w & 0xff) + cpu.getRegU32((w >> 8) & 0xff));
    }
  }
}

// Float stack: 8 DWORDs at pKode+20..48 (top at +48).
const FS_LO = 20;
const FS_TOP = 48;
// Double stack: 8 QWORDs at pKode+128..184 (top at +184).
const DS_LO = 128;
const DS_TOP = 184;

// Stack shifts: C copies slot by slot through pKode. The block is resolved once and the slots
// copied in the same order through its DataView; if the stack area does not lie inside the
// block (a tiny .KE), the checked accesses run instead and fault where C would.

/** Moves `count` slots of `size` bytes by `delta` slots (C order: from the far end). */
function shift(cpu: KCPU, lo: number, hi: number, size: 4 | 8, delta: number): boolean {
  const o = cpu.space.locate(cpu.k(lo), hi + size - lo);
  if (o < 0) return false;
  const v = cpu.space.lastView;
  const step = size === 8 ? 4 : size; // doubles are copied as two DWORDs
  if (delta > 0) {
    // pop: dst = a, src = a - delta*size, for a from hi down to lo + delta*size
    const d = delta * size;
    for (let a = hi + size - step; a >= lo + d; a -= step) {
      v.setUint32(o + a - lo, v.getUint32(o + a - lo - d, true), true);
    }
  } else {
    // push: dst = a, src = a + size, for a from lo up to hi - size
    for (let a = lo; a < hi; a += step) {
      v.setUint32(o + a - lo, v.getUint32(o + a - lo + size, true), true);
    }
  }
  return true;
}

/** `*(DWORD *)(pKode+a) = *(DWORD *)(pKode+a-4)` chain: pops the float stack. */
function fpop(cpu: KCPU): void {
  if (shift(cpu, FS_LO, FS_TOP, 4, 1)) return;
  const s = cpu.space;
  for (let a = FS_TOP; a > FS_LO; a -= 4) s.setU32(cpu.k(a), s.getU32(cpu.k(a - 4)));
}

/** CMF: `*(pKode+48) = *(pKode+40)` ... : discards 2 values, leaving the lowest slots as is. */
function fpop2(cpu: KCPU): void {
  if (shift(cpu, FS_LO, FS_TOP, 4, 2)) return;
  const s = cpu.space;
  for (let a = FS_TOP; a > FS_LO + 4; a -= 4) s.setU32(cpu.k(a), s.getU32(cpu.k(a - 8)));
}

function fpush(cpu: KCPU): void {
  if (shift(cpu, FS_LO, FS_TOP, 4, -1)) return;
  const s = cpu.space;
  for (let a = FS_LO; a < FS_TOP; a += 4) s.setU32(cpu.k(a), s.getU32(cpu.k(a + 4)));
}

function dpop(cpu: KCPU): void {
  if (shift(cpu, DS_LO, DS_TOP, 8, 1)) return;
  const s = cpu.space;
  for (let a = DS_TOP; a > DS_LO; a -= 8) s.setU64(cpu.k(a), s.getU64(cpu.k(a - 8)));
}

function dpop2(cpu: KCPU): void {
  if (shift(cpu, DS_LO, DS_TOP, 8, 2)) return;
  const s = cpu.space;
  for (let a = DS_TOP; a > DS_LO + 8; a -= 8) s.setU64(cpu.k(a), s.getU64(cpu.k(a - 16)));
}

function dpush(cpu: KCPU): void {
  if (shift(cpu, DS_LO, DS_TOP, 8, -1)) return;
  const s = cpu.space;
  for (let a = DS_LO; a < DS_TOP; a += 8) s.setU64(cpu.k(a), s.getU64(cpu.k(a + 8)));
}

function ftop(cpu: KCPU): number {
  return u32ToF32(cpu.space.getU32(cpu.k(FS_TOP)));
}
function fsecond(cpu: KCPU): number {
  return u32ToF32(cpu.space.getU32(cpu.k(FS_TOP - 4)));
}
function dtop(cpu: KCPU): number {
  return u64ToF64(cpu.space.getU64(cpu.k(DS_TOP)));
}
function dsecond(cpu: KCPU): number {
  return u64ToF64(cpu.space.getU64(cpu.k(DS_TOP - 8)));
}

/** Binary float op: stack[44] = stack[44] op stack[48]; goto fpop. */
const fbin =
  (op: FloatOp): OpHandler =>
  (cpu) => {
    const at = cpu.k(FS_TOP - 4);
    const a = cpu.space.getU32(at);
    cpu.space.setU32(at, f32Arith(a, cpu.space.getU32(cpu.k(FS_TOP)), op));
    fpop(cpu);
  };

/** Binary double op on the double stack; doubles are read as numbers unless one is a NaN. */
const dbin =
  (op: FloatOp): OpHandler =>
  (cpu) => {
    const s = cpu.space;
    const at = cpu.k(DS_TOP - 8);
    const bt = cpu.k(DS_TOP);
    const r =
      isNaNHiLo(s.getU32(at + 4), s.getU32(at)) || isNaNHiLo(s.getU32(bt + 4), s.getU32(bt))
        ? Number.NaN
        : floatOp(op, s.getF64(at), s.getF64(bt));
    if (r === r) s.setF64(at, r);
    else s.setU64(at, f64Arith(s.getU64(at), s.getU64(bt), op));
    dpop(cpu);
  };

/** R16 = KFxxx(R15, R14) */
const kf2 =
  (f: (a: number, b: number) => number): OpHandler =>
  (cpu) => {
    const dw = cpu.getRegU32(REG_15);
    const dw2 = cpu.getRegU32(REG_14);
    cpu.setRegU32(REG_16, f(dw, dw2));
  };

// POF/PO8 and the memory-operand families, registered per mode.
const map: Record<number, OpHandler> = {};

// 0x80-0x87 POF
for (let i = 0; i < 8; i++) {
  map[0x80 + i] = (cpu) => {
    const dw = cpu.space.getU32(cpu.k(FS_TOP));
    fpop(cpu);
    if (i <= 4) {
      cpu.space.setU32(operandAddress(cpu, i), dw);
    } else if (i === 5) {
      cpu.setRegU32(cpu.space.getU16(cpu.pc), dw);
      cpu.pc += 2;
    }
    // 6, 7: discard (7 pops once more in C: goto-less duplicate)
    if (i === 7) fpop(cpu);
  };
}

map[0x88] = fbin(F_ADD);
map[0x89] = fbin(F_SUB);
map[0x8a] = fbin(F_MUL);
map[0x8b] = fbin(F_DIV);
map[0x8c] = (cpu) => {
  // CMF
  const f1 = Math.fround(fsecond(cpu) - ftop(cpu));
  cpu.result = f1 < 0 ? 0x80000000 : f1 === 0 ? 0 : 1;
  fpop2(cpu);
};
map[0x8d] = (cpu) => {
  // NEF: flip the sign bit
  const a = cpu.k(FS_TOP);
  cpu.space.setU32(a, (cpu.space.getU32(a) ^ 0x80000000) >>> 0);
};
map[0x8e] = (cpu) => {
  // I2F
  fpush(cpu);
  cpu.space.setU32(cpu.k(FS_TOP), f32ToU32(Math.fround(cpu.getReg32(cpu.space.getU16(cpu.pc)))));
  cpu.pc += 2;
};
map[0x8f] = (cpu) => {
  // F2I
  const w = cpu.space.getU16(cpu.pc);
  cpu.pc += 2;
  const f1 = ftop(cpu);
  cpu.setRegU32(w, truncToI32Bits(f1));
  fpop(cpu);
};

map[0x90] = kf2(kfAdd);
map[0x91] = kf2(kfSub);
map[0x92] = kf2(kfMul);
map[0x93] = kf2(kfDiv);
map[0x94] = (cpu) => {
  cpu.setRegU32(REG_16, kfNeg(cpu.getRegU32(REG_15)));
};
map[0x95] = (cpu) => {
  cpu.setRegU32(REG_16, kfSqr(cpu.getRegU32(REG_15)));
};

// NEG (0xAA..0xB8) and NOT (0xB9..0xC7) on memory, TST (0xC8..0xD6): size B, W, D x 5 modes.
// The C code has a gap-free numbering: NOT [reg+mem/off]W is 0xBF, [mem]W is 0xC0, etc.
type Size = 1 | 2 | 4;
const sizes: Size[] = [1, 2, 4];
const rmw = (size: Size, op: "neg" | "not", mode: Mode): OpHandler => {
  return (cpu) => {
    const s = cpu.space;
    const pMem = operandAddress(cpu, mode);
    const neg = op === "neg";
    if (size === 1) {
      const v = sx8(s.getU8(pMem));
      s.setU8(pMem, neg ? -v : ~v);
    } else if (size === 2) {
      const v = sx16(s.getU16(pMem));
      s.setU16(pMem, neg ? -v : ~v);
    } else {
      const v = s.getU32(pMem) | 0;
      s.setU32(pMem, ((neg ? -v : ~v) | 0) >>> 0);
    }
  };
};
const tst = (size: Size, mode: Mode): OpHandler => {
  return (cpu) => {
    const s = cpu.space;
    const pMem = operandAddress(cpu, mode);
    if (size === 1) {
      const r = sx8(s.getU8(pMem)) >>> 0;
      cpu.result = (r | (r << 24)) >>> 0;
    } else if (size === 2) {
      const r = sx16(s.getU16(pMem)) >>> 0;
      cpu.result = (r | (r << 16)) >>> 0;
    } else {
      cpu.result = s.getU32(pMem);
    }
  };
};

// NEG: B 0xAA-0xAE, W 0xAF-0xB3, D 0xB4-0xB8. NOT: B 0xB9-0xBD, W 0xBE-0xC2, D 0xC3-0xC7.
// TST: B 0xC8-0xCC, W 0xCD-0xD1, D 0xD2-0xD6. The mode order is the same in every group
// (the 5 modes are [reg], [reg+off], [mem], [reg+mem+off], [reg+reg]), see operandAddress.
const modeOrder = [Mode.Reg, Mode.RegOff, Mode.Mem, Mode.RegMemOff, Mode.RegReg];
sizes.forEach((size, si) => {
  modeOrder.forEach((mode, mi) => {
    map[0xaa + si * 5 + mi] = rmw(size, "neg", mode);
    map[0xb9 + si * 5 + mi] = rmw(size, "not", mode);
    map[0xc8 + si * 5 + mi] = tst(size, mode);
  });
});

// 0xD8-0xDF PU8
for (let i = 0; i < 8; i++) {
  map[0xd8 + i] = (cpu) => {
    const s = cpu.space;
    dpush(cpu);
    const top = cpu.k(DS_TOP);
    if (i <= 4) {
      s.setU64(top, s.getU64(operandAddress(cpu, i)));
    } else if (i === 5) {
      s.setU64(top, cpu.getRegU64(s.getU16(cpu.pc)));
      cpu.pc += 2;
    } else if (i === 6) {
      s.setU64(top, s.getU64(cpu.pc));
      cpu.pc += 4;
    } else {
      s.setU64(top, 0n);
    }
  };
}

// 0xE0-0xE7 PO8
for (let i = 0; i < 8; i++) {
  map[0xe0 + i] = (cpu) => {
    const s = cpu.space;
    const qw = s.getU64(cpu.k(DS_TOP));
    dpop(cpu);
    if (i <= 4) {
      s.setU64(operandAddress(cpu, i), qw);
    } else if (i === 5) {
      cpu.setRegU64(s.getU16(cpu.pc), qw);
      cpu.pc += 2;
    }
    if (i === 7) dpop(cpu);
  };
}

map[0xe8] = dbin(F_ADD);
map[0xe9] = dbin(F_SUB);
map[0xea] = dbin(F_MUL);
map[0xeb] = dbin(F_DIV);
map[0xec] = (cpu) => {
  // CM8
  const d1 = dsecond(cpu) - dtop(cpu);
  cpu.result = d1 < 0 ? 0x80000000 : d1 === 0 ? 0 : 1;
  dpop2(cpu);
};
map[0xed] = (cpu) => {
  // NE8
  const a = cpu.k(DS_TOP);
  cpu.space.setU64(a, cpu.space.getU64(a) ^ 0x8000000000000000n);
};
map[0xee] = (cpu) => {
  // I2D
  dpush(cpu);
  const qw = cpu.getRegU64(cpu.space.getU16(cpu.pc));
  cpu.space.setU64(cpu.k(DS_TOP), f64ToU64(Number(BigInt.asIntN(64, qw))));
  cpu.pc += 2;
};
map[0xef] = (cpu) => {
  // D2I
  const w = cpu.space.getU16(cpu.pc);
  cpu.pc += 2;
  const d1 = dtop(cpu);
  cpu.setRegU64(w, truncToI64Bits(d1));
  dpop(cpu);
};
map[0xf0] = (cpu) => {
  // F2D
  const w = cpu.space.getU16(cpu.pc);
  cpu.pc += 2;
  cpu.setRegU64(w, f32BitsToF64Bits(cpu.getRegU32(w)));
};
map[0xf1] = (cpu) => {
  // D2F
  const w = cpu.space.getU16(cpu.pc);
  cpu.pc += 2;
  cpu.setRegU32(w, f64BitsToF32Bits(cpu.getRegU64(w)));
};

export const fe80toFf: OpMap = map;
