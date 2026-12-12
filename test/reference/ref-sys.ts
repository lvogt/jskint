// Loader for the SysFunc reference module (cases of the original KINT SysFunc() compiled to
// WebAssembly by `pnpm build:reference`, see reference/sys-harness.c). Returns undefined when
// the build is missing, so tests depending on it can be skipped.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { missingReference } from "./require.ts";

const wasmPath = fileURLToPath(new URL("../../reference/build/sys-ref.wasm", import.meta.url));

interface SysExports {
  memory: WebAssembly.Memory;
  __stack_pointer: WebAssembly.Global;
  regs(): number;
  blocks(): number;
  blockCount(): number;
  blockSize(): number;
  call(fn: number): void;
  // system group: the in-memory file and the bump allocator of the INI cases
  heapReset(): void;
  fileData(): number;
  fileLength(): number;
  fileExists(): number;
  setFile(length: number, exists: number): void;
}

export class RefSys {
  readonly exports: SysExports;
  /** The 256-byte register file inside wasm memory. */
  readonly regs: Uint8Array;
  /** Wasm (= TypeScript address space) addresses of the 64 KiB-aligned blocks; 0 is the .KE. */
  readonly bases: readonly number[];
  readonly blockSize: number;
  /** Initial C stack pointer; a trap leaves the stack pointer wherever it was. */
  private readonly stackPointer: number;

  constructor(module: WebAssembly.Module) {
    const instance = new WebAssembly.Instance(module, {});
    this.exports = instance.exports as unknown as SysExports;
    this.regs = new Uint8Array(this.exports.memory.buffer, this.exports.regs(), 256);
    this.blockSize = this.exports.blockSize();
    const first = this.exports.blocks();
    this.bases = Array.from(
      { length: this.exports.blockCount() },
      (_, i) => first + i * this.blockSize,
    );
    this.stackPointer = this.exports.__stack_pointer.value as number;
  }

  /** The bytes of block `i` inside wasm memory. */
  block(i: number): Uint8Array {
    return new Uint8Array(this.exports.memory.buffer, this.bases[i], this.blockSize);
  }

  /** The file of the INI cases (the one in-memory file of the harness, any name). */
  readonly file: RefFile = {
    get: () =>
      this.exports.fileExists() === 0
        ? null
        : new Uint8Array(
            this.exports.memory.buffer,
            this.exports.fileData(),
            this.exports.fileLength(),
          ).slice(),
    set: (content) => {
      if (content) {
        new Uint8Array(this.exports.memory.buffer, this.exports.fileData(), content.length).set(
          content,
        );
      }
      this.exports.setFile(content?.length ?? 0, content ? 1 : 0);
    },
  };

  /** Frees everything the C code malloc'd (the heap is a bump allocator). */
  heapReset(): void {
    this.exports.heapReset();
  }

  /** Runs SysFunc `fn` for the .KE in block 0. */
  call(fn: number): void {
    this.exports.__stack_pointer.value = this.stackPointer;
    this.exports.call(fn);
  }
}

/** The in-memory file the INI functions' Kopen/Kread/Kwrite stubs work on (null: none). */
export interface RefFile {
  get(): Uint8Array | null;
  set(content: Uint8Array | null): void;
}

let module: WebAssembly.Module | undefined;

/** A fresh reference SysFunc instance, or undefined if the reference is not built. */
export function createRefSys(): RefSys | undefined {
  if (!existsSync(wasmPath)) {
    missingReference("reference/build/sys-ref.wasm");
    return;
  }
  module ??= new WebAssembly.Module(readFileSync(wasmPath));
  return new RefSys(module);
}
