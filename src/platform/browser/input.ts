import type { WinMsg } from "../../core/program/program.ts";
import { WHEEL_DELTA } from "../../core/program/program.ts";
import type { Display } from "./display.ts";
import { isSysKey, mouseKeys, typedChars, virtualKey } from "./keys.ts";

/** Keys the browser keeps (reload, full screen, developer tools). */
function browserKey(e: KeyboardEvent): boolean {
  if (e.code === "F5" || e.code === "F11" || e.code === "F12") return true;
  if (e.ctrlKey && e.code === "KeyR") return true;
  return e.ctrlKey && e.shiftKey && (e.code === "KeyI" || e.code === "KeyJ");
}

/** WHEEL_DELTA units per wheel event unit, by deltaMode (pixel, line, page). */
const WHEEL_SCALE = [WHEEL_DELTA / 100, WHEEL_DELTA / 3, WHEEL_DELTA];

const BUTTONS = ["left", "middle", "right", "x1", "x2"] as const;
/** `MouseEvent.button` number of each `MouseEvent.buttons` bit. */
const BIT_BUTTON = [0, 2, 1, 3, 4];

/**
 * Keyboard and mouse events of the canvas as window messages (WM_KEYDOWN, WM_CHAR,
 * WM_MOUSEMOVE, WM_xBUTTONDOWN, WM_MOUSEWHEEL ...).
 */
export class Input {
  private readonly display: Display;
  private readonly post: (msg: WinMsg) => void;
  private readonly abort = new AbortController();
  private buttons = 0;
  private pointerId: number | null = null;
  private wheel = { x: 0, y: 0 };

  constructor(display: Display, post: (msg: WinMsg) => void) {
    this.display = display;
    this.post = post;
    const canvas = display.canvas;
    const opts = { signal: this.abort.signal };
    canvas.addEventListener(
      "keydown",
      (e) => {
        this.key(e, true);
      },
      opts,
    );
    canvas.addEventListener(
      "keyup",
      (e) => {
        this.key(e, false);
      },
      opts,
    );
    canvas.addEventListener(
      "pointerdown",
      (e) => {
        this.pointer(e);
      },
      opts,
    );
    canvas.addEventListener(
      "pointerup",
      (e) => {
        this.pointer(e);
      },
      opts,
    );
    canvas.addEventListener(
      "pointermove",
      (e) => {
        this.pointer(e);
      },
      opts,
    );
    canvas.addEventListener(
      "wheel",
      (e) => {
        this.onWheel(e);
      },
      { ...opts, passive: false },
    );
    canvas.addEventListener(
      "contextmenu",
      (e) => {
        e.preventDefault();
      },
      opts,
    );
    canvas.addEventListener(
      "lostpointercapture",
      () => {
        this.pointerId = null;
      },
      opts,
    );
  }

  /** KCaptureMouse: keep getting pointer events outside the canvas (while a button is down). */
  capture(on: boolean): void {
    const canvas = this.display.canvas;
    if (this.pointerId === null) return;
    if (on && !canvas.hasPointerCapture(this.pointerId)) canvas.setPointerCapture(this.pointerId);
    else if (!on && canvas.hasPointerCapture(this.pointerId))
      canvas.releasePointerCapture(this.pointerId);
  }

  dispose(): void {
    this.abort.abort();
  }

  private key(e: KeyboardEvent, down: boolean): void {
    if (browserKey(e) || e.isComposing) return;
    e.preventDefault();
    const vk = virtualKey(e);
    if (vk) this.post({ type: "key", down, vk, sys: isSysKey(e, vk) });
    if (down) for (const code of typedChars(e)) this.post({ type: "char", code });
  }

  private pointer(e: PointerEvent): void {
    if (e.pointerType !== "mouse" && !e.isPrimary) return;
    e.preventDefault();
    if (e.type === "pointerdown") {
      this.pointerId = e.pointerId;
      this.display.canvas.focus({ preventScroll: true });
    }
    const { x, y } = this.display.clientPoint(e.clientX, e.clientY);
    const mk = mouseKeys(e.buttons, e.shiftKey, e.ctrlKey);
    // a press or release of any button (chorded buttons only come as pointermove)
    const changed = e.buttons ^ this.buttons;
    for (let bit = 0; bit < 5; bit++) {
      if ((changed & (1 << bit)) === 0) continue;
      const button = BUTTONS[BIT_BUTTON[bit] ?? 0] ?? "left";
      this.post({ type: "button", down: (e.buttons & (1 << bit)) !== 0, button, x, y, mk });
    }
    this.buttons = e.buttons;
    if (e.type === "pointermove") this.post({ type: "mouseMove", x, y, mk });
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const scale = WHEEL_SCALE[e.deltaMode] ?? 1;
    // Windows: positive = away from the user / to the right
    this.wheel.y -= e.deltaY * scale;
    this.wheel.x += e.deltaX * scale;
    const { x, y } = this.display.clientPoint(e.clientX, e.clientY);
    for (const axis of ["y", "x"] as const) {
      const notches = Math.trunc(this.wheel[axis] / WHEEL_DELTA);
      if (notches === 0) continue;
      this.wheel[axis] -= notches * WHEEL_DELTA;
      this.post({ type: "wheel", horizontal: axis === "x", delta: notches * WHEEL_DELTA, x, y });
    }
  }
}
