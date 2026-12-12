/*
 * WebAssembly harness around the original KINT graphics functions (SaveBMB ... OvalBMB and
 * FitFont of pmach.c), used as the reference in the graphics differential tests. Only this
 * harness is part of the repository; the graphics code is extracted from a local copy of the
 * KINT sources at build time (scripts/build-reference.ts).
 *
 * Memory model: malloc() is a bump allocator over a zeroed arena. Every block has a zeroed
 * guard zone before and after it, so that reads slightly outside a bitmap (which the original
 * does in a few places) see zeros, like the TypeScript port's out-of-range array reads.
 */
#include "main.h"
#include "pmach.h"
#include "gfx.h"

#define EXPORT(name) __attribute__((export_name(#name)))
#define GUARD 32768
#define ARENA_SIZE (48 * 1024 * 1024)
#define FONT_BUF_SIZE (2 * 1024 * 1024)
#define FILE_BUF_SIZE (4 * 1024 * 1024)

BYTE Kregs[256];
PBMB kBuf;
BYTE *pFontData;
WORD NumFonts;
DWORD *pFontTable;
BYTE FontSelection[100];
DWORD LineStyle = 0xFFFFFFFF;
DWORD CurTextColor, CurBackColor;
WORD CurFont;
WORD AlphaBlendD = 0, AlphaBlendS = 255;
BYTE TmpFname[PATHLEN];
int TdBMW, TdBMH, TsBMW, TsBMH;
int TdclipX1, TdclipX2, TdclipY1, TdclipY2;
int TsclipX1, TsclipX2, TsclipY1, TsclipY2;
int TdstepX, TdstepY, TsstepX, TsstepY, TastepX, TastepY;
BYTE *Tdpbits, *Tspbits, *Tapbits;

KE mainKE;

static BYTE arena[ARENA_SIZE] __attribute__((aligned(65536)));
static DWORD arenaUsed;
static BYTE fontBuf[FONT_BUF_SIZE];
static BYTE inFile[FILE_BUF_SIZE];
static BYTE outFile[FILE_BUF_SIZE];
static DWORD inLen, inPos, outLen;
static char inName[PATHLEN];
static int invalLog[256][4];
static int invalCount;
static WORD textOut[3];
static int sysMessages;

void SystemMessage(char *msg) { (void)msg; sysMessages++; }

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

void *malloc(unsigned long n) {
  DWORD start = (arenaUsed + GUARD + 15) & ~15u;
  DWORD end = start + ((n + 15) & ~15ul) + GUARD;
  if (end > ARENA_SIZE) __builtin_trap();
  arenaUsed = end;
  return arena + start;
}
void free(void *p) { (void)p; }
char *strcpy(char *d, const char *s) {
  char *r = d;
  while ((*d++ = *s++)) {}
  return r;
}
char *strcat(char *d, const char *s) {
  char *r = d;
  while (*d) d++;
  while ((*d++ = *s++)) {}
  return r;
}
int sprintf(char *buf, const char *fmt, ...) { (void)fmt; buf[0] = 0; return 0; }
int abs(int v) { return v < 0 ? -v : v; }
double floor(double v) { return __builtin_floor(v); }
double modf(double v, double *ip) {
  double t = __builtin_trunc(v);
  *ip = t;
  return v - t;
}

void InvalidateScreen(int x1, int y1, int x2, int y2) {
  if (invalCount < 256) {
    invalLog[invalCount][0] = x1;
    invalLog[invalCount][1] = y1;
    invalLog[invalCount][2] = x2;
    invalLog[invalCount][3] = y2;
  }
  invalCount++;
}

/* Copy of main.c CreateBMB() without the Windows parts (system bitmaps, bitmap list). */
PBMB CreateBMB(WORD w, WORD h, WORD sysBM) {
  PBMB pX;
  (void)sysBM;
  pX = (PBMB)malloc(sizeof(BMB));
  pX->linelen = 4 * ((3 * w + 3) / 4);
  pX->pBits = (BYTE *)malloc(pX->linelen * h);
  pX->pAND = NULL;
  pX->pNext = pX->pPrev = NULL;
  pX->physW = w;
  pX->physH = h;
  pX->clipX1 = pX->clipY1 = 0;
  pX->clipX2 = (int)w;
  pX->clipY2 = (int)h;
  pX->logW = w;
  pX->logH = h;
  pX->orient = BMO_NORMAL;
  return pX;
}
void DeleteBMB(PBMB pX) { (void)pX; }

/* One readable file (name = inName) and one writable file, in memory. */
static BYTE lastDir;
DWORD Kopen(char *fname, int oflags, BYTE dir) {
  lastDir = dir;
  if (oflags == O_RDBIN) {
    const char *a = fname, *b = inName;
    while (*a && *a == *b) { a++; b++; }
    if (*a || *b) return (DWORD)-1;
    inPos = 0;
    return 1;
  }
  outLen = 0;
  return 2;
}
void Kclose(DWORD h) { (void)h; }
DWORD Kread(DWORD h, BYTE *p, DWORD n) {
  DWORD i, m = inLen - inPos;
  (void)h;
  if (n < m) m = n;
  for (i = 0; i < m; i++) p[i] = inFile[inPos + i];
  inPos += m;
  return m;
}
DWORD Kwrite(DWORD h, BYTE *p, DWORD n) {
  DWORD i;
  (void)h;
  if (outLen + n > FILE_BUF_SIZE) return 0;
  for (i = 0; i < n; i++) outFile[outLen + i] = p[i];
  outLen += n;
  return n;
}

/*
 * Stand-ins for the libjpeg calls of LoadJPEG(). The "JPEG" is a test format: WORD width,
 * WORD height (width 0 = invalid header), then width*height RGB triples, read from the
 * input file; a short file makes jpeg_read_scanlines fail. libjpeg returns decoded RGB.
 */
PBMB pX;
BYTE *pXbuf;
int jpeg_create_decompress(j_decompress_ptr cinfo) { cinfo->output_scanline = 0; return 0; }
void jpeg_stdio_src(j_decompress_ptr cinfo, DWORD infile) { cinfo->file = infile; }
int jpeg_read_header(j_decompress_ptr cinfo) {
  BYTE hdr[4];
  if (Kread(cinfo->file, hdr, 4) != 4) return -1;
  cinfo->output_width = hdr[0] | (hdr[1] << 8);
  cinfo->output_height = hdr[2] | (hdr[3] << 8);
  return cinfo->output_width == 0 || cinfo->output_height == 0 ? -1 : 0;
}
void jpeg_calc_output_dimensions(j_decompress_ptr cinfo) { (void)cinfo; }
int jpeg_start_decompress(j_decompress_ptr cinfo) { (void)cinfo; return 0; }
JDIMENSION jpeg_read_scanlines(j_decompress_ptr cinfo, BYTE **scanlines, JDIMENSION max_lines) {
  (void)max_lines;
  if (Kread(cinfo->file, scanlines[0], cinfo->output_width * 3) != cinfo->output_width * 3) return (JDIMENSION)-1;
  cinfo->output_scanline++;
  return 1;
}
int jpeg_finish_decompress(j_decompress_ptr cinfo) { (void)cinfo; return 0; }
void jpeg_destroy(j_common_ptr cinfo) { (void)cinfo; }

/* ---- the original code, extracted from pmach.c by scripts/build-reference.ts ---- */
#include "gfx-src.c"

/* ---- exports ---- */
EXPORT(alloc) void *ref_alloc(DWORD n) { return malloc(n); }
EXPORT(reset) void ref_reset(void) {
  DWORD i;
  for (i = 0; i < arenaUsed; i++) arena[i] = 0;
  arenaUsed = 0;
  invalCount = 0;
  sysMessages = 0;
  outLen = 0;
}
EXPORT(create) PBMB ref_create(DWORD w, DWORD h) { return CreateBMB((WORD)w, (WORD)h, 0); }
EXPORT(setState) void ref_set_state(PBMB screen, DWORD alphaD, DWORD lineStyle, DWORD textColor, DWORD backColor, DWORD font) {
  kBuf = screen;
  AlphaBlendD = (WORD)alphaD;
  AlphaBlendS = (WORD)(255 - AlphaBlendD);
  LineStyle = lineStyle;
  CurTextColor = textColor;
  CurBackColor = backColor;
  CurFont = (WORD)font;
}
EXPORT(getLineStyle) DWORD ref_get_line_style(void) { return LineStyle; }
EXPORT(invalCount) int ref_inval_count(void) { return invalCount; }
EXPORT(invalLog) int *ref_inval_log(void) { return &invalLog[0][0]; }
EXPORT(sysMessages) int ref_sys_messages(void) { return sysMessages; }
EXPORT(fontBuf) BYTE *ref_font_buf(void) { return fontBuf; }
EXPORT(fontBufSize) DWORD ref_font_buf_size(void) { return FONT_BUF_SIZE; }
EXPORT(initFonts) void ref_init_fonts(void) {
  pFontData = fontBuf;
  NumFonts = *((WORD *)pFontData);
  pFontTable = (DWORD *)(pFontData + 2);
}
EXPORT(inFile) BYTE *ref_in_file(void) { return inFile; }
EXPORT(inFileSize) DWORD ref_in_file_size(void) { return FILE_BUF_SIZE; }
EXPORT(setInFile) void ref_set_in_file(DWORD len, const char *name) {
  DWORD i = 0;
  inLen = len;
  while (name[i] && i < PATHLEN - 1) { inName[i] = name[i]; i++; }
  inName[i] = 0;
}
EXPORT(outFile) BYTE *ref_out_file(void) { return outFile; }
EXPORT(outLen) DWORD ref_out_len(void) { return outLen; }
EXPORT(textOut) WORD *ref_text_out(void) { return textOut; }

EXPORT(load) PBMB ref_load(char *fname, int tx1, int ty1, int tx2, int ty2, int dir) {
  return LoadBMB(fname, tx1, ty1, tx2, ty2, (BYTE)dir);
}
EXPORT(loadJpeg) PBMB ref_load_jpeg(char *fname, int dir) { return LoadJPEG(fname, (BYTE)dir); }
EXPORT(lastDir) DWORD ref_last_dir(void) { return lastDir; }
EXPORT(save) int ref_save(PBMB bm, char *fname, int dir) { return SaveBMB(bm, fname, (BYTE)dir); }
EXPORT(createMask) void ref_create_mask(PBMB bm, DWORD t1, DWORD t2) { CreateMaskBMB(bm, t1, t2); }
EXPORT(point) void ref_point(PBMB bm, int x, int y, DWORD clr) { PointBMB(bm, x, y, clr); }
EXPORT(line) void ref_line(PBMB bm, int x1, int y1, int x2, int y2, DWORD clr) { LineBMB(bm, x1, y1, x2, y2, clr); }
EXPORT(rect) void ref_rect(PBMB bm, int x1, int y1, int x2, int y2, DWORD fill, DWORD edge) { RectBMB(bm, x1, y1, x2, y2, fill, edge); }
EXPORT(oval) void ref_oval(PBMB bm, int x1, int y1, int x2, int y2, DWORD fill, DWORD edge) { OvalBMB(bm, x1, y1, x2, y2, fill, edge); }
EXPORT(gradient) void ref_gradient(PBMB bm, int xo, int yo, int wo, int ho, int hue) {
  RectGradientBMB(bm, xo, yo, wo, ho, (BYTE)hue, 0, 255, 0, 255);
}
EXPORT(blt) void ref_blt(PBMB d, int xd, int yd, PBMB s, int xs, int ys, int ws, int hs, int masked, int invert) {
  BltBMB(d, xd, yd, s, xs, ys, ws, hs, masked, invert);
}
EXPORT(stretch) void ref_stretch(PBMB d, int xd, int yd, int wd, int hd, PBMB s, int xs, int ys, int ws, int hs, int masked) {
  StretchBMB(d, xd, yd, wd, hd, s, xs, ys, ws, hs, masked);
}
EXPORT(compress) void ref_compress(PBMB d, int xd, int yd, int wd, int hd, PBMB s, int xs, int ys, int ws, int hs, int masked) {
  CompressBMB(d, xd, yd, wd, hd, s, xs, ys, ws, hs, masked);
}
EXPORT(gray) void ref_gray(PBMB bm, int x, int y, int w, int h, int light, int contrast) { GrayBMB(bm, x, y, w, h, light, contrast); }
EXPORT(colorize) void ref_colorize(PBMB bm, int x, int y, int w, int h, int hue, int sat, int light, int contrast) {
  ColorizeBMB(bm, x, y, w, h, hue, sat, light, contrast);
}
EXPORT(textSize) void ref_text_size(BYTE *str) { TextSizeBMB(str, &textOut[0], &textOut[1], &textOut[2]); }
EXPORT(text) void ref_text(PBMB bm, int x, int y, BYTE *str) { TextBMB(bm, x, y, str); }
EXPORT(fitFont) DWORD ref_fit_font(BYTE *text, DWORD w, DWORD h, DWORD flags) { return FitFont(text, (WORD)w, (WORD)h, (WORD)flags); }
