// Differential testing of the TypeScript KCPU against the reference (original C ExecKE as wasm):
// both CPUs start from the same state, run the same instruction(s), and must end in the same
// state. Cases where either side faults (JS MemoryFault/RangeError, wasm trap) are discarded:
// they correspond to out-of-bounds accesses or x86 exceptions (e.g. division by zero).
import fc from "fast-check";

import { AddressSpace, MemoryFault } from "../../src/core/address-space.ts";
import { KHDR_MAJOR_INTERP_REV, REG_3 } from "../../src/core/constants.ts";
import { KCPU } from "../../src/core/cpu/cpu.ts";
import { DivideFault, UnsupportedOpcode } from "../../src/core/cpu/fault.ts";
import { KE } from "../../src/core/ke.ts";
import { KMemory } from "../../src/core/memory.ts";
import type { RefCpu } from "../reference/ref-cpu.ts";

/** Number of random cases per opcode (FUZZ_RUNS env overrides). */
export const FUZZ_RUNS = Number(process.env["FUZZ_RUNS"] ?? 200);
/** Fixed fast-check seed for reproducing a failure (FUZZ_SEED env). */
const FUZZ_SEED = process.env["FUZZ_SEED"] ? Number(process.env["FUZZ_SEED"]) : undefined;

/** Initial machine state of one differential case. */
export interface CpuState {
  regs: Uint8Array; // 256 bytes; R3 holds the PC offset
  kode: Uint8Array; // kode block contents (instruction already written at the PC offset)
  result: number;
  signedMath: number;
}

export interface CpuOutcome {
  ret: number;
  regs: Uint8Array;
  kode: Uint8Array;
  result: number;
  killPgm: number;
  signedMath: number;
  steps: number;
  stepLimitHit: boolean;
  sysCalls: number[];
}

export type RunResult = { kind: "ok"; outcome: CpuOutcome } | { kind: "fault"; error: unknown };

// ---------------------------------------------------------------------------------------------
// Random state generation (seeded, biased towards values that are valid registers/addresses)

/** Small deterministic PRNG (mulberry32). */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

export interface Layout {
  kodeBase: number;
  kodeSize: number;
}

/** A DWORD that is often a usable offset into kode, an absolute pointer, or a small number. */
/**
 * Float bit patterns that random bits almost never produce: zeros, infinities, quiet and
 * signalling NaNs with payloads, denormals. The 0x7ff…/0xfff… values are the high DWORD of
 * double infinities/NaNs (with a random or zero low DWORD next to them).
 */
const FLOAT_SPECIALS = [
  0x00000000, 0x80000000, 0x3f800000, 0xbf800000, 0x00000001, 0x7f7fffff, 0x7f800000, 0xff800000,
  0x7fc00000, 0xffc00000, 0x7fc12345, 0xffa54321, 0x7f812345, 0x7ff00000, 0xfff00000, 0x7ff80000,
  0x7ff00001, 0xfff81234,
];

function biasedDword(rand: () => number, layout: Layout): number {
  const r = rand() % 100;
  // Half of the offsets stay below 256 so that base + offset sums often remain in range.
  const small = rand() % (rand() % 2 ? 0x100 : layout.kodeSize - 8);
  if (r < 30) return small; // pKode-relative offset
  if (r < 50) return (layout.kodeBase + small) >>> 0; // absolute pointer into kode
  if (r < 65) return rand() % 32; // tiny (counts, indices, register numbers)
  if (r < 70) return [0, 1, 0x7fffffff, 0x80000000, 0xffffffff][rand() % 5] ?? 0;
  if (r < 78) return FLOAT_SPECIALS[rand() % FLOAT_SPECIALS.length] ?? 0;
  return rand();
}

function biasedWord(rand: () => number, layout: Layout): number {
  const r = rand() % 100;
  if (r < 40) return rand() % (layout.kodeSize - 8);
  if (r < 60) return rand() % 32;
  if (r < 65) return [0, 1, 0x7fff, 0x8000, 0xffff][rand() % 5] ?? 0;
  return rand() & 0xffff;
}

/** Register file: R0-R31 DWORDs, R32-R79 WORDs, R80-R111 BYTEs, each with biased values. */
export function randomRegs(rand: () => number, layout: Layout): Uint8Array {
  const regs = new Uint8Array(256);
  const view = new DataView(regs.buffer);
  for (let off = 0; off < 128; off += 4) view.setUint32(off, biasedDword(rand, layout), true);
  // R0-R2 are memblk base pointers in real code: usually point into the kode block.
  for (let off = 0; off < 12; off += 4) {
    if (rand() % 4 !== 0) {
      view.setUint32(off, layout.kodeBase + (rand() % (layout.kodeSize / 2)), true);
    }
  }
  // R4/R5 (stack frame) and R7 (stack pointer) are kode-relative offsets in real code: usually
  // valid, with room on both sides for pushes and pops.
  for (const off of [16, 20, 28]) {
    if (rand() % 4 !== 0) view.setUint32(off, 0x100 + (rand() % (layout.kodeSize - 0x200)), true);
  }
  for (let off = 128; off < 224; off += 2) view.setUint16(off, biasedWord(rand, layout), true);
  for (let off = 224; off < 256; off++) regs[off] = rand() % 3 === 0 ? rand() % 32 : rand() & 0xff;
  return regs;
}

/** Kode contents: DWORDs with the same bias, so tables and pointers in memory are often valid. */
export function randomKode(rand: () => number, layout: Layout): Uint8Array {
  const kode = new Uint8Array(layout.kodeSize);
  const view = new DataView(kode.buffer);
  for (let off = 0; off < kode.length; off += 4) {
    view.setUint32(off, biasedDword(rand, layout), true);
  }
  // KINT 1 code (major revision below 2) pushes bytes in the port, a deliberate difference
  // from 5.0 (see byteStack in main-80-fd.ts): keep the header out of that range
  if ((kode[KHDR_MAJOR_INTERP_REV] ?? 0) % 0x80 < 2) kode[KHDR_MAJOR_INTERP_REV] = 2;
  return kode;
}

/** fast-check arbitrary for a register offset operand (dr or a register-number word). */
export const regOffsetArb = fc.oneof(
  fc.integer({ min: 0, max: 63 }).map((i) => i * 4),
  fc.integer({ min: 0, max: 127 }).map((i) => i * 2),
  fc.integer({ min: 0, max: 255 }),
);

/** fast-check arbitrary for an operand WORD following the opcode. */
export function operandWordArb(layout: Layout): fc.Arbitrary<number> {
  return fc.oneof(
    { arbitrary: fc.integer({ min: 0, max: 31 }).map((i) => i * 4), weight: 3 }, // DWORD register
    { arbitrary: regOffsetArb, weight: 1 },
    { arbitrary: fc.integer({ min: 0, max: layout.kodeSize - 8 }), weight: 1 },
    { arbitrary: fc.integer({ min: 0, max: 0xff }), weight: 2 }, // small offset
    // Zero is common in real code and makes DWORD operands (two words) small: needed for
    // addresses summed from a register and one or two DWORD operands.
    { arbitrary: fc.constant(0), weight: 4 },
    { arbitrary: fc.constant(layout.kodeBase >>> 16), weight: 1 },
    { arbitrary: fc.integer({ min: 0, max: 31 }), weight: 1 },
    { arbitrary: fc.integer({ min: 0, max: 0xffff }), weight: 1 },
  );
}

/**
 * `count` operand words: mostly independent words (`operandWordArb`), sometimes a stream of
 * small DWORDs (low word below a quarter of the kode size, high word 0) at either word
 * alignment, after zero to two DWORD register words. Addressing modes that add a register and
 * one or two DWORD operands ([reg+mem+off]) only stay inside the kode block with such
 * streams; with independent words almost all of their cases fault.
 */
export function operandsArb(layout: Layout, count: number): fc.Arbitrary<number[]> {
  const independent = fc.array(operandWordArb(layout), { minLength: count, maxLength: count });
  const smallDword = fc.integer({ min: 0, max: layout.kodeSize >>> 2 });
  const dwordReg = fc.integer({ min: 0, max: 31 }).map((i) => i * 4);
  const dwords = (skip: number): fc.Arbitrary<number[]> =>
    fc
      .tuple(
        fc.array(dwordReg, { minLength: skip, maxLength: skip }),
        fc.array(smallDword, { minLength: count, maxLength: count }),
      )
      .map(([head, lows]) => [
        ...head,
        ...lows.slice(0, count - skip).map((lo, i) => (i % 2 === 0 ? lo : 0)),
      ]);
  return fc.oneof(
    { arbitrary: independent, weight: 3 },
    { arbitrary: dwords(0), weight: 1 },
    { arbitrary: dwords(1), weight: 1 },
    { arbitrary: dwords(2), weight: 1 },
  );
}

export const resultArb = fc.oneof(
  fc.constantFrom(0, 1, 0x80000000, 0x80000001, 0xffffffff),
  fc.integer({ min: 0, max: 0xffffffff }),
);

// ---------------------------------------------------------------------------------------------
// Running both CPUs

/** A JS CPU whose kode block is mapped at the same address as the reference's. */
/**
 * Errors that stand for a fault of the original: a memory access outside its memory (C:
 * undefined behaviour or an access violation) or a divide error (#DE). Such cases are
 * discarded (the reference traps too, or would read foreign memory), and so are cases that
 * reach an instruction JSKINT deliberately stops on where C does nothing (UnsupportedOpcode:
 * a random program can execute any word). Any other error, including other RangeErrors (a
 * bad BigInt conversion, an invalid array length), is a bug in the port and must fail the
 * test instead of being discarded.
 */
function isFault(error: unknown): error is Error {
  if (error instanceof MemoryFault || error instanceof DivideFault) return true;
  if (error instanceof UnsupportedOpcode) return true;
  return (
    error instanceof RangeError &&
    /outside the bounds of the DataView|register block .* out of range/.test(error.message)
  );
}

export class JsMachine {
  readonly space = new AddressSpace();
  readonly cpu = new KCPU(this.space);
  readonly ke: KE;

  constructor(layout: Layout) {
    const mem = new KMemory(layout.kodeSize);
    this.ke = new KE({
      name: "main.ke",
      mem,
      reqMajor: 5,
      reqMinor: 0,
      codeSize: layout.kodeSize,
      stackBase: 0,
    });
    this.ke.base = this.space.map(mem, layout.kodeBase);
    this.cpu.mainKE = this.ke;
    // the reference reads its neighbouring memory there: a fault, discarded like the others
    this.space.onSlackRead = (address) => {
      throw new MemoryFault(address);
    };
  }

  run(state: CpuState, maxSteps: number): RunResult {
    const { cpu, ke } = this;
    cpu.regBytes.set(state.regs);
    ke.mem.bytes.set(state.kode);
    cpu.result = state.result;
    cpu.signedMath = state.signedMath;
    cpu.killPgm = 0;
    const sysCalls: number[] = [];
    cpu.sysFunc = (_cpu, _ke, fn) => {
      sysCalls.push(fn);
    };
    try {
      const ret = cpu.exec(ke, maxSteps);
      return {
        kind: "ok",
        outcome: {
          ret,
          regs: cpu.regBytes.slice(),
          kode: ke.mem.bytes.slice(),
          result: cpu.result >>> 0,
          killPgm: cpu.killPgm,
          signedMath: cpu.signedMath,
          steps: cpu.steps,
          stepLimitHit: cpu.stepLimitHit,
          sysCalls,
        },
      };
    } catch (error) {
      if (isFault(error)) return { kind: "fault", error };
      throw error;
    }
  }
}

export function runReference(ref: RefCpu, state: CpuState, maxSteps: number): RunResult {
  ref.regs.set(state.regs);
  ref.kode.set(state.kode);
  ref.exports.setResult(state.result);
  ref.exports.setSignedMath(state.signedMath);
  ref.exports.setKillPgm(0);
  try {
    const ret = ref.exec(maxSteps);
    return {
      kind: "ok",
      outcome: {
        ret,
        regs: ref.regs.slice(),
        kode: ref.kode.slice(),
        result: ref.exports.getResult() >>> 0,
        killPgm: ref.exports.getKillPgm(),
        signedMath: ref.exports.getSignedMath(),
        steps: ref.exports.steps(),
        stepLimitHit: ref.exports.stepLimitHit() !== 0,
        sysCalls: ref.sysCalls,
      },
    };
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) return { kind: "fault", error };
    throw error;
  }
}

const hex = (v: number, digits = 8): string => "0x" + (v >>> 0).toString(16).padStart(digits, "0");

/** Human-readable list of differences between two outcomes (empty if equal). */
/** Options for comparing outcomes. */
export interface DiffOptions {
  /**
   * Treat differing quiet NaN bit patterns as equal in aligned float/double slots. Which NaN
   * an operation on two NaNs returns depends on code generation (x87 vs. SSE, operand order;
   * the wasm reference swaps commutative operands), so its sign and payload can't be
   * compared. A signalling NaN on either side is still a difference (a result must be
   * quieted). Only for code that may run float ops.
   */
  nanEquivalent?: boolean;
}

function isQuietNaN32(bytes: Uint8Array, off: number): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return (view.getUint32(off, true) & 0x7fc00000) === 0x7fc00000;
}

function isQuietNaN64(bytes: Uint8Array, off: number): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return (view.getBigUint64(off, true) & 0x7ff8000000000000n) === 0x7ff8000000000000n;
}

/** Copy of `js` with aligned slots that hold a quiet NaN on both sides replaced by `ref`'s. */
function equalizeNaNs(js: Uint8Array, ref: Uint8Array): Uint8Array {
  const out = js.slice();
  for (let off = 0; off + 8 <= js.length; off += 8) {
    if (isQuietNaN64(js, off) && isQuietNaN64(ref, off)) {
      out.set(ref.subarray(off, off + 8), off);
    }
  }
  for (let off = 0; off + 4 <= js.length; off += 4) {
    if (isQuietNaN32(js, off) && isQuietNaN32(ref, off)) {
      out.set(ref.subarray(off, off + 4), off);
    }
  }
  return out;
}

export function diffOutcomes(
  jsOutcome: CpuOutcome,
  ref: CpuOutcome,
  options: DiffOptions = {},
): string[] {
  const js = options.nanEquivalent
    ? {
        ...jsOutcome,
        regs: equalizeNaNs(jsOutcome.regs, ref.regs),
        kode: equalizeNaNs(jsOutcome.kode, ref.kode),
      }
    : jsOutcome;
  const diffs: string[] = [];
  const scalar = (name: string, a: number | boolean, b: number | boolean): void => {
    if (a !== b) diffs.push(`${name}: js=${String(a)} ref=${String(b)}`);
  };
  scalar("ret", js.ret, ref.ret);
  if (js.result !== ref.result) diffs.push(`result: js=${hex(js.result)} ref=${hex(ref.result)}`);
  scalar("killPgm", js.killPgm, ref.killPgm);
  scalar("signedMath", js.signedMath, ref.signedMath);
  scalar("steps", js.steps, ref.steps);
  scalar("stepLimitHit", js.stepLimitHit, ref.stepLimitHit);
  if (js.sysCalls.join() !== ref.sysCalls.join()) {
    diffs.push(`sysCalls: js=[${js.sysCalls.join()}] ref=[${ref.sysCalls.join()}]`);
  }
  for (let off = 0; off < 256; off++) {
    if (js.regs[off] !== ref.regs[off]) {
      diffs.push(
        `reg byte ${off}: js=${hex(js.regs[off] ?? 0, 2)} ref=${hex(ref.regs[off] ?? 0, 2)}`,
      );
    }
  }
  let memDiffs = 0;
  for (let off = 0; off < js.kode.length; off++) {
    if (js.kode[off] !== ref.kode[off] && memDiffs++ < 16) {
      diffs.push(
        `kode[${hex(off, 4)}]: js=${hex(js.kode[off] ?? 0, 2)} ref=${hex(ref.kode[off] ?? 0, 2)}`,
      );
    }
  }
  if (memDiffs > 16) diffs.push(`... ${memDiffs - 16} more kode bytes differ`);
  return diffs;
}

// ---------------------------------------------------------------------------------------------
// Single-instruction fuzzing

export interface InstructionCase {
  /** Full instruction word (op << 8 | dr / sub-opcode). */
  opcode: number;
  operands: number[];
  pcOffset: number;
  signedMath: number;
  result: number;
  seed: number;
}

export function instructionCaseArb(
  layout: Layout,
  opcodeArb: fc.Arbitrary<number>,
): fc.Arbitrary<InstructionCase> {
  return fc.record({
    opcode: opcodeArb,
    operands: operandsArb(layout, 12),
    pcOffset: fc.integer({ min: 0x20, max: (layout.kodeSize - 0x80) / 2 }).map((i) => i * 2),
    signedMath: fc.constantFrom(0, 1),
    result: resultArb,
    seed: fc.integer({ min: 0, max: 0xffffffff }),
  });
}

export function buildState(c: InstructionCase, layout: Layout): CpuState {
  const rand = prng(c.seed);
  const regs = randomRegs(rand, layout);
  const kode = randomKode(rand, layout);
  new DataView(regs.buffer).setUint32(REG_3, c.pcOffset, true);
  const view = new DataView(kode.buffer);
  view.setUint16(c.pcOffset, c.opcode, true);
  c.operands.forEach((w, i) => {
    view.setUint16(c.pcOffset + 2 + 2 * i, w, true);
  });
  return { regs, kode, result: c.result, signedMath: c.signedMath };
}

export function describeCase(c: InstructionCase): string {
  return (
    `opcode=${hex(c.opcode, 4)} operands=[${c.operands.map((w) => hex(w, 4)).join(" ")}] ` +
    `pc=${hex(c.pcOffset, 4)} signedMath=${c.signedMath} result=${hex(c.result)} seed=${c.seed}`
  );
}

export interface FuzzStats {
  valid: number;
  discarded: number;
}

/** Most batches of `runs` cases to try while too few cases could be compared. */
const MAX_BATCHES = 20;

/**
 * Fuzzes single instructions from `opcodeArb` on both CPUs. Throws with a description of the
 * first (shrunk) mismatching case. Ops whose operands are rarely valid addresses discard most
 * cases, so batches are repeated until at least 10% of `runs` cases were compared (or
 * MAX_BATCHES is reached). Returns how many cases were compared vs. discarded.
 */
export function fuzzInstructions(
  ref: RefCpu,
  opcodeArb: fc.Arbitrary<number>,
  options: { runs?: number; maxSteps?: number } & DiffOptions = {},
): FuzzStats {
  const layout: Layout = { kodeBase: ref.kodeBase, kodeSize: ref.kode.length };
  const machine = new JsMachine(layout);
  const maxSteps = options.maxSteps ?? 1;
  const runs = options.runs ?? FUZZ_RUNS;
  const minCompared = Math.ceil(runs / 10);
  const stats: FuzzStats = { valid: 0, discarded: 0 };
  const property = fc.property(instructionCaseArb(layout, opcodeArb), (c) => {
    const state = buildState(c, layout);
    const js = machine.run(state, maxSteps);
    // Skip the reference when JS faults: C would access memory outside kode/registers there
    // (e.g. past the register file into harness globals) and corrupt the reference instance.
    const cc = js.kind === "fault" ? js : runReference(ref, state, maxSteps);
    if (js.kind === "fault" || cc.kind === "fault") {
      stats.discarded++;
      return;
    }
    const diffs = diffOutcomes(js.outcome, cc.outcome, options);
    if (diffs.length > 0) {
      throw new Error(`Mismatch for ${describeCase(c)}\n  ${diffs.join("\n  ")}`);
    }
    stats.valid++;
  });
  for (let batch = 0; batch < MAX_BATCHES && stats.valid < minCompared; batch++) {
    fc.assert(property, {
      numRuns: runs,
      ...(FUZZ_SEED === undefined ? {} : { seed: FUZZ_SEED + batch }),
    });
  }
  return stats;
}
