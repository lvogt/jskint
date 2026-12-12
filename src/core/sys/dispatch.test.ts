import { describe, expect, it } from "vitest";

import { AddressSpace } from "../address-space.ts";
import { SYS_FOPEN, SYS_MSGKE, SYS_STRLEN } from "../constants.ts";
import { KCPU } from "../cpu/cpu.ts";
import { Gfx } from "../gfx/gfx.ts";
import { JpegCache } from "../gfx/jpeg.ts";
import { BoxSysFontRenderer } from "../gfx/sysfont-box.ts";
import { KE } from "../ke.ts";
import { KMemory } from "../memory.ts";
import { MessageQueue } from "../msg-queue.ts";
import { KFiles } from "../vfs/kfiles.ts";
import { MemFS } from "../vfs/memfs.ts";
import { createSysFunc, SYS_NAMES, sysLabel } from "./dispatch.ts";
import type { SysEnv, SysGroup } from "./env.ts";
import { NullHost } from "./host.ts";

function env(): SysEnv & { warnings: string[] } {
  const install = new MemFS();
  install.mkdir(["G"]);
  const warnings: string[] = [];
  return {
    cpu: new KCPU(new AddressSpace()),
    gfx: new Gfx(),
    files: new KFiles({ install, userData: new MemFS(), game: "G" }),
    jpeg: new JpegCache(),
    sysFontRenderer: new BoxSysFontRenderer(),
    host: new NullHost(),
    messages: new MessageQueue(),
    warn: (m) => warnings.push(m),
    warnings,
  };
}

const ke = new KE({
  name: "main.ke",
  mem: new KMemory(16),
  reqMajor: 5,
  reqMinor: 0,
  codeSize: 16,
  stackBase: 16,
});

describe("createSysFunc", () => {
  it("names every SysFunc() case label", () => {
    expect(SYS_NAMES.size).toBe(109);
    expect(sysLabel(SYS_FOPEN)).toBe("0x01 SYS_FOPEN");
    expect(sysLabel(0x53)).toBe("0x53");
  });

  it("calls the handler of a group with the running .KE", () => {
    const e = env();
    const calls: [string, KE][] = [];
    const group: SysGroup = () => ({ [SYS_STRLEN]: (k) => calls.push(["strlen", k]) });
    const sysFunc = createSysFunc(e, [group]);
    sysFunc(e.cpu, ke, SYS_STRLEN);
    expect(calls).toEqual([["strlen", ke]]);
    expect(e.warnings).toEqual([]);
  });

  it("does nothing for unhandled numbers but warns once per number", () => {
    const e = env();
    const sysFunc = createSysFunc(e, []);
    sysFunc(e.cpu, ke, SYS_MSGKE);
    sysFunc(e.cpu, ke, SYS_MSGKE);
    sysFunc(e.cpu, ke, 0x53);
    sysFunc(e.cpu, ke, 0x53);
    expect(e.warnings).toEqual([
      "SysFunc 0x52 SYS_MSGKE is not implemented",
      "SysFunc 0x53 does not exist (ignored, as in KINT)",
    ]);
  });

  it("rejects two groups handling the same number and numbers out of range", () => {
    const e = env();
    const a: SysGroup = () => ({ [SYS_STRLEN]: () => undefined });
    expect(() => createSysFunc(e, [a, a])).toThrow(/0x1B SYS_STRLEN is handled twice/);
    const b: SysGroup = () => ({ [256]: () => undefined });
    expect(() => createSysFunc(e, [b])).toThrow(/out of range/);
  });
});
