// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

/**
 * x86 #DE (divide error): integer division by zero, or a signed 32-bit INT_MIN / -1. The
 * original takes the processor exception and crashes (main.c `unhandled_handler` shows
 * "DEBUG" with KPC = R3); here exec() throws this, with R3 still at the dividing instruction.
 */
export class DivideFault extends Error {
  override name = "DivideFault";
}

/** C `a / b` on ints (IDIV / DIV): truncating, a DivideFault where x86 raises #DE. */
export function idiv(a: number, b: number): number {
  if (b === 0 || (b === -1 && a === -0x80000000)) throw new DivideFault("Integer divide error");
  return Math.trunc(a / b);
}

/** C `a % b` on ints (IDIV / DIV remainder): a DivideFault where x86 raises #DE. */
export function imod(a: number, b: number): number {
  if (b === 0 || (b === -1 && a === -0x80000000)) throw new DivideFault("Integer divide error");
  return a % b;
}

/**
 * An instruction the published source does not define: main opcode 0x7B, which it marks
 * "unused", or a 0xFE/0xFF sub-op without a case. C runs both as no-ops, but a game that
 * executes one expects it to do something the source does not, and running on would go wrong
 * (e.g. wait forever). exec() throws this instead, and the program ends. The unused cases C
 * spells out as empty (main 0x00-0x02, 0x7C, LEA/PEA modes 5-7) stay no-ops.
 */
export class UnsupportedOpcode extends Error {
  override name = "UnsupportedOpcode";
  readonly opcode: number;

  constructor(opcode: number) {
    const hex = (opcode & 0xffff).toString(16).toUpperCase().padStart(4, "0");
    super(`Unsupported instruction 0x${hex}`);
    this.opcode = opcode & 0xffff;
  }
}
