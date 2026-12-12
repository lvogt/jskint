/**
 * A synchronous WAV reader for sndPlaySound: PCM (8, 16, 24, 32 bit integer) and IEEE float
 * samples, also in WAVE_FORMAT_EXTENSIBLE. Other encodings (ADPCM ...) return null; the
 * caller can try the browser's asynchronous decoder instead.
 */

export interface PcmSound {
  sampleRate: number;
  /** One array of samples (-1 ... 1) per channel. */
  channels: Float32Array[];
}

const WAVE_FORMAT_PCM = 1;
const WAVE_FORMAT_IEEE_FLOAT = 3;
const WAVE_FORMAT_EXTENSIBLE = 0xfffe;

const fourCC = (v: DataView, at: number): string =>
  String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));

export function readWav(bytes: Uint8Array): PcmSound | null {
  if (bytes.length < 12) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (fourCC(v, 0) !== "RIFF" || fourCC(v, 8) !== "WAVE") return null;
  let format = 0;
  let channelCount = 0;
  let sampleRate = 0;
  let bits = 0;
  let blockAlign = 0;
  let data: { at: number; size: number } | null = null;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = fourCC(v, at);
    const size = v.getUint32(at + 4, true);
    const body = at + 8;
    if (id === "fmt " && size >= 16 && body + 16 <= bytes.length) {
      format = v.getUint16(body, true);
      channelCount = v.getUint16(body + 2, true);
      sampleRate = v.getUint32(body + 4, true);
      blockAlign = v.getUint16(body + 12, true);
      bits = v.getUint16(body + 14, true);
      if (format === WAVE_FORMAT_EXTENSIBLE && size >= 40 && body + 26 <= bytes.length) {
        format = v.getUint16(body + 24, true); // the SubFormat GUID starts with the format tag
      }
    } else if (id === "data") {
      data = { at: body, size: Math.min(size, bytes.length - body) };
      break;
    }
    at = body + size + (size & 1);
  }
  const bytesPerSample = bits / 8;
  const integer = format === WAVE_FORMAT_PCM && [1, 2, 3, 4].includes(bytesPerSample);
  const float = format === WAVE_FORMAT_IEEE_FLOAT && bits === 32;
  if (!data || channelCount === 0 || sampleRate === 0 || !(integer || float)) return null;
  if (blockAlign < channelCount * bytesPerSample) return null;
  const frames = Math.floor(data.size / blockAlign);
  const channels = Array.from({ length: channelCount }, () => new Float32Array(frames));
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < channelCount; c++) {
      const at = data.at + f * blockAlign + c * bytesPerSample;
      let s: number;
      if (float) s = v.getFloat32(at, true);
      else if (bytesPerSample === 1) s = (v.getUint8(at) - 128) / 128;
      else if (bytesPerSample === 2) s = v.getInt16(at, true) / 0x8000;
      else if (bytesPerSample === 3)
        s = ((v.getUint16(at, true) << 8) | (v.getInt8(at + 2) << 24)) / 2 ** 31;
      else s = v.getInt32(at, true) / 2 ** 31;
      const channel = channels[c];
      if (channel) channel[f] = s;
    }
  }
  return { sampleRate, channels };
}
