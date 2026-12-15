import type { SysFontHandle, SysFontRenderer, SysFontStyle } from "./sysfont.ts";

/**
 * A deterministic stand-in for a real font renderer: every character is a solid box. It
 * exists for tests and as a fallback; the advance is 60% of the em height (rounded up, +1
 * for bold; 'i', 'l', '.', ',' and space take half of that), the cell is 120% of the em
 * height, and underline is a one pixel line at the bottom of the cell.
 */
export class BoxSysFontRenderer implements SysFontRenderer {
  readonly logPixelsY: number;
  /** Fonts created and not yet deleted. */
  readonly live = new Set<SysFontHandle>();

  constructor(logPixelsY = 96) {
    this.logPixelsY = logPixelsY;
  }

  createFont(style: SysFontStyle): SysFontHandle {
    const font = { ...style };
    this.live.add(font);
    return font;
  }

  deleteFont(font: SysFontHandle): void {
    this.live.delete(font);
  }

  private advance(style: SysFontStyle, c: number): number {
    const full = Math.ceil(style.height * 0.6) + (style.bold ? 1 : 0);
    return style.fixedPitch || !" il.,".includes(String.fromCharCode(c))
      ? full
      : Math.ceil(full / 2);
  }

  measure(font: SysFontHandle, text: string): { cx: number; cy: number } {
    const style = font as SysFontStyle;
    let cx = 0;
    for (let i = 0; i < text.length; i++) cx += this.advance(style, text.charCodeAt(i));
    return { cx, cy: Math.ceil(style.height * 1.2) };
  }

  ascent(font: SysFontHandle): number {
    const style = font as SysFontStyle;
    return Math.ceil(style.height * 1.2) - Math.ceil(style.height * 0.25);
  }

  render(font: SysFontHandle, text: string, width: number, height: number): Uint8Array {
    const style = font as SysFontStyle;
    const out = new Uint8Array(width * height);
    const cy = Math.ceil(style.height * 1.2);
    let x0 = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      const adv = this.advance(style, c);
      if (c !== 0x20 && adv > 0) {
        for (let y = 1; y < cy - 1 && y < height; y++) {
          for (let x = x0; x < x0 + adv - 1 && x < width; x++) out[y * width + x] = 255;
        }
      }
      x0 += adv;
    }
    if (style.underline && cy - 1 < height) {
      for (let x = 0; x < Math.min(x0, width); x++) out[(cy - 1) * width + x] = 255;
    }
    return out;
  }
}
