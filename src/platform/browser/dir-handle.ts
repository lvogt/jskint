/**
 * The part of the File System API (OPFS) the storage uses, so that an in-memory directory
 * can stand in for it (tests, and browsers without OPFS).
 */
export interface DirHandle {
  readonly kind: "directory";
  readonly name: string;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandleLike>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  values(): AsyncIterable<DirHandle | FileHandleLike>;
}

export interface FileHandleLike {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<Blob & { readonly lastModified: number }>;
  createWritable(): Promise<{
    write(data: Uint8Array<ArrayBuffer>): Promise<void>;
    close(): Promise<void>;
  }>;
}

/** The DOMException name OPFS uses for a missing entry. */
const NOT_FOUND = "NotFoundError";

const notFound = (name: string): DOMException => new DOMException(`Not found: ${name}`, NOT_FOUND);

export const isNotFound = (e: unknown): boolean =>
  e instanceof DOMException && e.name === NOT_FOUND;

/** An in-memory DirHandle (names are case-sensitive, as in OPFS). */
export class MemoryDir implements DirHandle {
  readonly kind = "directory";
  readonly name: string;
  private readonly entries = new Map<string, MemoryDir | MemoryFile>();

  constructor(name = "") {
    this.name = name;
  }

  getDirectoryHandle(name: string, options: { create?: boolean } = {}): Promise<DirHandle> {
    const entry = this.entries.get(name);
    if (entry instanceof MemoryDir) return Promise.resolve(entry);
    if (entry)
      return Promise.reject(new DOMException(`Not a folder: ${name}`, "TypeMismatchError"));
    if (!options.create) return Promise.reject(notFound(name));
    const dir = new MemoryDir(name);
    this.entries.set(name, dir);
    return Promise.resolve(dir);
  }

  getFileHandle(name: string, options: { create?: boolean } = {}): Promise<FileHandleLike> {
    const entry = this.entries.get(name);
    if (entry instanceof MemoryFile) return Promise.resolve(entry);
    if (entry) return Promise.reject(new DOMException(`Not a file: ${name}`, "TypeMismatchError"));
    if (!options.create) return Promise.reject(notFound(name));
    const file = new MemoryFile(name);
    this.entries.set(name, file);
    return Promise.resolve(file);
  }

  removeEntry(name: string, options: { recursive?: boolean } = {}): Promise<void> {
    const entry = this.entries.get(name);
    if (!entry) return Promise.reject(notFound(name));
    if (entry instanceof MemoryDir && entry.entries.size > 0 && !options.recursive) {
      return Promise.reject(new DOMException(`Not empty: ${name}`, "InvalidModificationError"));
    }
    this.entries.delete(name);
    return Promise.resolve();
  }

  async *values(): AsyncGenerator<DirHandle | FileHandleLike> {
    for (const entry of [...this.entries.values()]) yield await Promise.resolve(entry);
  }
}

class MemoryFile implements FileHandleLike {
  readonly kind = "file";
  readonly name: string;
  private data = new Uint8Array(0);
  private modified = Date.now();

  constructor(name: string) {
    this.name = name;
  }

  getFile(): Promise<File> {
    return Promise.resolve(new File([this.data], this.name, { lastModified: this.modified }));
  }

  createWritable(): ReturnType<FileHandleLike["createWritable"]> {
    const chunks: Uint8Array[] = [];
    return Promise.resolve({
      write: (data: Uint8Array) => {
        chunks.push(data.slice());
        return Promise.resolve();
      },
      close: () => {
        const size = chunks.reduce((n, c) => n + c.length, 0);
        this.data = new Uint8Array(size);
        let at = 0;
        for (const c of chunks) {
          this.data.set(c, at);
          at += c.length;
        }
        this.modified = Date.now();
        return Promise.resolve();
      },
    });
  }
}
