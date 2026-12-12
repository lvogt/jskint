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

/* ---- graphics and text (src/core/sys/graphics.ts) ---- */

/* ---- system (src/core/sys/system.ts) ---- */

#endif
