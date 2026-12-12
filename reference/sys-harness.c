/*
 * WebAssembly harness around cases of the original KINT SysFunc() (pmach.c), used as the
 * reference in the SysFunc differential tests (test/sys). Only this harness is part of the
 * repository; the SysFunc cases listed in scripts/build-reference.ts are extracted from a
 * local copy of the KINT sources at build time (reference/build/sys-src.c).
 *
 * Memory model: four 64 KiB blocks at 64 KiB-aligned addresses. Block 0 is the running .KE
 * (pKE->pKode); the tests point R0, R1 and R2 into the blocks and map memory of the same
 * size at the same addresses on the TypeScript side, so pointers mean the same on both.
 *
 * The C library functions follow what the port assumes of msvcrt.dll (kint.exe's runtime,
 * see src/core/sys/cmem.ts): memcpy behaves like memmove, strcmp / _stricmp return -1, 0
 * or 1, _stricmp folds only A-Z (the "C" locale).
 */
#include "main.h"
#include "pmach.h"
#include "sys.h"

#define EXPORT(name) __attribute__((export_name(#name)))
#define BLOCK_COUNT 4
#define BLOCK_SIZE 0x10000

BYTE Kregs[256];
KE mainKE;

static BYTE blocks[BLOCK_COUNT][BLOCK_SIZE] __attribute__((aligned(65536)));

void *memmove(void *dst, const void *src, size_t n) {
  BYTE *d = dst;
  const BYTE *s = src;
  if (d < s) {
    while (n--) *d++ = *s++;
  } else {
    d += n;
    s += n;
    while (n--) *--d = *--s;
  }
  return dst;
}

void *memcpy(void *dst, const void *src, unsigned long n) { return memmove(dst, src, n); }

void *memset(void *dst, int c, unsigned long n) {
  BYTE *d = dst;
  while (n--) *d++ = (BYTE)c;
  return dst;
}

int memcmp(const void *a, const void *b, size_t n) {
  const BYTE *x = a, *y = b;
  for (; n--; x++, y++) {
    if (*x != *y) return *x < *y ? -1 : 1;
  }
  return 0;
}

size_t strlen(const char *s) {
  const char *p = s;
  while (*p) p++;
  return (size_t)(p - s);
}

char *strcpy(char *d, const char *s) {
  memmove(d, s, strlen(s) + 1);
  return d;
}

char *strcat(char *d, const char *s) {
  memmove(d + strlen(d), s, strlen(s) + 1);
  return d;
}

static int compare(const char *a, const char *b, int fold) {
  for (;; a++, b++) {
    BYTE x = (BYTE)*a, y = (BYTE)*b;
    if (fold) {
      if (x >= 'A' && x <= 'Z') x += 'a' - 'A';
      if (y >= 'A' && y <= 'Z') y += 'a' - 'A';
    }
    if (x != y) return x < y ? -1 : 1;
    if (!x) return 0;
  }
}

int strcmp(const char *a, const char *b) { return compare(a, b, 0); }
int _stricmp(const char *a, const char *b) { return compare(a, b, 1); }

void SystemMessage(char *msg) { (void)msg; }

/* ---- files, memory, printing (src/core/sys/files.ts): globals and stubs ---- */

/*
 * Stand-ins for main.c's file functions on an empty file system (no file exists, no handle is
 * open): they give what the originals give then, so the differential test compares the
 * register and memory handling of the cases only. Kread / Kwrite return 0 for a count of 0
 * without looking at the handle, as the originals do.
 */
DWORD Kopen(char *fname, int oflags, BYTE dir) { (void)fname; (void)oflags; (void)dir; return 0xFFFFFFFF; }
DWORD Kseek(DWORD fh, DWORD off, int origin) { (void)fh; (void)off; (void)origin; return 0xFFFFFFFF; }
void Kclose(DWORD fh) { (void)fh; }
DWORD Kstat(char *fname, BYTE dir, DWORD *modtim, BYTE *filtyp) {
  (void)fname; (void)dir; (void)modtim; (void)filtyp;
  return 0xFFFFFFFF;
}
DWORD Keof(DWORD fh) { (void)fh; return 0xFFFFFFFF; }
DWORD Kread(DWORD fh, BYTE *p, DWORD n) { (void)fh; (void)p; return n ? 0xFFFFFFFF : 0; }
DWORD Kwrite(DWORD fh, BYTE *p, DWORD n) { (void)fh; (void)p; return n ? 0xFFFFFFFF : 0; }
void Kfindclose() {}
void Kdelete(char *fname, BYTE dir) { (void)fname; (void)dir; }
void KDelFolder(char *fname) { (void)fname; }

/* ---- graphics and text (src/core/sys/graphics.ts): globals and stubs ---- */

WORD AlphaBlendD = 0, AlphaBlendS = 255;
DWORD LineStyle = 0xFFFFFFFF;

/* ---- system (src/core/sys/system.ts): globals and stubs ---- */

#include "sys-src.c"

EXPORT(regs) BYTE *ref_regs(void) { return Kregs; }
EXPORT(blocks) BYTE *ref_blocks(void) { return &blocks[0][0]; }
EXPORT(blockCount) DWORD ref_block_count(void) { return BLOCK_COUNT; }
EXPORT(blockSize) DWORD ref_block_size(void) { return BLOCK_SIZE; }

/* Runs SysFunc `fn` for the .KE in block 0. */
EXPORT(call) void ref_call(DWORD fn) {
  mainKE.pKode = blocks[0];
  mainKE.memlen = BLOCK_SIZE;
  SysFunc(&mainKE, (WORD)fn);
}

/* ---- files, memory, printing: exports ---- */

/* ---- graphics and text: exports ---- */

/* ---- system: exports ---- */
