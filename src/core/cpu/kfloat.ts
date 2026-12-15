// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// Soft-float routines of KINT 5.0 (float.c): IEEE single precision implemented with integer
// arithmetic, so results are identical on every platform. Floats are passed and returned as
// their 32-bit patterns (C: KFf4 reinterpreted as DWORD).
//
// Literal port (`kf*Literal`), including its quirks (rounding, NaN handling, zero * inf = inf, ...). All
// intermediates provably stay below 2^32 (KFu4 values are kept as unsigned numbers, wrapping
// subtractions use `>>> 0`), so plain numbers are used; the only 64-bit product (KFmul) is split
// exactly into 32-bit halves.

import { f32ToU32, u32ToF32 } from "./bits.ts";

const HIDDEN = 1 << 26; // 1 << (24 - 1 + 3): hidden bit position with 3 guard bits
const QNAN = 1 << 22; // 1 << (24 - 2)
const SIGN = 0x80000000;

function pack(s: number, e: number, f: number): number {
  return (((s & 1) << 31) | ((e & 255) << 23) | (f & 0x7fffff)) >>> 0;
}

/** Right shift keeping a sticky bit (optionally: plain shift as in KFadd's same-sign path). */
function shiftSticky(f: number, ed: number, sticky: boolean): number {
  if (ed <= 3 + 24) {
    let r = f >>> ed;
    if (sticky && f << (32 - ed) !== 0) r |= 1;
    return r;
  }
  return f !== 0 ? 1 : 0;
}

/** KFadd (`sub` false) and KFsub (`sub` true): same code, KFsub flips B's sign and keeps sticky bits. */
function addSub(a: number, b: number, sub: boolean): number {
  const aS = a >>> 31;
  const aE = (a >>> 23) & 255;
  let aF = (a & 0x7fffff) << 3;
  let bS = b >>> 31;
  const bE = (b >>> 23) & 255;
  let bF = (b & 0x7fffff) << 3;
  if (sub && !(bE === 255 && bF !== 0)) bS ^= 1;

  let rS: number;
  let rE: number;
  let rF: number;
  let ediff: number;

  if (aS === bS) {
    rS = aS;
    ediff = aE - bE;
    addDone: {
      addPre3: {
        if (ediff > 0) {
          rE = aE;
          if (bE === 0) {
            if (bF === 0) {
              rF = aF;
              break addDone;
            }
            ediff--;
            if (ediff === 0) {
              rF = aF + bF;
              break addPre3;
            }
            if (aE === 255) {
              rF = aF;
              break addDone;
            }
          } else {
            if (aE === 255) {
              rF = aF;
              break addDone;
            }
            bF |= HIDDEN;
          }
          bF = shiftSticky(bF, ediff, sub);
          rF = aF + bF;
        } else if (ediff < 0) {
          ediff = -ediff;
          rE = bE;
          if (aE === 0) {
            if (aF === 0) {
              rF = bF;
              break addDone;
            }
            ediff--;
            if (ediff === 0) {
              rF = bF + aF;
              break addPre3;
            }
            if (bE === 255) {
              rF = bF;
              break addDone;
            }
          } else {
            if (bE === 255) {
              rF = bF;
              break addDone;
            }
            aF |= HIDDEN;
          }
          aF = shiftSticky(aF, ediff, sub);
          rF = bF + aF;
        } else {
          if (((aE + 1) & 255) <= 1) {
            if (aE === 0) {
              rE = 0;
              if (aF === 0) {
                rF = bF;
              } else if (bF === 0) {
                rF = aF;
              } else {
                rF = aF + bF;
                if (rF & HIDDEN) {
                  rF &= ~HIDDEN;
                  rE = 1;
                }
              }
              break addDone;
            }
            rE = 255;
            if (aF === 0) rF = bF;
            else if (bF === 0) rF = aF;
            else {
              aF >>>= 3;
              bF >>>= 3;
              if (aF & QNAN && !(bF & QNAN)) {
                rS = bS;
                rF = bF;
              } else {
                rS = aS;
                rF = aF;
              }
              rF <<= 3;
            }
            break addDone;
          }
          rF = aF + bF;
          rE = aE + 1;
          rF = (rF >>> 1) | (rF & 1);
          if (rE === 255) rF = 0;
          break addDone;
        }
      }
      // add3
      if (rF & HIDDEN) {
        rF &= ~HIDDEN;
        rE++;
        rF = (rF >>> 1) | (rF & 1);
        if (rE === 255) rF = 0;
      }
    }
  } else {
    ediff = aE - bE;
    let norm = false;
    subDone: {
      subPre3: {
        if (ediff > 0) {
          rE = aE;
          rS = aS;
          if (bE === 0) {
            if (bF === 0) {
              rF = aF;
              break subDone;
            }
            ediff--;
            if (ediff === 0) {
              rF = (aF - bF) >>> 0;
              break subPre3;
            }
            if (aE === 255) {
              rF = aF;
              break subDone;
            }
          } else {
            if (aE === 255) {
              rF = aF;
              break subDone;
            }
            bF |= HIDDEN;
          }
          bF = shiftSticky(bF, ediff, true);
          rF = (aF - bF) >>> 0;
        } else if (ediff < 0) {
          ediff = -ediff;
          rE = bE;
          rS = bS;
          if (aE === 0) {
            if (aF === 0) {
              rF = bF;
              break subDone;
            }
            ediff--;
            if (ediff === 0) {
              rF = (bF - aF) >>> 0;
              break subPre3;
            }
            if (bE === 255) {
              rF = bF;
              break subDone;
            }
          } else {
            if (bE === 255) {
              rF = bF;
              break subDone;
            }
            aF |= HIDDEN;
          }
          aF = shiftSticky(aF, ediff, true);
          rF = (bF - aF) >>> 0;
        } else {
          if (((aE + 1) & 255) <= 1) {
            if (aE === 0) {
              rE = 0;
              if (aF === 0) {
                rF = bF;
                rS = bF === 0 ? 0 : bS;
              } else if (bF === 0) {
                rF = aF;
                rS = aS;
              } else {
                rF = (aF - bF) >>> 0;
                rS = aS;
                if (rF & HIDDEN) {
                  rF = (bF - aF) >>> 0;
                  rS = bS;
                } else if (rF === 0) rS = 0;
              }
              break subDone;
            }
            rE = 255;
            if (aF === 0) {
              if (bF === 0) {
                rS = 0;
                rF = ((QNAN << 1) - 1) << 3;
              } else {
                rS = bS;
                rF = bF;
              }
            } else if (bF === 0) {
              rS = aS;
              rF = aF;
            } else {
              aF >>>= 3;
              bF >>>= 3;
              if (aF & QNAN && !(bF & QNAN)) {
                rS = bS;
                rF = bF;
              } else {
                rS = aS;
                rF = aF;
              }
              rF <<= 3;
            }
            break subDone;
          }
          rE = aE;
          rF = (aF - bF) >>> 0;
          rS = aS;
          if (rF & HIDDEN) {
            rF = (bF - aF) >>> 0;
            rS = bS;
          } else if (rF === 0) {
            rE = 0;
            rS = 0;
            break subDone;
          }
          norm = true;
          break subPre3;
        }
      }
      // sub3
      if (!norm && rF & HIDDEN) {
        rF &= HIDDEN - 1;
        norm = true;
      }
      if (norm) {
        let diff = Math.clz32(rF) - 5; // KCLZ, minus (32 - (3 + 24))
        rF = (rF << diff) >>> 0;
        if (rE <= diff) {
          diff = diff - rE + 1;
          rF = ((rF >>> diff) | (rF << (32 - diff) !== 0 ? 1 : 0)) >>> 0;
          rE = 0;
        } else {
          rE -= diff;
          rF = (rF & ~HIDDEN) >>> 0;
        }
      }
    }
  }

  if (rF & 7) {
    if ((rF & 15) !== 4) rF += 4;
  }
  if (rF & HIDDEN) {
    rF &= ~HIDDEN;
    rE++;
    if (rE === 255) rF = 0;
  }
  rF >>>= 3;
  if (rE === 255 && rF !== 0) rF |= QNAN;
  return pack(rS, rE, rF);
}

/**
 * Common tail of KFmul/KFdiv/KFsqr for R_c == 0: rounds `rF` (3 guard bits) at biased exponent
 * `rE` (already +127), handling overflow to inf and denormals. Returns exponent/fraction bits.
 */
function scaleResult(rE: number, rF: number): number {
  if (rE > 0) {
    if (rF & 7) {
      if ((rF & 15) !== 4) rF += 4;
    }
    if (rF & (1 << 27)) {
      rF &= ~(1 << 27);
      rE++;
    }
    rF >>>= 3;
    if (rE >= 255) return pack(0, 255, 0);
    return pack(0, rE, rF);
  }
  rE = -rE + 1;
  if (rE <= 3 + 24) {
    rF = (rF >>> rE) | (rF << (32 - rE) !== 0 ? 1 : 0);
    if (rF & 7) {
      if ((rF & 15) !== 4) rF += 4;
    }
    if (rF & HIDDEN) return pack(0, 1, 0);
    return pack(0, 0, rF >>> 3);
  }
  // rF = 1, rounded (1 -> 5) and shifted (5 >> 3) is always 0
  return pack(0, 0, 0);
}

/** Splits a denormal/normal operand like the head of KFmul/KFdiv/KFsqr. */
interface Unpacked {
  s: number;
  e: number;
  f: number;
  c: number;
}

function unpack(x: number, zeroIsSpecial: boolean): Unpacked {
  let f = x & 0x7fffff;
  let e = (x >>> 23) & 255;
  const s = x >>> 31;
  let c = 0;
  if (e === 255) {
    c = f === 0 ? 2 : 3;
  } else if (e === 0) {
    if (f === 0 && zeroIsSpecial) {
      c = 1; // KFsqr keeps this; KFmul/KFdiv overwrite it with 0 below
    } else {
      const shift = Math.clz32(f) - 8; // KCLZ, minus (32 - 24)
      f = (f << (shift + 3)) >>> 0;
      e -= 127 - 1 + shift;
    }
  } else {
    f = ((f | (1 << 23)) << 3) >>> 0;
    e -= 127;
  }
  return { s, e, f, c };
}

export function kfAddLiteral(a: number, b: number): number {
  return addSub(a >>> 0, b >>> 0, false);
}

export function kfSubLiteral(a: number, b: number): number {
  return addSub(a >>> 0, b >>> 0, true);
}

export function kfMulLiteral(a: number, b: number): number {
  const A = unpack(a >>> 0, false);
  const B = unpack(b >>> 0, false);
  let rS = A.s ^ B.s;
  let rE = A.e + B.e + 1;
  let rF: number;
  let rC: number;
  switch ((A.c << 2) | B.c) {
    case 0: {
      rC = 0;
      // 64-bit product A.f * B.f (< 2^54) split exactly: p = hi * 2^32 + lo
      const bl = B.f & 0xffff;
      const bh = B.f >>> 16;
      const p2 = A.f * bh; // < 2^38
      const q = Math.floor(p2 / 65536);
      const sLow = A.f * bl + (p2 - q * 65536) * 65536; // < 2^44
      const hi = q + Math.floor(sLow / 4294967296);
      const lo = sLow % 4294967296;
      // f0 = f1 << (32-26) | f0 >> 26 | ((f0 << (32-26)) != 0)
      rF = (hi << 6) | (lo >>> 26) | (lo & 0x3ffffff ? 1 : 0);
      if (rF & (1 << 27)) rF = (rF >>> 1) | (rF & 1);
      else rE--;
      break;
    }
    case 15:
      if (A.f & QNAN && !(B.f & QNAN)) {
        rS = B.s;
        rF = B.f;
      } else {
        rS = A.s;
        rF = A.f;
      }
      rC = 3;
      break;
    case 12:
    case 14:
    case 13:
      rS = A.s;
      rF = A.f;
      rC = A.c;
      break;
    case 10:
    case 8:
    case 4:
    case 5:
      rF = A.f;
      rC = A.c;
      break;
    case 3:
    case 11:
    case 7:
      rS = B.s;
      rF = B.f;
      rC = B.c;
      break;
    case 2:
    case 1:
      rF = B.f;
      rC = B.c;
      break;
    default: // 9, 6
      rS = 0;
      rC = 3;
      rF = (QNAN << 1) - 1;
      break;
  }
  return finish(rS, rC, rE, rF);
}

/** Final switch (R_c) shared by KFmul/KFdiv/KFsqr. */
function finish(rS: number, rC: number, rE: number, rF: number): number {
  switch (rC) {
    case 0:
      return (scaleResult(rE + 127, rF) | (rS << 31)) >>> 0;
    case 1:
      return pack(rS, 0, 0);
    case 2:
      return pack(rS, 255, 0);
    default:
      return pack(rS, 255, rF | QNAN);
  }
}

export function kfDivLiteral(a: number, b: number): number {
  const A = unpack(a >>> 0, false);
  const B = unpack(b >>> 0, false);
  let rS = A.s ^ B.s;
  let rE = A.e - B.e;
  let rF = 0;
  let rC: number;
  switch ((A.c << 2) | B.c) {
    case 0: {
      rC = 0;
      let count = 3 + 24;
      let u = (A.f << (32 - (3 + 24))) >>> 0;
      const v = (B.f << (32 - (3 + 24))) >>> 0;
      rF = 0;
      if (u >= v) {
        u = (u - v) >>> 0;
        rF |= 1;
        count--;
      } else rE--;
      do {
        const msb = u >= 0x80000000;
        u = (u + u) >>> 0;
        rF += rF;
        if (msb || u >= v) {
          u = (u - v) >>> 0;
          rF |= 1;
        }
      } while (--count > 0);
      rF |= u === 0 ? 0 : 1;
      break;
    }
    case 15:
      if (A.f & QNAN && !(B.f & QNAN)) {
        rS = B.s;
        rF = B.f;
      } else {
        rS = A.s;
        rF = A.f;
      }
      rC = 3;
      break;
    case 12:
    case 14:
    case 13:
      rS = A.s;
      rF = A.f;
      rC = A.c;
      break;
    case 3:
    case 11:
    case 7:
      rS = B.s;
      rF = B.f;
      rC = B.c;
      break;
    case 2:
    case 6:
    case 4:
      rC = 1;
      break;
    case 1:
    case 9:
    case 8:
      rC = 2;
      break;
    default: // 10, 5
      rS = 0;
      rC = 3;
      rF = (QNAN << 1) - 1;
      break;
  }
  return finish(rS, rC, rE, rF);
}

export function kfNeg(a: number): number {
  return (a ^ SIGN) >>> 0;
}

export function kfSqrLiteral(a: number): number {
  a >>>= 0;
  const A = unpack(a, true);
  let rS: number;
  let rE = 0;
  let rF = 0;
  let rC: number;
  switch (A.c) {
    case 3:
      rF = A.f;
      rS = A.s;
      rC = 3;
      break;
    case 2:
      rS = 0;
      if (A.s) {
        rC = 3;
        rF = (QNAN << 1) - 1;
      } else rC = 2;
      break;
    case 1:
      rS = A.s;
      rC = 1;
      break;
    default: {
      rS = 0;
      if (A.s) {
        rC = 3;
        rF = (QNAN << 1) - 1;
        break;
      }
      rC = 0;
      let af = A.f;
      if (A.e & 1) af += af;
      rE = A.e >> 1;
      let sf = 0;
      rF = 0;
      let q = (1 << (3 + 24)) >>> 1;
      while (q !== 1 << 2) {
        const t = sf + q;
        if (t <= af) {
          sf = t + q;
          af -= t;
          rF += q;
        }
        af = (af + af) >>> 0;
        q >>>= 1;
      }
      if (af) {
        if (sf < af) rF |= 1 << 2;
        rF |= 1;
      }
    }
  }
  return finish(rS, rC, rE, rF);
}

// Fast paths. For normal operands, `Math.fround(x op y)` is the correctly rounded float result
// (a double holds the exact product, and double rounding is harmless for + - * / sqrt since
// 53 >= 2 * 24 + 2). float.c also rounds to nearest even with a sticky bit, so whenever that
// result is normal too, the bits are the same. Exceptions take the literal port: zeros,
// denormals, inf/NaN operands or results, and KFadd of same-sign operands whose exponents
// differ by more than 3 (KFadd drops the sticky bit there). kfloat.test.ts checks the fast
// paths against the literal port.

const exponent = (x: number): number => (x >>> 23) & 255;
const isNormal = (x: number): boolean => {
  const e = exponent(x);
  return e !== 0 && e !== 255;
};

/** Bits of `r` if it is a normal float, else -1. */
function normalBits(r: number): number {
  const bits = f32ToU32(r);
  const e = exponent(bits);
  return e !== 0 && e !== 255 ? bits : -1;
}

export function kfAdd(a: number, b: number): number {
  a >>>= 0;
  b >>>= 0;
  if (isNormal(a) && isNormal(b)) {
    const ediff = exponent(a) - exponent(b);
    if ((a ^ b) >>> 31 !== 0 || (ediff <= 3 && ediff >= -3)) {
      const bits = normalBits(Math.fround(u32ToF32(a) + u32ToF32(b)));
      if (bits >= 0) return bits;
    }
  }
  return kfAddLiteral(a, b);
}

export function kfSub(a: number, b: number): number {
  a >>>= 0;
  b >>>= 0;
  if (isNormal(a) && isNormal(b)) {
    const bits = normalBits(Math.fround(u32ToF32(a) - u32ToF32(b)));
    if (bits >= 0) return bits;
  }
  return kfSubLiteral(a, b);
}

export function kfMul(a: number, b: number): number {
  a >>>= 0;
  b >>>= 0;
  if (isNormal(a) && isNormal(b)) {
    const bits = normalBits(Math.fround(u32ToF32(a) * u32ToF32(b)));
    if (bits >= 0) return bits;
  }
  return kfMulLiteral(a, b);
}

export function kfDiv(a: number, b: number): number {
  a >>>= 0;
  b >>>= 0;
  if (isNormal(a) && isNormal(b)) {
    const bits = normalBits(Math.fround(u32ToF32(a) / u32ToF32(b)));
    if (bits >= 0) return bits;
  }
  return kfDivLiteral(a, b);
}

export function kfSqr(a: number): number {
  a >>>= 0;
  if (isNormal(a) && a >>> 31 === 0) {
    const bits = normalBits(Math.fround(Math.sqrt(u32ToF32(a))));
    if (bits >= 0) return bits;
  }
  return kfSqrLiteral(a);
}
