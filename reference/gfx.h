/*
 * Declarations the original graphics functions of pmach.c (SaveBMB ... OvalBMB, FitFont) expect
 * from KINT's Windows-specific Main.h and from the C library; implemented in gfx-harness.c.
 */
#ifndef JSKINT_GFX_H
#define JSKINT_GFX_H

#define UNALIGNED
#define Kmin(a, b) ((a) < (b) ? (a) : (b))
#define Kmax(a, b) ((a) > (b) ? (a) : (b))
#define O_RDBIN 0x8000
#define O_WRBINNEW 0x8302
#define DIR_GAME 0
#define BMO_NORMAL 0
#define BMO_90 1
#define BMO_180 2
#define BMO_270 3
#define BMO_FNORMAL 4
#define BMO_F90 5
#define BMO_F180 6
#define BMO_F270 7

typedef long LONG;
#pragma pack(push, 2)
typedef struct {
  WORD bfType;
  DWORD bfSize;
  WORD bfReserved1, bfReserved2;
  DWORD bfOffBits;
} BITMAPFILEHEADER;
#pragma pack(pop)
typedef struct {
  DWORD biSize;
  LONG biWidth, biHeight;
  WORD biPlanes, biBitCount;
  DWORD biCompression, biSizeImage;
  LONG biXPelsPerMeter, biYPelsPerMeter;
  DWORD biClrUsed, biClrImportant;
} BITMAPINFOHEADER;
typedef struct { BYTE rgbBlue, rgbGreen, rgbRed, rgbReserved; } RGBQUAD;
typedef struct tagBITMAPINFO {
  BITMAPINFOHEADER bmiHeader;
  RGBQUAD bmiColors[1];
} BITMAPINFO;

void *malloc(unsigned long n);
void free(void *p);
char *strcpy(char *d, const char *s);
char *strcat(char *d, const char *s);
int sprintf(char *buf, const char *fmt, ...);
int abs(int v);
double floor(double v);
double modf(double v, double *ip);

DWORD Kopen(char *fname, int oflags, BYTE dir);
void Kclose(DWORD h);
DWORD Kread(DWORD h, BYTE *p, DWORD n);
DWORD Kwrite(DWORD h, BYTE *p, DWORD n);
void InvalidateScreen(int x1, int y1, int x2, int y2);
PBMB CreateBMB(WORD w, WORD h, WORD sysBM);
void DeleteBMB(PBMB pX);

extern BYTE Kregs[256];
extern PBMB kBuf;
extern BYTE *pFontData;
extern WORD NumFonts;
extern DWORD *pFontTable;
extern BYTE FontSelection[100];
extern DWORD LineStyle;
extern DWORD CurTextColor, CurBackColor;
extern WORD CurFont;
extern WORD AlphaBlendD, AlphaBlendS;
extern BYTE TmpFname[PATHLEN];
extern int TdBMW, TdBMH, TsBMW, TsBMH;
extern int TdclipX1, TdclipX2, TdclipY1, TdclipY2;
extern int TsclipX1, TsclipX2, TsclipY1, TsclipY2;
extern int TdstepX, TdstepY, TsstepX, TsstepY, TastepX, TastepY;
extern BYTE *Tdpbits, *Tspbits, *Tapbits;

#endif
