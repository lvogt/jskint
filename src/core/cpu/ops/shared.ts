// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// Code shared between opcode groups: the targets of `goto ijmp` / `goto kjmp` in ExecKE().
import type { KCPU } from "../cpu.ts";

/**
 * IJMP tail (`ijmp:` label). PC points at a DWORD table offset; the table is
 * [count, target0, target1, ...]. `index` (C: dw2) is clamped to count (the default entry).
 */
export function ijmp(cpu: KCPU, index: number): void {
  const s = cpu.space;
  let pMem = cpu.k(s.getU32(cpu.pc)); // don't bother to advance PC, we're jumping
  const dw = s.getU32(pMem); // number of entries in table
  let dw2 = index > dw ? dw : index;
  dw2 = (dw2 + 1) >>> 0; // also skip "number of entries" DWORD
  pMem = (pMem + 4 * dw2) >>> 0; // skip to the entry (default if past end of table)
  cpu.pc = cpu.k(s.getU32(pMem));
}

/**
 * KJMP tail (`kjmp:` label). PC points at a DWORD table offset; the table is
 * [count, (value, target) * count, defaultTarget]. Jumps to the target whose value is `key`.
 */
export function kjmp(cpu: KCPU, key: number): void {
  const s = cpu.space;
  let pMem = cpu.k(s.getU32(cpu.pc)); // don't bother to advance PC, we're jumping
  let dw = s.getU32(pMem); // number of entries in table
  pMem = (pMem + 4) >>> 0;
  while (dw--) {
    if (key === s.getU32(pMem)) {
      pMem = (pMem + 4) >>> 0; // skip value, point at jmp address
      break;
    }
    pMem = (pMem + 8) >>> 0; // skip value & jump address
  }
  cpu.pc = cpu.k(s.getU32(pMem));
}
