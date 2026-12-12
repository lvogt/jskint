// Tracks the port of SysFunc(): every case label of the original has a handler in one of the
// groups of SYS_GROUPS, and no group handles a number the original does not have.
import { describe, expect, it } from "vitest";

import { SYS_NAMES, sysLabel } from "../../src/core/sys/dispatch.ts";
import { SYS_GROUPS } from "../../src/core/sys/index.ts";
import { createTestEnv } from "./env.ts";

describe("SysFunc coverage", () => {
  const env = createTestEnv();
  const handled = new Set(SYS_GROUPS.flatMap((group) => Object.keys(group(env)).map(Number)));

  it("handles every SysFunc of KINT 5.0 and nothing else", () => {
    const labels = (fns: Iterable<number>): string[] => [...fns].map(sysLabel);
    expect(labels([...SYS_NAMES.keys()].filter((fn) => !handled.has(fn)))).toEqual([]);
    expect(labels([...handled].filter((fn) => !SYS_NAMES.has(fn)))).toEqual([]);
  });
});
