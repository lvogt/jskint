/**
 * A byte-addressable memory block (a .KE code/data/stack block or an allocated memblk).
 * The K CPU and the SysFuncs access it through the AddressSpace it is mapped into
 * (little-endian accessors, range-checked bulk access, C strings); `bytes` / `view` are for
 * whoever owns the block (loading a .KE, tests).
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
}
