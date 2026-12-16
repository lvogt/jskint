import type { IconImage } from "../../core/pe-icon.ts";
import { findEksRoot, type ImportEntry, zipImportEntries } from "../../core/vfs/install.ts";
import { installerContents, isKaserInstaller } from "../../core/vfs/kaser-installer.ts";
import { macAppContents, macAppName } from "../../core/vfs/mac-app.ts";
import { nameKey } from "../../core/vfs/path.ts";
import { isSevenZip, SevenZipArchive } from "../../core/vfs/seven-zip.ts";
import { ZipArchive, ZipError } from "../../core/vfs/zip.ts";

/** A game as its source describes it. */
export interface SourceGame {
  readonly folder: string;
  readonly title: string;
  /** The program an installer's shortcut starts (its icon is the game's). */
  readonly exe?: string;
  /** The icon a Mac app comes with. */
  readonly icon?: IconImage | null;
}

/** What an import reads: the files, and the games where the source describes them. */
export interface ImportSource {
  entries: ImportEntry[];
  games?: SourceGame[];
}

/**
 * A file the user chose or dropped: one of Kaser's Windows installers (.exe) or a zipped
 * Mac app from kaser.com. Other zips are refused.
 */
export async function archiveSource(name: string, bytes: Uint8Array): Promise<ImportSource> {
  let archive: ZipArchive | SevenZipArchive;
  try {
    archive = ZipArchive.open(bytes);
  } catch (e) {
    if (!(e instanceof ZipError)) throw e;
    if (isSevenZip(bytes)) archive = SevenZipArchive.open(bytes);
    else if (!/\.exe$/i.test(name)) throw e;
    else throw new Error(`${name} is not one of Kaser's Windows installers`, { cause: e });
  }
  if (isKaserInstaller(archive)) return installerContents(archive);
  if (archive instanceof ZipArchive) {
    const entries = zipImportEntries(archive);
    if (macAppName(entries) !== null) return macSource(entries);
  }
  throw new Error(
    `${name} is neither one of Kaser's Windows installers nor a Mac app from kaser.com`,
  );
}

/** A folder the user chose or dropped: a Mac app, or installed games (a game or EKS folder). */
export async function folderSource(entries: ImportEntry[]): Promise<ImportSource> {
  return macAppName(entries) !== null ? macSource(entries) : { entries };
}

async function macSource(entries: readonly ImportEntry[]): Promise<ImportSource> {
  const { game, entries: installed } = await macAppContents(entries);
  return { entries: installed, games: [game] };
}

/** Whether a file name is one `archiveSource` reads. */
export const isArchiveName = (name: string): boolean => /\.(zip|exe)$/i.test(name);

const fileEntry = (path: string, file: File): ImportEntry => ({
  path,
  kind: "file",
  mtime: Math.floor(file.lastModified / 1000),
  read: async () => new Uint8Array(await file.arrayBuffer()),
});

/** The files of an `<input type="file" webkitdirectory>` (paths start with the folder). */
export function pickedFolderEntries(files: Iterable<File>): ImportEntry[] {
  return Array.from(files, (f) => fileEntry(f.webkitRelativePath || f.name, f));
}

/** The entries of a zip file image. */
export function zipEntries(bytes: Uint8Array): ImportEntry[] {
  return zipImportEntries(ZipArchive.open(bytes));
}

const readBatch = (reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> =>
  new Promise((resolve, reject) => {
    reader.readEntries(resolve, reject);
  });

const entryFile = (entry: FileSystemFileEntry): Promise<File> =>
  new Promise((resolve, reject) => {
    entry.file(resolve, reject);
  });

async function walkEntry(entry: FileSystemEntry, out: ImportEntry[]): Promise<void> {
  const path = entry.fullPath.replace(/^\//, "");
  if (entry.isFile) {
    out.push(fileEntry(path, await entryFile(entry as FileSystemFileEntry)));
    return;
  }
  out.push({ path, kind: "dir", mtime: 0, read: () => Promise.resolve(new Uint8Array(0)) });
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  for (let batch = await readBatch(reader); batch.length > 0; batch = await readBatch(reader)) {
    for (const child of batch) await walkEntry(child, out);
  }
}

/**
 * What was dropped: folders (walked) and files; installers and zips are opened. Must be
 * called during the drop event (the items are only readable then; the reading itself may
 * continue).
 */
export function droppedSources(
  data: DataTransfer,
): { name: string; source: Promise<ImportSource> }[] {
  const jobs: { name: string; source: Promise<ImportSource> }[] = [];
  for (const item of Array.from(data.items)) {
    const entry = item.webkitGetAsEntry();
    if (!entry) continue;
    const file = entry.isFile && isArchiveName(entry.name) ? item.getAsFile() : null;
    if (file) {
      jobs.push({
        name: entry.name,
        source: file.arrayBuffer().then((b) => archiveSource(entry.name, new Uint8Array(b))),
      });
    } else {
      const out: ImportEntry[] = [];
      jobs.push({ name: entry.name, source: walkEntry(entry, out).then(() => folderSource(out)) });
    }
  }
  return jobs;
}

/** Folders picked with `showDirectoryPicker` (Chromium): paths start with the folder. */
export async function directoryEntries(dir: FileSystemDirectoryHandle): Promise<ImportEntry[]> {
  const out: ImportEntry[] = [];
  const walk = async (handle: FileSystemDirectoryHandle, path: string): Promise<void> => {
    out.push({ path, kind: "dir", mtime: 0, read: () => Promise.resolve(new Uint8Array(0)) });
    for await (const entry of handle.values()) {
      const child = `${path}/${entry.name}`;
      if (entry.kind === "directory") await walk(entry, child);
      else out.push(fileEntry(child, await entry.getFile()));
    }
  };
  await walk(dir, dir.name);
  return out;
}

/** What an import will write: the game name for a single game folder, the top folders. */
export interface ImportPlan {
  /** For the content of a single game folder: the name to import it as. */
  gameName?: string;
  /** The top-level install folders the import writes (as named in the source). */
  folders: string[];
}

/**
 * Where entries go: a single game folder (MAIN.KE at the top) is imported as `name` (the
 * dropped folder's or the zip file's name, without ".zip", in upper case); an EKS folder
 * or several games keep their folder names. Null if the entries hold no KINT game.
 */
export function importPlan(entries: readonly ImportEntry[], name: string): ImportPlan | null {
  const root = findEksRoot(entries.map((e) => e.path));
  if (root === null) return null;
  if (root === "game") {
    const gameName = name.toUpperCase();
    return { gameName, folders: [gameName] };
  }
  const folders = new Map<string, string>();
  for (const entry of entries) {
    const segments = entry.path.split(/[/\\]/).filter((s) => s !== "");
    const inside = root.every((r, i) => nameKey(segments[i] ?? "") === nameKey(r));
    const top = segments[root.length];
    if (
      inside &&
      top !== undefined &&
      (segments.length > root.length + 1 || entry.kind === "dir")
    ) {
      folders.set(nameKey(top), top);
    }
  }
  return { folders: [...folders.values()] };
}
