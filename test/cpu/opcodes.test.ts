// Differential tests: every case label of the original ExecKE() switches is fuzzed against the
// reference CPU. Run a subset with e.g. `pnpm vitest run test/cpu -t "main 0x1"`.
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { feOps, ffOps, mainOps } from "../../src/core/cpu/ops/index.ts";
import type { OpTable } from "../../src/core/cpu/ops/table.ts";
import { createRefCpu, referenceCases } from "../reference/ref-cpu.ts";
import { fuzzInstructions, regOffsetArb } from "./differential.ts";

const cases = referenceCases();
const ref = createRefCpu();
const hex2 = (v: number): string => "0x" + v.toString(16).padStart(2, "0");

/** 0xFE sub-ops that compute floats/doubles (NaN results are compared as "some NaN"). */
const FLOAT_OPS = new Set([
  ...[0x71, 0x72, 0x73, 0x74], // FADD..FDIV
  ...[0x88, 0x89, 0x8a, 0x8b], // ADF..DIF
  ...[0xe8, 0xe9, 0xea, 0xeb], // AD8..DI8
  ...[0xf0, 0xf1], // F2D, D2F
]);

/** Fails if no case could be compared: the generator must produce some non-faulting cases. */
function expectSomeValid(label: string, stats: { valid: number; discarded: number }): void {
  if (process.env["FUZZ_STATS"]) {
    const pct = Math.round((100 * stats.valid) / (stats.valid + stats.discarded));
    console.log(`${label}: ${stats.valid} compared, ${stats.discarded} discarded (${pct}%)`);
  }
  expect(stats.valid, `all ${stats.discarded} generated cases faulted`).toBeGreaterThan(0);
}

/** Main ops JSKINT deliberately stops on where C does nothing (src/core/cpu/fault.ts). */
const UNSUPPORTED_MAIN = new Set([0x7b]);

/** Main ops whose low byte holds addressing-mode / sub-function bits instead of a register. */
const MODE_BYTE_OPS = new Set([0x56, 0x57, 0xfb]);

describe.skipIf(!cases || !ref)("KCPU vs. reference ExecKE", () => {
  if (!cases || !ref) return;

  const groups: { name: string; table: OpTable; codes: number[]; prefix: number }[] = [
    {
      name: "main",
      table: mainOps,
      codes: cases.main.filter((op) => op < 0xfe && !UNSUPPORTED_MAIN.has(op)),
      prefix: -1,
    },
    { name: "0xFE", table: feOps, codes: cases.fe, prefix: 0xfe },
    { name: "0xFF", table: ffOps, codes: cases.ff, prefix: 0xff },
  ];

  for (const { name, table, codes, prefix } of groups) {
    describe(name, () => {
      it("has a handler for every case of the original", () => {
        const missing = codes.filter((code) => !table[code]).map(hex2);
        expect(missing, `${name}: ${missing.length} cases not ported`).toEqual([]);
      });

      for (const code of codes) {
        const label = `${name} ${hex2(code)}`;
        it.skipIf(!table[code])(label, () => {
          const opcodeArb =
            prefix < 0
              ? (MODE_BYTE_OPS.has(code) ? fc.integer({ min: 0, max: 255 }) : regOffsetArb).map(
                  (low) => (code << 8) | low, // main op: low byte is dr (or mode bits)
                )
              : fc.constant((prefix << 8) | code); // sub-op of 0xFE / 0xFF
          const nanEquivalent = prefix === 0xfe && FLOAT_OPS.has(code);
          expectSomeValid(label, fuzzInstructions(ref, opcodeArb, { nanEquivalent }));
        });
      }
    });
  }
});
