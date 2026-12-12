import { compareNames, isValidName, joinPath, nameKey, splitPath } from "./path.ts";

/**
 * A synchronous in-memory file system volume: a tree of folders and files with
 * case-preserving names, looked up case-insensitively (like NTFS).
 *
 * Synchronous because KINT's file syscalls run inside the CPU loop. Persistence (OPFS)
 * and UIs (file browser, game library) sit on top: they read the tree with
 * `stat`/`list`/`walk`/`readFile`, change it with `writeFile`/`mkdir`/`remove`/`rename`,
 * and follow changes made by running games through `subscribe`.
 *
 * Paths are strings ("BAKER/SAVES/game1.sav", `\` also accepted) or segment arrays,
 * relative to the volume root (""). ".." is not allowed. Times are Unix seconds.
 */
export class MemFS {
  readonly #root: DirNode = newDir("", 0);
  readonly #listeners = new Set<FsListener>();
  readonly #now: () => number;
  readonly #onListenerError: (error: unknown) => void;

  /**
   * `onListenerError` receives what a listener throws; the change itself and the other
   * listeners go ahead. By default the error is rethrown from a microtask (an unhandled
   * rejection, but after the file operation completed).
   */
  constructor(options: { now?: () => number; onListenerError?: (error: unknown) => void } = {}) {
    this.#now = options.now ?? unixNow;
    this.#onListenerError = options.onListenerError ?? rethrowLater;
  }

  /** Current time in Unix seconds, as used for modification times. */
  now(): number {
    return this.#now();
  }

  /** Metadata of a file or folder; null if it does not exist. */
  stat(path: FsPath): FsStat | null {
    const found = this.#find(path);
    return found && toStat(found.node, found.path);
  }

  /** Entries of a folder in NTFS order; null if `path` is not a folder. */
  list(path: FsPath = ""): FsStat[] | null {
    const found = this.#find(path);
    if (found?.node.kind !== "dir") {
      return null;
    }
    return sortedChildren(found.node).map((child) => toStat(child, [...found.path, child.name]));
  }

  /** All files and folders below `path` (depth first, parents before children). */
  *walk(path: FsPath = ""): Generator<FsStat> {
    const found = this.#find(path);
    if (found?.node.kind !== "dir") {
      return;
    }
    const stack: { dir: DirNode; path: string[] }[] = [{ dir: found.node, path: found.path }];
    while (stack.length > 0) {
      const { dir, path: dirPath } = stack.pop() as { dir: DirNode; path: string[] };
      const children = sortedChildren(dir);
      for (const child of children) {
        yield toStat(child, [...dirPath, child.name]);
      }
      for (const child of children.reverse()) {
        if (child.kind === "dir") {
          stack.push({ dir: child, path: [...dirPath, child.name] });
        }
      }
    }
  }

  /** A copy of a file's contents; null if `path` is not a file. */
  readFile(path: FsPath): Uint8Array | null {
    const found = this.#find(path);
    return found?.node.kind === "file" ? found.node.data.slice(0, found.node.size) : null;
  }

  /**
   * Creates or replaces a file. Missing parent folders are created. Throws a VfsError if
   * the path is invalid or a folder is in the way.
   */
  writeFile(path: FsPath, data: Uint8Array, options: { mtime?: number } = {}): void {
    const segments = this.#segments(path);
    const name = segments.pop();
    if (name === undefined) {
      throw new VfsError(`Cannot write the root folder`);
    }
    const parent = this.#mkdirs(segments);
    const existing = parent.node.children.get(nameKey(name));
    if (existing?.kind === "dir") {
      throw new VfsError(`Is a folder: ${joinPath([...parent.path, existing.name])}`);
    }
    const mtime = options.mtime ?? this.#now();
    if (existing) {
      existing.data = data.slice();
      existing.size = data.length;
      existing.mtime = mtime;
      this.#emit({ op: "update", kind: "file", path: joinPath([...parent.path, existing.name]) });
    } else {
      const file: FileNode = {
        kind: "file",
        name,
        mtime,
        data: data.slice(),
        size: data.length,
        parent: null,
      };
      this.#add(parent, file);
    }
  }

  /**
   * Creates a folder. With `recursive`, missing parents are created too and an existing
   * folder is not an error. Returns false if it could not be created (like CreateDirectory).
   */
  mkdir(path: FsPath, options: { recursive?: boolean } = {}): boolean {
    const segments = splitPath(path);
    if (!segments?.every(isValidName) || segments.length === 0) {
      return false;
    }
    if (options.recursive) {
      try {
        this.#mkdirs(segments);
        return true;
      } catch (e) {
        if (e instanceof VfsError) {
          return false;
        }
        throw e;
      }
    }
    const name = segments.pop() ?? "";
    const parent = this.#find(segments);
    if (parent?.node.kind !== "dir" || parent.node.children.has(nameKey(name))) {
      return false;
    }
    this.#add(parent as Found<DirNode>, newDir(name, this.#now()));
    return true;
  }

  /**
   * Removes a file or folder. A folder must be empty unless `recursive` is set.
   * Returns false if nothing was removed.
   */
  remove(path: FsPath, options: { recursive?: boolean } = {}): boolean {
    const found = this.#find(path);
    if (!found || found.path.length === 0) {
      return false;
    }
    const { node } = found;
    if (node.kind === "dir" && node.children.size > 0 && !options.recursive) {
      return false;
    }
    const parent = this.#find(found.path.slice(0, -1)) as Found<DirNode>;
    if (node.kind === "dir") {
      for (const child of [...this.walk(found.path)].reverse()) {
        this.#emit({ op: "delete", kind: child.kind, path: child.path });
      }
    }
    parent.node.children.delete(nameKey(node.name));
    parent.node.mtime = this.#now();
    node.parent = null;
    this.#emit({ op: "delete", kind: node.kind, path: joinPath(found.path) });
    return true;
  }

  /**
   * Moves or renames a file or folder (a case-only rename is allowed). Missing parents of
   * the target are created; an existing target is an error. Throws a VfsError on failure.
   */
  rename(from: FsPath, to: FsPath): void {
    const source = this.#find(from);
    if (!source || source.path.length === 0) {
      throw new VfsError(`Not found: ${String(from)}`);
    }
    const target = this.#segments(to);
    const name = target.pop();
    if (name === undefined) {
      throw new VfsError(`Cannot replace the root folder`);
    }
    const sourceKey = source.path.map(nameKey);
    const targetKey = [...target, name].map(nameKey);
    if (targetKey.length > sourceKey.length && sourceKey.every((key, i) => key === targetKey[i])) {
      throw new VfsError(`Cannot move a folder into itself: ${joinPath(source.path)}`);
    }
    const sameEntry = sourceKey.join("/") === targetKey.join("/");
    const parent = this.#mkdirs(target);
    if (!sameEntry && parent.node.children.has(nameKey(name))) {
      throw new VfsError(`Already exists: ${joinPath([...parent.path, name])}`);
    }
    const node = source.node;
    const removed = [...(node.kind === "dir" ? this.walk(source.path) : [])];
    const oldParent = this.#find(source.path.slice(0, -1)) as Found<DirNode>;
    oldParent.node.children.delete(nameKey(node.name));
    node.parent = null;
    for (const child of removed.reverse()) {
      this.#emit({ op: "delete", kind: child.kind, path: child.path });
    }
    this.#emit({ op: "delete", kind: node.kind, path: joinPath(source.path) });
    node.name = name;
    this.#add(parent, node);
    const newPath = [...parent.path, name];
    if (node.kind === "dir") {
      for (const child of this.walk(newPath)) {
        this.#emit({ op: "create", kind: child.kind, path: child.path });
      }
    }
  }

  /**
   * Opens an existing file for positioned reads and writes (used by the KINT file
   * syscalls); null if `path` is not a file. Writes through the handle notify listeners
   * with the file's current path (it may have been moved since), or not at all once the
   * file has been removed.
   */
  openFile(path: FsPath): FileHandle | null {
    const node = this.#find(path)?.node;
    if (node?.kind !== "file") {
      return null;
    }
    return new FileHandle(node, () => {
      node.mtime = this.#now();
      const current = this.#pathOf(node);
      if (current) {
        this.#emit({ op: "update", kind: "file", path: joinPath(current) });
      }
    });
  }

  /** Calls `listener` after every change; returns a function that unsubscribes. */
  subscribe(listener: FsListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #find(path: FsPath): Found<Node> | null {
    const segments = splitPath(path);
    if (!segments) {
      return null;
    }
    let node: Node = this.#root;
    const actual: string[] = [];
    for (const segment of segments) {
      if (node.kind !== "dir") {
        return null;
      }
      const child = node.children.get(nameKey(segment));
      if (!child) {
        return null;
      }
      node = child;
      actual.push(child.name);
    }
    return { node, path: actual };
  }

  /** Current path of a node; null if it is no longer in the tree. */
  #pathOf(node: Node): string[] | null {
    const segments: string[] = [];
    for (let n: Node = node; n !== this.#root;) {
      const parent: DirNode | null = n.parent;
      if (parent?.children.get(nameKey(n.name)) !== n) {
        return null;
      }
      segments.unshift(n.name);
      n = parent;
    }
    return segments;
  }

  #segments(path: FsPath): string[] {
    const segments = splitPath(path);
    if (!segments?.every(isValidName)) {
      throw new VfsError(`Invalid path: ${String(path)}`);
    }
    return segments;
  }

  /** Finds or creates the folder `segments`; throws a VfsError if a file is in the way. */
  #mkdirs(segments: readonly string[]): Found<DirNode> {
    let dir = this.#root;
    const actual: string[] = [];
    for (const segment of segments) {
      if (!isValidName(segment)) {
        throw new VfsError(`Invalid name: ${segment}`);
      }
      let child = dir.children.get(nameKey(segment));
      if (!child) {
        child = newDir(segment, this.#now());
        this.#add({ node: dir, path: [...actual] }, child);
      } else if (child.kind !== "dir") {
        throw new VfsError(`Not a folder: ${joinPath([...actual, child.name])}`);
      }
      dir = child;
      actual.push(child.name);
    }
    return { node: dir, path: actual };
  }

  #add(parent: Found<DirNode>, node: Node): void {
    parent.node.children.set(nameKey(node.name), node);
    node.parent = parent.node;
    parent.node.mtime = this.#now();
    this.#emit({ op: "create", kind: node.kind, path: joinPath([...parent.path, node.name]) });
  }

  #emit(change: FsChange): void {
    for (const listener of this.#listeners) {
      try {
        listener(change);
      } catch (error) {
        this.#onListenerError(error);
      }
    }
  }
}

/** Reports a listener's error as an unhandled rejection (the core has no DOM/Node types). */
function rethrowLater(error: unknown): void {
  void Promise.resolve().then(() => {
    throw error;
  });
}

/**
 * Largest size a write through a FileHandle may give a file. Files live in memory, and a K
 * program that seeks far past the end and writes would otherwise allocate up to 2 GB.
 */
export const MAX_FILE_SIZE = 64 * 1024 * 1024;

/**
 * Positioned access to one file's contents. Stays usable (detached) if the file is removed
 * from the tree while open.
 */
export class FileHandle {
  readonly #node: FileNode;
  readonly #onWrite: () => void;

  constructor(node: FileNode, onWrite: () => void) {
    this.#node = node;
    this.#onWrite = onWrite;
  }

  get size(): number {
    return this.#node.size;
  }

  /** True if both handles refer to the same file. */
  sameFile(other: FileHandle): boolean {
    return this.#node === other.#node;
  }

  /** Copies up to `dest.length` bytes from `position`; returns the number copied. */
  read(position: number, dest: Uint8Array): number {
    const { data, size } = this.#node;
    const count = Math.max(0, Math.min(dest.length, size - position));
    dest.set(data.subarray(position, position + count));
    return count;
  }

  /**
   * Writes `src` at `position`, zero-filling any gap after the current end. Returns -1 and
   * writes nothing if the file would grow beyond MAX_FILE_SIZE (like a full disk).
   */
  write(position: number, src: Uint8Array): number {
    const end = position + src.length;
    if (end > MAX_FILE_SIZE) {
      return -1;
    }
    this.#reserve(end);
    const node = this.#node;
    if (position > node.size) {
      node.data.fill(0, node.size, position);
    }
    node.data.set(src, position);
    node.size = Math.max(node.size, end);
    this.#onWrite();
    return src.length;
  }

  /** Sets the file length (zero-filling when it grows). */
  truncate(length: number): void {
    const node = this.#node;
    this.#reserve(length);
    if (length > node.size) {
      node.data.fill(0, node.size, length);
    }
    node.size = length;
    this.#onWrite();
  }

  #reserve(capacity: number): void {
    const node = this.#node;
    if (capacity > node.data.length) {
      const grown = new Uint8Array(Math.max(capacity, node.data.length * 2, 256));
      grown.set(node.data.subarray(0, node.size));
      node.data = grown;
    }
  }
}

export class VfsError extends Error {
  override name = "VfsError";
}

export type FsPath = string | readonly string[];

export interface FsStat {
  /** Name as stored (case preserved). */
  readonly name: string;
  /** Canonical path from the volume root, "/"-separated, stored case. */
  readonly path: string;
  readonly kind: "file" | "dir";
  /** File size in bytes (0 for folders). */
  readonly size: number;
  /** Last modification, Unix seconds. */
  readonly mtime: number;
}

/**
 * A change to a volume. Renames are reported as deletes of the old paths followed by
 * creates of the new ones; a removed folder reports its contents first.
 */
export interface FsChange {
  readonly op: "create" | "update" | "delete";
  readonly kind: "file" | "dir";
  readonly path: string;
}

export type FsListener = (change: FsChange) => void;

interface FileNode {
  kind: "file";
  name: string;
  mtime: number;
  /** Capacity buffer: bytes [0, size) are the contents. */
  data: Uint8Array;
  size: number;
  parent: DirNode | null;
}

interface DirNode {
  kind: "dir";
  name: string;
  mtime: number;
  readonly children: Map<string, Node>;
  parent: DirNode | null;
}

type Node = FileNode | DirNode;

interface Found<T extends Node> {
  node: T;
  /** Actual (stored-case) segments. */
  path: string[];
}

function newDir(name: string, mtime: number): DirNode {
  return { kind: "dir", name, mtime, children: new Map(), parent: null };
}

function sortedChildren(dir: DirNode): Node[] {
  return [...dir.children.values()].sort((a, b) => compareNames(a.name, b.name));
}

function toStat(node: Node, path: readonly string[]): FsStat {
  return {
    name: node.name,
    path: joinPath(path),
    kind: node.kind,
    size: node.kind === "file" ? node.size : 0,
    mtime: node.mtime,
  };
}

export function unixNow(): number {
  return Math.floor(Date.now() / 1000);
}
