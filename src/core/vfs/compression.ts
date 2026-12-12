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
    getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> };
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

async function transform(stream: ByteStreamPair, data: Uint8Array): Promise<Uint8Array> {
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

/** Decompresses raw DEFLATE data (zip method 8). Rejects on corrupt input. */
export function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const Decompress = streamClass("DecompressionStream");
  return transform(new Decompress("deflate-raw"), data);
}

/** Compresses to raw DEFLATE data. */
export function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const Compress = streamClass("CompressionStream");
  return transform(new Compress("deflate-raw"), data);
}
