import type { SysFontHandle, SysFontRenderer, SysFontStyle } from "../../core/gfx/sysfont.ts";

/**
 * KINT's system fonts (GDI's Tahoma, Times New Roman, Courier New; Arial for KINT 1) drawn with an
 * OffscreenCanvas. Metrics and glyphs cannot match GDI's exactly (other font files,
 * other rasterizer); the families fall back to look-alikes where the Windows fonts are
 * missing.
 */
const FAMILIES: Readonly<Record<string, string>> = {
  Tahoma: 'Tahoma, Verdana, "DejaVu Sans", sans-serif',
  Arial: 'Arial, Helvetica, "Liberation Sans", sans-serif',
  "Times New Roman": '"Times New Roman", Times, "Liberation Serif", serif',
  "Courier New": '"Courier New", Courier, "Liberation Mono", monospace',
};

interface CanvasFont {
  readonly css: string;
  readonly underline: boolean;
  /** tmAscent / tmDescent in whole pixels. */
  readonly ascent: number;
  readonly descent: number;
  readonly height: number;
}

export class CanvasSysFontRenderer implements SysFontRenderer {
  readonly logPixelsY = 96;
  private readonly canvas = new OffscreenCanvas(1, 1);
  private readonly ctx: OffscreenCanvasRenderingContext2D;

  constructor() {
    const ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("No 2D canvas for the system fonts");
    this.ctx = ctx;
  }

  createFont(style: SysFontStyle): SysFontHandle {
    const family = FAMILIES[style.family] ?? "sans-serif";
    const css = `${style.italic ? "italic " : ""}${style.bold ? "bold " : ""}${style.height}px ${family}`;
    this.ctx.font = css;
    const m = this.ctx.measureText("Hg");
    const font: CanvasFont = {
      css,
      underline: style.underline,
      ascent: Math.ceil(m.fontBoundingBoxAscent),
      descent: Math.ceil(m.fontBoundingBoxDescent),
      height: style.height,
    };
    return font;
  }

  deleteFont(): void {
    // nothing to free
  }

  measure(font: SysFontHandle, text: string): { cx: number; cy: number } {
    const f = font as CanvasFont;
    this.ctx.font = f.css;
    return { cx: Math.round(this.ctx.measureText(text).width), cy: f.ascent + f.descent };
  }

  ascent(font: SysFontHandle): number {
    return (font as CanvasFont).ascent;
  }

  render(font: SysFontHandle, text: string, width: number, height: number): Uint8Array {
    const out = new Uint8Array(width * height);
    if (width <= 0 || height <= 0) return out;
    const f = font as CanvasFont;
    const ctx = this.ctx;
    if (this.canvas.width < width || this.canvas.height < height) {
      this.canvas.width = Math.max(this.canvas.width, width);
      this.canvas.height = Math.max(this.canvas.height, height);
    }
    ctx.clearRect(0, 0, width, height);
    ctx.font = f.css;
    ctx.fillStyle = "#fff";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(text, 0, f.ascent);
    if (f.underline) {
      const thickness = Math.max(1, Math.round(f.height / 14));
      const y = f.ascent + Math.max(1, Math.round(f.descent / 2));
      ctx.fillRect(0, y, Math.round(ctx.measureText(text).width), thickness);
    }
    const rgba = ctx.getImageData(0, 0, width, height).data;
    for (let i = 0; i < out.length; i++) out[i] = rgba[4 * i + 3] ?? 0;
    return out;
  }
}
