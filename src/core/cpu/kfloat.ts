// Soft-float routines of KINT 5.0 (float.c): IEEE single precision implemented with integer
// arithmetic, so results are identical on every platform. Floats are passed and returned as
// their 32-bit patterns (C: KFf4 reinterpreted as DWORD).

function notPorted(): never {
  throw new Error("kfloat: not ported yet");
}

export function kfAdd(_a: number, _b: number): number {
  return notPorted();
}

export function kfSub(_a: number, _b: number): number {
  return notPorted();
}

export function kfMul(_a: number, _b: number): number {
  return notPorted();
}

export function kfDiv(_a: number, _b: number): number {
  return notPorted();
}

export function kfNeg(_a: number): number {
  return notPorted();
}

export function kfSqr(_a: number): number {
  return notPorted();
}
