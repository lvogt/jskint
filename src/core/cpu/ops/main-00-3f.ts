// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// Main opcodes 0x00-0x3F: shifts/rotates, register arithmetic/logic, CMP/TST, XCH, LDR/LDE,
// ABIT, LD0/LD1/LD2. Literal port of the corresponding ExecKE() cases (KINT 5.0).
import { REG_1, REG_2, REG_96 } from "../../constants.ts";
import { sx8, sx16 } from "../bits.ts";
import { idiv, imod } from "../fault.ts";
import type { OpHandler, OpMap } from "./table.ts";

const nop: OpHandler = () => undefined;

export const main00to3f: OpMap = {
  0x00: nop, // unused
  0x01: nop, // unused
  0x02: nop, // unused

  0x03: (cpu, opcode) => {
    // SHL b,b
    const dr = opcode & 0xff;
    const n = cpu.getRegU8(cpu.space.getU16(cpu.pc)) & 0x07;
    let result = cpu.setRegU8(dr, cpu.getRegU8(dr) << n);
    cpu.pc += 2;
    result = (result | (result << 24)) >>> 0;
    cpu.result = result;
  },
  0x04: (cpu, opcode) => {
    // SHL w,b
    const dr = opcode & 0xff;
    const n = cpu.getRegU8(cpu.space.getU16(cpu.pc)) & 0x0f;
    let result = cpu.setRegU16(dr, cpu.getRegU16(dr) << n);
    cpu.pc += 2;
    result = (result | (result << 16)) >>> 0;
    cpu.result = result;
  },
  0x05: (cpu, opcode) => {
    // SHL d,b
    const dr = opcode & 0xff;
    const n = cpu.getRegU8(cpu.space.getU16(cpu.pc)) & 0x1f;
    cpu.result = cpu.setRegU32(dr, cpu.getRegU32(dr) << n);
    cpu.pc += 2;
  },
  0x06: (cpu, opcode) => {
    // SHR b,b
    const dr = opcode & 0xff;
    const n = cpu.getRegU8(cpu.space.getU16(cpu.pc)) & 0x07;
    const value = cpu.signedMath ? cpu.getReg8(dr) >> n : cpu.getRegU8(dr) >> n;
    let result = sx8(cpu.setRegU8(dr, value)) >>> 0;
    cpu.pc += 2;
    result = (result | (result << 24)) >>> 0;
    cpu.result = result;
  },
  0x07: (cpu, opcode) => {
    // SHR w,b
    const dr = opcode & 0xff;
    const n = cpu.getRegU8(cpu.space.getU16(cpu.pc)) & 0x0f;
    const value = cpu.signedMath ? cpu.getReg16(dr) >> n : cpu.getRegU16(dr) >> n;
    let result = sx16(cpu.setRegU16(dr, value)) >>> 0;
    cpu.pc += 2;
    result = (result | (result << 16)) >>> 0;
    cpu.result = result;
  },
  0x08: (cpu, opcode) => {
    // SHR d,b
    const dr = opcode & 0xff;
    const n = cpu.getRegU8(cpu.space.getU16(cpu.pc)) & 0x1f;
    const value = cpu.signedMath ? cpu.getReg32(dr) >> n : cpu.getRegU32(dr) >>> n;
    cpu.result = cpu.setRegU32(dr, value);
    cpu.pc += 2;
  },
  0x09: (cpu, opcode) => {
    // ROL b,b
    const dr = opcode & 0xff;
    let w = cpu.getRegU8(cpu.space.getU16(cpu.pc)) & 0x07;
    cpu.pc += 2;
    let b = cpu.getRegU8(dr);
    while (w--) {
      b = b & 0x80 ? ((b << 1) | 1) & 0xff : (b << 1) & 0xff;
    }
    let result = sx8(cpu.setRegU8(dr, b)) >>> 0;
    result = (result | (result << 24)) >>> 0;
    cpu.result = result;
  },
  0x0a: (cpu, opcode) => {
    // ROL w,b
    const dr = opcode & 0xff;
    let b = cpu.getRegU8(cpu.space.getU16(cpu.pc)) & 0x1f;
    cpu.pc += 2;
    let w = cpu.getRegU16(dr);
    while (b--) {
      w = w & 0x8000 ? ((w << 1) | 1) & 0xffff : (w << 1) & 0xffff;
    }
    let result = sx16(cpu.setRegU16(dr, w)) >>> 0;
    result = (result | (result << 16)) >>> 0;
    cpu.result = result;
  },
  0x0b: (cpu, opcode) => {
    // ROL d,b
    const dr = opcode & 0xff;
    let dw = cpu.getRegU32(dr);
    let w = cpu.getRegU8(cpu.space.getU16(cpu.pc)) & 0x1f;
    cpu.pc += 2;
    while (w--) {
      const dw2 = dw;
      dw = (dw << 1) >>> 0;
      if (dw2 & 0x80000000) dw = (dw | 1) >>> 0;
    }
    cpu.result = cpu.setRegU32(dr, dw);
  },
  0x0c: (cpu, opcode) => {
    // ROR b,b
    const dr = opcode & 0xff;
    let w = cpu.getRegU8(cpu.space.getU16(cpu.pc)) & 0x07;
    cpu.pc += 2;
    let b = cpu.getRegU8(dr);
    while (w--) {
      b = b & 1 ? (b >> 1) | 0x80 : b >> 1;
    }
    let result = sx8(cpu.setRegU8(dr, b)) >>> 0;
    result = (result | (result << 24)) >>> 0;
    cpu.result = result;
  },
  0x0d: (cpu, opcode) => {
    // ROR w,b
    const dr = opcode & 0xff;
    let b = cpu.getRegU8(cpu.space.getU16(cpu.pc)) & 0x1f;
    cpu.pc += 2;
    let w = cpu.getRegU16(dr);
    while (b--) {
      w = w & 1 ? (w >> 1) | 0x8000 : w >> 1;
    }
    let result = sx16(cpu.setRegU16(dr, w)) >>> 0;
    result = (result | (result << 16)) >>> 0;
    cpu.result = result;
  },
  0x0e: (cpu, opcode) => {
    // ROR d,b
    const dr = opcode & 0xff;
    let dw = cpu.getRegU32(dr);
    let w = cpu.getRegU8(cpu.space.getU16(cpu.pc)) & 0x1f;
    cpu.pc += 2;
    while (w--) {
      const dw2 = dw;
      dw = dw >>> 1;
      if (dw2 & 1) dw = (dw | 0x80000000) >>> 0;
    }
    cpu.result = cpu.setRegU32(dr, dw);
  },
  0x0f: (cpu, opcode) => {
    // ADD b,b
    const dr = opcode & 0xff;
    cpu.setRegU8(dr, cpu.getRegU8(dr) + cpu.getRegU8(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x10: (cpu, opcode) => {
    // ADD w,w
    const dr = opcode & 0xff;
    cpu.setRegU16(dr, cpu.getRegU16(dr) + cpu.getRegU16(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x11: (cpu, opcode) => {
    // ADD d,d
    const dr = opcode & 0xff;
    cpu.setRegU32(dr, cpu.getRegU32(dr) + cpu.getRegU32(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x12: (cpu, opcode) => {
    // SUB b,b
    const dr = opcode & 0xff;
    const src = cpu.space.getU16(cpu.pc);
    const result = cpu.signedMath
      ? (cpu.getReg8(dr) - cpu.getReg8(src)) >>> 0
      : (cpu.getRegU8(dr) - cpu.getRegU8(src)) >>> 0;
    cpu.result = result;
    cpu.pc += 2;
    cpu.setRegU8(dr, result);
  },
  0x13: (cpu, opcode) => {
    // SUB w,w
    const dr = opcode & 0xff;
    const src = cpu.space.getU16(cpu.pc);
    const result = cpu.signedMath
      ? (cpu.getReg16(dr) - cpu.getReg16(src)) >>> 0
      : (cpu.getRegU16(dr) - cpu.getRegU16(src)) >>> 0;
    cpu.result = result;
    cpu.pc += 2;
    cpu.setRegU16(dr, result);
  },
  0x14: (cpu, opcode) => {
    // SUB d,d (signed and unsigned give the same bits)
    const dr = opcode & 0xff;
    cpu.result = cpu.setRegU32(dr, cpu.getRegU32(dr) - cpu.getRegU32(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x15: (cpu, opcode) => {
    // MUL b,b
    const dr = opcode & 0xff;
    cpu.setRegU8(dr, cpu.getRegU8(dr) * cpu.getRegU8(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x16: (cpu, opcode) => {
    // MUL w,w
    const dr = opcode & 0xff;
    cpu.setRegU16(dr, Math.imul(cpu.getRegU16(dr), cpu.getRegU16(cpu.space.getU16(cpu.pc))));
    cpu.pc += 2;
  },
  0x17: (cpu, opcode) => {
    // MUL d,d
    const dr = opcode & 0xff;
    cpu.setRegU32(dr, Math.imul(cpu.getRegU32(dr), cpu.getRegU32(cpu.space.getU16(cpu.pc))));
    cpu.pc += 2;
  },
  0x18: (cpu, opcode) => {
    // DIV b,b
    const dr = opcode & 0xff;
    const src = cpu.space.getU16(cpu.pc);
    cpu.setRegU8(
      dr,
      cpu.signedMath
        ? idiv(cpu.getReg8(dr), cpu.getReg8(src))
        : idiv(cpu.getRegU8(dr), cpu.getRegU8(src)),
    );
    cpu.pc += 2;
  },
  0x19: (cpu, opcode) => {
    // DIV w,w
    const dr = opcode & 0xff;
    const src = cpu.space.getU16(cpu.pc);
    cpu.setRegU16(
      dr,
      cpu.signedMath
        ? idiv(cpu.getReg16(dr), cpu.getReg16(src))
        : idiv(cpu.getRegU16(dr), cpu.getRegU16(src)),
    );
    cpu.pc += 2;
  },
  0x1a: (cpu, opcode) => {
    // DIV d,d
    const dr = opcode & 0xff;
    const src = cpu.space.getU16(cpu.pc);
    cpu.setRegU32(
      dr,
      cpu.signedMath
        ? idiv(cpu.getReg32(dr), cpu.getReg32(src))
        : idiv(cpu.getRegU32(dr), cpu.getRegU32(src)),
    );
    cpu.pc += 2;
  },
  0x1b: (cpu, opcode) => {
    // MOD b,b
    const dr = opcode & 0xff;
    const src = cpu.space.getU16(cpu.pc);
    cpu.setRegU8(
      dr,
      cpu.signedMath
        ? imod(cpu.getReg8(dr), cpu.getReg8(src))
        : imod(cpu.getRegU8(dr), cpu.getRegU8(src)),
    );
    cpu.pc += 2;
  },
  0x1c: (cpu, opcode) => {
    // MOD w,w
    const dr = opcode & 0xff;
    const src = cpu.space.getU16(cpu.pc);
    cpu.setRegU16(
      dr,
      cpu.signedMath
        ? imod(cpu.getReg16(dr), cpu.getReg16(src))
        : imod(cpu.getRegU16(dr), cpu.getRegU16(src)),
    );
    cpu.pc += 2;
  },
  0x1d: (cpu, opcode) => {
    // MOD d,d
    const dr = opcode & 0xff;
    const src = cpu.space.getU16(cpu.pc);
    cpu.setRegU32(
      dr,
      cpu.signedMath
        ? imod(cpu.getReg32(dr), cpu.getReg32(src))
        : imod(cpu.getRegU32(dr), cpu.getRegU32(src)),
    );
    cpu.pc += 2;
  },
  0x1e: (cpu, opcode) => {
    // OR b,b
    const dr = opcode & 0xff;
    cpu.setRegU8(dr, cpu.getRegU8(dr) | cpu.getRegU8(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x1f: (cpu, opcode) => {
    // OR w,w
    const dr = opcode & 0xff;
    cpu.setRegU16(dr, cpu.getRegU16(dr) | cpu.getRegU16(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x20: (cpu, opcode) => {
    // OR d,d
    const dr = opcode & 0xff;
    cpu.setRegU32(dr, cpu.getRegU32(dr) | cpu.getRegU32(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x21: (cpu, opcode) => {
    // AND b,b
    const dr = opcode & 0xff;
    const result = (cpu.getReg8(dr) & cpu.getReg8(cpu.space.getU16(cpu.pc))) >>> 0;
    cpu.result = result;
    cpu.pc += 2;
    cpu.setRegU8(dr, result);
  },
  0x22: (cpu, opcode) => {
    // AND w,w
    const dr = opcode & 0xff;
    const result = (cpu.getReg16(dr) & cpu.getReg16(cpu.space.getU16(cpu.pc))) >>> 0;
    cpu.result = result;
    cpu.pc += 2;
    cpu.setRegU16(dr, result);
  },
  0x23: (cpu, opcode) => {
    // AND d,d
    const dr = opcode & 0xff;
    cpu.result = cpu.setRegU32(dr, cpu.getRegU32(dr) & cpu.getRegU32(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x24: (cpu, opcode) => {
    // XOR b,b
    const dr = opcode & 0xff;
    let result =
      sx8(cpu.setRegU8(dr, cpu.getRegU8(dr) ^ cpu.getRegU8(cpu.space.getU16(cpu.pc)))) >>> 0;
    cpu.pc += 2;
    result = (result | (result << 24)) >>> 0;
    cpu.result = result;
  },
  0x25: (cpu, opcode) => {
    // XOR w,w
    const dr = opcode & 0xff;
    let result =
      sx16(cpu.setRegU16(dr, cpu.getRegU16(dr) ^ cpu.getRegU16(cpu.space.getU16(cpu.pc)))) >>> 0;
    cpu.pc += 2;
    result = (result | (result << 16)) >>> 0;
    cpu.result = result;
  },
  0x26: (cpu, opcode) => {
    // XOR d,d
    const dr = opcode & 0xff;
    cpu.result = cpu.setRegU32(dr, cpu.getRegU32(dr) ^ cpu.getRegU32(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x27: (cpu, opcode) => {
    // CMP b,b (the unsigned variant sign-extends too, see the C cast chain)
    cpu.result = (cpu.getReg8(opcode & 0xff) - cpu.getReg8(cpu.space.getU16(cpu.pc))) >>> 0;
    cpu.pc += 2;
  },
  0x28: (cpu, opcode) => {
    // CMP w,w
    const src = cpu.space.getU16(cpu.pc);
    cpu.result = cpu.signedMath
      ? (cpu.getReg16(opcode & 0xff) - cpu.getReg16(src)) >>> 0
      : (cpu.getRegU16(opcode & 0xff) - cpu.getRegU16(src)) >>> 0;
    cpu.pc += 2;
  },
  0x29: (cpu, opcode) => {
    // CMP d,d (signed and unsigned give the same bits)
    cpu.result = (cpu.getRegU32(opcode & 0xff) - cpu.getRegU32(cpu.space.getU16(cpu.pc))) >>> 0;
    cpu.pc += 2;
  },
  0x2a: (cpu, opcode) => {
    // TST b,b
    let result = sx8(cpu.getRegU8(opcode & 0xff) & cpu.getRegU8(cpu.space.getU16(cpu.pc))) >>> 0;
    cpu.pc += 2;
    result = (result | (result << 24)) >>> 0;
    cpu.result = result;
  },
  0x2b: (cpu, opcode) => {
    // TST w,w
    let result = sx16(cpu.getRegU16(opcode & 0xff) & cpu.getRegU16(cpu.space.getU16(cpu.pc))) >>> 0;
    cpu.pc += 2;
    result = (result | (result << 16)) >>> 0;
    cpu.result = result;
  },
  0x2c: (cpu, opcode) => {
    // TST d,d
    cpu.result = (cpu.getRegU32(opcode & 0xff) & cpu.getRegU32(cpu.space.getU16(cpu.pc))) >>> 0;
    cpu.pc += 2;
  },
  0x2d: (cpu, opcode) => {
    // XCH b,b
    const dr = opcode & 0xff;
    const b = cpu.getRegU8(dr);
    const w = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    cpu.setRegU8(dr, cpu.getRegU8(w));
    cpu.setRegU8(w, b);
  },
  0x2e: (cpu, opcode) => {
    // XCH w,w
    const dr = opcode & 0xff;
    const w2 = cpu.getRegU16(dr);
    const w = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    cpu.setRegU16(dr, cpu.getRegU16(w));
    cpu.setRegU16(w, w2);
  },
  0x2f: (cpu, opcode) => {
    // XCH d,d
    const dr = opcode & 0xff;
    const dw = cpu.getRegU32(dr);
    const w = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    cpu.setRegU32(dr, cpu.getRegU32(w));
    cpu.setRegU32(w, dw);
  },
  0x30: (cpu, opcode) => {
    // LDR b,b
    cpu.setRegU8(opcode & 0xff, cpu.getRegU8(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x31: (cpu, opcode) => {
    // LDR w,w
    cpu.setRegU16(opcode & 0xff, cpu.getRegU16(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x32: (cpu, opcode) => {
    // LDR d,d
    cpu.setRegU32(opcode & 0xff, cpu.getRegU32(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x33: (cpu, opcode) => {
    // LDE d,b
    cpu.setRegU32(opcode & 0xff, cpu.getRegU8(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x34: (cpu, opcode) => {
    // LDE d,w
    cpu.setRegU32(opcode & 0xff, cpu.getRegU16(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x35: (cpu, opcode) => {
    // LDE w,b
    cpu.setRegU16(opcode & 0xff, cpu.getRegU8(cpu.space.getU16(cpu.pc)));
    cpu.pc += 2;
  },
  0x36: (cpu, opcode) => {
    // ABIT w,b (note: PC only advances when dr <= REG_96, as in the original)
    const dr = opcode & 0xff;
    if (dr <= REG_96) {
      let w2 = cpu.space.getU16(cpu.pc);
      cpu.pc += 2;
      for (let w = cpu.getRegU16(dr); w; w >>= 1, w2 = (w2 + 1) & 0xffff) {
        if (w & 1) cpu.setRegU8(w2, 1 + cpu.getRegU8(w2));
      }
    }
  },
  0x37: (cpu, opcode) => {
    // ABIT b,b
    let w2 = cpu.space.getU16(cpu.pc);
    cpu.pc += 2;
    for (let b = cpu.getRegU8(opcode & 0xff); b; b >>= 1, w2 = (w2 + 1) & 0xffff) {
      if (b & 1) cpu.setRegU8(w2, 1 + cpu.getRegU8(w2));
    }
  },
  0x38: (cpu, opcode) => {
    // LD0 b,d
    cpu.setRegU8(opcode & 0xff, cpu.space.getU8(cpu.k(cpu.getRegU32(cpu.space.getU16(cpu.pc)))));
    cpu.pc += 2;
  },
  0x39: (cpu, opcode) => {
    // LD0 w,d
    cpu.setRegU16(opcode & 0xff, cpu.space.getU16(cpu.k(cpu.getRegU32(cpu.space.getU16(cpu.pc)))));
    cpu.pc += 2;
  },
  0x3a: (cpu, opcode) => {
    // LD0 d,d
    cpu.setRegU32(opcode & 0xff, cpu.space.getU32(cpu.k(cpu.getRegU32(cpu.space.getU16(cpu.pc)))));
    cpu.pc += 2;
  },
  0x3b: (cpu, opcode) => {
    // LD1 b,d
    cpu.setRegU8(
      opcode & 0xff,
      cpu.space.getU8(cpu.getRegU32(REG_1) + cpu.getRegU32(cpu.space.getU16(cpu.pc))),
    );
    cpu.pc += 2;
  },
  0x3c: (cpu, opcode) => {
    // LD1 w,d
    cpu.setRegU16(
      opcode & 0xff,
      cpu.space.getU16(cpu.getRegU32(REG_1) + cpu.getRegU32(cpu.space.getU16(cpu.pc))),
    );
    cpu.pc += 2;
  },
  0x3d: (cpu, opcode) => {
    // LD1 d,d
    cpu.setRegU32(
      opcode & 0xff,
      cpu.space.getU32(cpu.getRegU32(REG_1) + cpu.getRegU32(cpu.space.getU16(cpu.pc))),
    );
    cpu.pc += 2;
  },
  0x3e: (cpu, opcode) => {
    // LD2 b,d
    cpu.setRegU8(
      opcode & 0xff,
      cpu.space.getU8(cpu.getRegU32(REG_2) + cpu.getRegU32(cpu.space.getU16(cpu.pc))),
    );
    cpu.pc += 2;
  },
  0x3f: (cpu, opcode) => {
    // LD2 w,d
    cpu.setRegU16(
      opcode & 0xff,
      cpu.space.getU16(cpu.getRegU32(REG_2) + cpu.getRegU32(cpu.space.getU16(cpu.pc))),
    );
    cpu.pc += 2;
  },
};
