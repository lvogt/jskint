// A SysEnv for tests: a .KE block (R0) and memblks (R1, R2, any more unassigned) mapped in a
// fresh address space, a NullHost, an empty game install and collected warnings.
import { AddressSpace } from "../../src/core/address-space.ts";
import { REG_0, REG_1, REG_2 } from "../../src/core/constants.ts";
import { KCPU } from "../../src/core/cpu/cpu.ts";
import { Gfx } from "../../src/core/gfx/gfx.ts";
import { JpegCache } from "../../src/core/gfx/jpeg.ts";
import { BoxSysFontRenderer } from "../../src/core/gfx/sysfont-box.ts";
import { KE } from "../../src/core/ke.ts";
import { KMemory } from "../../src/core/memory.ts";
import { MessageQueue } from "../../src/core/msg-queue.ts";
import type { SysEnv } from "../../src/core/sys/env.ts";
import { NullHost } from "../../src/core/sys/host.ts";
import { createSys } from "../../src/core/sys/index.ts";
import { KFiles } from "../../src/core/vfs/kfiles.ts";
import { MemFS } from "../../src/core/vfs/memfs.ts";

export interface TestEnv extends SysEnv {
  readonly host: NullHost;
  readonly ke: KE;
  /** The mapped blocks: 0 is the .KE (R0), 1 and 2 are R1's and R2's memblks. */
  readonly mems: readonly KMemory[];
  readonly warnings: string[];
  /** Runs SysFunc `fn` for the .KE (as the 0xFA opcode does). */
  call(fn: number): void;
}

/**
 * `bases`: where to map the blocks (64 KiB-aligned; default: the lowest free addresses, three
 * blocks). R0, R1 and R2 point to the first three.
 */
export function createTestEnv(
  options: { blockSize?: number; bases?: readonly number[]; version?: string } = {},
): TestEnv {
  const size = options.blockSize ?? 0x1000;
  const bases = options.bases ?? [undefined, undefined, undefined];
  const space = new AddressSpace();
  const cpu = new KCPU(space);
  const mems = bases.map(() => new KMemory(size));
  const mem = mems[0] ?? new KMemory(size);
  const ke = new KE({
    name: "main.ke",
    mem,
    reqMajor: 5,
    reqMinor: 0,
    codeSize: size,
    stackBase: size,
  });
  const mapped = mems.map((m, i) => space.map(m, bases[i]));
  ke.base = mapped[0] ?? 0;
  cpu.setRegU32(REG_0, ke.base);
  cpu.setRegU32(REG_1, mapped[1] ?? 0);
  cpu.setRegU32(REG_2, mapped[2] ?? 0);
  cpu.mainKE = ke;
  const install = new MemFS();
  install.mkdir(["GAME"]);
  const warnings: string[] = [];
  const env = {
    cpu,
    gfx: new Gfx(),
    files: new KFiles({ install, userData: new MemFS(), game: "GAME" }),
    jpeg: new JpegCache(),
    sysFontRenderer: new BoxSysFontRenderer(),
    host: new NullHost(),
    messages: new MessageQueue(),
    warn: (message: string) => {
      warnings.push(message);
    },
    ...(options.version !== undefined && { version: options.version }),
    ke,
    mems,
    warnings,
    call: (fn: number) => {
      sysFunc(cpu, ke, fn);
    },
  };
  const sysFunc = createSys(env);
  cpu.sysFunc = sysFunc;
  return env;
}
