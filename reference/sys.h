/*
 * Declarations the SysFunc() cases extracted from pmach.c expect from KINT's Windows-specific
 * Main.h and from the C library; implemented in sys-harness.c. Extend it with what the
 * cases of a newly compiled group need.
 */
#ifndef JSKINT_SYS_H
#define JSKINT_SYS_H

typedef unsigned long size_t;

char *strcat(char *d, const char *s);
char *strcpy(char *d, const char *s);
int strcmp(const char *a, const char *b);
int _stricmp(const char *a, const char *b);
size_t strlen(const char *s);
int memcmp(const void *a, const void *b, size_t n);
void *memmove(void *d, const void *s, size_t n);

/* ---- files, memory, printing (src/core/sys/files.ts) ---- */

#ifndef DIR_GAME
#define DIR_GAME 0
#endif
DWORD Kopen(char *fname, int oflags, BYTE dir);
DWORD Kseek(DWORD fhandle, DWORD foffset, int origin);
void Kclose(DWORD fhandle);
DWORD Kstat(char *fname, BYTE dir, DWORD *modtim, BYTE *filtyp);
DWORD Keof(DWORD fhandle);
DWORD Kread(DWORD fhandle, BYTE *pMem, DWORD numbytes);
DWORD Kwrite(DWORD fhandle, BYTE *pMem, DWORD numbytes);
void Kfindclose();
void Kdelete(char *fname, BYTE dir);
void KDelFolder(char *fname);

/* ---- graphics and text (src/core/sys/graphics.ts) ---- */

/* ---- system (src/core/sys/system.ts) ---- */

#endif
