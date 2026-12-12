import type { DecodedImage, JpegCache } from "../../core/gfx/jpeg.ts";
import type { MemFS } from "../../core/vfs/memfs.ts";

/**
 * Decodes a JPEG with the browser (createImageBitmap). No colour management, as libjpeg
 * applies none: embedded colour profiles are ignored.
 */
export async function decodeJpeg(bytes: Uint8Array): Promise<DecodedImage | null> {
  const bitmap = await createImageBitmap(
    new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }),
    {
      colorSpaceConversion: "none",
      premultiplyAlpha: "none",
    },
  );
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
    const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
    return {
      width: bitmap.width,
      height: bitmap.height,
      data: new Uint8Array(data.buffer, data.byteOffset, data.length),
      channels: 4,
    };
  } finally {
    bitmap.close();
  }
}

/** JPEG files start with SOI and another marker, whatever their name. */
const isJpeg = (b: Uint8Array): boolean =>
  b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/**
 * Decodes every JPEG file below the given folders of `fs` into `cache` (LoadJPEG then finds
 * them synchronously). Files are recognized by their content, not their name: games load
 * JPEGs without an extension (Watson's SPLASH and HELP). `onProgress` gets the number done and the total. Returns the files
 * the browser could not decode (LoadJPEG fails on them), with the reason.
 */
export async function primeJpegs(
  fs: MemFS,
  folders: readonly string[],
  cache: JpegCache,
  onProgress?: (done: number, total: number) => void,
): Promise<string[]> {
  const files: { path: string; bytes: Uint8Array }[] = [];
  for (const folder of folders) {
    if (fs.stat([folder])?.kind !== "dir") continue;
    for (const entry of fs.walk([folder])) {
      if (entry.kind !== "file") continue;
      const bytes = fs.readFile(entry.path);
      if (bytes && isJpeg(bytes)) files.push({ path: entry.path, bytes });
    }
  }
  let done = 0;
  const failed: string[] = [];
  for (const { path, bytes } of files) {
    await cache.prime(bytes, async (b) => {
      try {
        return await decodeJpeg(b);
      } catch (error) {
        failed.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      }
    });
    onProgress?.(++done, files.length);
  }
  return failed;
}
