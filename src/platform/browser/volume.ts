import { MemFS } from "../../core/vfs/memfs.ts";
import { nameKey } from "../../core/vfs/path.ts";
import { type DirHandle, type FileHandleLike, isNotFound } from "./dir-handle.ts";

/**
 * Modification times of the files below a top-level folder (OPFS cannot set them), keyed by
 * volume path. Stored in the folder itself, so it goes when the folder goes.
 */
const META = ".jskint-meta.json";
/** The top-level "folder" of files in the volume root. */
const ROOT = "";

/**
 * A MemFS volume mirrored to a directory (OPFS). The directory is the stored state; the
 * MemFS holds the top-level folders loaded so far (`load`), and every change made to it is
 * written back shortly after (`flush`, also on demand).
 *
 * Folders are loaded whole, on demand: a game needs its own folder plus MUSIC and
 * COMMONUI, not the other games. Changes to a folder that is not loaded must not be made
 * through the MemFS (import and the file browser load first).
 */
export class Volume {
  readonly fs: MemFS;
  /** After each flush, with the top-level folders it wrote (as stored). */
  onFlushed: (folders: string[]) => void = () => undefined;
  /**
   * A write started by the volume itself (shortly after a change) failed: the changes stay
   * in memory and are written with the next flush. Called once until a flush succeeds.
   */
  onError: (error: unknown) => void = (e) => {
    console.error(e);
  };

  private readonly dir: DirHandle;
  private readonly delayMs: number;
  /** nameKey of the loaded top-level folders. */
  private readonly loaded = new Set<string>();
  /** Volume paths changed since the last flush. */
  private readonly dirty = new Set<string>();
  /** Changes to the MemFS made by the volume itself are not written back. */
  private quiet = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private chain: Promise<void> = Promise.resolve();
  /** The last flush failed (onError was called). */
  private failing = false;

  private constructor(dir: DirHandle, delayMs: number) {
    this.dir = dir;
    this.delayMs = delayMs;
    this.fs = new MemFS();
    this.fs.subscribe((change) => {
      if (this.quiet) return;
      this.dirty.add(change.path);
      this.schedule();
    });
  }

  /** Opens a volume stored in `dir`, with the files of its root loaded. */
  static async open(dir: DirHandle, options: { delayMs?: number } = {}): Promise<Volume> {
    const volume = new Volume(dir, options.delayMs ?? 1000);
    await volume.load(ROOT);
    return volume;
  }

  /** The top-level folders (stored and in memory), by name as stored. */
  async folders(): Promise<string[]> {
    const names = new Map<string, string>();
    for await (const entry of this.dir.values()) {
      if (entry.kind === "directory") names.set(nameKey(entry.name), entry.name);
    }
    for (const entry of this.fs.list() ?? []) {
      if (entry.kind === "dir") names.set(nameKey(entry.name), entry.name);
    }
    return [...names.values()];
  }

  /** Whether a top-level folder holds a file `name` (stored or in memory). */
  async hasFile(folder: string, name: string): Promise<boolean> {
    if (this.loaded.has(nameKey(folder))) return this.fs.stat([folder, name])?.kind === "file";
    const dir = await this.findDir(this.dir, folder);
    return dir !== null && (await this.find(dir, name))?.kind === "file";
  }

  /**
   * The files directly in a top-level folder whose names pass `wanted` (e.g. a game's
   * programs), without loading the folder.
   */
  async readFiles(
    folder: string,
    wanted: (name: string) => boolean,
  ): Promise<{ name: string; data: Uint8Array }[]> {
    const out: { name: string; data: Uint8Array }[] = [];
    if (this.loaded.has(nameKey(folder))) {
      for (const entry of this.fs.list([folder]) ?? []) {
        const data =
          entry.kind === "file" && wanted(entry.name) ? this.fs.readFile(entry.path) : null;
        if (data) out.push({ name: entry.name, data });
      }
      return out;
    }
    const dir = await this.findDir(this.dir, folder);
    if (!dir) return out;
    for await (const entry of dir.values()) {
      if (entry.kind !== "file" || entry.name === META || !wanted(entry.name)) continue;
      out.push({
        name: entry.name,
        data: new Uint8Array(await (await entry.getFile()).arrayBuffer()),
      });
    }
    return out;
  }

  isLoaded(folder: string): boolean {
    return this.loaded.has(nameKey(folder));
  }

  /** Loads a top-level folder into the MemFS (once). */
  async load(folder: string): Promise<void> {
    const key = nameKey(folder);
    if (this.loaded.has(key)) return;
    const stored = await this.readStored(folder);
    if (this.loaded.has(key)) return; // loaded meanwhile
    this.silently(() => {
      this.put(stored);
    });
    this.loaded.add(key);
  }

  /**
   * Replaces a loaded top-level folder with its stored state (another tab changed it), in
   * one step: a running game never sees it missing. Unflushed changes to it are lost.
   */
  async reload(folder: string): Promise<void> {
    const key = nameKey(folder);
    if (!this.loaded.has(key)) return;
    const stored = await this.readStored(folder);
    if (!this.loaded.has(key)) return;
    this.silently(() => {
      for (const path of [...this.dirty]) {
        if (folder === ROOT ? !path.includes("/") : topOf(path) === key) this.dirty.delete(path);
      }
      if (folder === ROOT) {
        for (const entry of this.fs.list() ?? [])
          if (entry.kind === "file") this.fs.remove(entry.path);
      } else this.fs.remove([folder], { recursive: true });
      this.put(stored);
    });
  }

  /** What is stored of a top-level folder (ROOT: the root's files). */
  private async readStored(folder: string): Promise<Stored> {
    const stored: Stored = { files: [], dirs: [], meta: {} };
    const top = folder === ROOT ? this.dir : await this.findDir(this.dir, folder);
    if (top) {
      stored.meta = await readMeta(top);
      await this.read(
        top,
        folder === ROOT ? [] : [top.name],
        folder === ROOT,
        stored.files,
        stored.dirs,
      );
    }
    return stored;
  }

  private put({ files, dirs, meta }: Stored): void {
    for (const d of dirs) this.fs.mkdir(d, { recursive: true });
    for (const f of files) this.fs.writeFile(f.path, f.data, { mtime: meta[f.path] ?? f.mtime });
  }

  /** Deletes a top-level folder, loaded or not. */
  async removeFolder(folder: string): Promise<void> {
    await this.flush();
    const dir = await this.findDir(this.dir, folder);
    if (dir) await this.dir.removeEntry(dir.name, { recursive: true });
    this.silently(() => this.fs.remove([folder], { recursive: true }));
    this.loaded.delete(nameKey(folder));
    this.onFlushed([folder]);
  }

  /**
   * Writes all changes so far to the directory. Rejects if that fails (quota exceeded, …);
   * the changes not written then stay pending for the next flush.
   */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const run = this.chain.then(() => this.write());
    this.chain = run.then(
      () => {
        this.failing = false;
      },
      () => undefined,
    );
    return run;
  }

  private schedule(): void {
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.flush().catch((e: unknown) => {
        if (this.failing) return;
        this.failing = true;
        this.onError(e);
      });
    }, this.delayMs);
  }

  private silently(change: () => void): void {
    this.quiet = true;
    try {
      change();
    } finally {
      this.quiet = false;
    }
  }

  private async write(): Promise<void> {
    if (this.dirty.size === 0) return;
    const paths = [...this.dirty];
    this.dirty.clear();
    /** Top-level folders whose metadata changes (ROOT: the root's files). */
    const metas = new Set<string>();
    /** Top-level folders (or root files) to report as changed. */
    const touched = new Set<string>();
    try {
      for (const path of paths) {
        const st = this.fs.stat(path);
        // gone, or now stored with another case: the old name goes
        if (st?.path !== path) await this.removePath(path);
        if (st?.kind === "file") {
          await this.writeFile(st.path, this.fs.readFile(st.path) ?? new Uint8Array(0));
        } else if (st) await this.dirOf(st.path.split("/"), true);
        const segments = (st?.path ?? path).split("/");
        const top = segments[0] ?? ROOT;
        touched.add(top);
        if (segments.length > 1 || st?.kind === "dir") metas.add(top);
        else if (st?.kind === "file" || !st) metas.add(ROOT);
      }
      for (const folder of metas) await this.writeMeta(folder);
    } catch (e) {
      // written again next time (writing is idempotent), with the metadata
      for (const path of paths) this.dirty.add(path);
      throw e;
    }
    this.onFlushed([...touched]);
  }

  private async writeMeta(folder: string): Promise<void> {
    const meta: Record<string, number> = {};
    if (folder === ROOT) {
      for (const e of this.fs.list() ?? []) if (e.kind === "file") meta[e.path] = e.mtime;
    } else {
      if (this.fs.stat([folder])?.kind !== "dir") return;
      for (const e of this.fs.walk([folder])) if (e.kind === "file") meta[e.path] = e.mtime;
    }
    const dir = folder === ROOT ? this.dir : await this.dirOf([folder], false);
    if (!dir) return;
    const handle = await dir.getFileHandle(META, { create: true });
    await writeHandle(handle, new TextEncoder().encode(JSON.stringify(meta)));
  }

  private async writeFile(path: string, data: Uint8Array): Promise<void> {
    const segments = path.split("/");
    const name = segments.pop() ?? "";
    const dir = await this.dirOf(segments, true);
    if (!dir) return;
    await writeHandle(await dir.getFileHandle(name, { create: true }), data);
  }

  private async removePath(path: string): Promise<void> {
    const segments = path.split("/");
    const name = segments.pop() ?? "";
    const dir = await this.dirOf(segments, false);
    try {
      await dir?.removeEntry(name, { recursive: true });
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
  }

  /** The directory of a volume path (names as stored); null if missing and not `create`. */
  private async dirOf(segments: readonly string[], create: boolean): Promise<DirHandle | null> {
    let dir = this.dir;
    for (const s of segments) {
      try {
        dir = await dir.getDirectoryHandle(s, { create });
      } catch (e) {
        if (isNotFound(e)) return null;
        throw e;
      }
    }
    return dir;
  }

  /** An entry of `dir` by name, ignoring case. */
  private async find(dir: DirHandle, name: string): Promise<DirHandle | FileHandleLike | null> {
    const key = nameKey(name);
    for await (const entry of dir.values()) if (nameKey(entry.name) === key) return entry;
    return null;
  }

  private async findDir(dir: DirHandle, name: string): Promise<DirHandle | null> {
    const entry = await this.find(dir, name);
    return entry?.kind === "directory" ? entry : null;
  }

  private async read(
    dir: DirHandle,
    path: string[],
    filesOnly: boolean,
    files: { path: string; data: Uint8Array; mtime: number }[],
    dirs: string[],
  ): Promise<void> {
    if (path.length > 0) dirs.push(path.join("/"));
    for await (const entry of dir.values()) {
      if (entry.kind === "file") {
        if (entry.name === META) continue;
        const file = await entry.getFile();
        files.push({
          path: [...path, entry.name].join("/"),
          data: new Uint8Array(await file.arrayBuffer()),
          mtime: Math.floor(file.lastModified / 1000),
        });
      } else if (!filesOnly) await this.read(entry, [...path, entry.name], false, files, dirs);
    }
  }
}

/** nameKey of a volume path's first segment (its top-level folder, or a root entry). */
interface Stored {
  files: { path: string; data: Uint8Array; mtime: number }[];
  dirs: string[];
  meta: Record<string, number>;
}

function topOf(path: string): string {
  return nameKey(path.split("/")[0] ?? "");
}

async function readMeta(dir: DirHandle): Promise<Record<string, number>> {
  try {
    const file = await (await dir.getFileHandle(META)).getFile();
    const meta: unknown = JSON.parse(await file.text());
    return typeof meta === "object" && meta !== null ? (meta as Record<string, number>) : {};
  } catch {
    return {}; // missing or damaged: the files' own times are used
  }
}

async function writeHandle(handle: FileHandleLike, data: Uint8Array): Promise<void> {
  const writable = await handle.createWritable();
  await writable.write(data as Uint8Array<ArrayBuffer>);
  await writable.close();
}
