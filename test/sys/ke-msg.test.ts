import { describe, expect, it } from "vitest";

import { AddressSpace } from "../../src/core/address-space.ts";
import { KHDR_KEY_DOWN, KHDR_SHUT_DOWN, KHDR_TIMER, REG_39 } from "../../src/core/constants.ts";
import { KCPU } from "../../src/core/cpu/cpu.ts";
import { loadKE } from "../../src/core/ke.ts";
import { keMsg, ProgramExit, resumeKeMsg } from "../../src/core/ke-msg.ts";
import { HALT, keImage, ldiW, sysFunc, TERM } from "./ke-image.ts";

function setup() {
  const image = keImage({
    handlers: {
      [KHDR_KEY_DOWN]: [...ldiW(REG_39, 7), HALT],
      [KHDR_TIMER]: [...sysFunc(0x61), ...ldiW(REG_39, 9), HALT],
      [KHDR_SHUT_DOWN]: [TERM],
    },
  });
  const cpu = new KCPU(new AddressSpace());
  const ke = loadKE(image.file, "MAIN.KE");
  ke.base = cpu.space.map(ke.mem);
  cpu.mainKE = ke;
  // SysFunc 0x61 stands for SYS_SLEEP: it suspends the run
  cpu.sysFunc = (c) => {
    c.suspend();
  };
  return { cpu, ke };
}

describe("keMsg", () => {
  it("returns the handler's R39 and keeps the stack registers in the KE", () => {
    const { cpu, ke } = setup();
    ke.reg4 = 0x40;
    ke.reg5 = 0x44;
    expect(keMsg(cpu, ke, KHDR_KEY_DOWN, 1, 2, 3)).toBe(7);
    expect([ke.reg4, ke.reg5]).toEqual([0x40, 0x44]);
  });

  it("returns null on a suspension and finishes the handler on resume", () => {
    const { cpu, ke } = setup();
    expect(keMsg(cpu, ke, KHDR_TIMER, 0, 0, 0)).toBeNull();
    expect(resumeKeMsg(cpu, ke)).toBe(9);
  });

  it("kills the program once after the main .KE's TERM, then only delivers SHUT_DOWN", () => {
    const { cpu, ke } = setup();
    expect(() => keMsg(cpu, ke, KHDR_SHUT_DOWN, 0, 0, 0)).toThrow(ProgramExit);
    expect(cpu.killPgm).toBe(3);
    expect(keMsg(cpu, ke, KHDR_KEY_DOWN, 0, 0, 0)).toBe(0);
    // SHUT_DOWN still runs (its TERM again), but the program is killed only once
    expect(() => keMsg(cpu, ke, KHDR_SHUT_DOWN, 0, 0, 0)).not.toThrow();
  });
});
