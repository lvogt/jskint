import { type ImportEntry, importInstall, type ImportReport } from "../../core/vfs/install.ts";
import { nameKey } from "../../core/vfs/path.ts";
import { writeZip, type ZipInput } from "../../core/vfs/zip.ts";
import { type DirHandle, MemoryDir } from "./dir-handle.ts";
import { importPlan } from "./import.ts";
import { Volume } from "./volume.ts";

/** The folders next to the game folders that every game uses (main.c BuildPath). */
const SHARED = ["MUSIC", "COMMONUI"];
const MAIN_KE = "MAIN.KE";

/** A game folder is locked (running or being changed), here or in another tab. */
export class GameBusyError extends Error {
  override name = "GameBusyError";
  readonly game: string;

  constructor(game: string) {
    super(`${game} is in use (running in another tab?)`);
    this.game = game;
  }
}

interface ChangeMessage {
  volume: "install" | "appData";
  folders: string[];
}

/**
 * The user's games: the install volume (imported EKS folders) and the AppData volume
 * (saves), stored in OPFS. Tabs share the storage: a Web Lock per game folder keeps one
 * tab at a time running or changing a game, and a BroadcastChannel makes other tabs
 * reload the folders a tab wrote.
 */
export class Library {
  readonly install: Volume;
  readonly appData: Volume;
  /** False when the browser offered no OPFS: everything stays in memory. */
  readonly persistent: boolean;
  /** The stored games changed (here or in another tab). */
  onChange: () => void = () => undefined;

  private readonly channel = new BroadcastChannel("jskint-library");

  private constructor(install: Volume, appData: Volume, persistent: boolean) {
    this.install = install;
    this.appData = appData;
    this.persistent = persistent;
    install.onFlushed = (folders) => {
      this.broadcast("install", folders);
    };
    appData.onFlushed = (folders) => {
      this.broadcast("appData", folders);
    };
    this.channel.onmessage = (e: MessageEvent<ChangeMessage>) => {
      void this.changedElsewhere(e.data);
    };
  }

  static async open(): Promise<Library> {
    let root: DirHandle;
    let persistent = true;
    try {
      root = await (
        await navigator.storage.getDirectory()
      ).getDirectoryHandle("jskint", {
        create: true,
      });
    } catch {
      root = new MemoryDir();
      persistent = false;
    }
    const install = await Volume.open(await root.getDirectoryHandle("install", { create: true }));
    const appData = await Volume.open(await root.getDirectoryHandle("appdata", { create: true }));
    return new Library(install, appData, persistent);
  }

  /** The installed games (folders with a MAIN.KE), sorted by name. */
  async games(): Promise<string[]> {
    const games: string[] = [];
    for (const folder of await this.install.folders()) {
      if (await this.install.hasFile(folder, MAIN_KE)) games.push(folder);
    }
    return games.sort((a, b) => a.localeCompare(b));
  }

  /**
   * Runs `fn` holding the lock of each game folder (in a fixed order); throws GameBusyError
   * if one is held elsewhere.
   */
  async withGames<T>(games: readonly string[], fn: () => Promise<T>): Promise<T> {
    const keys = [...new Set(games.map(nameKey))].sort();
    const locks = webLocks();
    const run = async (i: number): Promise<T> => {
      const key = keys[i];
      if (key === undefined || !locks) return fn();
      return locks.request(lockName(key), { ifAvailable: true }, async (lock) => {
        if (!lock) throw new GameBusyError(games.find((g) => nameKey(g) === key) ?? key);
        return run(i + 1);
      });
    };
    return run(0);
  }

  /**
   * Takes a game's lock until `release` is called (for a running game); null if it is
   * held elsewhere. Loads what the game needs, with its saves as currently stored.
   */
  async openGame(game: string): Promise<{ release: () => void } | null> {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const locks = webLocks();
    const got = await new Promise<boolean>((resolve) => {
      if (!locks) {
        resolve(true); // no Web Locks: nothing keeps a second tab out
        return;
      }
      void locks.request(lockName(nameKey(game)), { ifAvailable: true }, async (lock) => {
        resolve(lock !== null);
        if (lock) await held;
      });
    });
    if (!got) return null;
    try {
      await this.appData.flush();
      await this.appData.reload(game); // another tab may have played it since
      for (const folder of [game, ...SHARED]) {
        await this.install.load(folder);
        await this.appData.load(folder);
      }
    } catch (e) {
      release();
      throw e;
    }
    return { release };
  }

  /** Imports games (merging, newer files win) and stores them. */
  async import(entries: readonly ImportEntry[], name: string): Promise<ImportReport | null> {
    const plan = importPlan(entries, name);
    if (!plan) return null;
    const report = await this.withGames(plan.folders, async () => {
      for (const folder of plan.folders) await this.install.load(folder);
      return importInstall(
        this.install.fs,
        entries,
        plan.gameName === undefined ? {} : { gameName: plan.gameName },
      );
    });
    await this.install.flush();
    void navigator.storage.persist().catch(() => false);
    return report;
  }

  /** Deletes a game's installed files and, with `saves`, its AppData. */
  async deleteGame(game: string, saves: boolean): Promise<void> {
    await this.withGames([game], async () => {
      await this.install.removeFolder(game);
      if (saves) await this.appData.removeFolder(game);
    });
  }

  /** A zip of a game's AppData folder (paths start with the folder); null if it has none. */
  async exportSaves(game: string): Promise<Uint8Array | null> {
    await this.appData.flush();
    await this.appData.load(game);
    const fs = this.appData.fs;
    const top = fs.stat([game]);
    if (top?.kind !== "dir") return null;
    const inputs: ZipInput[] = [{ path: top.path, mtime: top.mtime }];
    for (const e of fs.walk([game])) {
      const data = e.kind === "file" ? fs.readFile(e.path) : null;
      inputs.push(data ? { path: e.path, data, mtime: e.mtime } : { path: e.path, mtime: e.mtime });
    }
    return writeZip(inputs);
  }

  /**
   * Replaces a game's AppData folder with the contents of a save zip (with or without the
   * game folder at the top). Returns the number of files written.
   */
  async importSaves(game: string, entries: readonly ImportEntry[]): Promise<number> {
    const split = (p: string): string[] => p.split(/[/\\]/).filter((s) => s !== "");
    const strip = entries.every((e) => nameKey(split(e.path)[0] ?? "") === nameKey(game)) ? 1 : 0;
    const files: { path: string[]; data: Uint8Array; mtime: number }[] = [];
    for (const e of entries) {
      const path = split(e.path).slice(strip);
      if (e.kind === "file" && path.length > 0)
        files.push({ path, data: await e.read(), mtime: e.mtime });
    }
    await this.withGames([game], async () => {
      await this.appData.load(game);
      const fs = this.appData.fs;
      const name = fs.stat([game])?.name ?? game;
      fs.remove([name], { recursive: true });
      fs.mkdir([name]);
      for (const f of files) fs.writeFile([name, ...f.path], f.data, { mtime: f.mtime });
      await this.appData.flush();
    });
    return files.length;
  }

  /** Writes all pending changes (the page is going away, a game ended). */
  async flush(): Promise<void> {
    await Promise.all([this.install.flush(), this.appData.flush()]);
  }

  private broadcast(volume: ChangeMessage["volume"], folders: string[]): void {
    if (folders.length === 0) return;
    const message: ChangeMessage = { volume, folders };
    this.channel.postMessage(message);
  }

  private async changedElsewhere(message: ChangeMessage): Promise<void> {
    const volume = message.volume === "install" ? this.install : this.appData;
    for (const folder of message.folders) await volume.reload(folder);
    this.onChange();
  }
}

const lockName = (key: string): string => `jskint-game:${key}`;

/** The Web Locks API; missing in older browsers (then tabs are not kept apart). */
const webLocks = (): LockManager | undefined => (navigator as { locks?: LockManager }).locks;
