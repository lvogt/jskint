// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

import * as K from "../constants.ts";
import type { SysFuncHandler } from "../cpu/cpu.ts";
import type { SysEnv, SysGroup, SysHandler } from "./env.ts";

/** SYS_* names by number: every `case` label of the original SysFunc(). */
export const SYS_NAMES: ReadonlyMap<number, string> = new Map(
  Object.entries(K as Record<string, unknown>)
    .filter((e): e is [string, number] => e[0].startsWith("SYS_") && typeof e[1] === "number")
    .map(([name, n]) => [n, name]),
);

/** `0x2A SYS_GETWINDOWPOS` (or `0x53` for a number SysFunc() has no case for). */
export function sysLabel(fn: number): string {
  const hex = `0x${fn.toString(16).toUpperCase().padStart(2, "0")}`;
  const name = SYS_NAMES.get(fn);
  return name ? `${hex} ${name}` : hex;
}

/**
 * Builds the SysFunc handler for `cpu.sysFunc` from the groups' handlers. A number no group
 * handles does nothing, as in C for numbers without a `case`; for a SYS_* the port has not
 * implemented (yet) it also warns, once per number. Two groups handling the same number is a
 * programming error.
 */
export function createSysFunc(env: SysEnv, groups: readonly SysGroup[]): SysFuncHandler {
  const table: (SysHandler | undefined)[] = new Array<SysHandler | undefined>(256).fill(undefined);
  for (const group of groups) {
    for (const [key, handler] of Object.entries(group(env))) {
      const fn = Number(key);
      if (!Number.isInteger(fn) || fn < 0 || fn > 255) {
        throw new Error(`SysFunc number out of range: ${key}`);
      }
      if (table[fn]) throw new Error(`SysFunc ${sysLabel(fn)} is handled twice`);
      table[fn] = handler;
    }
  }
  const warned = new Set<number>();
  return (_cpu, ke, fn) => {
    const handler = table[fn];
    if (handler) {
      handler(ke);
    } else if (!warned.has(fn)) {
      warned.add(fn);
      env.warn(
        SYS_NAMES.has(fn)
          ? `SysFunc ${sysLabel(fn)} is not implemented`
          : `SysFunc ${sysLabel(fn)} does not exist (ignored, as in KINT)`,
      );
    }
  };
}
