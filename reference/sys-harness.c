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
 * see src/core/sys/cmem.ts): memcpy behaves like memmove, strcmp returns -1, 0 or 1,
 * _stricmp returns f - l and folds only A-Z (the "C" locale).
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
    if (x != y) return fold ? (int)x - (int)y : (x < y ? -1 : 1);
    if (!x) return 0;
  }
}

int strcmp(const char *a, const char *b) { return compare(a, b, 0); }
int _stricmp(const char *a, const char *b) { return compare(a, b, 1); }

void SystemMessage(char *msg) { (void)msg; }

/* ---- files, memory, printing (src/core/sys/files.ts): globals and stubs ---- */

/*
 * Stand-ins for main.c's file functions: one in-memory file (any name) with at most one open
 * handle. No file exists until a test creates it (setFile) or Kopen(O_WRBINNEW) does, so the
 * file group's tests run on an empty file system; the INI functions of the system group read
 * and write the file. Unknown handles fail as in the originals, and Kread / Kwrite return 0
 * for a count of 0 without looking at the handle, as the originals do.
 */
#define FILE_SIZE (1 << 20)
static BYTE file_data[FILE_SIZE];
static DWORD file_len, file_pos, file_handle, next_handle = 1;
static int file_exists;

static int file_open(DWORD fh) { return file_handle != 0 && fh == file_handle; }

DWORD Kopen(char *fname, int oflags, BYTE dir) {
  (void)fname; (void)dir;
  if (oflags == O_WRBINNEW) {
    file_exists = 1;
    file_len = 0;
  } else if (!file_exists) {
    return 0xFFFFFFFF;
  }
  file_pos = 0;
  file_handle = next_handle++;
  return file_handle;
}
DWORD Kseek(DWORD fh, DWORD off, int origin) {
  long pos;
  if (!file_open(fh) || origin < SEEK_SET || origin > SEEK_END) return 0xFFFFFFFF;
  /* _lseek: a signed offset; a position before the start fails and keeps the old one */
  pos = (long)(origin == SEEK_END ? file_len : origin == SEEK_CUR ? file_pos : 0) + (long)off;
  if (pos < 0) return 0xFFFFFFFF;
  file_pos = (DWORD)pos;
  return file_pos;
}
void Kclose(DWORD fh) {
  if (file_open(fh)) file_handle = 0;
}
DWORD Kstat(char *fname, BYTE dir, DWORD *modtim, BYTE *filtyp) {
  (void)fname; (void)dir; (void)modtim; (void)filtyp;
  return 0xFFFFFFFF;
}
DWORD Keof(DWORD fh) { return file_open(fh) ? file_pos == file_len : 0xFFFFFFFF; }
DWORD Kread(DWORD fh, BYTE *p, DWORD n) {
  DWORD i = 0;
  if (!n) return 0;
  if (!file_open(fh)) return 0xFFFFFFFF;
  for (; i < n && file_pos < file_len; i++) p[i] = file_data[file_pos++];
  return i;
}
DWORD Kwrite(DWORD fh, BYTE *p, DWORD n) {
  DWORD i = 0;
  if (!n) return 0;
  if (!file_open(fh) || file_pos + n > FILE_SIZE) return 0xFFFFFFFF;
  for (; i < n; i++) file_data[file_pos++] = p[i];
  if (file_pos > file_len) file_len = file_pos;
  return n;
}
void Kfindclose() {}
void Kdelete(char *fname, BYTE dir) { (void)fname; (void)dir; }
void KDelFolder(char *fname) { (void)fname; }

/* ---- graphics and text (src/core/sys/graphics.ts): globals and stubs ---- */

WORD AlphaBlendD = 0, AlphaBlendS = 255;
DWORD LineStyle = 0xFFFFFFFF;

/* ---- system (src/core/sys/system.ts): globals and stubs ---- */

/*
 * The INI file functions run against the in-memory file of the file stubs above and a bump
 * allocator whose memory is zero (free() does nothing; the tests reset it with heapReset when INIbuf is NULL).
 * The platform calls of SYS_GETSYSTEMDATA (clipboard, fonts, key messages, trigonometry,
 * %f) are stubs: those sub-functions are tested on the TypeScript side only.
 */
#define HEAP_SIZE (8 << 20)

static BYTE heap[HEAP_SIZE] __attribute__((aligned(16)));
static DWORD heap_used;
char AppDataPath[PATHLEN] = "C:\\Users\\Player\\Documents\\EKS\\GAME\\";
char PgmPath[PATHLEN] = "C:\\EKS\\GAME\\";
char OSctrl_cmdSTR[32] = "Ctrl";
HWND hWndMain;

void *malloc(size_t n) {
  DWORD size = (n + 7) & ~7u;
  void *p;
  if (n > HEAP_SIZE || heap_used + size > HEAP_SIZE) return NULL;
  p = &heap[heap_used];
  heap_used += size;
  return p;
}
void free(void *p) { (void)p; }

int toupper(int c) { return (c >= 'a' && c <= 'z') ? c - 32 : c; }

int strnicmp(const char *a, const char *b, size_t n) {
  for (; n; n--, a++, b++) {
    int x = (BYTE)*a, y = (BYTE)*b;
    if (x >= 'A' && x <= 'Z') x += 32;
    if (y >= 'A' && y <= 'Z') y += 32;
    if (x != y) return x < y ? -1 : 1;
    if (!x) return 0;
  }
  return 0;
}

/* sprintf for the formats of the INI cases: %[width][.precision][l]{X,o,d}; %f writes "0" */
int sprintf(char *d, const char *fmt, ...) {
  __builtin_va_list ap;
  char *out = d;
  __builtin_va_start(ap, fmt);
  for (; *fmt; fmt++) {
    int width = 0, prec = -1, conv;
    char digits[16];
    int n = 0, i;
    unsigned long v;
    if (*fmt != '%') {
      *out++ = *fmt;
      continue;
    }
    fmt++;
    while (*fmt >= '0' && *fmt <= '9') width = width * 10 + (*fmt++ - '0');
    if (*fmt == '.') {
      fmt++;
      prec = 0;
      while (*fmt >= '0' && *fmt <= '9') prec = prec * 10 + (*fmt++ - '0');
    }
    if (*fmt == 'l') fmt++;
    conv = *fmt;
    if (conv == 'f') {
      (void)__builtin_va_arg(ap, double);
      *out++ = '0';
      continue;
    }
    v = __builtin_va_arg(ap, unsigned long);
    if (conv == 'd' && (long)v < 0) {
      *out++ = '-';
      v = 0 - v;
    }
    do {
      int base = conv == 'o' ? 8 : conv == 'X' ? 16 : 10;
      int dg = (int)(v % base);
      digits[n++] = (char)(dg < 10 ? '0' + dg : 'A' + dg - 10);
      v /= base;
    } while (v);
    for (i = n; i < prec || i < width; i++) *out++ = '0';
    while (n) *out++ = digits[--n];
  }
  *out = 0;
  __builtin_va_end(ap);
  return (int)(out - d);
}

int GetSystemEOL(BYTE *p) {
  p[0] = '\r';
  p[1] = '\n';
  return 2;
}

DWORD KGetOSversion(BYTE *p) {
  strcpy((char *)p, "reference OS");
  return 0;
}
BOOL KeyMsg(DWORD *cmd, DWORD *arg1, DWORD *arg2, DWORD *arg3) {
  *cmd = *arg1 = *arg2 = *arg3 = 0;
  return FALSE;
}
void InitSysFonts(int w, int h) { (void)w; (void)h; }
void FreeSysFonts(void) {}
DWORD DrawSysFontText(PBMB bm, char *text, int x, int y, int w, int h, int flags,
                      COLORREF bclr, COLORREF fclr, long *pW) {
  (void)bm; (void)text; (void)x; (void)y; (void)w; (void)h; (void)flags; (void)bclr; (void)fclr; (void)pW;
  return 0;
}
double sin(double x) { return x; }
double cos(double x) { return x; }
double asin(double x) { return x; }
double acos(double x) { return x; }

HGLOBAL GlobalAlloc(unsigned flags, size_t n) { (void)flags; return malloc(n); }
LPVOID GlobalLock(HGLOBAL h) { return h; }
int GlobalUnlock(HGLOBAL h) { (void)h; return 0; }
size_t GlobalSize(HGLOBAL h) { (void)h; return 0; }
BOOL OpenClipboard(HWND w) { (void)w; return TRUE; }
BOOL EmptyClipboard(void) { return TRUE; }
void *SetClipboardData(unsigned fmt, HGLOBAL h) { (void)fmt; return h; }
BOOL CloseClipboard(void) { return TRUE; }
BOOL IsClipboardFormatAvailable(unsigned fmt) { (void)fmt; return FALSE; }
HGLOBAL GetClipboardData(unsigned fmt) { (void)fmt; return NULL; }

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

EXPORT(heapReset) void ref_heap_reset(void) {
  memset(heap, 0, heap_used);
  heap_used = 0;
}
EXPORT(fileData) BYTE *ref_file_data(void) { return file_data; }
EXPORT(fileLength) DWORD ref_file_length(void) { return file_len; }
EXPORT(fileExists) DWORD ref_file_exists(void) { return (DWORD)file_exists; }
/* Replaces the file: `len` bytes at fileData, or no file if `exists` is 0. */
EXPORT(setFile) void ref_set_file(DWORD len, DWORD exists) {
  file_len = len;
  file_exists = (int)exists;
}
