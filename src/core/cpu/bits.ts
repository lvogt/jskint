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
