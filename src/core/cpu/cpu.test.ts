// exec() nesting (SYS_MSGKE runs another .KE from inside a SysFunc), which the differential
// tests cannot reach: the reference harness has a single .KE.
import { describe, expect, it } from "vitest";

import { AddressSpace } from "../address-space.ts";
import { REG_3, REG_39 } from "../constants.ts";
import { KE } from "../ke.ts";
import { KMemory } from "../memory.ts";
import { KCPU } from "./cpu.ts";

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
