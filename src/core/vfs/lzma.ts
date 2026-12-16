/**
 * LZMA and LZMA2 decompression and the x86 branch filter (BCJ), as 7z archives use them
 * (formats: lzma-specification.txt and 7zFormat.txt of the public domain LZMA SDK, and the
 * LZMA2 chunks of the .xz format). Everything is decoded in one go into a buffer of the
 * known output size, which also serves as the dictionary.
 */

export class LzmaError extends Error {
  override name = "LzmaError";
}

// Where each group of probabilities starts in the one array that holds them all.
const NUM_STATES = 12;
const POS_STATES_MAX = 16;
const IS_MATCH = 0; // [state][posState]
const IS_REP = IS_MATCH + NUM_STATES * POS_STATES_MAX; // [state]
const IS_REP_G0 = IS_REP + NUM_STATES;
const IS_REP_G1 = IS_REP_G0 + NUM_STATES;
const IS_REP_G2 = IS_REP_G1 + NUM_STATES;
const IS_REP0_LONG = IS_REP_G2 + NUM_STATES; // [state][posState]
const POS_SLOT = IS_REP0_LONG + NUM_STATES * POS_STATES_MAX; // [lenState][6-bit tree]
const POS_SPECIAL = POS_SLOT + 4 * 64; // reverse trees of the distance slots 4..13
const POS_ALIGN = POS_SPECIAL + 128; // 4-bit reverse tree
const MATCH_LEN = POS_ALIGN + 16;
// A length coder: two choices, then 3-bit trees per posState (low, mid) and an 8-bit tree.
const LEN_CHOICE = 0;
const LEN_CHOICE2 = 1;
const LEN_LOW = 2;
const LEN_MID = LEN_LOW + POS_STATES_MAX * 8;
const LEN_HIGH = LEN_MID + POS_STATES_MAX * 8;
const LEN_SIZE = LEN_HIGH + 256;
const REP_LEN = MATCH_LEN + LEN_SIZE;
const LITERAL = REP_LEN + LEN_SIZE; // [literal state][0x300]
const LITERAL_SIZE = 0x300;

const PROB_INIT = 1024;
const MIN_MATCH = 2;

class Decoder {
  /** Bytes decoded so far. */
  pos = 0;
  readonly #out: Uint8Array;

  // range decoder
  #in: Uint8Array = new Uint8Array(0);
  #inPos = 0;
  #range = 0;
  #code = 0;

  // properties
  #lc = 0;
  #lpMask = 0;
  #pbMask = 0;

  // state
  #probs = new Uint16Array(LITERAL);
  #state = 0;
  #rep0 = 0;
  #rep1 = 0;
  #rep2 = 0;
  #rep3 = 0;
  #dictStart = 0;

  constructor(out: Uint8Array) {
    this.#out = out;
  }

  /** Sets lc, lp and pb from their common byte, and resets the state. */
  setProperties(byte: number, maxLiteralBits: number): void {
    const lc = byte % 9;
    const lp = Math.floor(byte / 9) % 5;
    const pb = Math.floor(byte / 45);
    if (pb > 4 || lc + lp > maxLiteralBits) throw new LzmaError("Bad LZMA properties");
    this.#lc = lc;
    this.#lpMask = (1 << lp) - 1;
    this.#pbMask = (1 << pb) - 1;
    const size = LITERAL + (LITERAL_SIZE << (lc + lp));
    if (this.#probs.length !== size) this.#probs = new Uint16Array(size);
    this.resetState();
  }

  resetState(): void {
    this.#probs.fill(PROB_INIT);
    this.#state = 0;
    this.#rep0 = this.#rep1 = this.#rep2 = this.#rep3 = 0;
  }

  resetDictionary(): void {
    this.#dictStart = this.pos;
  }

  /** Copies uncompressed bytes to the output. */
  copy(bytes: Uint8Array): void {
    if (bytes.length > this.#out.length - this.pos) {
      throw new LzmaError("More data than the archive declares");
    }
    this.#out.set(bytes, this.pos);
    this.pos += bytes.length;
  }

  /** Decodes range coded data until `size` more bytes are there. */
  decode(input: Uint8Array, size: number): void {
    const out = this.#out;
    const end = this.pos + size;
    if (end > out.length) throw new LzmaError("More data than the archive declares");
    this.#startRange(input);

    const probs = this.#probs;
    const pbMask = this.#pbMask;
    const dictStart = this.#dictStart;
    let pos = this.pos;
    let state = this.#state;
    while (pos < end) {
      const posState = (pos - dictStart) & pbMask;
      if (this.#bit(probs, IS_MATCH + state * POS_STATES_MAX + posState) === 0) {
        out[pos] = this.#literal(probs, pos, state >= 7);
        pos++;
        state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
        continue;
      }

      let length: number;
      if (this.#bit(probs, IS_REP + state) === 0) {
        length = this.#length(probs, MATCH_LEN, posState);
        this.#rep3 = this.#rep2;
        this.#rep2 = this.#rep1;
        this.#rep1 = this.#rep0;
        this.#rep0 = this.#distance(probs, length);
        state = state < 7 ? 7 : 10;
      } else {
        let short = false;
        if (this.#bit(probs, IS_REP_G0 + state) === 0) {
          short = this.#bit(probs, IS_REP0_LONG + state * POS_STATES_MAX + posState) === 0;
        } else {
          let distance: number;
          if (this.#bit(probs, IS_REP_G1 + state) === 0) {
            distance = this.#rep1;
          } else {
            if (this.#bit(probs, IS_REP_G2 + state) === 0) {
              distance = this.#rep2;
            } else {
              distance = this.#rep3;
              this.#rep3 = this.#rep2;
            }
            this.#rep2 = this.#rep1;
          }
          this.#rep1 = this.#rep0;
          this.#rep0 = distance;
        }
        if (short) {
          length = 1;
          state = state < 7 ? 9 : 11;
        } else {
          length = this.#length(probs, REP_LEN, posState);
          state = state < 7 ? 8 : 11;
        }
      }

      const distance = this.#rep0 + 1;
      // (an end marker, distance 2^32, fails here too: the size is always known)
      if (distance > pos - dictStart || length > end - pos) throw new LzmaError("Corrupt data");
      for (const stop = pos + length; pos < stop; pos++) out[pos] = out[pos - distance] ?? 0;
    }
    this.pos = pos;
    this.#state = state;
  }

  #startRange(input: Uint8Array): void {
    if (input.length < 5 || input[0] !== 0) throw new LzmaError("Corrupt data");
    this.#in = input;
    this.#inPos = 5;
    this.#range = 0xffffffff;
    this.#code = new DataView(input.buffer, input.byteOffset).getUint32(1);
  }

  #normalize(): void {
    if (this.#range < 0x1000000) {
      const byte = this.#in[this.#inPos++];
      if (byte === undefined) throw new LzmaError("Truncated data");
      this.#range = (this.#range << 8) >>> 0;
      this.#code = ((this.#code << 8) | byte) >>> 0;
    }
  }

  #bit(probs: Uint16Array, index: number): 0 | 1 {
    this.#normalize();
    const p = probs[index] ?? 0;
    const bound = (this.#range >>> 11) * p;
    if (this.#code < bound) {
      this.#range = bound;
      probs[index] = p + ((2048 - p) >>> 5);
      return 0;
    }
    this.#range -= bound;
    this.#code -= bound;
    probs[index] = p - (p >>> 5);
    return 1;
  }

  /** Bits of fixed probability 1/2, highest first. */
  #directBits(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i++) {
      this.#normalize();
      this.#range >>>= 1;
      const bit = this.#code >= this.#range ? 1 : 0;
      if (bit) this.#code -= this.#range;
      value = (value << 1) | bit;
    }
    return value >>> 0;
  }

  #tree(probs: Uint16Array, base: number, bits: number): number {
    let m = 1;
    for (let i = 0; i < bits; i++) m = (m << 1) | this.#bit(probs, base + m);
    return m - (1 << bits);
  }

  #reverseTree(probs: Uint16Array, base: number, bits: number): number {
    let m = 1;
    let value = 0;
    for (let i = 0; i < bits; i++) {
      const bit = this.#bit(probs, base + m);
      m = (m << 1) | bit;
      value |= bit << i;
    }
    return value;
  }

  #literal(probs: Uint16Array, pos: number, afterMatch: boolean): number {
    const previous = pos > this.#dictStart ? (this.#out[pos - 1] ?? 0) : 0;
    const literalState =
      (((pos - this.#dictStart) & this.#lpMask) << this.#lc) + (previous >>> (8 - this.#lc));
    const base = LITERAL + LITERAL_SIZE * literalState;
    let symbol = 1;
    if (afterMatch) {
      // the byte a repeated match would give predicts the literal, up to the first difference
      let match = this.#out[pos - this.#rep0 - 1] ?? 0;
      while (symbol < 0x100) {
        const matchBit = (match >>> 7) & 1;
        match <<= 1;
        const bit = this.#bit(probs, base + ((1 + matchBit) << 8) + symbol);
        symbol = (symbol << 1) | bit;
        if (bit !== matchBit) break;
      }
    }
    while (symbol < 0x100) symbol = (symbol << 1) | this.#bit(probs, base + symbol);
    return symbol & 0xff;
  }

  #length(probs: Uint16Array, base: number, posState: number): number {
    if (this.#bit(probs, base + LEN_CHOICE) === 0) {
      return MIN_MATCH + this.#tree(probs, base + LEN_LOW + posState * 8, 3);
    }
    if (this.#bit(probs, base + LEN_CHOICE2) === 0) {
      return MIN_MATCH + 8 + this.#tree(probs, base + LEN_MID + posState * 8, 3);
    }
    return MIN_MATCH + 16 + this.#tree(probs, base + LEN_HIGH, 8);
  }

  /** The distance of a match, minus 1. */
  #distance(probs: Uint16Array, length: number): number {
    const lengthState = Math.min(length - MIN_MATCH, 3);
    const slot = this.#tree(probs, POS_SLOT + lengthState * 64, 6);
    if (slot < 4) return slot;
    const bits = (slot >>> 1) - 1;
    const high = ((2 | (slot & 1)) << bits) >>> 0;
    if (slot < 14) return high + this.#reverseTree(probs, POS_SPECIAL + high - slot, bits);
    return high + this.#directBits(bits - 4) * 16 + this.#reverseTree(probs, POS_ALIGN, 4);
  }
}

/** Decompresses LZMA data of known size; `properties` are the coder's 5 bytes in the archive. */
export function decodeLzma(input: Uint8Array, properties: Uint8Array, size: number): Uint8Array {
  if (properties.length < 5) throw new LzmaError("Bad LZMA properties");
  const out = new Uint8Array(size);
  const decoder = new Decoder(out);
  decoder.setProperties(properties[0] ?? 0, 12);
  decoder.decode(input, size);
  return out;
}

/** Decompresses LZMA2 data of known size: chunks of LZMA or uncompressed data. */
export function decodeLzma2(input: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size);
  const decoder = new Decoder(out);
  let p = 0;
  const byte = (): number => {
    const b = input[p++];
    if (b === undefined) throw new LzmaError("Truncated data");
    return b;
  };
  const uint16 = (): number => (byte() << 8) | byte();
  const take = (length: number): Uint8Array => {
    if (length > input.length - p) throw new LzmaError("Truncated data");
    p += length;
    return input.subarray(p - length, p);
  };

  let needDictionary = true;
  let needProperties = true;
  let needState = true;
  for (let control = byte(); control !== 0; control = byte()) {
    const compressed = control >= 0x80;
    if (!compressed && control > 2) throw new LzmaError("Corrupt data");
    const reset = compressed ? (control >>> 5) & 3 : 0; // 1 state, 2 + properties, 3 + dictionary
    if (reset === 3 || control === 1) {
      decoder.resetDictionary();
      needDictionary = false;
    } else if (needDictionary) throw new LzmaError("Corrupt data");

    if (!compressed) {
      decoder.copy(take(uint16() + 1));
      continue;
    }
    const unpacked = ((control & 0x1f) << 16) + uint16() + 1;
    const packed = uint16() + 1;
    if (reset >= 2) {
      decoder.setProperties(byte(), 4);
      needProperties = needState = false;
    } else if (needProperties) throw new LzmaError("Corrupt data");
    else if (reset === 1) decoder.resetState();
    else if (needState) throw new LzmaError("Corrupt data");
    decoder.decode(take(packed), unpacked);
  }
  if (decoder.pos !== size) throw new LzmaError("Less data than the archive declares");
  return out;
}

/** Whether a byte is the top byte of a near address (sign extension of 25 bits). */
const isSignByte = (b: number | undefined): boolean => b === 0 || b === 0xff;

/**
 * Undoes the x86 filter in place: CALL and JMP (E8, E9) targets go from absolute back to
 * relative addresses. `mask` remembers which of the 3 bytes before an opcode were opcodes
 * themselves (bit 0: the byte just before); the encoder leaves addresses alone that such
 * an overlap makes ambiguous.
 */
export function decodeBcjX86(data: Uint8Array): void {
  const end = data.length - 4;
  let mask = 0;
  let last = -1;
  for (let p = 0; p < end;) {
    if (((data[p] ?? 0) & 0xfe) !== 0xe8) {
      p++;
      continue;
    }
    const gap = p - last;
    mask = gap > 3 ? 0 : (mask << (gap - 1)) & 7;
    last = p;
    // how many address bytes reach back to the farthest of those opcodes
    const overlap = mask === 0 ? 0 : 32 - Math.clz32(mask);
    const ambiguous = mask === 3 || mask > 4 || (mask !== 0 && isSignByte(data[p + 4 - overlap]));
    if (ambiguous || !isSignByte(data[p + 4])) {
      mask = ((mask << 1) & 7) | 1;
      p++;
      continue;
    }
    let address =
      (data[p + 1] ?? 0) |
      ((data[p + 2] ?? 0) << 8) |
      ((data[p + 3] ?? 0) << 16) |
      ((data[p + 4] ?? 0) << 24);
    for (;;) {
      const relative = (address - (p + 5)) | 0;
      if (overlap === 0 || !isSignByte((relative >>> (24 - overlap * 8)) & 0xff)) {
        address = relative;
        break;
      }
      address = relative ^ (2 ** (32 - overlap * 8) - 1);
    }
    data[p + 1] = address;
    data[p + 2] = address >>> 8;
    data[p + 3] = address >>> 16;
    data[p + 4] = (address >>> 24) & 1 ? 0xff : 0;
    p += 5;
  }
}
