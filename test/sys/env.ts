// A SysEnv for tests: one .KE block (R0) and two memblks (R1, R2) mapped in a fresh address
// space, a NullHost, an empty game install and collected warnings.
import { AddressSpace } from "../../src/core/address-space.ts";
import { REG_0, REG_1, REG_2 } from "../../src/core/constants.ts";
import { KCPU } from "../../src/core/cpu/cpu.ts";
import { Gfx } from "../../src/core/gfx/gfx.ts";
import { KE } from "../../src/core/ke.ts";
import { KMemory } from "../../src/core/memory.ts";
import type { SysEnv } from "../../src/core/sys/env.ts";
import { NullHost } from "../../src/core/sys/host.ts";
import { createSys } from "../../src/core/sys/index.ts";
import { KFiles } from "../../src/core/vfs/kfiles.ts";
import { MemFS } from "../../src/core/vfs/memfs.ts";

export interface TestEnv extends SysEnv {
  readonly host: NullHost;
  readonly ke: KE;
  /** The memblks R1 and R2 point to. */
  readonly r1: KMemory;
  readonly r2: KMemory;
  readonly warnings: string[];
  /** Runs SysFunc `fn` for the .KE (as the 0xFA opcode does). */
  call(fn: number): void;
}

export function createTestEnv(
  options: { blockSize?: number; bases?: readonly [number, number, number] } = {},
): TestEnv {
  const size = options.blockSize ?? 0x1000;
  const space = new AddressSpace();
  const cpu = new KCPU(space);
  const mem = new KMemory(size);
  const ke = new KE({
    name: "main.ke",
    mem,
    reqMajor: 5,
    reqMinor: 0,
    codeSize: size,
    stackBase: size,
  });
  const r1 = new KMemory(size);
  const r2 = new KMemory(size);
  ke.base = space.map(mem, options.bases?.[0]);
  cpu.setRegU32(REG_0, ke.base);
  cpu.setRegU32(REG_1, space.map(r1, options.bases?.[1]));
  cpu.setRegU32(REG_2, space.map(r2, options.bases?.[2]));
  cpu.mainKE = ke;
  const install = new MemFS();
  install.mkdir(["GAME"]);
  const warnings: string[] = [];
  const env = {
    cpu,
    gfx: new Gfx(),
    files: new KFiles({ install, userData: new MemFS(), game: "GAME" }),
    host: new NullHost(),
    warn: (message: string) => {
      warnings.push(message);
    },
    ke,
    r1,
    r2,
    warnings,
    call: (fn: number) => {
      sysFunc(cpu, ke, fn);
    },
  };
  const sysFunc = createSys(env);
  cpu.sysFunc = sysFunc;
  return env;
}
