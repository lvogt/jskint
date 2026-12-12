/**
 * msvcrt.dll's `sprintf("%.16f", double)` (SYS_GETSYSTEMDATA 10) and the math functions of
 * sub-functions 20-23. All of it is UNVERIFIED (no Windows to run it on):
 *
 * - msvcrt converts a double to at most 17 significant decimal digits (correctly rounded, as
 *   far as known) and pads the digits it does not have with '0'; for a fixed format it then
 *   rounds that digit string half-up to the requested decimals. Unlike glibc or JS `toFixed`
 *   (exact expansion), `%.16f` of 0.1 is "0.1000000000000000" and of 1e22 + 1e6 is
 *   "10000000000000000000000.0000000000000000" with zeros after the 17th digit.
 * - Infinity and NaN print as "1.#INF", "-1.#INF", "1.#QNAN", "1.#SNAN" and "-1.#IND" (the
 *   default NaN: sign set, quiet bit only), cut or padded with '0' to the 16 decimals:
 *   "1.#INF000000000000", "-1.#IND000000000000", "1.#QNAN00000000000" ... A NaN with the
 *   sign set and any other payload prints as "-1.#QNAN".
 * - sin / cos / asin / acos: JS `Math.*` can differ from msvcrt / the x87 in the last bit.
 *   A NaN result of a non-NaN argument (sin(Inf), asin(2)) is the default NaN
 *   0xFFF8000000000000 (x87 "real indefinite"); a NaN argument comes back quieted.
 */
import { f64ToU64, u64ToF64 } from "../cpu/bits.ts";

const SIGN = 0x8000000000000000n;
const EXP_MASK = 0x7ff0000000000000n;
const FRACTION = 0x000fffffffffffffn;
const QUIET = 0x0008000000000000n;

/** `sprintf(buf, "%.16f", value)` as msvcrt.dll prints it, from the double's bit pattern. */
export function formatFixed16(bits: bigint): string {
  const negative = (bits & SIGN) !== 0n;
  const sign = negative ? "-" : "";
  const decimals = 16;
  if ((bits & EXP_MASK) === EXP_MASK) {
    const fraction = bits & FRACTION;
    let text: string;
    if (fraction === 0n) text = "INF";
    else if (fraction === QUIET && negative) text = "IND";
    else text = (fraction & QUIET) !== 0n ? "QNAN" : "SNAN";
    return `${sign}1.${`#${text}`.padEnd(decimals, "0").slice(0, decimals)}`;
  }
  const value = Math.abs(u64ToF64(bits));
  // K = round(value * 10^16) from the 17 correctly rounded significant digits
  let kept = "0";
  if (value !== 0) {
    const [mantissa = "", exponent = "0"] = value.toExponential(16).split("e");
    const digits = mantissa.replace(".", ""); // 17 digits
    const decpt = Number(exponent) + 1;
    const count = decimals + decpt; // digits to keep
    if (count >= 0) {
      let k = digits.slice(0, count).padEnd(count, "0");
      if (count < digits.length && digits.charCodeAt(count) >= 0x35) {
        k = (BigInt(`0${k}`) + 1n).toString();
      }
      kept = k.replace(/^0+(?=\d)/, "");
    }
  }
  const padded = kept.padStart(decimals + 1, "0");
  return `${sign}${padded.slice(0, -decimals)}.${padded.slice(-decimals)}`;
}

/** The bit pattern of `fn(x)` for the double `bits`, with x87 NaN rules (see above). */
export function mathBits(fn: (x: number) => number, bits: bigint): bigint {
  const x = u64ToF64(bits);
  const r = fn(x);
  if (r === r) return f64ToU64(r);
  if (x !== x) return bits | QUIET;
  return 0xfff8000000000000n;
}
