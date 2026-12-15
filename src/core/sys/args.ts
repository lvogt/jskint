// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

import type { KCPU } from "../cpu/cpu.ts";
import type { KE } from "../ke.ts";

/**
 * A memblk selector byte pointed beyond the 256-byte register file. C reads `Kregs[4*b]`
 * regardless, i.e. whatever global follows the registers, and uses that as a pointer.
 */
export class RegisterFault extends RangeError {
  override name = "RegisterFault";
}

/**
 * A SysFunc got a handle (bitmap, .KE, memory block ...) that is not one the port handed out.
 * C uses whatever DWORD it gets as a pointer and crashes or corrupts memory.
 */
export class HandleFault extends Error {
  override name = "HandleFault";
}

/**
 * C `GETREGD(4*(DWORD)GETREGB(sel))`: the base pointer of the memblk that byte register `sel`
 * selects (0 = R0 = the .KE block, 1 = R1, 2 = R2; other values take whichever DWORD
 * register `4*b` is, as in C).
 */
export function memblkBase(cpu: KCPU, sel: number): number {
  const reg = 4 * cpu.getRegU8(sel);
  if (reg > 252) {
    throw new RegisterFault(`memblk selector ${String(reg / 4)} is beyond the registers`);
  }
  return cpu.getRegU32(reg);
}

/** C `(BYTE *)GETREGD(4*(DWORD)GETREGB(sel)) + GETREGD(off)`: a pointer into a memblk. */
export function memblkPtr(cpu: KCPU, sel: number, off: number): number {
  return (memblkBase(cpu, sel) + cpu.getRegU32(off)) >>> 0;
}

/** C `pKE->pKode + GETREGD(off)`: a pointer into the running .KE's block (R0's memblk). */
export function kodePtr(cpu: KCPU, ke: KE, off: number): number {
  return (ke.base + cpu.getRegU32(off)) >>> 0;
}
