import {
  findEksRoot,
  type ImportEntry,
  importInstall,
  type ImportReport,
  zipImportEntries,
} from "../../core/vfs/install.ts";
import type { MemFS } from "../../core/vfs/memfs.ts";
import { ZipArchive } from "../../core/vfs/zip.ts";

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
 * What was dropped: folders (walked) and files; zip files are opened. Must be called during
 * the drop event (the items are only readable then; the reading itself may continue).
 */
export function droppedEntries(data: DataTransfer): Promise<ImportEntry[]>[] {
  const jobs: Promise<ImportEntry[]>[] = [];
  for (const item of Array.from(data.items)) {
    const entry = item.webkitGetAsEntry();
    if (!entry) continue;
    if (entry.isFile && /\.zip$/i.test(entry.name)) {
      const file = item.getAsFile();
      if (file) jobs.push(file.arrayBuffer().then((b) => zipEntries(new Uint8Array(b))));
    } else {
      const out: ImportEntry[] = [];
      jobs.push(walkEntry(entry, out).then(() => out));
    }
  }
  return jobs;
}

/**
 * Imports entries into the install volume. A single game folder is imported under `name`
 * (the dropped folder's or the zip file's name), in upper case.
 */
export async function importEntries(
  install: MemFS,
  entries: readonly ImportEntry[],
  name: string,
): Promise<ImportReport> {
  const single = findEksRoot(entries.map((e) => e.path)) === "game";
  const gameName = name.replace(/\.zip$/i, "").toUpperCase();
  return importInstall(install, entries, single ? { gameName } : {});
}
