// Bit-level helpers mirroring C integer/float conversions on a 32-bit x86 target.

const f32 = new Float32Array(1);
const f32Bits = new Uint32Array(f32.buffer);
const f64 = new Float64Array(1);
const f64Bits = new BigUint64Array(f64.buffer);

/** Reinterprets DWORD bits as a float: `*(float *)&dw`. */
export function u32ToF32(bits: number): number {
  f32Bits[0] = bits;
  return f32[0] ?? 0;
}

/** Reinterprets a float as DWORD bits: `*(DWORD *)&f`. */
export function f32ToU32(value: number): number {
  f32[0] = value;
  return f32Bits[0] ?? 0;
}

/** Reinterprets QWORD bits as a double. */
export function u64ToF64(bits: bigint): number {
  f64Bits[0] = bits;
  return f64[0] ?? 0;
}

/** Reinterprets a double as QWORD bits. */
export function f64ToU64(value: number): bigint {
  f64[0] = value;
  return f64Bits[0] ?? 0n;
}

// x86 (SSE) NaN rules, applied on bit patterns so results don't depend on how the JS engine
// treats NaN payloads: a NaN operand is returned quieted (the first one if both are NaN), an
// invalid operation (0*inf, inf-inf, 0/0) gives the "default NaN" with the sign bit set.
// Not verified against the original Windows build (see PORTING.md, "NaN results").

const F32_QUIET = 0x00400000;
const F32_DEFAULT_NAN = 0xffc00000;
const F64_QUIET = 0x0008000000000000n;
const F64_DEFAULT_NAN = 0xfff8000000000000n;

function isNaNBits32(bits: number): boolean {
  return (bits & 0x7fffffff) > 0x7f800000;
}

function isNaNBits64(bits: bigint): boolean {
  return (bits & 0x7fffffffffffffffn) > 0x7ff0000000000000n;
}

/** Arithmetic operation selectors for f32Arith / f64Arith. */
export const F_ADD = 0;
export const F_SUB = 1;
export const F_MUL = 2;
export const F_DIV = 3;
export type FloatOp = typeof F_ADD | typeof F_SUB | typeof F_MUL | typeof F_DIV;

/** `x op y` in double precision (a constant `op` per call site keeps this cheap). */
export function floatOp(op: FloatOp, x: number, y: number): number {
  switch (op) {
    case F_ADD:
      return x + y;
    case F_SUB:
      return x - y;
    case F_MUL:
      return x * y;
    default:
      return x / y;
  }
}

/** `float op float` on DWORD bit patterns, with x86 NaN results. */
export function f32Arith(a: number, b: number, op: FloatOp): number {
  if (isNaNBits32(a)) return (a | F32_QUIET) >>> 0;
  if (isNaNBits32(b)) return (b | F32_QUIET) >>> 0;
  // Exact: a double holds the operation's result precisely enough to round to float once.
  const r = Math.fround(floatOp(op, u32ToF32(a), u32ToF32(b)));
  return r !== r ? F32_DEFAULT_NAN : f32ToU32(r);
}

/** `double op double` on QWORD bit patterns, with x86 NaN results. */
export function f64Arith(a: bigint, b: bigint, op: FloatOp): bigint {
  if (isNaNBits64(a)) return a | F64_QUIET;
  if (isNaNBits64(b)) return b | F64_QUIET;
  const r = floatOp(op, u64ToF64(a), u64ToF64(b));
  return r !== r ? F64_DEFAULT_NAN : f64ToU64(r);
}

/** True if the double with high DWORD `hi` and low DWORD `lo` is a NaN. */
export function isNaNHiLo(hi: number, lo: number): boolean {
  const h = hi & 0x7fffffff;
  return h > 0x7ff00000 || (h === 0x7ff00000 && lo !== 0);
}

/** `(double)f` on bit patterns; a NaN keeps sign and payload (quieted). */
export function f32BitsToF64Bits(bits: number): bigint {
  if (!isNaNBits32(bits)) return f64ToU64(u32ToF32(bits));
  const sign = BigInt(bits >>> 31) << 63n;
  return sign | 0x7ff8000000000000n | (BigInt(bits & 0x007fffff) << 29n);
}

/** `(float)d` on bit patterns; a NaN keeps sign and the payload's top bits (quieted). */
export function f64BitsToF32Bits(bits: bigint): number {
  if (!isNaNBits64(bits)) return f32ToU32(Math.fround(u64ToF64(bits)));
  const sign = Number(bits >> 63n) << 31;
  return (sign | 0x7fc00000 | Number((bits >> 29n) & 0x7fffffn)) >>> 0;
}

/** `(char)x` as a signed number. */
export function sx8(x: number): number {
  return (x << 24) >> 24;
}

/** `(short)x` as a signed number. */
export function sx16(x: number): number {
  return (x << 16) >> 16;
}

/**
 * `(long)f` for a float/double on x86: truncates toward zero; NaN and out-of-range values
 * give the "integer indefinite" value 0x80000000. Returns the result as DWORD bits.
 */
export function truncToI32Bits(value: number): number {
  if (!(value > -2147483649 && value < 2147483648)) return 0x80000000;
  return Math.trunc(value) >>> 0;
}

/** `(long long)d` on x86: like truncToI32Bits but 64-bit (indefinite = 0x8000000000000000). */
export function truncToI64Bits(value: number): bigint {
  if (!(value >= -9223372036854775808 && value < 9223372036854775808)) {
    return 0x8000000000000000n;
  }
  return BigInt.asUintN(64, BigInt(Math.trunc(value)));
}
