/**
 * Keyboard events to what Windows gives a window procedure: the virtual-key code of
 * WM_KEYDOWN / WM_KEYUP, whether it is a WM_SYSKEY* message (Alt held, F10, Alt itself) and the
 * WM_CHAR characters a key press types.
 *
 * Virtual-key codes come from the physical key (`code`, US positions) except letters, which
 * follow the layout as in Windows (`key`: the German "Z" key gives VK_Z). Keys of other
 * layouts' punctuation get the US OEM codes.
 */

/** The parts of a KeyboardEvent used here. */
export interface KeyInput {
  code: string;
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

export const VK_BACK = 0x08;
export const VK_TAB = 0x09;
export const VK_RETURN = 0x0d;
export const VK_SHIFT = 0x10;
export const VK_CONTROL = 0x11;
export const VK_MENU = 0x12;
export const VK_ESCAPE = 0x1b;
export const VK_F10 = 0x79;

const CODES: Readonly<Record<string, number>> = {
  Backspace: VK_BACK,
  Tab: VK_TAB,
  Enter: VK_RETURN,
  NumpadEnter: VK_RETURN,
  ShiftLeft: VK_SHIFT,
  ShiftRight: VK_SHIFT,
  ControlLeft: VK_CONTROL,
  ControlRight: VK_CONTROL,
  AltLeft: VK_MENU,
  AltRight: VK_MENU,
  Pause: 0x13,
  CapsLock: 0x14,
  Escape: VK_ESCAPE,
  Space: 0x20,
  PageUp: 0x21,
  PageDown: 0x22,
  End: 0x23,
  Home: 0x24,
  ArrowLeft: 0x25,
  ArrowUp: 0x26,
  ArrowRight: 0x27,
  ArrowDown: 0x28,
  PrintScreen: 0x2c,
  Insert: 0x2d,
  Delete: 0x2e,
  MetaLeft: 0x5b,
  MetaRight: 0x5c,
  ContextMenu: 0x5d,
  NumpadMultiply: 0x6a,
  NumpadAdd: 0x6b,
  NumpadSubtract: 0x6d,
  NumpadDecimal: 0x6e,
  NumpadDivide: 0x6f,
  NumLock: 0x90,
  ScrollLock: 0x91,
  Semicolon: 0xba,
  Equal: 0xbb,
  Comma: 0xbc,
  Minus: 0xbd,
  Period: 0xbe,
  Slash: 0xbf,
  Backquote: 0xc0,
  BracketLeft: 0xdb,
  Backslash: 0xdc,
  BracketRight: 0xdd,
  Quote: 0xde,
  IntlBackslash: 0xe2,
};

/** Numpad keys without NumLock act as the navigation keys (`key` tells). */
const NUMPAD_NAV: Readonly<Record<string, number>> = {
  Home: 0x24,
  ArrowUp: 0x26,
  PageUp: 0x21,
  ArrowLeft: 0x25,
  Clear: 0x0c,
  ArrowRight: 0x27,
  End: 0x23,
  ArrowDown: 0x28,
  PageDown: 0x22,
  Insert: 0x2d,
  Delete: 0x2e,
};

/** The virtual-key code of a key, 0 if Windows has none for it. */
export function virtualKey(e: Pick<KeyInput, "code" | "key">): number {
  const { code, key } = e;
  if (/^[a-z]$/i.test(key)) return key.toUpperCase().charCodeAt(0);
  let m = /^Key([A-Z])$/.exec(code);
  if (m?.[1]) return m[1].charCodeAt(0);
  m = /^Digit(\d)$/.exec(code);
  if (m?.[1]) return 0x30 + Number(m[1]);
  m = /^Numpad(\d)$/.exec(code);
  if (m?.[1]) return /^\d$/.test(key) ? 0x60 + Number(m[1]) : (NUMPAD_NAV[key] ?? 0);
  if (code === "NumpadDecimal" && key === "Delete") return 0x2e;
  m = /^F(\d{1,2})$/.exec(code);
  if (m?.[1]) {
    const n = Number(m[1]);
    return n >= 1 && n <= 24 ? 0x6f + n : 0;
  }
  return CODES[code] ?? 0;
}

/**
 * WM_SYSKEYDOWN / WM_SYSKEYUP rather than WM_KEYDOWN / WM_KEYUP: Alt itself, F10, and any key
 * while Alt (but not Ctrl, as with AltGr) is held.
 */
export function isSysKey(e: KeyInput, vk: number): boolean {
  if (e.ctrlKey) return false;
  return e.altKey || vk === VK_MENU || vk === VK_F10;
}

/**
 * The WM_CHAR messages of a key press: the UTF-16 code units of the character it types.
 * Ctrl (without Alt) and Alt (without Ctrl) combinations type nothing (Windows sends control
 * characters or WM_SYSCHAR, which KINT ignores), nor do keys like Enter (`key` is a name).
 */
export function typedChars(e: KeyInput): number[] {
  if (e.metaKey || e.ctrlKey !== e.altKey) return [];
  const cp = e.key.codePointAt(0);
  if (cp === undefined || String.fromCodePoint(cp) !== e.key) return [];
  return Array.from({ length: e.key.length }, (_, i) => e.key.charCodeAt(i));
}

/** MK_* flags of WM_MOUSEMOVE / WM_xBUTTONDOWN from `MouseEvent.buttons` and modifiers. */
export function mouseKeys(buttons: number, shift: boolean, ctrl: boolean): number {
  return (
    (buttons & 1 ? 0x01 : 0) | // MK_LBUTTON
    (buttons & 2 ? 0x02 : 0) | // MK_RBUTTON
    (shift ? 0x04 : 0) | // MK_SHIFT
    (ctrl ? 0x08 : 0) | // MK_CONTROL
    (buttons & 4 ? 0x10 : 0) | // MK_MBUTTON
    (buttons & 8 ? 0x20 : 0) | // MK_XBUTTON1
    (buttons & 16 ? 0x40 : 0) // MK_XBUTTON2
  );
}
