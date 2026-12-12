/**
 * The C library string and memory functions SysFunc() calls, on K memory (AddressSpace
 * addresses). KINT 5.0's kint.exe (TDM-GCC 5.1) imports them from Windows' msvcrt.dll; where
 * that matters the behaviour follows msvcrt.dll, as far as known without running it:
 *
 * - `memcpy` = `memmove`: msvcrt's memcpy handles overlapping ranges like memmove (unverified
 *   assumption). `strcpy` / `strcat` with overlapping strings are undefined in C; here they
 *   move the bytes like memmove as well.
 * - `strcmp` returns -1, 0 or 1 (msvcrt's x86 code; unverified assumption). `_stricmp`
 *   returns the difference of the first differing bytes after folding, `f - l`, as the
 *   CRT's `__ascii_stricmp` does (unverified assumption), so SYS_STRICMP's R95 can be any
 *   byte. Both compare unsigned bytes. `_stricmp` folds only A-Z: kint.exe never calls
 *   setlocale, so msvcrt stays in the "C" locale.
 *
 * Faults: a function that writes or reads a whole range (memset, memmove, the copy of
 * strcpy) checks the range first and throws MemoryFault without changing anything; C writes
 * until it crashes. Comparisons read only as far as C does (up to the first difference or
 * NUL), so they fault only where C would read outside the block.
 */
import { type AddressSpace, MemoryFault } from "../address-space.ts";

/** C memmove (and msvcrt memcpy): copies `n` bytes, overlapping ranges as if via a buffer. */
export function memmove(space: AddressSpace, dst: number, src: number, n: number): void {
  if (n === 0) return;
  const s = space.at(src, n);
  const sBytes = space.u8;
  const d = space.at(dst, n);
  const dBytes = space.u8;
  if (sBytes === dBytes) dBytes.copyWithin(d, s, s + n);
  else dBytes.set(sBytes.subarray(s, s + n), d);
}

/** C memset: `n` bytes of `value & 0xff`. */
export function memset(space: AddressSpace, dst: number, value: number, n: number): void {
  if (n === 0) return;
  const d = space.at(dst, n);
  space.u8.fill(value & 0xff, d, d + n);
}

/** C strcpy (overlap: like memmove). */
export function strcpy(space: AddressSpace, dst: number, src: number): void {
  memmove(space, dst, src, space.strlen(src) + 1);
}

/** C strcat (overlap: like memmove). */
export function strcat(space: AddressSpace, dst: number, src: number): void {
  const end = (dst + space.strlen(dst)) >>> 0;
  memmove(space, end, src, space.strlen(src) + 1);
}

/** C strcmp: -1, 0 or 1. */
export function strcmp(space: AddressSpace, a: number, b: number): number {
  return compare(space, a, b, Number.POSITIVE_INFINITY, true, false);
}

/** msvcrt _stricmp in the "C" locale: A-Z compare as a-z; returns `f - l` (-255 ... 255). */
export function stricmp(space: AddressSpace, a: number, b: number): number {
  return compare(space, a, b, Number.POSITIVE_INFINITY, true, true);
}

/** C memcmp of `n` bytes: -1, 0 or 1 (SysFunc only uses the sign). */
export function memcmp(space: AddressSpace, a: number, b: number, n: number): number {
  return n === 0 ? 0 : compare(space, a, b, n, false, false);
}

function compare(
  space: AddressSpace,
  a: number,
  b: number,
  n: number,
  string: boolean,
  fold: boolean,
): number {
  const ao = space.at(a, 1);
  const aBytes = space.u8;
  const bo = space.at(b, 1);
  const bBytes = space.u8;
  const aLeft = aBytes.length - ao;
  const bLeft = bBytes.length - bo;
  for (let i = 0; i < n; i++) {
    if (i >= aLeft) throw new MemoryFault((a + i) >>> 0);
    if (i >= bLeft) throw new MemoryFault((b + i) >>> 0);
    let x = aBytes[ao + i] ?? 0;
    let y = bBytes[bo + i] ?? 0;
    if (fold) {
      if (x >= 0x41 && x <= 0x5a) x += 0x20;
      if (y >= 0x41 && y <= 0x5a) y += 0x20;
    }
    if (x !== y) {
      if (fold) return x - y;
      return x < y ? -1 : 1;
    }
    if (string && x === 0) return 0;
  }
  return 0;
}
