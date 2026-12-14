import type { IconImage } from "./pe-icon.ts";

/**
 * The icon of a Mac app (its AppIcon.icns): a PNG image of it, the smallest one at least
 * `minSize` pixels wide (else the largest). Images in other formats (JPEG 2000, raw
 * bitmaps of old icon files) are skipped. Null if there is no PNG image.
 */
export function icnsIcon(icns: Uint8Array, minSize = 192): IconImage | null {
  const view = new DataView(icns.buffer, icns.byteOffset, icns.byteLength);
  if (icns.length < 8 || view.getUint32(0) !== 0x69636e73) return null; // "icns"
  const end = Math.min(icns.length, view.getUint32(4));
  const pngs: IconImage[] = [];
  for (let at = 8; at + 8 <= end;) {
    const length = view.getUint32(at + 4);
    if (length < 8 || at + length > end) break;
    const data = icns.subarray(at + 8, at + length);
    if (data.length >= 24 && view.getUint32(at + 8) === 0x89504e47) {
      const width = view.getUint32(at + 8 + 16);
      const height = view.getUint32(at + 8 + 20);
      pngs.push({ kind: "png", width, height, png: data });
    }
    at += length;
  }
  if (pngs.length === 0) return null;
  pngs.sort((a, b) => a.width - b.width);
  return pngs.find((p) => p.width >= minSize) ?? pngs.at(-1) ?? null;
}
