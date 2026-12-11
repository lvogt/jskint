/*
 * Minimal stand-in for KINT's Windows-specific Main.h, just enough to compile the
 * original ExecKE() and float.c for wasm32 without a C library.
 * wasm32 is ILP32 like Win32: long is 32 bits, pointers are 32 bits.
 */
#ifndef JSKINT_SHIM_MAIN_H
#define JSKINT_SHIM_MAIN_H

typedef unsigned char BYTE;
typedef unsigned short WORD;
typedef unsigned long DWORD;
typedef unsigned long long QWORD;

typedef int BOOL;
typedef char TCHAR;
typedef unsigned short WCHAR;
typedef DWORD COLORREF;
typedef void *HFONT;
typedef struct { long cx, cy; } SIZE;

#define TRUE 1
#define FALSE 0
#define NULL ((void *)0)
#define PATHLEN 260

typedef struct {
  BYTE *pBits;
  BYTE *pAND;
  WORD linelen, orient, physW, physH, logW, logH;
  int clipX1, clipX2, clipY1, clipY2;
  void *pPrev, *pNext;
} BMB, *PBMB;

typedef struct {
  BYTE *pKode;     /* ptr to memory block containing .KE */
  DWORD memlen;    /* len of this .KE memory block */
  DWORD StackBase; /* offset in pKode of base of K stack for this .KE */
  DWORD reg4, reg5;
  DWORD KEnum;
} KE;

extern KE mainKE;

void *memcpy(void *dst, const void *src, unsigned long n);
void *memset(void *dst, int c, unsigned long n);
void SystemMessage(char *msg);

#endif
