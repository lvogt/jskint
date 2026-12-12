// Differential test of short random programs: sequences of ported instructions run for several
// steps on both CPUs. Complements the single-instruction tests by covering PC updates across
// instructions and state carried from one instruction to the next.
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { REG_3 } from "../../src/core/constants.ts";
import { feOps, ffOps, mainOps } from "../../src/core/cpu/ops/index.ts";
import { createRefCpu } from "../reference/ref-cpu.ts";
import {
  type CpuState,
  diffOutcomes,
  FUZZ_RUNS,
  JsMachine,
  type Layout,
  operandWordArb,
  prng,
  randomKode,
  randomRegs,
  regOffsetArb,
  resultArb,
  runReference,
} from "./differential.ts";

const ref = createRefCpu();
const STEPS = 6;
const OPERAND_WORDS = 6;

/** Instruction words of every ported opcode (main ops with a random dr, 0xFE/0xFF sub-ops). */
function portedOpcodeArb(): fc.Arbitrary<number> | undefined {
  const main = [...mainOps.keys()].filter((op) => op < 0xfe && mainOps[op]);
  const fe = [...feOps.keys()].filter((code) => feOps[code]).map((c) => 0xfe00 | c);
  const ff = [...ffOps.keys()].filter((code) => ffOps[code]).map((c) => 0xff00 | c);
  const arbs: fc.Arbitrary<number>[] = [];
  if (main.length) {
    arbs.push(fc.tuple(fc.constantFrom(...main), regOffsetArb).map(([op, dr]) => (op << 8) | dr));
  }
  if (fe.length) arbs.push(fc.constantFrom(...fe));
  if (ff.length) arbs.push(fc.constantFrom(...ff));
  return arbs.length ? fc.oneof(...arbs) : undefined;
}

/** Handler for an instruction word, or undefined if that (sub-)opcode is not ported yet. */
function handlerFor(word: number): unknown {
  const op = word >>> 8;
  if (op === 0xfe) return feOps[word & 0xff];
  if (op === 0xff) return ffOps[word & 0xff];
  return mainOps[op];
}

/**
 * Steps a scratch machine through the program and reports whether it reaches an instruction that
 * is not ported yet (operand words may be executed as instructions). Such cases are discarded.
 */
function reachesUnportedOp(scratch: JsMachine, state: CpuState): boolean {
  const { cpu, ke } = scratch;
  cpu.regBytes.set(state.regs);
  ke.mem.bytes.set(state.kode);
  cpu.result = state.result;
  cpu.signedMath = state.signedMath;
  try {
    for (let i = 0; i < STEPS && !cpu.halted; i++) {
      if (!handlerFor(scratch.space.getU16(ke.base + cpu.getRegU32(REG_3)))) return true;
      cpu.exec(ke, 1);
    }
  } catch {
    // faults are discarded by the real run as well
  }
  return false;
}

describe.skipIf(!ref)("KCPU vs. reference ExecKE: random programs", () => {
  if (!ref) return;
  const layout: Layout = { kodeBase: ref.kodeBase, kodeSize: ref.kode.length };

  it(`runs ${STEPS}-instruction programs identically`, () => {
    const opcodeArb = portedOpcodeArb();
    if (!opcodeArb) return;
    const machine = new JsMachine(layout);
    const scratch = new JsMachine(layout);
    let valid = 0;
    const program = fc.array(
      fc.record({
        opcode: opcodeArb,
        operands: fc.array(operandWordArb(layout), {
          minLength: OPERAND_WORDS,
          maxLength: OPERAND_WORDS,
        }),
      }),
      { minLength: STEPS, maxLength: STEPS },
    );
    fc.assert(
      fc.property(
        program,
        fc.integer({ min: 0x20, max: (layout.kodeSize - 0x200) / 2 }).map((i) => i * 2),
        fc.constantFrom(0, 1),
        resultArb,
        fc.integer({ min: 0, max: 0xffffffff }),
        (instructions, pcOffset, signedMath, result, seed) => {
          const rand = prng(seed);
          const regs = randomRegs(rand, layout);
          const kode = randomKode(rand, layout);
          new DataView(regs.buffer).setUint32(REG_3, pcOffset, true);
          const view = new DataView(kode.buffer);
          let pos = pcOffset;
          for (const { opcode, operands } of instructions) {
            for (const word of [opcode, ...operands]) {
              view.setUint16(pos, word, true);
              pos += 2;
            }
          }
          const state: CpuState = { regs, kode, result, signedMath };
          if (reachesUnportedOp(scratch, state)) return;
          const js = machine.run(state, STEPS);
          // see fuzzInstructions: never run the reference on a case where JS faulted
          const cc = js.kind === "fault" ? js : runReference(ref, state, STEPS);
          if (js.kind === "fault" || cc.kind === "fault") return;
          // Programs mix in float ops; see DiffOptions.nanEquivalent.
          const diffs = diffOutcomes(js.outcome, cc.outcome, { nanEquivalent: true });
          if (diffs.length > 0) {
            const listing = instructions
              .map((i) => [i.opcode, ...i.operands].map((w) => w.toString(16)).join(" "))
              .join(" | ");
            throw new Error(
              `Mismatch: pc=0x${pcOffset.toString(16)} signedMath=${signedMath} ` +
                `seed=${seed}\n  program: ${listing}\n  ${diffs.join("\n  ")}`,
            );
          }
          valid++;
        },
      ),
      { numRuns: FUZZ_RUNS * 10 },
    );
    expect(valid).toBeGreaterThan(0);
  });
});
