import type { WinMsg } from "../../core/program/program.ts";
import { WHEEL_DELTA } from "../../core/program/program.ts";
import type { Display } from "./display.ts";
import { isSysKey, mouseKeys, typedChars, virtualKey } from "./keys.ts";
import { textChange, TouchClicks, type TouchPoint, typingMessages } from "./touch.ts";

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

/** The text kept in the on-screen keyboard's field: something to delete with Backspace. */
const KEYBOARD_TEXT = " ";

/**
 * Keyboard and mouse events of the canvas as window messages (WM_KEYDOWN, WM_CHAR,
 * WM_MOUSEMOVE, WM_xBUTTONDOWN, WM_MOUSEWHEEL ...). Touches become clicks (touch.ts); a
 * hidden text field brings up the on-screen keyboard (`toggleKeyboard`).
 */
export class Input {
  private readonly display: Display;
  private readonly post: (msg: WinMsg) => void;
  private readonly abort = new AbortController();
  private buttons = 0;
  private pointerId: number | null = null;
  private wheel = { x: 0, y: 0 };
  private readonly touches: TouchClicks;
  /** Focused, it brings up the on-screen keyboard; what is typed into it goes to the game. */
  private readonly keyboard: HTMLInputElement;
  private keyboardText = KEYBOARD_TEXT;
  /** Virtual keys held down (by key events seen). */
  private readonly held = new Set<number>();

  constructor(display: Display, post: (msg: WinMsg) => void) {
    this.display = display;
    this.post = post;
    const canvas = display.canvas;
    const opts = { signal: this.abort.signal };
    this.touches = new TouchClicks({
      post,
      setTimer: (callback, ms) => window.setTimeout(callback, ms),
      clearTimer: (id) => {
        window.clearTimeout(id);
      },
      onLongPress: () => {
        if ("vibrate" in navigator) navigator.vibrate(15);
      },
    });
    this.keyboard = this.keyboardField();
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
      "pointercancel",
      (e) => {
        if (e.pointerType === "touch" && e.isPrimary) this.touches.cancel();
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
    try {
      if (on && !canvas.hasPointerCapture(this.pointerId)) canvas.setPointerCapture(this.pointerId);
      else if (!on && canvas.hasPointerCapture(this.pointerId))
        canvas.releasePointerCapture(this.pointerId);
    } catch {
      // the pointer is gone (released, out of range): nothing to capture
    }
  }

  /**
   * Releases the keys held down when the page loses the focus: their key-ups go elsewhere
   * (e.g. Ctrl of Ctrl+Tab), and the game would take them for held until pressed again.
   */
  releaseKeys(): void {
    for (const vk of this.held) this.post({ type: "key", down: false, vk, sys: false });
    this.held.clear();
  }

  /** Touches are right clicks (on) or clicks with long presses as right clicks (off). */
  set rightClicks(on: boolean) {
    this.touches.rightClicks = on;
  }

  /** Brings up the on-screen keyboard, or puts it away. True if it is up now. */
  toggleKeyboard(): boolean {
    if (document.activeElement === this.keyboard) {
      this.display.canvas.focus({ preventScroll: true });
      return false;
    }
    this.keyboard.focus({ preventScroll: true });
    return true;
  }

  dispose(): void {
    this.abort.abort();
    this.touches.cancel();
    this.keyboard.remove();
  }

  /** The hidden text field of the on-screen keyboard, next to the canvas. */
  private keyboardField(): HTMLInputElement {
    const field = document.createElement("input");
    field.className = "kint-keyboard";
    field.setAttribute("aria-hidden", "true");
    field.tabIndex = -1;
    field.autocomplete = "off";
    field.autocapitalize = "off";
    field.spellcheck = false;
    field.setAttribute("autocorrect", "off");
    field.value = KEYBOARD_TEXT;
    const opts = { signal: this.abort.signal };
    // Real key events (physical keyboards, iOS) go the canvas's way; keyboards that send
    // "Unidentified" keys (Android) type into the field, and the change is what was typed.
    const virtual = (e: KeyboardEvent): boolean =>
      e.isComposing || e.key === "Unidentified" || e.key === "Process";
    field.addEventListener(
      "keydown",
      (e) => {
        if (!virtual(e)) this.key(e, true);
      },
      opts,
    );
    field.addEventListener(
      "keyup",
      (e) => {
        if (!virtual(e)) this.key(e, false);
      },
      opts,
    );
    field.addEventListener(
      "input",
      () => {
        const { deleted, added } = textChange(this.keyboardText, field.value);
        for (const msg of typingMessages(deleted, added)) this.post(msg);
        if (field.value === "") field.value = KEYBOARD_TEXT; // keep something to delete
        this.keyboardText = field.value;
      },
      opts,
    );
    this.display.canvas.after(field);
    return field;
  }

  private key(e: KeyboardEvent, down: boolean): void {
    if (browserKey(e) || e.isComposing) return;
    e.preventDefault();
    const vk = virtualKey(e);
    if (vk) {
      if (down) this.held.add(vk);
      else this.held.delete(vk);
      this.post({ type: "key", down, vk, sys: isSysKey(e, vk) });
    }
    if (down) for (const code of typedChars(e)) this.post({ type: "char", code });
  }

  private pointer(e: PointerEvent): void {
    if (e.pointerType === "touch") {
      this.touch(e);
      return;
    }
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

  private touch(e: PointerEvent): void {
    if (!e.isPrimary) return;
    e.preventDefault();
    const { x, y } = this.display.clientPoint(e.clientX, e.clientY);
    const p: TouchPoint = { screenX: e.clientX, screenY: e.clientY, x, y };
    if (e.type === "pointerdown") {
      this.pointerId = e.pointerId;
      // the on-screen keyboard stays up while the game is touched
      if (document.activeElement !== this.keyboard) {
        this.display.canvas.focus({ preventScroll: true });
      }
      this.touches.down(p);
    } else if (e.type === "pointermove") {
      this.touches.move(p);
    } else {
      this.touches.up(p);
    }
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
