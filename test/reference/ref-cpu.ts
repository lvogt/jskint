// Loader for the reference KCPU (original C ExecKE compiled to WebAssembly by
// `pnpm build:reference`). Everything returns undefined when the build is missing, so tests
// depending on it can be skipped.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { missingReference } from "./require.ts";

const buildDir = fileURLToPath(new URL("../../reference/build/", import.meta.url));
const wasmPath = `${buildDir}kcpu-ref.wasm`;
const casesPath = `${buildDir}cases.json`;

interface RefExports {
  memory: WebAssembly.Memory;
  __stack_pointer: WebAssembly.Global;
  regs(): number;
  kode(): number;
  kodeSize(): number;
  getResult(): number;
  setResult(v: number): void;
  getSignedMath(): number;
  setSignedMath(v: number): void;
  getKillPgm(): number;
  setKillPgm(v: number): void;
  steps(): number;
  stepLimitHit(): number;
  exec(limit: number): number;
  kfAdd(a: number, b: number): number;
  kfSub(a: number, b: number): number;
  kfMul(a: number, b: number): number;
  kfDiv(a: number, b: number): number;
  kfNeg(a: number): number;
  kfSqr(a: number): number;
}

/** Case labels of the original ExecKE() switches (from reference/build/cases.json). */
export interface ReferenceCases {
  main: number[];
  fe: number[];
  ff: number[];
}

export class RefCpu {
  readonly exports: RefExports;
  /** View of the 256-byte register file inside wasm memory. */
  readonly regs: Uint8Array;
  /** View of the kode block inside wasm memory. */
  readonly kode: Uint8Array;
  /** Absolute (wasm) address of the kode block; 64 KiB-aligned. */
  readonly kodeBase: number;
  /** SysFunc numbers called during the last exec(). */
  sysCalls: number[] = [];
  /** Initial C stack pointer; a trap leaves the stack pointer wherever it was. */
  private readonly stackPointer: number;

  constructor(module: WebAssembly.Module) {
    const instance = new WebAssembly.Instance(module, {
      env: {
        sysfunc: (fn: number) => {
          this.sysCalls.push(fn);
        },
        systemMessage: () => {
          throw new Error("reference SystemMessage() called");
        },
      },
    });
    this.exports = instance.exports as unknown as RefExports;
    const buffer = this.exports.memory.buffer;
    this.regs = new Uint8Array(buffer, this.exports.regs(), 256);
    this.kodeBase = this.exports.kode();
    this.kode = new Uint8Array(buffer, this.kodeBase, this.exports.kodeSize());
    this.stackPointer = this.exports.__stack_pointer.value as number;
  }

  exec(limit: number): number {
    this.sysCalls = [];
    this.exports.__stack_pointer.value = this.stackPointer;
    return this.exports.exec(limit);
  }
}

let module: WebAssembly.Module | undefined;

export function referenceAvailable(): boolean {
  return existsSync(wasmPath) && existsSync(casesPath);
}

/** A fresh reference CPU instance, or undefined if the reference is not built. */
export function createRefCpu(): RefCpu | undefined {
  if (!referenceAvailable()) {
    missingReference("reference/build/kcpu-ref.wasm");
    return;
  }
  module ??= new WebAssembly.Module(readFileSync(wasmPath));
  return new RefCpu(module);
}

/** Case labels per switch of KINT 5.0's ExecKE(): other counts mean a broken extraction. */
const EXPECTED_COUNTS: Record<keyof ReferenceCases, number> = { main: 256, fe: 211, ff: 117 };

export function referenceCases(): ReferenceCases | undefined {
  if (!referenceAvailable()) {
    missingReference("reference/build/cases.json");
    return;
  }
  const cases = JSON.parse(readFileSync(casesPath, "utf8")) as ReferenceCases;
  for (const [key, expected] of Object.entries(EXPECTED_COUNTS)) {
    const count = cases[key as keyof ReferenceCases].length;
    if (count !== expected) {
      throw new Error(
        `cases.json: ${String(count)} ${key} cases, expected ${String(expected)}; ` +
          "rebuild with pnpm build:reference",
      );
    }
  }
  return cases;
}
