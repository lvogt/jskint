import { exeIcon, type IconImage } from "../../core/pe-icon.ts";
import { type ImportEntry, importInstall, type ImportReport } from "../../core/vfs/install.ts";
import { MemFS } from "../../core/vfs/memfs.ts";
import { nameKey } from "../../core/vfs/path.ts";
import { writeZip, type ZipInput } from "../../core/vfs/zip.ts";
import { type DirHandle, isNotFound, MemoryDir } from "./dir-handle.ts";
import { importPlan, type SourceGame } from "./import.ts";
import { Volume } from "./volume.ts";

/** The folders next to the game folders that every game uses (main.c BuildPath). */
const SHARED = ["MUSIC", "COMMONUI"];
const MAIN_KE = "MAIN.KE";
/** The library's cards (titles, icons), keyed by game folder (nameKey). */
const CARDS = "cards.json";

/** What the library shows for a game. */
export interface GameCard {
  /** The game folder. */
  readonly folder: string;
  readonly title: string;
  /** The program's icon as a data URL; null if it has none. */
  readonly icon: string | null;
  /** The icon's width in pixels (small ones are scaled up crisply). */
  readonly iconSize: number;
}

interface StoredCard {
  /** From the installer. */
  title?: string;
  /** The first window title the game set. */
  learnedTitle?: string;
  /** The program the installer's shortcut starts. */
  exe?: string;
  /** Unset: not looked for yet (the game was imported since). */
  icon?: string | null;
  iconSize?: number;
}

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

/** Persistent storage: true if the browser keeps the site's data when disk space runs low. */
async function askToKeep(): Promise<boolean> {
  try {
    return (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch {
    return false;
  }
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
  /** Changes could not be stored (they stay in memory and are tried again). */
  onStorageError: (error: unknown) => void = (e) => {
    console.error(e);
  };

  private readonly channel = new BroadcastChannel("jskint-library");
  private readonly root: DirHandle;
  private cardWrites = Promise.resolve();
  private keeping: Promise<boolean> | null = null;

  private constructor(root: DirHandle, install: Volume, appData: Volume, persistent: boolean) {
    this.root = root;
    this.install = install;
    this.appData = appData;
    this.persistent = persistent;
    install.onFlushed = (folders) => {
      this.broadcast("install", folders);
    };
    appData.onFlushed = (folders) => {
      this.broadcast("appData", folders);
    };
    install.onError = appData.onError = (e) => {
      this.onStorageError(e);
    };
    this.channel.onmessage = (e: MessageEvent<ChangeMessage>) => {
      this.changedElsewhere(e.data).catch((err: unknown) => {
        console.error(err);
      });
    };
  }

  static async open(): Promise<Library> {
    const volumes = async (root: DirHandle): Promise<[Volume, Volume]> => [
      await Volume.open(await root.getDirectoryHandle("install", { create: true })),
      await Volume.open(await root.getDirectoryHandle("appdata", { create: true })),
    ];
    try {
      const root = await (
        await navigator.storage.getDirectory()
      ).getDirectoryHandle("jskint", { create: true });
      return new Library(root, ...(await volumes(root)), true);
    } catch (e) {
      console.error(e);
      const root = new MemoryDir();
      return new Library(root, ...(await volumes(root)), false);
    }
  }

  /**
   * Asks the browser to keep the library when disk space runs low (persistent storage).
   * True if it does. Firefox asks the user, and a second request replaces its prompt with a
   * new one and answers the first with false: callers meanwhile share the pending request.
   */
  keep(): Promise<boolean> {
    if (!this.persistent) return Promise.resolve(false);
    return (this.keeping ??= askToKeep().finally(() => {
      this.keeping = null;
    }));
  }

  /** Whether the browser keeps the library when disk space runs low. */
  async kept(): Promise<boolean> {
    return this.persistent && (await navigator.storage.persisted().catch(() => false));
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
   * The installed games as the library shows them, sorted by title. Looks for the icons of
   * games imported since the last call (reading their programs).
   */
  async cards(): Promise<GameCard[]> {
    const games = await this.games();
    let changed = false;
    const cards = await this.changeCards(async (stored) => {
      for (const game of games) {
        const card = (stored[nameKey(game)] ??= {});
        if (card.icon !== undefined) continue;
        const icon = await this.findIcon(game, card.exe);
        card.icon = icon && iconUrl(icon);
        card.iconSize = icon?.width ?? 0;
        changed = true;
      }
      return changed;
    });
    return games
      .map((folder) => {
        const card = cards[nameKey(folder)] ?? {};
        return {
          folder,
          title: card.title ?? card.learnedTitle ?? folder,
          icon: card.icon ?? null,
          iconSize: card.iconSize ?? 0,
        };
      })
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  /** Remembers the first window title a game sets (its name, for the library). */
  async learnTitle(game: string, title: string): Promise<void> {
    if (title.trim() === "") return;
    await this.changeCards((cards) => {
      const card = (cards[nameKey(game)] ??= {});
      if (card.learnedTitle !== undefined) return Promise.resolve(false);
      card.learnedTitle = title.trim();
      return Promise.resolve(true);
    });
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

  /**
   * Imports games (merging, newer files win) and stores them. `games` are what the source
   * says about them (titles, programs, icons).
   */
  async import(
    entries: readonly ImportEntry[],
    name: string,
    games: readonly SourceGame[] = [],
  ): Promise<ImportReport | null> {
    const plan = importPlan(entries, name);
    if (!plan) return null;
    // stored before the locks go: a game started meanwhile finds all its files
    const report = await this.withGames(plan.folders, async () => {
      for (const folder of plan.folders) await this.install.load(folder);
      const report = await importInstall(
        this.install.fs,
        entries,
        plan.gameName === undefined ? {} : { gameName: plan.gameName },
      );
      await this.install.flush();
      return report;
    });
    await this.changeCards((cards) => {
      for (const folder of report.games) {
        const card = (cards[nameKey(folder)] ??= {});
        delete card.icon; // its program may have changed: looked for again
        const game = games.find((g) => nameKey(g.folder) === nameKey(folder));
        if (!game) continue;
        card.title = game.title;
        if (game.exe === undefined) delete card.exe;
        else card.exe = game.exe;
        if (game.icon !== undefined) {
          card.icon = game.icon && iconUrl(game.icon);
          card.iconSize = game.icon?.width ?? 0;
        }
      }
      return Promise.resolve(report.games.length > 0);
    });
    return report;
  }

  /**
   * Deletes a game's installed files and, with `saves`, its AppData. Deleting the last game
   * also deletes the shared folders (MUSIC, COMMONUI): nothing uses them any more.
   */
  async deleteGame(game: string, saves: boolean): Promise<void> {
    await this.withGames([game], async () => {
      await this.install.removeFolder(game);
      if (saves) await this.appData.removeFolder(game);
    });
    await this.changeCards((cards) =>
      Promise.resolve(Reflect.deleteProperty(cards, nameKey(game))),
    );
    if ((await this.games()).length > 0) return;
    try {
      // under their locks: an import in another tab may be adding them with a game
      await this.withGames(SHARED, async () => {
        if ((await this.games()).length > 0) return;
        for (const folder of await this.install.folders()) {
          if (SHARED.includes(nameKey(folder))) await this.install.removeFolder(folder);
        }
      });
    } catch (e) {
      if (!(e instanceof GameBusyError)) throw e; // being imported: still needed
    }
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
   * game folder at the top). Returns the number of files written. A zip with all its files
   * in other folders is refused before anything changes: it is most likely another game's.
   */
  async importSaves(game: string, entries: readonly ImportEntry[]): Promise<number> {
    const split = (p: string): string[] => p.split(/[/\\]/).filter((s) => s !== "");
    const strip = entries.every((e) => nameKey(split(e.path)[0] ?? "") === nameKey(game)) ? 1 : 0;
    const paths = entries.filter((e) => e.kind === "file").map((e) => split(e.path));
    if (strip === 0 && paths.length > 0 && paths.every((p) => p.length > 1)) {
      const folders = [...new Set(paths.map((p) => p[0]))].join(", ");
      throw new Error(`The zip holds the folder ${folders}, not ${game}: is it another game's?`);
    }
    const files: { path: string[]; data: Uint8Array; mtime: number }[] = [];
    for (const e of entries) {
      const path = split(e.path).slice(strip);
      if (e.kind === "file" && path.length > 0)
        files.push({ path, data: await e.read(), mtime: e.mtime });
    }
    if (files.length === 0) throw new Error("The zip holds no saves.");
    // every name must be valid before the current saves go (throws a VfsError if not)
    const check = new MemFS();
    for (const f of files) check.writeFile(f.path, f.data);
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

  /** The icon of a game's program: the one an installer named, else the largest. */
  private async findIcon(game: string, exe: string | undefined): Promise<IconImage | null> {
    const programs = await this.install.readFiles(
      game,
      (name) => /\.exe$/i.test(name) && !/^(un)?setup\.exe$/i.test(name),
    );
    const named = programs.filter((p) => exe !== undefined && nameKey(p.name) === nameKey(exe));
    let best: IconImage | null = null;
    for (const program of named.length > 0 ? named : programs) {
      let icon: IconImage | null = null;
      try {
        icon = exeIcon(program.data);
      } catch (e) {
        console.error(e); // a damaged program: no icon
      }
      if (icon && (!best || icon.width > best.width)) best = icon;
    }
    return best;
  }

  /**
   * Reads the stored cards, lets `change` update them (it returns whether it did; then they
   * are written back) and returns them. Changes run one at a time.
   */
  private changeCards(
    change: (cards: Record<string, StoredCard>) => Promise<boolean>,
  ): Promise<Record<string, StoredCard>> {
    const update = async (): Promise<Record<string, StoredCard>> => {
      let cards: Record<string, StoredCard> = {};
      try {
        const file = await (await this.root.getFileHandle(CARDS)).getFile();
        const parsed: unknown = JSON.parse(await file.text());
        if (typeof parsed === "object" && parsed !== null) {
          cards = parsed as Record<string, StoredCard>;
        }
      } catch (e) {
        if (!isNotFound(e) && !(e instanceof SyntaxError)) throw e;
      }
      if (await change(cards)) {
        const writable = await (
          await this.root.getFileHandle(CARDS, { create: true })
        ).createWritable();
        await writable.write(new TextEncoder().encode(JSON.stringify(cards)));
        await writable.close();
      }
      return cards;
    };
    // the cards are shared by all tabs: one change at a time across them, too
    const locks = webLocks();
    const run = this.cardWrites.then(() =>
      locks ? locks.request("jskint-cards", update) : update(),
    );
    this.cardWrites = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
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

/** An icon as a data URL (PNG). */
function iconUrl(icon: IconImage): string {
  if (icon.kind === "png") {
    let binary = "";
    for (let i = 0; i < icon.png.length; i += 0x8000) {
      binary += String.fromCharCode(...icon.png.subarray(i, i + 0x8000));
    }
    return `data:image/png;base64,${btoa(binary)}`;
  }
  const canvas = document.createElement("canvas");
  canvas.width = icon.width;
  canvas.height = icon.height;
  const pixels = new ImageData(new Uint8ClampedArray(icon.rgba), icon.width, icon.height);
  canvas.getContext("2d")?.putImageData(pixels, 0, 0);
  return canvas.toDataURL("image/png");
}

/** The Web Locks API; missing in older browsers (then tabs are not kept apart). */
const webLocks = (): LockManager | undefined => (navigator as { locks?: LockManager }).locks;
