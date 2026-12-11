/*
 * WebAssembly harness around the original KINT ExecKE(), used as the reference
 * implementation in differential tests. Only this harness is part of the repository;
 * ExecKE() and float.c are extracted from a local copy of the KINT sources at build time.
 */
#include "main.h"
#include "pmach.h"
#include "harness.h"

#define EXPORT(name) __attribute__((export_name(#name)))
#define KODE_SIZE 0x4000

BYTE Kregs[256];
DWORD result;
BYTE signedmath;
BYTE killpgm;
WORD *PC;
KE mainKE;

/* 64 KiB-aligned so the JS AddressSpace can map its block at the same address. */
static BYTE kode[KODE_SIZE] __attribute__((aligned(65536)));
static DWORD steps;
static DWORD maxSteps;
static int stepLimitHit;

__attribute__((import_module("env"), import_name("sysfunc"))) void js_sysfunc(int opcode);

__attribute__((import_module("env"), import_name("systemMessage"))) void js_system_message(const char *msg);

void SystemMessage(char *msg) { js_system_message(msg); }

void SysFunc(KE *pKE, WORD opcode) {
  (void)pKE;
  js_sysfunc(opcode);
}

int harness_step(void) {
  if (steps >= maxSteps) {
    stepLimitHit = 1;
    return 1;
  }
  steps++;
  return 0;
}

void *memcpy(void *dst, const void *src, unsigned long n) {
  BYTE *d = dst;
  const BYTE *s = src;
  while (n--) *d++ = *s++;
  return dst;
}

void *memset(void *dst, int c, unsigned long n) {
  BYTE *d = dst;
  while (n--) *d++ = (BYTE)c;
  return dst;
}

EXPORT(regs) BYTE *ref_regs(void) { return Kregs; }
EXPORT(kode) BYTE *ref_kode(void) { return kode; }
EXPORT(kodeSize) DWORD ref_kode_size(void) { return KODE_SIZE; }

EXPORT(getResult) DWORD ref_get_result(void) { return result; }
EXPORT(setResult) void ref_set_result(DWORD v) { result = v; }
EXPORT(getSignedMath) DWORD ref_get_signedmath(void) { return signedmath; }
EXPORT(setSignedMath) void ref_set_signedmath(DWORD v) { signedmath = (BYTE)v; }
EXPORT(getKillPgm) DWORD ref_get_killpgm(void) { return killpgm; }
EXPORT(setKillPgm) void ref_set_killpgm(DWORD v) { killpgm = (BYTE)v; }
EXPORT(steps) DWORD ref_steps(void) { return steps; }
EXPORT(stepLimitHit) DWORD ref_step_limit_hit(void) { return stepLimitHit; }

/* Soft-float functions from float.c, with floats passed as their bit patterns. */
typedef union { DWORD u; KFf4 f; } KFbits;
#define KF_BINARY(name, fn) \
  EXPORT(name) DWORD ref_##fn(DWORD a, DWORD b) { \
    KFbits x, y, r; x.u = a; y.u = b; r.f = fn(x.f, y.f); return r.u; \
  }
#define KF_UNARY(name, fn) \
  EXPORT(name) DWORD ref_##fn(DWORD a) { KFbits x, r; x.u = a; r.f = fn(x.f); return r.u; }
KF_BINARY(kfAdd, KFadd)
KF_BINARY(kfSub, KFsub)
KF_BINARY(kfMul, KFmul)
KF_BINARY(kfDiv, KFdiv)
KF_UNARY(kfNeg, KFneg)
KF_UNARY(kfSqr, KFsqr)

/* Runs ExecKE() on the kode block with PC = R3 until HALT/TERM or the step limit. */
EXPORT(exec) DWORD ref_exec(DWORD limit) {
  mainKE.pKode = kode;
  mainKE.memlen = KODE_SIZE;
  steps = 0;
  maxSteps = limit;
  stepLimitHit = 0;
  return ExecKE(&mainKE);
}
