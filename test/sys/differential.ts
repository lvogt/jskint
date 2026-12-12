// Differential testing of SysFuncs against the reference (cases of the original SysFunc() as
// wasm, see test/reference/ref-sys.ts): both sides start from the same registers and the same
// memory blocks at the same addresses, run one SysFunc and must end in the same state. Cases
// where the TypeScript side faults (MemoryFault, RegisterFault, HandleFault: C would touch
// memory outside the blocks) are discarded without running the reference.
import { MemoryFault } from "../../src/core/address-space.ts";
import { REG_0, REG_1, REG_2, REG_80, REG_88, REG_96 } from "../../src/core/constants.ts";
import { HandleFault, RegisterFault } from "../../src/core/sys/args.ts";
import { sysLabel } from "../../src/core/sys/dispatch.ts";
import { prng } from "../cpu/differential.ts";
import type { RefSys } from "../reference/ref-sys.ts";
import { createTestEnv, type TestEnv } from "./env.ts";

/** Number of random cases per SysFunc (FUZZ_RUNS env overrides). */
export const FUZZ_RUNS = Number(process.env["FUZZ_RUNS"] ?? 200);
/** Fixed seed for reproducing a failure (FUZZ_SEED env); default: one per SysFunc number. */
const FUZZ_SEED = process.env["FUZZ_SEED"] ? Number(process.env["FUZZ_SEED"]) : undefined;

export interface Rng {
  /** Uniform integer in [0, n). */
  int(n: number): number;
  u32(): number;
  chance(p: number): boolean;
}

function rng(seed: number): Rng {
  const next = prng(seed);
  return {
    int: (n) => Math.floor((next() / 0x100000000) * n),
    u32: () => next(),
    chance: (p) => next() / 0x100000000 < p,
  };
}

/** The initial state of one case: 256 register bytes and the contents of every block. */
export interface SysCase {
  regs: Uint8Array;
  blocks: Uint8Array[];
  /** Addresses of the blocks (block 0 is the .KE, R0). */
  bases: readonly number[];
  view: DataView; // over `regs`
}

/** Where a pointer points: block index and offset, or null if outside every block. */
export function locate(c: SysCase, address: number): { block: number; offset: number } | null {
  const a = address >>> 0;
  for (let i = 0; i < c.bases.length; i++) {
    const offset = a - (c.bases[i] ?? 0);
    if (offset >= 0 && offset < (c.blocks[i]?.length ?? 0)) return { block: i, offset };
  }
  return null;
}

/** C `GETREGD(4*GETREGB(sel)) + GETREGD(off)` on a case's registers (null: no valid selector). */
export function memblkAddress(c: SysCase, sel: number, off: number): number | null {
  const reg = 4 * (c.regs[sel] ?? 0);
  if (reg > 252) return null;
  return (c.view.getUint32(reg, true) + c.view.getUint32(off, true)) >>> 0;
}

export interface FuzzOptions {
  /** Adjusts a random case (e.g. makes two strings equal) before it runs. */
  prepare?: (c: SysCase, r: Rng) => void;
  /** Sets up state both sides share (files ...) after `prepare`, before the case runs. */
  beforeCase?: (env: TestEnv, ref: RefSys, r: Rng) => void;
  /** Extra state to compare after a case; returns the differences found. */
  afterCase?: (env: TestEnv, ref: RefSys) => string[];
  /** Called when a case was thrown away (a fault on either side) to resynchronise the state. */
  onDiscard?: (env: TestEnv, ref: RefSys) => void;
  runs?: number;
}

/** 1 MiB of string-like random bytes (letters, some NULs) that cases take their blocks from. */
let pool: Uint8Array | undefined;
function bytePool(): Uint8Array {
  if (pool) return pool;
  const r = rng(0x5eed);
  pool = new Uint8Array(1 << 20).map(() => {
    const k = r.int(20);
    if (k < 2) return 0;
    if (k < 8) return 0x41 + r.int(26); // A-Z
    if (k < 14) return 0x61 + r.int(26); // a-z
    if (k < 15) return 0x5b + r.int(6); // [ \ ] ^ _ ` (between the cases)
    return r.int(256);
  });
  return pool;
}

/** Biased DWORD for offset/count registers: small, near a block end, or anything. */
function dword(r: Rng, size: number): number {
  const k = r.int(20);
  if (k < 8) return r.int(64);
  if (k < 13) return r.int(size);
  if (k < 17) return size - 1 - r.int(64);
  return r.u32();
}

function randomCase(r: Rng, bases: readonly number[], size: number): SysCase {
  const regs = new Uint8Array(256);
  const view = new DataView(regs.buffer);
  for (let i = 0; i < 256; i += 4) view.setUint32(i, dword(r, size), true);
  const pick = (): number => bases[r.int(bases.length)] ?? 0;
  view.setUint32(REG_0, bases[0] ?? 0, true);
  view.setUint32(REG_1, r.chance(0.8) ? (bases[1] ?? 0) : pick(), true);
  view.setUint32(REG_2, r.chance(0.8) ? (bases[2] ?? 0) : pick(), true);
  // BYTE registers R80-R111: memblk selectors (R95, R94 ...) mostly 0-2
  for (let i = REG_80; i < 256; i++) regs[i] = r.chance(0.85) ? r.int(3) : r.int(256);
  const p = bytePool();
  const blocks = bases.map(() => {
    const start = r.int(p.length - size);
    return p.slice(start, start + size);
  });
  return { regs, blocks, bases, view };
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  const n = a.length >> 2;
  const x = new Uint32Array(a.buffer, a.byteOffset, n);
  const y = new Uint32Array(b.buffer, b.byteOffset, n);
  for (let i = 0; i < n; i++) if (x[i] !== y[i]) return false;
  for (let i = n << 2; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function firstDiffs(a: Uint8Array, b: Uint8Array, limit = 8): string {
  const out: string[] = [];
  for (let i = 0; i < a.length && out.length < limit; i++) {
    if (a[i] !== b[i]) out.push(`+0x${i.toString(16)}: ts ${String(a[i])} c ${String(b[i])}`);
  }
  return out.join(", ");
}

function describeCase(fn: number, c: SysCase, seed: number): string {
  const regs = Array.from({ length: 64 }, (_, i) => c.view.getUint32(4 * i, true))
    .map((v, i) => `R${String(i)}=${v.toString(16)}`)
    .filter((_, i) => i < 16)
    .join(" ");
  const bytes = [...c.regs.subarray(REG_88, REG_96)].map((b) => b.toString(16)).join(" ");
  return `${sysLabel(fn)} (seed ${String(seed)})\n  ${regs}\n  R88-R95: ${bytes}`;
}

const isFault = (e: unknown): boolean =>
  e instanceof MemoryFault || e instanceof RegisterFault || e instanceof HandleFault;

/**
 * Runs `runs` random cases of SysFunc `fn` on both sides and throws on the first difference.
 * Fails if fewer than 10% of the cases could be compared. Returns the number compared.
 */
export function fuzzSysFunc(ref: RefSys, fn: number, options: FuzzOptions = {}): number {
  const runs = options.runs ?? FUZZ_RUNS;
  const seed = FUZZ_SEED ?? 0x5150 + fn;
  const r = rng(seed);
  const env: TestEnv = createTestEnv({ blockSize: ref.blockSize, bases: ref.bases });
  let compared = 0;
  for (let run = 0; run < runs; run++) {
    const c = randomCase(r, ref.bases, ref.blockSize);
    options.prepare?.(c, r);

    options.beforeCase?.(env, ref, r);
    env.cpu.regBytes.set(c.regs);
    env.mems.forEach((m, i) => {
      m.bytes.set(c.blocks[i] ?? new Uint8Array(0));
    });
    try {
      env.call(fn);
    } catch (error) {
      if (isFault(error)) {
        options.onDiscard?.(env, ref);
        continue;
      }
      throw error;
    }

    ref.regs.set(c.regs);
    c.blocks.forEach((b, i) => {
      ref.block(i).set(b);
    });
    try {
      ref.call(fn);
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError) {
        options.onDiscard?.(env, ref);
        continue;
      }
      throw error;
    }
    compared++;

    const problems: string[] = [];
    if (!equalBytes(env.cpu.regBytes, ref.regs)) {
      problems.push(`registers: ${firstDiffs(env.cpu.regBytes, ref.regs)}`);
    }
    env.mems.forEach((m, i) => {
      const cBlock = ref.block(i);
      if (!equalBytes(m.bytes, cBlock))
        problems.push(`block ${String(i)}: ${firstDiffs(m.bytes, cBlock)}`);
    });
    problems.push(...(options.afterCase?.(env, ref) ?? []));
    if (problems.length > 0) {
      throw new Error(
        `${describeCase(fn, c, seed)} (run ${String(run)})\n  ${problems.join("\n  ")}`,
      );
    }
  }
  if (compared < runs / 10) {
    throw new Error(`${sysLabel(fn)}: only ${String(compared)} of ${String(runs)} cases compared`);
  }
  return compared;
}
