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
