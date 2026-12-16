/** What the importer needs of an archive format: ZipArchive and SevenZipArchive have it. */
export interface Archive<E extends ArchiveEntry = ArchiveEntry> {
  readonly entries: readonly E[];
  /** Extracts an entry's contents, checking its size and CRC. */
  read(entry: E): Promise<Uint8Array>;
}

export interface ArchiveEntry {
  /** Path inside the archive, "/"-separated, without a trailing "/" for folders. */
  readonly name: string;
  readonly isDirectory: boolean;
  readonly size: number;
  /** Last modification, Unix seconds. */
  readonly mtime: number;
}
