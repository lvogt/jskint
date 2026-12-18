// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// Main opcodes 0x40-0x7F: indexed loads/stores (LD2/LDS/ST0-ST2/STS), PU0/PO0, the 0x56/0x57
// memory-op family (LDM/ADD/SUB/CMP/TST/AND/OR/XOR, LEA/PEA), LSA, B2I, CLR/PUR/POR, SAF/REF,
// RET b. Literal port of the corresponding ExecKE() cases (KINT 5.0).
import { REG_1, REG_2, REG_4, REG_5, REG_7, REG_15 } from "../../constants.ts";
import { sx8, sx16 } from "../bits.ts";
import type { KCPU } from "../cpu.ts";
import { type OpHandler, type OpMap, unsupported } from "./table.ts";

type Size = 1 | 2 | 4;

function getMem(cpu: KCPU, size: Size, addr: number): number {
  return size === 1
    ? cpu.space.getU8(addr)
    : size === 2
      ? cpu.space.getU16(addr)
      : cpu.space.getU32(addr);
}

function setMem(cpu: KCPU, size: Size, addr: number, value: number): void {
  if (size === 1) cpu.space.setU8(addr, value);
  else if (size === 2) cpu.space.setU16(addr, value);
  else cpu.space.setU32(addr, value);
}

function getReg(cpu: KCPU, size: Size, off: number): number {
  return size === 1 ? cpu.getRegU8(off) : size === 2 ? cpu.getRegU16(off) : cpu.getRegU32(off);
}

function setReg(cpu: KCPU, size: Size, off: number, value: number): number {
  return size === 1
    ? cpu.setRegU8(off, value)
    : size === 2
      ? cpu.setRegU16(off, value)
      : cpu.setRegU32(off, value);
}

type Base = (cpu: KCPU) => number;
const base0: Base = (cpu) => cpu.kode;
const base1: Base = (cpu) => cpu.getRegU32(REG_1);
const base2: Base = (cpu) => cpu.getRegU32(REG_2);
const baseS: Base = (cpu) => cpu.kode + cpu.getRegU32(REG_4);

/** LD1/LD2/LDS d,d (and ST*): [base + GETREGD(WORD)]. */
const load = (size: Size, base: Base): OpHandler => {
  return (cpu, opcode) => {
    const addr = base(cpu) + cpu.getRegU32(cpu.space.getU16(cpu.pc));
    setReg(cpu, size, opcode & 0xff, getMem(cpu, size, addr));
    cpu.pc += 2;
  };
};

const store = (size: Size, base: Base): OpHandler => {
  return (cpu, opcode) => {
    const addr = base(cpu) + cpu.getRegU32(cpu.space.getU16(cpu.pc));
    setMem(cpu, size, addr, getReg(cpu, size, opcode & 0xff));
    cpu.pc += 2;
  };
};

/** LD0/LD1/LD2/LDS ...,=dval */
const loadD = (size: Size, base: Base): OpHandler => {
  return (cpu, opcode) => {
    const w = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    const addr = base(cpu) + cpu.getRegU32(w) + cpu.space.getU32(cpu.pc);
    setReg(cpu, size, opcode & 0xff, getMem(cpu, size, addr));
    cpu.pc += 4;
  };
};

/** ST0/ST1/ST2 ...,=dval */
const storeD = (size: Size, base: Base): OpHandler => {
  return (cpu, opcode) => {
    const w = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    const addr = base(cpu) + cpu.getRegU32(w) + cpu.space.getU32(cpu.pc);
    setMem(cpu, size, addr, getReg(cpu, size, opcode & 0xff));
    cpu.pc += 4;
  };
};

/** STS ...,=dval (dw is read and PC advanced before the store) */
const storeSD = (size: Size): OpHandler => {
  return (cpu, opcode) => {
    const w = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    const dw = cpu.space.getU32(cpu.pc);
    cpu.pc += 4;
    setMem(
      cpu,
      size,
      cpu.kode + cpu.getRegU32(REG_4) + cpu.getRegU32(w) + dw,
      getReg(cpu, size, opcode & 0xff),
    );
  };
};

/** PU0 b/w/d,d */
const push0 = (size: Size): OpHandler => {
  return (cpu, opcode) => {
    const w = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    setMem(cpu, size, cpu.kode + cpu.getRegU32(w), getReg(cpu, size, opcode & 0xff));
    cpu.setRegU32(w, cpu.getRegU32(w) + size);
  };
};

/** PO0 b/w/d,d */
const pop0 = (size: Size): OpHandler => {
  return (cpu, opcode) => {
    const w = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    cpu.setRegU32(w, cpu.getRegU32(w) - size);
    setReg(cpu, size, opcode & 0xff, getMem(cpu, size, cpu.kode + cpu.getRegU32(w)));
  };
};

const push0D = (size: Size): OpHandler => {
  return (cpu, opcode) => {
    const w = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    const dw = cpu.space.getU32(cpu.pc);
    cpu.pc += 4;
    setMem(cpu, size, cpu.kode + cpu.getRegU32(w) + dw, getReg(cpu, size, opcode & 0xff));
    cpu.setRegU32(w, cpu.getRegU32(w) + size);
  };
};

const pop0D = (size: Size): OpHandler => {
  return (cpu, opcode) => {
    const w = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    const dw = cpu.space.getU32(cpu.pc);
    cpu.pc += 4;
    cpu.setRegU32(w, cpu.getRegU32(w) - size);
    setReg(cpu, size, opcode & 0xff, getMem(cpu, size, cpu.kode + cpu.getRegU32(w) + dw));
  };
};

/** `(DWORD)((qw>>32)&0x80000000) | (DWORD)(qw & 1)` */
function qwResult(qw: bigint): number {
  return (Number((qw >> 32n) & 0x80000000n) | Number(qw & 1n)) >>> 0;
}

/** 0x56/0x57: memory ops and LEA/PEA (with the `goto leabreak` exits). */
function memOps(cpu: KCPU, opcode: number): void {
  const s = cpu.space;
  let w = s.getU16(cpu.pc); // reg/reg word (skipped back in the two cases where it isn't there)
  cpu.pc += 2;
  let dr = (opcode & 0x0180) >> 7; // chunk size: 0=byte, 1=word, 2=dword, 3=qword
  let b = 0;
  let w2 = 0;
  let dw2 = 0;
  let qw2 = 0n;
  let pMem = 0;
  const hi = (w >> 8) & 0xff;

  const fetch = (addr: number): void => {
    if (!dr) b = s.getU8(addr);
    else if (dr === 1) w2 = s.getU16(addr);
    else if (dr === 2) dw2 = s.getU32(addr);
    else qw2 = s.getU64(addr);
  };
  const fromReg = (off: number): void => {
    if (!dr) b = cpu.getRegU8(off);
    else if (dr === 1) w2 = cpu.getRegU16(off);
    else if (dr === 2) dw2 = cpu.getRegU32(off);
    else qw2 = cpu.getRegU64(off);
  };
  const imm = (): void => {
    if (!dr) b = s.getU16(cpu.pc) & 0xff;
    else if (dr === 1) w2 = s.getU16(cpu.pc);
    else if (dr === 2) {
      dw2 = s.getU32(cpu.pc);
      cpu.pc += 2;
    } else {
      qw2 = s.getU64(cpu.pc);
      cpu.pc += 6;
    }
    cpu.pc += 2;
  };

  switch (opcode & 0x000f) {
    case 0: // regl,[regh]
      fetch(cpu.kode + cpu.getRegU32(hi));
      w &= 0xff;
      break;
    case 1: // regl,[regh+off]
      fetch(cpu.kode + cpu.getRegU32(hi) + s.getU32(cpu.pc));
      cpu.pc += 4;
      w &= 0xff;
      break;
    case 2: // regl,[mem]
      fetch(cpu.kode + s.getU32(cpu.pc));
      cpu.pc += 4;
      w &= 0xff;
      break;
    case 3: {
      // regl,[mem+regh+off]
      const dw = s.getU32(cpu.pc);
      cpu.pc += 4;
      fetch(cpu.kode + dw + cpu.getRegU32(hi) + s.getU32(cpu.pc));
      cpu.pc += 4;
      w &= 0xff;
      break;
    }
    case 4: // regl,[regh+reg2]
      fetch(cpu.kode + cpu.getRegU32(hi) + cpu.getRegU32(s.getU16(cpu.pc)));
      cpu.pc += 2;
      w &= 0xff;
      break;
    case 5: // [regl],regh
      fromReg(hi);
      pMem = cpu.k(cpu.getRegU32(w & 0xff));
      break;
    case 6: // [regl],imm
      imm();
      pMem = cpu.k(cpu.getRegU32(w & 0xff));
      break;
    case 7: // [regl+off],regh
      fromReg(hi);
      pMem = cpu.k(cpu.getRegU32(w & 0xff) + s.getU32(cpu.pc));
      cpu.pc += 4;
      break;
    case 8: // [regl+off],imm
      pMem = cpu.k(cpu.getRegU32(w & 0xff) + s.getU32(cpu.pc));
      cpu.pc += 4;
      imm();
      break;
    case 9: // [mem],regh
      fromReg(w & 0xff);
      pMem = cpu.k(s.getU32(cpu.pc));
      cpu.pc += 4;
      break;
    case 10: // [mem],imm
      cpu.pc -= 2;
      pMem = cpu.k(s.getU32(cpu.pc));
      cpu.pc += 4;
      imm();
      break;
    case 11: // [mem+regl+off],regh
      fromReg(hi);
      pMem = cpu.k(cpu.getRegU32(w & 0xff) + s.getU32(cpu.pc));
      cpu.pc += 4;
      pMem = (pMem + s.getU32(cpu.pc)) >>> 0;
      cpu.pc += 4;
      break;
    case 12: {
      // [mem+regl+off],imm
      const dw = s.getU32(cpu.pc);
      cpu.pc += 4;
      pMem = cpu.k(dw + s.getU32(cpu.pc) + cpu.getRegU32(w & 0xff));
      cpu.pc += 4;
      imm();
      break;
    }
    case 13: // [regl+regh],reg2
      pMem = cpu.k(cpu.getRegU32(hi) + cpu.getRegU32(w & 0xff));
      fromReg(s.getU16(cpu.pc));
      cpu.pc += 2;
      break;
    case 14: // [regl+regh],imm
      pMem = cpu.k(cpu.getRegU32(hi) + cpu.getRegU32(w & 0xff));
      imm();
      break;
    case 15: // LEA / PEA
      if ((opcode & 0x0180) === 0) {
        // LEA
        switch (opcode & 0x0070) {
          case 0x0000:
            cpu.setRegU32(w & 0xff, cpu.getRegU32(hi));
            break;
          case 0x0010:
            cpu.setRegU32(w & 0xff, cpu.getRegU32(hi) + s.getU32(cpu.pc));
            cpu.pc += 4;
            break;
          case 0x0020:
            cpu.setRegU32(w & 0xff, s.getU32(cpu.pc));
            cpu.pc += 4;
            break;
          case 0x0030: {
            dw2 = s.getU32(cpu.pc);
            cpu.pc += 4;
            cpu.setRegU32(w & 0xff, cpu.getRegU32(hi) + dw2 + s.getU32(cpu.pc));
            cpu.pc += 4;
            break;
          }
          case 0x0040:
            cpu.setRegU32(w & 0xff, cpu.getRegU32(hi) + cpu.getRegU32(s.getU16(cpu.pc)));
            cpu.pc += 2;
            break;
          default: // unused
            break;
        }
        return; // goto leabreak
      } else if ((opcode & 0x0180) === 0x0080) {
        // PEA (push effective address onto the R7 stack)
        switch (opcode & 0x0070) {
          case 0x0000:
            cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 4);
            s.setU32(cpu.kode + cpu.getRegU32(REG_7), cpu.getRegU32(w));
            break;
          case 0x0010:
            cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 4);
            s.setU32(cpu.kode + cpu.getRegU32(REG_7), cpu.getRegU32(w) + s.getU32(cpu.pc));
            cpu.pc += 4;
            break;
          case 0x0020:
            cpu.pc -= 2; // put back "register" WORD
            cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 4);
            s.setU32(cpu.kode + cpu.getRegU32(REG_7), s.getU32(cpu.pc));
            cpu.pc += 4;
            break;
          case 0x0030: {
            cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 4);
            dw2 = s.getU32(cpu.pc);
            cpu.pc += 4;
            s.setU32(cpu.kode + cpu.getRegU32(REG_7), cpu.getRegU32(w) + dw2 + s.getU32(cpu.pc));
            cpu.pc += 4;
            break;
          }
          case 0x0040:
            cpu.setRegU32(REG_7, cpu.getRegU32(REG_7) - 4);
            s.setU32(cpu.kode + cpu.getRegU32(REG_7), cpu.getRegU32(w & 0xff) + cpu.getRegU32(hi));
            break;
          default: // unused
            break;
        }
        return; // goto leabreak
      }
      // reserved LEA variants fall out of the inner switch into the operation switch below
      break;
  }

  // w = target reg OR pMem = target memory; b/w2/dw2/qw2 = second arg
  dr = (opcode & 0x000f) > 4 ? 1 : 0; // 0 if reg target, non-0 if mem target
  const isMem = dr !== 0;
  const target = w;
  const rd8 = (): number => (isMem ? s.getU8(pMem) : cpu.getRegU8(target));
  const rd16 = (): number => (isMem ? s.getU16(pMem) : cpu.getRegU16(target));
  const rd32 = (): number => (isMem ? s.getU32(pMem) : cpu.getRegU32(target));
  const rd64 = (): bigint => (isMem ? s.getU64(pMem) : cpu.getRegU64(target));
  const wr8 = (v: number): void => {
    if (isMem) s.setU8(pMem, v);
    else cpu.setRegU8(target, v);
  };
  const wr16 = (v: number): void => {
    if (isMem) s.setU16(pMem, v);
    else cpu.setRegU16(target, v);
  };
  const wr32 = (v: number): void => {
    if (isMem) s.setU32(pMem, v);
    else cpu.setRegU32(target, v);
  };
  const wr64 = (v: bigint): void => {
    if (isMem) s.setU64(pMem, v);
    else cpu.setRegU64(target, v);
  };
  const signed = cpu.signedMath !== 0;
  let result: number;
  let qw: bigint;

  switch ((opcode >> 4) & 0x001f) {
    case 0: // BYTE LDM
      wr8(b);
      break;
    case 1: // BYTE ADD
      wr8(rd8() + b);
      break;
    case 2: // BYTE SUB
      result = signed ? (sx8(rd8()) - sx8(b)) >>> 0 : (rd8() - b) >>> 0;
      cpu.result = result;
      wr8(result);
      break;
    case 3: // BYTE CMP
      cpu.result = signed ? (sx8(rd8()) - sx8(b)) >>> 0 : (rd8() - b) >>> 0;
      break;
    case 4: // BYTE TST
      result = sx8(rd8() & b) >>> 0;
      cpu.result = (result | (result << 24)) >>> 0;
      break;
    case 5: // BYTE AND
      result = (sx8(rd8()) & sx8(b)) >>> 0;
      cpu.result = result;
      wr8(result);
      break;
    case 6: // BYTE OR
      wr8(rd8() | b);
      break;
    case 7: // BYTE XOR
      result = (sx8(rd8()) ^ sx8(b)) >>> 0;
      cpu.result = result;
      wr8(result);
      break;
    case 8: // WORD LDM
      wr16(w2);
      break;
    case 9: // WORD ADD
      wr16(rd16() + w2);
      break;
    case 10: // WORD SUB
      result = signed ? (sx16(rd16()) - sx16(w2)) >>> 0 : (rd16() - w2) >>> 0;
      cpu.result = result;
      wr16(result);
      break;
    case 11: // WORD CMP
      cpu.result = signed ? (sx16(rd16()) - sx16(w2)) >>> 0 : (rd16() - w2) >>> 0;
      break;
    case 12: // WORD TST (shifts by 24, as in the original)
      result = sx16(rd16() & w2) >>> 0;
      cpu.result = (result | (result << 24)) >>> 0;
      break;
    case 13: // WORD AND
      result = (sx16(rd16()) & sx16(w2)) >>> 0;
      cpu.result = result;
      wr16(result);
      break;
    case 14: // WORD OR
      wr16(rd16() | w2);
      break;
    case 15: // WORD XOR
      result = (sx16(rd16()) ^ sx16(w2)) >>> 0;
      cpu.result = result;
      wr16(result);
      break;
    case 16: // DWORD LDM
      wr32(dw2);
      break;
    case 17: // DWORD ADD
      result = (rd32() + dw2) >>> 0;
      cpu.result = result;
      wr32(result);
      break;
    case 18: // DWORD SUB (signed and unsigned give the same bits)
      result = (rd32() - dw2) >>> 0;
      cpu.result = result;
      wr32(result);
      break;
    case 19: // DWORD CMP
      cpu.result = (rd32() - dw2) >>> 0;
      break;
    case 20: // DWORD TST
      cpu.result = (rd32() & dw2) >>> 0;
      break;
    case 21: // DWORD AND
      result = (rd32() & dw2) >>> 0;
      cpu.result = result;
      wr32(result);
      break;
    case 22: // DWORD OR
      result = (rd32() | dw2) >>> 0;
      cpu.result = result;
      wr32(result);
      break;
    case 23: // DWORD XOR
      result = (rd32() ^ dw2) >>> 0;
      cpu.result = result;
      wr32(result);
      break;
    case 24: // QWORD LDM
      wr64(qw2);
      break;
    case 25: // QWORD ADD
      qw = BigInt.asUintN(64, rd64() + qw2);
      wr64(qw);
      cpu.result = qwResult(qw);
      break;
    case 26: // QWORD SUB (signed and unsigned give the same bits)
      qw = BigInt.asUintN(64, rd64() - qw2);
      wr64(qw);
      cpu.result = qwResult(qw);
      break;
    case 27: // QWORD CMP
      qw = BigInt.asUintN(64, rd64() - qw2);
      cpu.result = qwResult(qw);
      break;
    case 28: // QWORD TST
      qw = rd64() & qw2;
      cpu.result = qwResult(qw);
      break;
    case 29: // QWORD AND (a register target only receives the low DWORD, as in the original)
      qw = rd64() & qw2;
      if (isMem) s.setU64(pMem, qw);
      else cpu.setRegU32(target, Number(BigInt.asUintN(32, qw)));
      cpu.result = qwResult(qw);
      break;
    case 30: // QWORD OR
      qw = rd64() | qw2;
      wr64(qw);
      cpu.result = qwResult(qw);
      break;
    case 31: // QWORD XOR
      qw = rd64() ^ qw2;
      wr64(qw);
      cpu.result = qwResult(qw);
      break;
  }
}

/** Throws (like a fault) when `Kregs+off .. +len` is outside the 256 register bytes. */
function checkRegRange(off: number, len: number): void {
  if (len < 0 || off + len > 256) throw new RangeError(`register block ${off}+${len} out of range`);
}

export const main40to7f: OpMap = {
  0x40: load(4, base2), // LD2 d,d
  0x41: load(1, baseS), // LDS b,d
  0x42: load(2, baseS), // LDS w,d
  0x43: load(4, baseS), // LDS d,d
  0x44: store(1, base0), // ST0 b,d
  0x45: store(2, base0), // ST0 w,d
  0x46: store(4, base0), // ST0 d,d
  0x47: store(1, base1), // ST1 b,d
  0x48: store(2, base1), // ST1 w,d
  0x49: store(4, base1), // ST1 d,d
  0x4a: store(1, base2), // ST2 b,d
  0x4b: store(2, base2), // ST2 w,d
  0x4c: store(4, base2), // ST2 d,d
  0x4d: store(1, baseS), // STS b,d
  0x4e: store(2, baseS), // STS w,d
  0x4f: store(4, baseS), // STS d,d
  0x50: push0(1), // PU0 b,d
  0x51: push0(2), // PU0 w,d
  0x52: push0(4), // PU0 d,d
  0x53: pop0(1), // PO0 b,d
  0x54: pop0(2), // PO0 w,d
  0x55: pop0(4), // PO0 d,d
  0x56: memOps,
  0x57: memOps,
  0x58: loadD(1, base0), // LD0 b,d,=dval
  0x59: loadD(2, base0),
  0x5a: loadD(4, base0),
  0x5b: loadD(1, base1), // LD1
  0x5c: loadD(2, base1),
  0x5d: loadD(4, base1),
  0x5e: loadD(1, base2), // LD2
  0x5f: loadD(2, base2),
  0x60: loadD(4, base2),
  0x61: loadD(1, baseS), // LDS
  0x62: loadD(2, baseS),
  0x63: loadD(4, baseS),
  0x64: storeD(1, base0), // ST0
  0x65: storeD(2, base0),
  0x66: storeD(4, base0),
  0x67: storeD(1, base1), // ST1
  0x68: storeD(2, base1),
  0x69: storeD(4, base1),
  0x6a: storeD(1, base2), // ST2
  0x6b: storeD(2, base2),
  0x6c: storeD(4, base2),
  0x6d: storeSD(1), // STS
  0x6e: storeSD(2),
  0x6f: storeSD(4),
  0x70: push0D(1), // PU0 ...,=dval
  0x71: push0D(2),
  0x72: push0D(4),
  0x73: pop0D(1), // PO0 ...,=dval
  0x74: pop0D(2),
  0x75: pop0D(4),
  0x76: (cpu, opcode) => {
    // LSA d,=dval
    cpu.setRegU32(opcode & 0xff, cpu.getRegU32(REG_4) + sx16(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x77: (cpu, opcode) => {
    // B2I r,r (byte-2-index: dst-cnt-reg, src-bit-test-reg)
    const dr = opcode & 0xff;
    const w = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    let dw: number;
    if (w < 0x80) dw = cpu.getRegU32(w);
    else if (w < 0xe0) dw = cpu.getRegU16(w);
    else dw = cpu.getRegU8(w);
    let result: number;
    if (dw) {
      result = 0;
      while (!(dw & 1)) {
        result++;
        dw >>>= 1;
      }
    } else result = 0xffffffff;
    cpu.result = result;
    if (dr < 0x80) cpu.setRegU32(dr, result);
    else if (dr < 0xe0) cpu.setRegU16(dr, result);
    else cpu.setRegU8(dr, result);
  },
  0x78: (cpu, opcode) => {
    // CLR b,b
    const dr = opcode & 0xff;
    const len = cpu.space.getU16(cpu.pc) + 1 - dr;
    checkRegRange(dr, len);
    cpu.regBytes.fill(0, dr, dr + len);
    cpu.pc += 2;
  },
  0x79: (cpu, opcode) => {
    // PUR b,b
    const dr = opcode & 0xff;
    const w = (cpu.space.getU16(cpu.pc) + 1 - dr) & 0xffff;
    cpu.pc += 2;
    const dw = cpu.getRegU32(REG_5);
    checkRegRange(dr, w);
    for (let i = 0; i < w; i++) cpu.space.setU8(cpu.kode + dw + i, cpu.regBytes[dr + i] ?? 0);
    cpu.setRegU32(REG_5, dw + w);
  },
  0x7a: (cpu, opcode) => {
    // POR b,b
    const dr = opcode & 0xff;
    const w = (cpu.space.getU16(cpu.pc) + 1 - dr) & 0xffff;
    cpu.pc += 2;
    const dw = (cpu.getRegU32(REG_5) - w) >>> 0;
    cpu.setRegU32(REG_5, dw);
    checkRegRange(dr, w);
    for (let i = 0; i < w; i++) cpu.regBytes[dr + i] = cpu.space.getU8(cpu.kode + dw + i);
  },
  0x7b: unsupported, // "unused" in C, a no-op there; see UnsupportedOpcode
  0x7c: (cpu) => {
    // unused (C computes pMem = pKode + R15, which has no visible effect)
    cpu.getRegU32(REG_15);
  },
  0x7d: (cpu, opcode) => {
    // SAF b
    const result = cpu.result;
    let dw = result & 1;
    if (result === 0) dw |= 2;
    if (result & 0x80000000) dw |= 4;
    if (cpu.signedMath) dw |= 8;
    cpu.setRegU8(opcode & 0xff, dw);
  },
  0x7e: (cpu, opcode) => {
    // REF b
    const b = cpu.getRegU8(opcode & 0xff);
    let result = (~b & 2) | (b & 1);
    if (b & 4) result |= 0x80000000;
    cpu.result = result >>> 0;
    cpu.signedMath = b & 8 ? 1 : 0;
  },
  0x7f: (cpu, opcode) => {
    // RET b,=0
    cpu.setRegU32(REG_5, cpu.getRegU32(REG_5) - 4); // pop return address
    cpu.pc = cpu.k(cpu.space.getU32(cpu.kode + cpu.getRegU32(REG_5)));
    cpu.result = cpu.setRegU8(opcode & 0xff, 0);
  },
};
