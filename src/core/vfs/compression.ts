/**
 * Raw DEFLATE via the platform's CompressionStream / DecompressionStream (browsers and
 * Node). The core is type-checked without DOM types, so the few stream members used are
 * declared structurally here.
 */

interface ByteStreamPair {
  readonly writable: {
    getWriter(): { write(chunk: Uint8Array): Promise<void>; close(): Promise<void> };
  };
  readonly readable: {
    getReader(): {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
      cancel(reason?: unknown): Promise<void>;
    };
  };
}

type StreamConstructor = new (format: "deflate-raw") => ByteStreamPair;

function streamClass(name: "CompressionStream" | "DecompressionStream"): StreamConstructor {
  const ctor = (globalThis as Record<string, unknown>)[name];
  if (typeof ctor !== "function") {
    throw new Error(`${name} is not available on this platform`);
  }
  return ctor as StreamConstructor;
}

/** Thrown by `inflateRaw` when the output would exceed its limit. */
export class OutputLimitError extends Error {
  override name = "OutputLimitError";
}

async function transform(
  stream: ByteStreamPair,
  data: Uint8Array,
  limit: number,
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  // Write and read concurrently: the writer waits for the reader when buffers fill.
  const written = writer.write(data).then(() => writer.close());
  // A corrupt input fails both sides; the reader's error is the one reported.
  written.catch(() => undefined);
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (value) {
      chunks.push(value);
      length += value.length;
      if (length > limit) {
        // Stop a decompression bomb early instead of collecting all of its output.
        await reader.cancel();
        throw new OutputLimitError(`Output exceeds ${String(limit)} bytes`);
      }
    }
  }
  await written;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Decompresses raw DEFLATE data (zip method 8). Rejects on corrupt input, and with an
 * OutputLimitError as soon as the output grows beyond `limit` bytes.
 */
export function inflateRaw(
  data: Uint8Array,
  limit = Number.POSITIVE_INFINITY,
): Promise<Uint8Array> {
  const Decompress = streamClass("DecompressionStream");
  return transform(new Decompress("deflate-raw"), data, limit);
}

/** Compresses to raw DEFLATE data. */
export function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const Compress = streamClass("CompressionStream");
  return transform(new Compress("deflate-raw"), data, Number.POSITIVE_INFINITY);
}
