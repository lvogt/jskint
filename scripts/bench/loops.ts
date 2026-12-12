// CPU throughput benchmark: hand-assembled loops of typical instruction mixes, run through
// KCPU.exec(), measured in million instructions per second (MIPS). Platform-neutral: used by
// scripts/bench-cpu.ts (Node) and bench.html (browsers).
import { AddressSpace } from "../../src/core/address-space.ts";
import {
  REG_3,
  REG_5,
  REG_14,
  REG_15,
  REG_16,
  REG_17,
  REG_18,
  REG_20,
  REG_24,
  REG_28,
} from "../../src/core/constants.ts";
import { KCPU } from "../../src/core/cpu/cpu.ts";
import { KE } from "../../src/core/ke.ts";
import { KMemory } from "../../src/core/memory.ts";

const KODE_SIZE = 0x10000;
const CODE = 0x400;
const SUB = 0x800;
const DATA = 0x2000;
const STACK = 0x3000;

/** Assembles instructions at CODE, closing the loop with JMP -offset back to CODE. */
function program(instructions: number[][], sub: number[][] = []): Uint16Array {
  const words = instructions.flat();
  const kode = new Uint16Array(KODE_SIZE / 2);
  kode.set(words, CODE / 2);
  const jmpAt = CODE + words.length * 2;
  const off = (CODE - (jmpAt + 2)) / 2; // words, relative to the PC after the opcode
  if (off < -256) throw new Error("loop too long for a short jump");
  kode[jmpAt / 2] = 0xf900 | (off + 256);
  kode.set(sub.flat(), SUB / 2);
  return kode;
}

const lo = (dw: number): number => dw & 0xffff;
const hi = (dw: number): number => dw >>> 16;

export const loops: Record<string, Uint16Array> = {
  "int alu": program([
    [0x1100 | REG_16, REG_20], // ADD d,d
    [0x2600 | REG_17, REG_16], // XOR d,d
    [0x2900 | REG_16, REG_18], // CMP d,d
    [0x3200 | REG_18, REG_17], // LDR d,d
    [0xbf00 | REG_17, 3], // SHL d,=wval
  ]),
  memory: program([
    [0x3a00 | REG_16, REG_24], // LD0 d,d
    [0x1100 | REG_16, REG_20], // ADD d,d
    [0x4600 | REG_16, REG_24], // ST0 d,d
    [0x9a00 | REG_17, lo(DATA + 8), hi(DATA + 8)], // LD0 d,=dval
    [0xa400 | REG_17, lo(DATA + 13), hi(DATA + 13)], // ST0 b,=dval
  ]),
  "call/stack": program(
    [[0xb600 | REG_28, lo(SUB), hi(SUB)]], // JSR d,=dval
    [[0x9300 | REG_16], [0x9600 | REG_17], [0xfd00]], // PUSH d / POP d / RET
  ),
  branches: program([
    [0x2900 | REG_16, REG_18], // CMP d,d
    [0xea00], // JNE +0
    [0x8700 | REG_16], // INC d
    [0xe800], // JE +0
  ]),
  // Single-precision float stack (KINT 3.1+)
  "float stack": program([
    [0xfe8e, REG_16], // I2F
    [0xfe8e, REG_20], // I2F
    [0xfe8a], // FMUL
    [0xfe8e, REG_20], // I2F
    [0xfe88], // FADD
    [0xfe85, REG_17], // POF -> register
  ]),
  // Soft float (KINT 5.0): KFADD / KFMUL / KFDIV
  "soft float": program([[0xfe90], [0xfe92], [0xfe93]]),
};

function machine(kode: Uint16Array): { cpu: KCPU; ke: KE } {
  const space = new AddressSpace();
  const mem = new KMemory(new Uint8Array(kode.buffer));
  const ke = new KE({
    name: "bench",
    mem,
    reqMajor: 5,
    reqMinor: 0,
    codeSize: KODE_SIZE,
    stackBase: 0,
  });
  ke.base = space.map(mem);
  const cpu = new KCPU(space);
  cpu.mainKE = ke;
  cpu.setRegU32(REG_3, CODE);
  cpu.setRegU32(REG_5, STACK);
  cpu.setRegU32(REG_16, 12345);
  cpu.setRegU32(REG_18, 777);
  cpu.setRegU32(REG_20, 3);
  cpu.setRegU32(REG_24, DATA);
  cpu.setRegU32(REG_28, 0);
  cpu.setRegU32(REG_15, 0x3fc00000); // 1.5f
  cpu.setRegU32(REG_14, 0x40490fdb); // pi
  return { cpu, ke };
}

/** Runs one loop for about `seconds` (after a warm-up); returns MIPS. */
export function bench(kode: Uint16Array, seconds: number): number {
  const { cpu, ke } = machine(kode);
  const chunk = 1_000_000;
  // Warm up the JIT.
  for (let i = 0; i < 5; i++) cpu.exec(ke, chunk);
  let steps = 0;
  const start = performance.now();
  let elapsed = 0;
  while (elapsed < seconds * 1000) {
    cpu.exec(ke, chunk);
    steps += cpu.steps;
    elapsed = performance.now() - start;
  }
  if (cpu.halted) throw new Error("benchmark loop halted");
  return steps / elapsed / 1000;
}

/** Runs every loop; calls `report` after each. */
export function benchAll(seconds: number, report: (name: string, mips: number) => void): void {
  for (const [name, kode] of Object.entries(loops)) {
    report(name, bench(kode, seconds));
  }
}
