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

#define O_RDBIN 0x8000
#define O_WRBINNEW 0x8302
#define DIR_GAME 0
#define SEEK_SET 0
#define SEEK_CUR 1
#define SEEK_END 2
#define GMEM_MOVEABLE 2
#define CF_TEXT 1

typedef void *HGLOBAL;
typedef void *LPVOID;
typedef void *HWND;

extern char AppDataPath[], PgmPath[], OSctrl_cmdSTR[];
extern HWND hWndMain;

void *malloc(size_t n);
void free(void *p);
int sprintf(char *d, const char *fmt, ...);
int strnicmp(const char *a, const char *b, size_t n);
int toupper(int c);
double sin(double x);
double cos(double x);
double asin(double x);
double acos(double x);

int GetSystemEOL(BYTE *p);
DWORD KGetOSversion(BYTE *p);
BOOL KeyMsg(DWORD *cmd, DWORD *arg1, DWORD *arg2, DWORD *arg3);

HGLOBAL GlobalAlloc(unsigned flags, size_t n);
LPVOID GlobalLock(HGLOBAL h);
int GlobalUnlock(HGLOBAL h);
size_t GlobalSize(HGLOBAL h);
BOOL OpenClipboard(HWND w);
BOOL EmptyClipboard(void);
void *SetClipboardData(unsigned fmt, HGLOBAL h);
BOOL CloseClipboard(void);
BOOL IsClipboardFormatAvailable(unsigned fmt);
HGLOBAL GetClipboardData(unsigned fmt);

#endif
