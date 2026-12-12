// Tracks the port of SysFunc(): every case label of the original is either handled by a group
// in SYS_GROUPS or still listed below under the part of step 7 that ports it. Remove numbers
// from PENDING as their handlers land; the list must end up empty.
import { describe, expect, it } from "vitest";

import { SYS_NAMES, sysLabel } from "../../src/core/sys/dispatch.ts";
import { SYS_GROUPS } from "../../src/core/sys/index.ts";
import { createTestEnv } from "./env.ts";

const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

const PENDING: Readonly<Record<string, readonly number[]>> = {
  "files, memory, printing": [
    ...range(0x00, 0x0f),
    0x10,
    0x11,
    0x47,
    ...range(0x4b, 0x4e),
    0x58,
    0x59,
    0x60,
  ],
  "graphics and text": [...range(0x20, 0x3f), ...range(0x54, 0x57), ...range(0x5a, 0x5f)],
  "system data, time, platform hooks": [
    ...range(0x12, 0x14),
    0x1e,
    0x1f,
    ...range(0x40, 0x44),
    0x48,
    0x49,
    0x4a,
    0x4f,
    0x61,
    0x62,
  ],
  "KE loading and messages": [0x50, 0x51, 0x52],
};

describe("SysFunc coverage", () => {
  const env = createTestEnv();
  const handled = new Set(SYS_GROUPS.flatMap((group) => Object.keys(group(env)).map(Number)));
  const pending = Object.values(PENDING).flat();

  it("lists every not yet ported SysFunc exactly once", () => {
    const labels = (fns: Iterable<number>): string[] => [...fns].map(sysLabel);
    expect(labels(pending.filter((fn) => handled.has(fn)))).toEqual([]); // ported: remove
    expect(labels(new Set(pending)).length).toBe(pending.length); // no duplicates
    const known = [...SYS_NAMES.keys()];
    expect(labels(known.filter((fn) => !handled.has(fn) && !pending.includes(fn)))).toEqual([]);
    expect(labels([...handled, ...pending].filter((fn) => !SYS_NAMES.has(fn)))).toEqual([]);
  });
});
