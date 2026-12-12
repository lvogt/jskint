import type { SysFuncHandler } from "../cpu/cpu.ts";
import { createSysFunc } from "./dispatch.ts";
import type { SysEnv, SysGroup } from "./env.ts";
import { stringMemSysFuncs } from "./string-mem.ts";

export * from "./args.ts";
export * from "./cmem.ts";
export * from "./dispatch.ts";
export type * from "./env.ts";
export * from "./host.ts";

/** Every group of ported SysFuncs (one file each). */
export const SYS_GROUPS: readonly SysGroup[] = [stringMemSysFuncs];

/** The SysFunc handler for `cpu.sysFunc` with every ported group. */
export function createSys(env: SysEnv): SysFuncHandler {
  return createSysFunc(env, SYS_GROUPS);
}
