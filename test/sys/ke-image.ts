// Builds small .KE file images for tests: the 20-byte header, the message vector table and a
// handler (code words) per message. Messages without a handler point to a lone HALT.
import { KHDR_SHUT_DOWN } from "../../src/core/constants.ts";

export const HALT = 0xfe03;
export const TERM = 0xfe02;
export const NOP = 0xfe01;
export const SM = 0xfe07;
export const sysFunc = (fn: number): number[] => [0xfa00 | fn];
/** LDI b,reg,=value */
export const ldiB = (reg: number, value: number): number[] => [0xba00 | reg, value & 0xffff];
/** LDI w,reg,=value */
export const ldiW = (reg: number, value: number): number[] => [0xbb00 | reg, value & 0xffff];
/** LDI d,reg,=value */
export const ldiD = (reg: number, value: number): number[] => [
  0xbc00 | reg,
  value & 0xffff,
  (value >>> 16) & 0xffff,
];

/** End of the vector table (the last vector is KHDR_SHUT_DOWN). */
const CODE_START = KHDR_SHUT_DOWN + 4;

export interface KEImage {
  file: Uint8Array;
  /** Offset of each handler's code (and of the shared HALT under key -1). */
  offsets: Map<number, number>;
  /** Offset of `data` in the image. */
  dataOffset: number;
}

export function keImage(opts: {
  handlers: Readonly<Record<number, readonly number[]>>;
  data?: Uint8Array;
  zeroSize?: number;
  stackSize?: number;
  major?: number;
  minor?: number;
}): KEImage {
  const words: number[] = [HALT];
  const offsets = new Map<number, number>([[-1, CODE_START]]);
  for (const [cmd, code] of Object.entries(opts.handlers)) {
    offsets.set(Number(cmd), CODE_START + 2 * words.length);
    words.push(...code);
  }
  const dataOffset = (CODE_START + 2 * words.length + 3) & ~3;
  const data = opts.data ?? new Uint8Array(0);
  const codeSize = dataOffset + data.length;
  const file = new Uint8Array(codeSize);
  const view = new DataView(file.buffer);
  file.set(new TextEncoder().encode("KASMB"));
  file[6] = opts.major ?? 5;
  file[7] = opts.minor ?? 0;
  view.setUint32(8, codeSize, true);
  view.setUint32(12, opts.zeroSize ?? 0, true);
  view.setUint32(16, opts.stackSize ?? 0x100, true);
  for (let v = 56; v < CODE_START; v += 4) {
    view.setUint32(v, offsets.get(v) ?? CODE_START, true);
  }
  words.forEach((w, i) => {
    view.setUint16(CODE_START + 2 * i, w, true);
  });
  file.set(data, dataOffset);
  return { file, offsets, dataOffset };
}
