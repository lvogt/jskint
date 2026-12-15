// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

import {
  DIR_BACKGNDS,
  DIR_GAME,
  DIR_GAME_IMG,
  DIR_IMAGES,
  DIR_LOSSY,
  DIR_MUSIC,
  DIR_NOEXT,
  DIR_SOUNDS,
  DIR_UI,
  DIR_UI_COMMON,
  O_RDBIN,
  SEEK_CUR,
  SEEK_END,
  SEEK_SET,
} from "../constants.ts";
import type { FileHandle, MemFS } from "./memfs.ts";
import { hasWildcards, isValidName, matchPattern, nameKey, resolvePath } from "./path.ts";

/** MSVC CRT `_open` flag bits (KASM passes them unchanged in R39). */
const O_ACCMODE = 0x0003;
const O_WRONLY = 0x0001;
const O_RDWR = 0x0002;
const O_APPEND = 0x0008;
const O_CREAT = 0x0100;
const O_TRUNC = 0x0200;
const O_EXCL = 0x0400;

/** `_finddata_t.attrib` values reported by `Kfindfirst`. */
export const A_SUBDIR = 0x10;
/** Windows (and Wine) mark ordinary files with the archive bit. */
export const A_ARCH = 0x20;

/** First CRT file descriptor handed out (0–2 are the standard streams). */
const FIRST_FD = 3;

/** Volume a file was found in: the installed program files or the user's AppData copy. */
export type Layer = "program" | "appData";

export interface KStat {
  size: number;
  /** Last modification, Unix seconds. */
  mtime: number;
  /** 1 = file (2 = folder is never returned: KINT 5.0's `_open` of a folder fails). */
  type: 1;
}

export interface KFound {
  /** File name only; extension stripped unless DIR_GAME or DIR_NOEXT (as in `Kff`). */
  name: string;
  /** A_SUBDIR for folders, A_ARCH for files. */
  attrib: number;
  /** Where the entry was found (R96: 0 = program folder, 1 = AppData). */
  layer: Layer;
}

interface OpenFile {
  file: FileHandle;
  position: number;
  readable: boolean;
  writable: boolean;
  append: boolean;
}

/**
 * The KINT 5.0 file layer (main.c: BuildPath, Kopen, Kstat, Kseek, Kread, Kwrite,
 * Kfindfirst, Kdelete, KMakeFolder, ...) over two volumes:
 *
 * - `install`: the EKS folder as installed (PgmPath's parent): shared MUSIC\ and
 *   COMMONUI\ plus one folder per game. Never written by the game.
 * - `userData`: the EKS folder under "My Documents" (AppDataPath's parent). Every write
 *   goes here; reads try it first, then `install` (5.0 with CopyAppData = TRUE).
 *
 * Paths are those of the Windows build, relative to the game folder ("..\\MUSIC\\x.MID").
 * Functions return -1 where the C code returns -1 / 0xFFFFFFFF.
 *
 * Deliberate differences from the C code:
 * - Invalid names (absolute paths, ".." in DIR_GAME names) fail instead of crashing.
 * - Deleting never touches `install` (the C code also unlinks the program folder copy).
 * - Files are always binary (no text-mode CR/LF translation without O_BINARY).
 * - Open files cannot be deleted, as on Windows.
 */
export class KFiles {
  readonly install: MemFS;
  readonly userData: MemFS;
  /** The game folder name as stored in `install`. */
  readonly game: string;
  readonly #open = new Map<number, OpenFile>();
  #found: KFound[] = [];
  #foundNext = 0;

  constructor(options: { install: MemFS; userData: MemFS; game: string }) {
    this.install = options.install;
    this.userData = options.userData;
    const dir = this.install.stat([options.game]);
    if (dir?.kind !== "dir") {
      throw new Error(`Game folder not found: ${options.game}`);
    }
    this.game = dir.name;
    // SetAppDataPath: create My Documents\EKS\<game>
    this.userData.mkdir([this.game], { recursive: true });
  }

  /**
   * Port of BuildPath: the path of `name` in `folder`, relative to the game folder,
   * with default extensions. Null where the C code would build an unusable path.
   */
  buildPath(name: string, folder: number): string | null {
    const lossy = (folder & DIR_LOSSY) !== 0;
    const ext = (folder & DIR_NOEXT) !== 0 ? "" : lossy ? ".JPG" : ".BMP";
    switch (folder & 0x0f) {
      case DIR_GAME:
        return getFileName(name);
      case DIR_UI:
        return `UI\\${name}${ext}`;
      case DIR_IMAGES:
        return `IMAGES\\${name}${ext}`;
      case DIR_BACKGNDS:
        return `BACKGNDS\\${name}${ext}`;
      case DIR_MUSIC:
        return `..\\MUSIC\\${name}${(folder & DIR_NOEXT) !== 0 ? "" : ".MID"}`;
      case DIR_SOUNDS: {
        const file = getFileName(name);
        return file === null ? null : file + ((folder & DIR_NOEXT) !== 0 ? "" : ".WAV");
      }
      case DIR_GAME_IMG: {
        const file = getFileName(name);
        return file === null ? null : file + ext;
      }
      case DIR_UI_COMMON:
        return `..\\COMMONUI\\${name}${ext}`;
      default:
        // BuildPath leaves just the game folder path: nothing can be opened there.
        return null;
    }
  }

  /** Port of Kopen: returns a file handle or -1. */
  open(name: string, oflags: number, folder: number): number {
    const path = this.buildPath(name, folder);
    if (path === null) {
      return -1;
    }
    if (oflags === O_RDBIN) {
      const file = this.#openFile("appData", path) ?? this.#openFile("program", path);
      return file ? this.#allocate(file, true, false, false) : -1;
    }

    const target = this.#resolve(path);
    if (!target?.length || !target.every(isValidName)) {
      return -1;
    }
    const before = this.userData.stat(target);
    if (before?.kind === "dir") {
      return -1;
    }
    if (!before) {
      // Create the AppData folders, then copy the program folder's file if there is one.
      if (!this.userData.mkdir(target.slice(0, -1), { recursive: true })) {
        return -1;
      }
      if (this.#openFile("program", path)) {
        this.#copyFromProgram(name, target);
      }
    }

    const access = oflags & O_ACCMODE;
    if (access === O_ACCMODE) {
      return -1;
    }
    const readable = access !== O_WRONLY;
    const writable = access === O_WRONLY || access === O_RDWR;
    const existing = this.userData.stat(target);
    if (existing?.kind === "dir") {
      return -1;
    }
    if (existing) {
      if ((oflags & O_CREAT) !== 0 && (oflags & O_EXCL) !== 0) {
        return -1;
      }
    } else {
      if ((oflags & O_CREAT) === 0) {
        return -1;
      }
      this.userData.writeFile(target, new Uint8Array(0));
    }
    const file = this.userData.openFile(target);
    if (!file) {
      return -1;
    }
    if ((oflags & O_TRUNC) !== 0 && existing) {
      if (!writable) {
        return -1;
      }
      file.truncate(0);
    }
    return this.#allocate(file, readable, writable, (oflags & O_APPEND) !== 0);
  }

  /** Port of Kstat: size and time of a file, AppData first; null if not found. */
  stat(name: string, folder: number): KStat | null {
    const path = this.buildPath(name, folder);
    if (path === null) {
      return null;
    }
    // _stat picks the first volume where the path exists; _open of a folder then fails.
    for (const layer of ["appData", "program"] as const) {
      const segments = this.#resolve(path);
      const found = segments && this.#volume(layer).stat(segments);
      if (found) {
        return found.kind === "file" ? { size: found.size, mtime: found.mtime, type: 1 } : null;
      }
    }
    return null;
  }

  /** Port of Kseek (`_lseek`): new position or -1. `offset` is a signed 32-bit value. */
  seek(fd: number, offset: number, origin: number): number {
    const open = this.#open.get(fd);
    if (!open) {
      return -1;
    }
    let base: number;
    if (origin === SEEK_SET) {
      base = 0;
    } else if (origin === SEEK_CUR) {
      base = open.position;
    } else if (origin === SEEK_END) {
      base = open.file.size;
    } else {
      return -1;
    }
    const position = base + (offset | 0);
    if (position < 0 || position > 0x7fffffff) {
      return -1;
    }
    open.position = position;
    return position;
  }

  /** Port of Kclose. */
  close(fd: number): void {
    this.#open.delete(fd);
  }

  /** Port of Keof (`_eof`): 1 at end of file, 0 if not, -1 for a bad handle. */
  eof(fd: number): number {
    const open = this.#open.get(fd);
    if (!open) {
      return -1;
    }
    return open.position === open.file.size ? 1 : 0;
  }

  /** Port of Kread: reads up to `dest.length` bytes; count read or -1. */
  read(fd: number, dest: Uint8Array): number {
    const open = this.#open.get(fd);
    if (!open?.readable) {
      return -1;
    }
    const count = open.file.read(open.position, dest);
    open.position += count;
    return count;
  }

  /** Port of Kwrite: count written or -1 (also when the file would exceed MAX_FILE_SIZE). */
  write(fd: number, src: Uint8Array): number {
    const open = this.#open.get(fd);
    if (!open?.writable) {
      return -1;
    }
    if (src.length === 0) {
      return 0;
    }
    if (open.append) {
      open.position = open.file.size;
    }
    if (open.file.write(open.position, src) < 0) {
      return -1;
    }
    open.position += src.length;
    return src.length;
  }

  /**
   * Port of Kfindfirst: starts a search (AppData first, then the program folder; names
   * found in both are reported once). `spec` may contain `*` and `?` in its last part.
   */
  findFirst(spec: string, folder: number): KFound | null {
    this.findClose();
    const path = this.buildPath(spec, folder);
    if (path === null) {
      return null;
    }
    const stripExt = folder !== DIR_GAME && (folder & DIR_NOEXT) === 0;
    const seen = new Set<string>();
    for (const layer of ["appData", "program"] as const) {
      for (const entry of this.#findIn(layer, path)) {
        const name = stripExt ? stripExtension(entry.name) : entry.name;
        const key = nameKey(name);
        if (!seen.has(key)) {
          seen.add(key);
          this.#found.push({ name, attrib: entry.attrib, layer });
        }
      }
    }
    return this.findNext();
  }

  /** Port of Kfindnext. */
  findNext(): KFound | null {
    const found = this.#found[this.#foundNext];
    if (!found) {
      return null;
    }
    this.#foundNext++;
    return found;
  }

  /** Port of Kfindclose. */
  findClose(): void {
    this.#found = [];
    this.#foundNext = 0;
  }

  /** Port of Kdelete (AppData copy only, see class comment). */
  delete(name: string, folder: number): void {
    const path = this.buildPath(name, folder);
    const target = path === null ? null : this.#resolve(path);
    const file = target && this.userData.openFile(target);
    if (!target || !file) {
      return;
    }
    for (const open of this.#open.values()) {
      if (open.file.sameFile(file)) {
        return; // sharing violation
      }
    }
    this.userData.remove(target);
  }

  /** Port of KMakeFolder: creates a folder in AppData; true if it was created. */
  makeFolder(name: string): boolean {
    let target: string[] | null;
    if (name === "../COMMONUI") {
      target = ["COMMONUI"];
    } else {
      const path = getFileName(name);
      target = path === null ? null : this.#resolve(path);
    }
    return target !== null && this.userData.mkdir(target);
  }

  /** Port of KDelFolder: removes an empty AppData folder. */
  delFolder(name: string): void {
    const path = getFileName(name);
    const target = path === null ? null : this.#resolve(path);
    if (target?.length && this.userData.stat(target)?.kind === "dir") {
      this.userData.remove(target);
    }
  }

  /**
   * Contents of a file in the program folder only, for KINT's direct path uses
   * (PlayMusic, KPlaySound: `BuildPath(..., FALSE)` handed to the OS).
   */
  readProgramFile(name: string, folder: number): Uint8Array | null {
    const path = this.buildPath(name, folder);
    const segments = path === null ? null : this.#resolve(path);
    return segments && this.install.readFile(segments);
  }

  /** Number of currently open file handles. */
  get openCount(): number {
    return this.#open.size;
  }

  #volume(layer: Layer): MemFS {
    return layer === "appData" ? this.userData : this.install;
  }

  #resolve(path: string): string[] | null {
    // Both volumes are EKS folders: the game folder is the same name in each.
    return resolvePath([this.game], path);
  }

  #openFile(layer: Layer, path: string): FileHandle | null {
    const segments = this.#resolve(path);
    if (!segments || segments.some(hasWildcards)) {
      return null;
    }
    return this.#volume(layer).openFile(segments);
  }

  /**
   * KCopyFile(fname, target) as called from Kopen: the source is always built with
   * DIR_GAME, whatever folder was opened (so copies of UI/IMAGES/... files usually fail,
   * as in KINT 5.0). CopyFile keeps the modification time.
   */
  #copyFromProgram(name: string, target: string[]): void {
    const path = getFileName(name);
    const source = path === null ? null : this.#resolve(path);
    const stat = source && this.install.stat(source);
    const data = source && this.install.readFile(source);
    if (stat && data) {
      this.userData.writeFile(target, data, { mtime: stat.mtime });
    }
  }

  #findIn(layer: Layer, path: string): { name: string; attrib: number }[] {
    // The pattern is the last part as given (Win32 normalization would strip a trailing ".").
    const cut = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/")) + 1;
    const pattern = path.slice(cut);
    const segments = this.#resolve(path.slice(0, cut));
    if (!segments || pattern === "" || segments.some(hasWildcards)) {
      return [];
    }
    const volume = this.#volume(layer);
    const entries = volume.list(segments);
    if (!entries) {
      return [];
    }
    // _findfirst also lists the "." and ".." entries of every folder below a drive root.
    const all = [
      { name: ".", kind: "dir" as const },
      { name: "..", kind: "dir" as const },
      ...entries,
    ];
    return all
      .filter((entry) => matchPattern(pattern, entry.name))
      .map((entry) => ({ name: entry.name, attrib: entry.kind === "dir" ? A_SUBDIR : A_ARCH }));
  }

  #allocate(file: FileHandle, readable: boolean, writable: boolean, append: boolean): number {
    let fd = FIRST_FD;
    while (this.#open.has(fd)) {
      fd++;
    }
    this.#open.set(fd, { file, position: 0, readable, writable, append });
    return fd;
  }
}

/**
 * Port of GetFileName: only paths below the game folder are allowed. Null for an
 * absolute path or one containing "..", "//" or ":". `/` becomes `\`.
 */
export function getFileName(name: string): string | null {
  if (name.startsWith("\\") || name.includes("..") || name.includes("//") || name.includes(":")) {
    return null;
  }
  return name.replaceAll("/", "\\");
}

/** Removes the extension like Kff: everything from the last ".". */
function stripExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(0, dot) : name;
}
