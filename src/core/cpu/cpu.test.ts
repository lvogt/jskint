// exec() nesting (SYS_MSGKE runs another .KE from inside a SysFunc), which the differential
// tests cannot reach: the reference harness has a single .KE.
import { describe, expect, it } from "vitest";

import { AddressSpace, MemoryFault } from "../address-space.ts";
import { KHDR_MAJOR_INTERP_REV, REG_3, REG_5, REG_39 } from "../constants.ts";
import { KE } from "../ke.ts";
import { KMemory } from "../memory.ts";
import { KCPU } from "./cpu.ts";
import { DivideFault, UnsupportedOpcode } from "./fault.ts";

const SYSFUNC = 0xfa10;
const TERM = 0xfe02;
const HALT = 0xfe03;
const NOP = 0xfe01;

function makeKE(space: AddressSpace, name: string, code: number[]): KE {
  const mem = new KMemory(0x100);
  code.forEach((w, i) => {
    mem.view.setUint16(0x20 + 2 * i, w, true);
  });
  const ke = new KE({ name, mem, reqMajor: 5, reqMinor: 0, codeSize: 0x100, stackBase: 0 });
  ke.base = space.map(mem);
  return ke;
}

function setup(innerCode: number[]) {
  const space = new AddressSpace();
  const cpu = new KCPU(space);
  const outer = makeKE(space, "main.ke", [SYSFUNC, NOP, NOP, HALT]);
  const inner = makeKE(space, "other.ke", innerCode);
  cpu.mainKE = outer;
  const seen: { ke: KE | undefined; steps: number }[] = [];
  cpu.sysFunc = (c) => {
    // what KEmsg does before ExecKE: the event's PC into R3
    c.setRegU32(REG_3, 0x20);
    c.exec(inner);
    seen.push({ ke: c.ke, steps: c.steps });
  };
  cpu.setRegU32(REG_3, 0x20);
  return { cpu, outer, inner, seen };
}

describe("nested exec (C: ExecKE with a global PC)", () => {
  it("restores the caller's .KE but continues at the inner .KE's final instruction", () => {
    const { cpu, outer, inner, seen } = setup([NOP, HALT]);
    const innerHalt = inner.base + 0x22;
    cpu.setRegU32(REG_39, 0);
    cpu.exec(outer);
    expect(seen).toEqual([{ ke: outer, steps: 1 }]);
    // the outer run executed the inner HALT (not its own NOPs and HALT): R3 is that
    // address relative to the outer code block, as in C
    expect(cpu.getRegU32(REG_3)).toBe((innerHalt - outer.base) >>> 0);
    expect(cpu.steps).toBe(2);
    expect(cpu.halted).toBe(true);
    expect(cpu.ke).toBe(outer);
    expect(cpu.kode).toBe(outer.base);
  });

  it("re-executes an inner TERM in the main .KE's context, which kills the program", () => {
    const { cpu, outer } = setup([TERM]);
    cpu.exec(outer);
    expect(cpu.killPgm & 1).toBe(1); // the inner TERM alone would not (not the main .KE)
  });
});

describe("integer divide errors (C: x86 #DE, the original crashes)", () => {
  const DIV_DD = 0x1a20; // DIV R8,R12 (operands are register byte offsets: Rn at 4n)
  const MOD_DD = 0x1d20; // MOD R8,R12
  const R8 = 0x20;
  const R12 = 0x30;

  function run(op: number, r8: number, r12: number, signed: boolean): KCPU {
    const space = new AddressSpace();
    const cpu = new KCPU(space);
    const ke = makeKE(space, "main.ke", [op, R12, HALT]);
    cpu.mainKE = ke;
    cpu.signedMath = signed ? 1 : 0;
    cpu.setRegU32(R8, r8);
    cpu.setRegU32(R12, r12);
    cpu.setRegU32(REG_3, 0x20);
    cpu.exec(ke);
    return cpu;
  }

  it("faults on division by zero and signed INT_MIN / -1, with R3 at the instruction", () => {
    for (const [op, r8, r12, signed] of [
      [DIV_DD, 10, 0, false],
      [MOD_DD, 10, 0, true],
      [DIV_DD, 0x80000000, 0xffffffff, true],
      [MOD_DD, 0x80000000, 0xffffffff, true],
    ] as const) {
      expect(() => run(op, r8, r12, signed)).toThrow(DivideFault);
    }
    const space = new AddressSpace();
    const cpu = new KCPU(space);
    const ke = makeKE(space, "main.ke", [DIV_DD, R12, HALT]);
    cpu.setRegU32(REG_3, 0x20);
    expect(() => cpu.exec(ke)).toThrow(DivideFault); // R8 = R12 = 0
    expect(cpu.getRegU32(REG_3)).toBe(0x20);
  });

  it("divides INT_MIN by -1 as unsigned numbers without a fault", () => {
    expect(run(DIV_DD, 0x80000000, 0xffffffff, false).getRegU32(R8)).toBe(0);
    expect(run(MOD_DD, 0x80000000, 0xffffffff, false).getRegU32(R8)).toBe(0x80000000);
  });
});

describe("instructions the source does not define", () => {
  function run(code: number[]): KCPU {
    const space = new AddressSpace();
    const cpu = new KCPU(space);
    const ke = makeKE(space, "main.ke", code);
    cpu.mainKE = ke;
    cpu.setRegU32(REG_3, 0x20);
    cpu.exec(ke);
    return cpu;
  }

  it("stops on 0x7B and on 0xFE/0xFF sub-ops without a case", () => {
    for (const op of [0x7b02, 0xfe08, 0xffff]) {
      expect(() => run([NOP, op, HALT])).toThrow(UnsupportedOpcode);
      expect(() => run([NOP, op, HALT])).toThrow(
        expect.objectContaining({ opcode: op }) as UnsupportedOpcode,
      );
    }
  });

  it("runs the cases C leaves empty as no-ops", () => {
    for (const op of [0x0000, 0x0102, 0x0210, 0x7c00]) {
      expect(run([op, HALT]).halted, `0x${op.toString(16)}`).toBe(true);
    }
    for (const op of [0x565f, 0x56ef]) {
      // LEA / PEA with addressing modes 5-7: the register word is read, nothing else
      expect(run([op, 0x0000, HALT]).halted, `0x${op.toString(16)}`).toBe(true);
    }
  });
});

describe("float stack of a .KE too small to hold it", () => {
  it("faults before moving any slot", () => {
    const space = new AddressSpace();
    const cpu = new KCPU(space);
    const mem = new KMemory(48); // float stack slots are at 20..51
    mem.bytes.fill(0x11, 20, 32);
    mem.view.setUint16(0x20, 0xfe8e, true); // I2F R0: pushes the float stack
    mem.view.setUint16(0x22, 0, true);
    const ke = new KE({
      name: "tiny.ke",
      mem,
      reqMajor: 5,
      reqMinor: 0,
      codeSize: 48,
      stackBase: 0,
    });
    ke.base = space.map(mem);
    cpu.setRegU32(REG_3, 0x20);
    expect(() => cpu.exec(ke)).toThrow(MemoryFault);
    expect([...mem.bytes.subarray(20, 32)]).toEqual(new Array<number>(12).fill(0x11));
  });
});

describe("PUSH b / POP b (KINT 1.04: one byte, KINT 2.0 and later: a WORD)", () => {
  const PUSH_B = (r: number): number => 0x9100 | r;
  const POP_B = (r: number): number => 0x9400 | r;

  function run(major: number): { cpu: KCPU; ke: KE } {
    const space = new AddressSpace();
    const cpu = new KCPU(space);
    // push R40 (0x12) and R41 (0x34), pop them into R43 and R42
    const ke = makeKE(space, "main.ke", [PUSH_B(40), PUSH_B(41), POP_B(43), POP_B(42), HALT]);
    space.setU8(ke.base + KHDR_MAJOR_INTERP_REV, major);
    cpu.mainKE = ke;
    cpu.setRegU32(REG_5, 0x80);
    cpu.setRegU8(40, 0x12);
    cpu.setRegU8(41, 0x34);
    cpu.setRegU32(REG_3, 0x20);
    cpu.exec(ke);
    return { cpu, ke };
  }

  it("moves a WORD for KINT 2.0 and later", () => {
    const { cpu, ke } = run(5);
    expect(cpu.getRegU32(REG_5)).toBe(0x80);
    expect(cpu.space.getBytes(ke.base + 0x80, 4)).toEqual(new Uint8Array([0x12, 0, 0x34, 0]));
    expect([cpu.getRegU8(43), cpu.getRegU8(42)]).toEqual([0x34, 0x12]);
  });

  it("moves one byte for KINT 1 code, as 1.04 did", () => {
    const { cpu, ke } = run(1);
    expect(cpu.getRegU32(REG_5)).toBe(0x80);
    expect(cpu.space.getBytes(ke.base + 0x80, 2)).toEqual(new Uint8Array([0x12, 0x34]));
    expect([cpu.getRegU8(43), cpu.getRegU8(42)]).toEqual([0x34, 0x12]);
    // the revision byte's top bit does not count (as for 0xFB)
    const high = run(0x81);
    expect(high.cpu.space.getBytes(high.ke.base + 0x80, 2)).toEqual(new Uint8Array([0x12, 0x34]));
  });
});
