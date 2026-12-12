// The DOM-free parts of the browser platform.
import { describe, expect, it } from "vitest";

import { Bitmap } from "../../core/gfx/bitmap.ts";
import { isSysKey, type KeyInput, mouseKeys, typedChars, virtualKey } from "./keys.ts";
import { clipRect, copyToRgba } from "./pixels.ts";
import { readWav } from "./wav.ts";

const key = (code: string, key: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  code,
  key,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  ...mods,
});

describe("keys", () => {
  it("maps keys to virtual-key codes, letters by layout", () => {
    expect(virtualKey(key("KeyA", "a"))).toBe(0x41);
    expect(virtualKey(key("KeyY", "z"))).toBe(0x5a); // German layout
    expect(virtualKey(key("KeyQ", "й"))).toBe(0x51); // no Latin letter: the position
    expect(virtualKey(key("Digit7", "/"))).toBe(0x37);
    expect(virtualKey(key("Numpad7", "7"))).toBe(0x67);
    expect(virtualKey(key("Numpad7", "Home"))).toBe(0x24);
    expect(virtualKey(key("NumpadDecimal", "Delete"))).toBe(0x2e);
    expect(virtualKey(key("F1", "F1"))).toBe(0x70);
    expect(virtualKey(key("F12", "F12"))).toBe(0x7b);
    expect(virtualKey(key("Enter", "Enter"))).toBe(0x0d);
    expect(virtualKey(key("ArrowLeft", "ArrowLeft"))).toBe(0x25);
    expect(virtualKey(key("ShiftRight", "Shift"))).toBe(0x10);
    expect(virtualKey(key("Semicolon", "ö"))).toBe(0xba);
    expect(virtualKey(key("Lang1", "HangulMode"))).toBe(0);
  });

  it("tells WM_SYSKEY* from WM_KEY*", () => {
    expect(isSysKey(key("KeyF", "f", { altKey: true }), 0x46)).toBe(true);
    expect(isSysKey(key("AltLeft", "Alt"), 0x12)).toBe(true); // Alt released: altKey false
    expect(isSysKey(key("F10", "F10"), 0x79)).toBe(true);
    expect(isSysKey(key("KeyQ", "@", { altKey: true, ctrlKey: true }), 0x51)).toBe(false);
    expect(isSysKey(key("KeyF", "f"), 0x46)).toBe(false);
  });

  it("types characters like WM_CHAR", () => {
    expect(typedChars(key("KeyA", "A"))).toEqual([0x41]);
    expect(typedChars(key("Semicolon", "ö"))).toEqual([0xf6]);
    expect(typedChars(key("KeyQ", "@", { altKey: true, ctrlKey: true }))).toEqual([0x40]);
    expect(typedChars(key("KeyE", "€"))).toEqual([0x20ac]);
    expect(typedChars(key("KeyA", "😀"))).toEqual([0xd83d, 0xde00]);
    expect(typedChars(key("Enter", "Enter"))).toEqual([]);
    expect(typedChars(key("Quote", "Dead"))).toEqual([]);
    expect(typedChars(key("KeyA", "a", { ctrlKey: true }))).toEqual([]);
    expect(typedChars(key("KeyA", "a", { altKey: true }))).toEqual([]);
    expect(typedChars(key("KeyA", "a", { metaKey: true }))).toEqual([]);
  });

  it("builds MK_* flags", () => {
    expect(mouseKeys(1 | 4 | 8, true, false)).toBe(0x01 | 0x10 | 0x20 | 0x04);
    expect(mouseKeys(2 | 16, false, true)).toBe(0x02 | 0x40 | 0x08);
  });
});

const ascii = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** A RIFF WAVE image with one fmt and one data chunk (and an odd-sized chunk before data). */
function wav(format: number, channels: number, bits: number, samples: number[]): Uint8Array {
  const bytesPer = bits / 8;
  const dataSize = samples.length * bytesPer;
  const out = new Uint8Array(12 + 24 + 10 + 8 + dataSize);
  const v = new DataView(out.buffer);
  out.set(ascii("RIFF"), 0);
  v.setUint32(4, out.length - 8, true);
  out.set(ascii("WAVEfmt "), 8);
  v.setUint32(16, 16, true);
  v.setUint16(20, format, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, 22050, true);
  v.setUint32(28, 22050 * channels * bytesPer, true);
  v.setUint16(32, channels * bytesPer, true);
  v.setUint16(34, bits, true);
  out.set(ascii("junk"), 36);
  v.setUint32(40, 1, true); // 1 byte + 1 pad byte
  out.set(ascii("data"), 46);
  v.setUint32(50, dataSize, true);
  samples.forEach((s, i) => {
    const at = 54 + i * bytesPer;
    if (bits === 8) v.setUint8(at, s);
    else if (bits === 16) v.setInt16(at, s, true);
    else v.setFloat32(at, s, true);
  });
  return out;
}

describe("readWav", () => {
  it("reads 8 and 16 bit PCM and 32 bit float", () => {
    expect(readWav(wav(1, 1, 8, [0, 128, 255]))).toEqual({
      sampleRate: 22050,
      channels: [Float32Array.from([-1, 0, 127 / 128])],
    });
    const stereo = readWav(wav(1, 2, 16, [-32768, 16384, 0, 32767]));
    expect(stereo?.channels).toEqual([
      Float32Array.from([-1, 0]),
      Float32Array.from([0.5, 32767 / 32768]),
    ]);
    expect(readWav(wav(3, 1, 32, [0.25]))?.channels).toEqual([Float32Array.from([0.25])]);
  });

  it("returns null for other encodings and for non-WAV data", () => {
    expect(readWav(wav(2, 1, 16, [0]))).toBeNull(); // MS ADPCM
    expect(readWav(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(readWav(new TextEncoder().encode("RIFF....AVI LIST"))).toBeNull();
  });

  it("reads what there is of a truncated data chunk", () => {
    const full = wav(1, 1, 16, [1, 2, 3]);
    expect(readWav(full.subarray(0, full.length - 2))?.channels[0]).toHaveLength(2);
  });
});

describe("pixels", () => {
  it("copies a clipped rectangle as opaque RGBA", () => {
    const screen = new Bitmap(4, 3);
    const px = (x: number, y: number, b: number, g: number, r: number) => {
      screen.bits.set([b, g, r], y * screen.linelen + x * 3);
    };
    px(1, 1, 10, 20, 30);
    px(2, 1, 40, 50, 60);
    px(1, 2, 70, 80, 90);
    const rect = clipRect({ left: 1, top: 1, right: 9, bottom: 9 }, screen, 3, 10);
    expect(rect).toEqual({ left: 1, top: 1, right: 3, bottom: 3 });
    if (!rect) return;
    const out = new Uint8ClampedArray(4 * 2 * 2);
    copyToRgba(screen, rect, out);
    expect([...out]).toEqual([30, 20, 10, 255, 60, 50, 40, 255, 90, 80, 70, 255, 0, 0, 0, 255]);
    expect(clipRect({ left: 5, top: 0, right: 9, bottom: 1 }, screen, 10, 10)).toBeNull();
  });
});
