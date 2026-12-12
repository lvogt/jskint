import type { Bitmap } from "../../core/gfx/bitmap.ts";
import type { Rect } from "../../core/program/program.ts";
import { clipRect, copyToRgba } from "./pixels.ts";

/**
 * KINT pixels per CSS pixel: the one place that decides how large a KINT pixel is on the
 * page (1: a KINT pixel is a CSS pixel, scaled up by the browser on HiDPI screens).
 */
export const KINT_PER_CSS_PX = 1;

/** A CSS length (px) in whole KINT pixels. */
export const toKint = (css: number): number => Math.floor(css * KINT_PER_CSS_PX);

/**
 * The window's client area: a canvas whose backing store has one pixel per KINT pixel,
 * sized to fill its container and shown crisply (no smoothing) when the browser scales it.
 */
export class Display {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly container: HTMLElement;

  constructor(container: HTMLElement) {
    this.container = container;
    const canvas = document.createElement("canvas");
    canvas.className = "kint-screen";
    canvas.tabIndex = 0;
    canvas.width = canvas.height = 0;
    container.append(canvas);
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("No 2D canvas");
    this.canvas = canvas;
    this.ctx = ctx;
  }

  /** The client area size the container allows, in KINT pixels. */
  measure(): { w: number; h: number } {
    return { w: toKint(this.container.clientWidth), h: toKint(this.container.clientHeight) };
  }

  get width(): number {
    return this.canvas.width;
  }

  get height(): number {
    return this.canvas.height;
  }

  /** Resizes the canvas (which clears it). Returns false if the size was already that. */
  setSize(w: number, h: number): boolean {
    if (w === this.canvas.width && h === this.canvas.height) return false;
    this.canvas.width = w;
    this.canvas.height = h;
    this.canvas.style.width = `${w / KINT_PER_CSS_PX}px`;
    this.canvas.style.height = `${h / KINT_PER_CSS_PX}px`;
    return true;
  }

  /** Copies a rectangle of the screen bitmap (physical pixels) to the canvas. */
  present(screen: Bitmap, rect: Rect): void {
    const r = clipRect(rect, screen, this.canvas.width, this.canvas.height);
    if (!r) return;
    const image = new ImageData(r.right - r.left, r.bottom - r.top);
    copyToRgba(screen, r, image.data);
    this.ctx.putImageData(image, r.left, r.top);
  }

  /** Client coordinates (KINT pixels) of a point given in viewport CSS pixels. */
  clientPoint(clientX: number, clientY: number): { x: number; y: number } {
    const box = this.canvas.getBoundingClientRect();
    return { x: toKint(clientX - box.left), y: toKint(clientY - box.top) };
  }

  remove(): void {
    this.canvas.remove();
  }
}
