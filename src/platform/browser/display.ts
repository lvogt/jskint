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
 * The smallest client area (KINT pixels) a game gets. Kaser's games lay out for at least
 * about this size and draw past a smaller window (on a phone, their content was cut off);
 * a smaller container shows a client area of this size scaled down.
 */
export const MIN_CLIENT = { w: 640, h: 480 };
/** The largest client area grown for a game that draws past its window. */
const MAX_GROWN = 4096;

/** The client area for a container and how it is shown (`scale`: CSS px per KINT pixel). */
export interface ClientFit {
  w: number;
  h: number;
  scale: number;
}

/**
 * The client area for a container of `cw` x `ch` KINT pixels. At least MIN_CLIENT: a smaller
 * container gets a larger client area of its shape, scaled down to fit. While scaled, `need`
 * (what the game drew past its window) widens or heightens it further; it is then shown
 * letterboxed. A container of MIN_CLIENT or more is the client area, unscaled.
 */
export function fitClient(cw: number, ch: number, need = { w: 0, h: 0 }): ClientFit {
  const shrink = Math.min(1, cw / MIN_CLIENT.w, ch / MIN_CLIENT.h);
  if (shrink >= 1 || cw <= 0 || ch <= 0) return { w: cw, h: ch, scale: 1 / KINT_PER_CSS_PX };
  const w = Math.max(Math.floor(cw / shrink), need.w);
  const h = Math.max(Math.floor(ch / shrink), need.h);
  return { w, h, scale: Math.min(cw / w, ch / h) / KINT_PER_CSS_PX };
}

/**
 * The window's client area: a canvas whose backing store has one pixel per KINT pixel,
 * sized to fill its container and shown crisply (no smoothing) when the browser scales it.
 */
export class Display {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly container: HTMLElement;
  private scale = 1 / KINT_PER_CSS_PX;
  /** What the game drew past its scaled-down window (grows it); reset when the page resizes. */
  private need = { w: 0, h: 0 };
  private containerSize = "";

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

  /**
   * Sizes the canvas for its container (`fitClient`). Returns false if the client area
   * stayed the same size.
   */
  fit(): boolean {
    const cw = toKint(this.container.clientWidth);
    const ch = toKint(this.container.clientHeight);
    const key = `${cw}x${ch}`;
    if (key !== this.containerSize) {
      this.containerSize = key;
      this.need = { w: 0, h: 0 };
    }
    const fit = fitClient(cw, ch, this.need);
    this.scale = fit.scale;
    this.canvas.style.width = `${fit.w * fit.scale}px`;
    this.canvas.style.height = `${fit.h * fit.scale}px`;
    this.canvas.classList.toggle("scaled", fit.scale * KINT_PER_CSS_PX < 1);
    return this.setSize(fit.w, fit.h);
  }

  /**
   * The game drew `rect`: if the client area is scaled down and it reaches past it, the client
   * area grows to hold it (call `fit`). Returns whether it grows.
   */
  grow(rect: Rect): boolean {
    if (this.scale * KINT_PER_CSS_PX >= 1) return false;
    const w = rect.right > this.width && rect.right <= MAX_GROWN ? rect.right : this.need.w;
    const h = rect.bottom > this.height && rect.bottom <= MAX_GROWN ? rect.bottom : this.need.h;
    if (w === this.need.w && h === this.need.h) return false;
    this.need = { w, h };
    return true;
  }

  get width(): number {
    return this.canvas.width;
  }

  get height(): number {
    return this.canvas.height;
  }

  /** Resizes the canvas (which clears it). Returns false if the size was already that. */
  private setSize(w: number, h: number): boolean {
    if (w === this.canvas.width && h === this.canvas.height) return false;
    this.canvas.width = w;
    this.canvas.height = h;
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
    return {
      x: Math.floor((clientX - box.left) / this.scale),
      y: Math.floor((clientY - box.top) / this.scale),
    };
  }

  remove(): void {
    this.canvas.remove();
  }
}
