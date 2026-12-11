/**
 * A little-endian byte-addressable memory block (a .KE code/data/stack block or an
 * allocated memblk). Mirrors the GETMEM / SETMEM macros of the C interpreter.
 *
 * Addresses are byte offsets into this block. Out-of-range accesses throw a RangeError
 * (the C interpreter would silently read/write foreign memory instead).
 */
export class KMemory {
  readonly bytes: Uint8Array;
  readonly view: DataView;

  constructor(sizeOrBytes: number | Uint8Array) {
    this.bytes = typeof sizeOrBytes === "number" ? new Uint8Array(sizeOrBytes) : sizeOrBytes;
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
  }

  get size(): number {
    return this.bytes.byteLength;
  }

  getU8(address: number): number {
    return this.view.getUint8(address);
  }

  get8(address: number): number {
    return this.view.getInt8(address);
  }

  getU16(address: number): number {
    return this.view.getUint16(address, true);
  }

  get16(address: number): number {
    return this.view.getInt16(address, true);
  }

  getU32(address: number): number {
    return this.view.getUint32(address, true);
  }

  get32(address: number): number {
    return this.view.getInt32(address, true);
  }

  getU64(address: number): bigint {
    return this.view.getBigUint64(address, true);
  }

  get64(address: number): bigint {
    return this.view.getBigInt64(address, true);
  }

  getF32(address: number): number {
    return this.view.getFloat32(address, true);
  }

  getF64(address: number): number {
    return this.view.getFloat64(address, true);
  }

  setU8(address: number, value: number): void {
    this.view.setUint8(address, value);
  }

  setU16(address: number, value: number): void {
    this.view.setUint16(address, value, true);
  }

  setU32(address: number, value: number): void {
    this.view.setUint32(address, value, true);
  }

  setU64(address: number, value: bigint): void {
    this.view.setBigUint64(address, BigInt.asUintN(64, value), true);
  }

  setF32(address: number, value: number): void {
    this.view.setFloat32(address, value, true);
  }

  setF64(address: number, value: number): void {
    this.view.setFloat64(address, value, true);
  }

  /** Length of the NUL-terminated string at `address` (C strlen). */
  strlen(address: number): number {
    let end = address;
    while (this.bytes[end] !== 0) {
      if (end >= this.bytes.length) {
        throw new RangeError(`Unterminated string at 0x${address.toString(16)}`);
      }
      end++;
    }
    return end - address;
  }

  /** Reads a NUL-terminated string, one char per byte (Latin-1). */
  getString(address: number): string {
    const len = this.strlen(address);
    let str = "";
    for (let i = 0; i < len; i++) {
      str += String.fromCharCode(this.view.getUint8(address + i));
    }
    return str;
  }

  /** Writes `str` (one byte per char) plus a terminating NUL. */
  setString(address: number, str: string): void {
    for (let i = 0; i < str.length; i++) {
      this.view.setUint8(address + i, str.charCodeAt(i) & 0xff);
    }
    this.view.setUint8(address + str.length, 0);
  }
}
