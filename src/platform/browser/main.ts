// The page: the game library (import, play, saves, files) and the running game.
import type { ProgramEnd } from "../../core/program/program.ts";
import { BrowserAudio } from "./audio.ts";
import { findGame, gameLink, libraryLink, linkedGame } from "./deep-link.ts";
import { download, FileBrowser } from "./file-browser.ts";
import {
  archiveSource,
  directoryEntries,
  droppedSources,
  folderSource,
  type ImportSource,
  pickedFolderEntries,
  zipEntries,
} from "./import.ts";
import { GameBusyError, type GameCard, Library } from "./library.ts";
import { pwaSupport, registerServiceWorker } from "./pwa.ts";
import { GameSession } from "./session.ts";

declare global {
  interface Window {
    /** File System Access API (Chromium). */
    showDirectoryPicker?: (options?: { mode?: "read" }) => Promise<FileSystemDirectoryHandle>;
  }
}

function byId(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el;
}

const status = byId("status");
const libraryEl = byId("library");
const gamesList = byId("games") as HTMLUListElement;
const emptyEl = byId("empty");
const gameMenu = byId("game-menu");
const storageInfo = byId("storage");
const windowEl = byId("window");
const fullscreenButton = byId("fullscreen") as HTMLButtonElement;
const touchRight = byId("touch-right") as HTMLButtonElement;
const touchKeys = byId("touch-keys") as HTMLButtonElement;
/** No mouse or trackpad at all (phones, tablets): touch controls and a note. */
const touchOnly = matchMedia("not (any-pointer: fine)").matches;
const helpButton = byId("open-help") as HTMLButtonElement;
const aboutButton = byId("open-about") as HTMLButtonElement;
const helpDialog = byId("help") as HTMLDialogElement;
const quitButton = byId("quit") as HTMLButtonElement;
const drop = byId("drop");
const dialog = byId("message") as HTMLDialogElement;
const dialogText = byId("message-text");

byId("boot-error").remove(); // the script runs (on file:// it does not)
if (!window.isSecureContext) {
  // OPFS and Web Locks exist only on https:// pages and http://localhost
  const p = document.createElement("p");
  p.className = "error";
  p.textContent =
    "JSKINT needs a secure page to store games: open it via https:// (or http://localhost).";
  libraryEl.replaceChildren(p);
  throw new Error("JSKINT needs a secure context (https:// or http://localhost)");
}

const audio = new BrowserAudio();
const library = await Library.open();
const files = new FileBrowser(byId("files") as HTMLDialogElement, library, showMessage);
let session: GameSession | null = null;
/** The folder of the running game. */
let sessionGame = "";

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ---- messages (SystemMessage: a message box) ----------------------------------------------

const pending: string[] = [];

function showMessage(text: string): void {
  pending.push(text);
  if (!dialog.open) nextMessage();
}

function nextMessage(): void {
  const text = pending.shift();
  if (text === undefined) {
    session?.display.canvas.focus();
    return;
  }
  dialogText.textContent = text;
  dialog.showModal();
}

dialog.addEventListener("close", nextMessage);

/** Runs an action of the page: a failure becomes a message. */
function attempt(what: string, action: Promise<unknown>): void {
  action.catch((e: unknown) => {
    console.error(e);
    showMessage(`${what} failed: ${errorText(e)}`);
  });
}

library.onStorageError = (e) => {
  showMessage(
    `Changes could not be stored: ${errorText(e)}\n\nThey are kept while this page is open ` +
      "and stored with the next change.",
  );
};

// ---- library ------------------------------------------------------------------------------

const button = (label: string, onClick: () => void, title = ""): HTMLButtonElement => {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.title = title;
  b.addEventListener("click", onClick);
  return b;
};

/** A game's icon at about 96 px: small icons scaled by whole steps, crisply. */
function tileIcon(card: GameCard): HTMLElement {
  if (!card.icon) {
    const letter = document.createElement("span");
    letter.className = "tile-icon placeholder";
    letter.textContent = (/[A-Za-z0-9]/.exec(card.title)?.[0] ?? "?").toUpperCase();
    let hue = 0;
    for (const ch of card.folder) hue = (hue * 31 + ch.charCodeAt(0)) % 360;
    letter.style.background = `hsl(${hue} 40% 38%)`;
    return letter;
  }
  const img = document.createElement("img");
  img.className = "tile-icon";
  img.src = card.icon;
  img.alt = "";
  if (card.iconSize > 0 && card.iconSize < 96) {
    const size = Math.floor(96 / card.iconSize) * card.iconSize;
    img.classList.add("pixelated");
    img.style.width = img.style.height = `${size}px`;
    img.style.margin = `${(96 - size) / 2}px`;
  }
  return img;
}

function openMenu(anchor: HTMLElement, card: GameCard): void {
  const item = (label: string, action: () => void, className = ""): HTMLButtonElement => {
    const b = button(label, () => {
      gameMenu.hidePopover();
      action();
    });
    b.className = className;
    return b;
  };
  const title = document.createElement("p");
  title.className = "menu-title";
  title.textContent = card.title === card.folder ? card.title : `${card.title} (${card.folder})`;
  gameMenu.replaceChildren(
    title,
    item("Play", () => void start(card)),
    item("Copy link", () => void copyLink(card)),
    document.createElement("hr"),
    item("Files…", () => {
      attempt("Opening the files", files.open([card.folder]));
    }),
    item("Export saves…", () => {
      attempt("Exporting the saves", exportSaves(card));
    }),
    item("Import saves…", () => {
      importSaves(card);
    }),
    document.createElement("hr"),
    item("Delete…", () => void deleteGame(card), "danger"),
  );
  gameMenu.showPopover();
  const r = anchor.getBoundingClientRect();
  const width = gameMenu.offsetWidth;
  const height = gameMenu.offsetHeight;
  gameMenu.style.left = `${Math.max(8, Math.min(r.right - width, innerWidth - width - 8))}px`;
  gameMenu.style.top = `${r.bottom + height + 8 > innerHeight ? Math.max(8, r.top - height - 4) : r.bottom + 4}px`;
}

function gameTile(card: GameCard): HTMLLIElement {
  const li = document.createElement("li");
  li.className = "tile";
  const play = button("", () => void start(card), `Play ${card.title}`);
  play.className = "tile-play";
  const title = document.createElement("span");
  title.className = "tile-title";
  title.textContent = card.title;
  play.append(tileIcon(card), title);
  const more = button("⋯", () => {
    openMenu(more, card);
  });
  more.className = "tile-menu";
  more.setAttribute("aria-label", `More for ${card.title}`);
  more.title = "Files, saves, delete";
  li.append(play, more);
  return li;
}

let rendering = Promise.resolve();

/** Shows the library as stored (one rendering at a time; a failure is reported, not kept). */
function renderGames(): Promise<void> {
  rendering = rendering.then(renderNow).catch((e: unknown) => {
    console.error(e);
    showMessage(`The library could not be shown: ${errorText(e)}`);
  });
  return rendering;
}

async function renderNow(): Promise<void> {
  const cards = await library.cards();
  gamesList.replaceChildren(...cards.map(gameTile), ...adding);
  emptyEl.hidden = cards.length + adding.size > 0;
  const estimate = await navigator.storage.estimate().catch(() => null);
  const used =
    estimate?.usage === undefined ? "" : `${(estimate.usage / 1048576).toFixed(0)} MB stored`;
  if (!library.persistent) {
    storageInfo.textContent =
      "This browser cannot store files: added games are lost when the page closes.";
  } else if (cards.length === 0) {
    storageInfo.textContent = "";
  } else if (await library.kept()) {
    storageInfo.textContent = used;
  } else {
    const help = button("see Help", () => {
      helpDialog.showModal();
    });
    help.className = "link";
    storageInfo.replaceChildren(
      `${used} · the browser may delete it when disk space runs low (`,
      help,
      ")",
    );
  }
}

library.onChange = () => void renderGames();

byId("browse-files").addEventListener("click", () => {
  attempt("Opening the files", files.open([]));
});

// ---- adding games -------------------------------------------------------------------------

const addDialog = byId("add") as HTMLDialogElement;
const openAdd = (): void => {
  addDialog.showModal();
};
byId("add-games").addEventListener("click", openAdd);
byId("add-first").addEventListener("click", openAdd);

/** The tiles of the downloads and folders being added, after the games. */
const adding = new Set<HTMLLIElement>();

/** A tile for a download or folder being added: its name and what happens to it. */
function addingTile(name: string): { tile: HTMLLIElement; step: (text: string) => void } {
  const tile = document.createElement("li");
  tile.className = "tile adding";
  tile.setAttribute("aria-busy", "true");
  const spinner = document.createElement("span");
  spinner.className = "tile-icon spinner";
  const title = document.createElement("span");
  title.className = "tile-title";
  title.textContent = name;
  const stepEl = document.createElement("span");
  stepEl.className = "tile-step";
  stepEl.setAttribute("role", "status");
  tile.append(spinner, title, stepEl);
  return {
    tile,
    step: (text) => {
      stepEl.textContent = text;
    },
  };
}

async function runImport(jobs: { name: string; source: Promise<ImportSource> }[]): Promise<void> {
  if (addDialog.open) addDialog.close();
  const pending = jobs.map((job) => {
    const { tile, step } = addingTile(job.name);
    step("Reading…");
    let storing = false;
    // the jobs are awaited in turn: a later one failing early is handled below, not unhandled
    job.source.then(
      () => {
        if (!storing) step("Waiting…");
      },
      () => undefined,
    );
    adding.add(tile);
    const store = (): void => {
      storing = true;
      step("Storing…");
    };
    return { ...job, tile, store };
  });
  // shown at once, before unpacking (which may hold up the page) begins
  gamesList.append(...adding);
  emptyEl.hidden = true;
  pending[0]?.tile.scrollIntoView({ block: "nearest", behavior: "smooth" });
  let added = false;
  for (const job of pending) {
    try {
      const source = await job.source;
      job.store();
      const report = await library.import(source.entries, job.name, source.games);
      if (!report) showMessage(`No game (MAIN.KE) found in ${job.name}.`);
      else {
        added = true;
        for (const title of report.refused) {
          showMessage(`${title} does not run in JSKINT, so it was not added.`);
        }
        for (const f of report.failed) console.warn(`Import: ${f.path}: ${f.error}`);
        if (report.failed.length > 0) {
          showMessage(
            `${report.failed.length} files of ${job.name} could not be added (see the console).`,
          );
        }
      }
    } catch (e) {
      showMessage(
        e instanceof GameBusyError
          ? `${e.game} is running in another tab. Quit it there to add it again.`
          : `${job.name} could not be added: ${errorText(e)}`,
      );
    }
    adding.delete(job.tile);
    await renderGames(); // the game in place of its tile
  }
  // Games worth keeping: ask for persistent storage. Firefox asks the user and answers only
  // once they have decided, so the games are shown first and the storage line updated then.
  if (added) void library.keep().then(renderGames);
}

const pickFolder = byId("pick-folder") as HTMLInputElement;
pickFolder.addEventListener("change", () => {
  const picked = Array.from(pickFolder.files ?? []);
  pickFolder.value = "";
  const name = picked[0]?.webkitRelativePath.split("/")[0] ?? "GAME";
  void runImport([{ name, source: folderSource(pickedFolderEntries(picked)) }]);
});

// Chromium: a real folder dialog (the file input asks to "upload" every file)
const showDirectoryPicker = window.showDirectoryPicker?.bind(window);
if (showDirectoryPicker) {
  byId("pick-folder-label").addEventListener("click", (e) => {
    e.preventDefault();
    showDirectoryPicker({ mode: "read" }).then(
      (dir) =>
        void runImport([{ name: dir.name, source: directoryEntries(dir).then(folderSource) }]),
      () => undefined, // cancelled
    );
  });
}

const pickArchive = byId("pick-archive") as HTMLInputElement;
pickArchive.addEventListener("change", () => {
  const picked = Array.from(pickArchive.files ?? []);
  pickArchive.value = "";
  void runImport(
    picked.map((f) => ({
      name: f.name,
      source: f.arrayBuffer().then((b) => archiveSource(f.name, new Uint8Array(b))),
    })),
  );
});

// drop onto the dialog's drop zone, or anywhere on the library
for (const target of [drop, libraryEl]) {
  target.addEventListener("dragover", (e) => {
    e.preventDefault();
    drop.classList.add("over");
  });
  target.addEventListener("dragleave", () => {
    drop.classList.remove("over");
  });
  target.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    drop.classList.remove("over");
    if (e.dataTransfer) void runImport(droppedSources(e.dataTransfer));
  });
}

// ---- saves and deleting -------------------------------------------------------------------

async function exportSaves(card: GameCard): Promise<void> {
  const game = card.folder;
  const zip = await library.exportSaves(game);
  if (!zip) {
    showMessage(`${card.title} has no saved data yet.`);
    return;
  }
  const d = new Date();
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  download(`${game}-saves-${date}.zip`, zip, "application/zip");
}

const pickSaves = byId("pick-saves") as HTMLInputElement;
let savesFor: GameCard | null = null;

function importSaves(card: GameCard): void {
  savesFor = card;
  pickSaves.click();
}

pickSaves.addEventListener("change", () => {
  const file = pickSaves.files?.[0];
  pickSaves.value = "";
  const card = savesFor;
  if (!file || !card) return;
  if (!confirm(`Replace the saved data of ${card.title} with ${file.name}?`)) return;
  void (async () => {
    try {
      const n = await library.importSaves(
        card.folder,
        zipEntries(new Uint8Array(await file.arrayBuffer())),
      );
      showMessage(`${n} files restored for ${card.title}.`);
    } catch (e) {
      showMessage(
        e instanceof GameBusyError
          ? `${card.title} is running in another tab. Quit it there first.`
          : `Restoring the saves failed: ${errorText(e)}`,
      );
    }
  })();
});

const deleteDialog = byId("delete") as HTMLDialogElement;
const deleteSaves = byId("delete-saves") as HTMLInputElement;

async function deleteGame(card: GameCard): Promise<void> {
  byId("delete-text").textContent = `Delete ${card.title}?`;
  deleteSaves.checked = false;
  deleteDialog.returnValue = "";
  deleteDialog.showModal();
  await new Promise((resolve) => {
    deleteDialog.addEventListener("close", resolve, { once: true });
  });
  if (deleteDialog.returnValue !== "delete") return;
  try {
    await library.deleteGame(card.folder, deleteSaves.checked);
  } catch (e) {
    showMessage(
      e instanceof GameBusyError
        ? `${card.title} is running in another tab.`
        : `Delete failed: ${errorText(e)}`,
    );
  }
  await renderGames();
}

// ---- running a game -----------------------------------------------------------------------

let releaseGame = (): void => undefined;
/** The ended game's lock goes once its last saves are stored (another tab may start it). */
let releasing = Promise.resolve();

function ended(end: ProgramEnd): void {
  session?.display.remove();
  session = null;
  const release = releaseGame;
  releaseGame = () => undefined;
  releasing = library
    .flush()
    .catch((e: unknown) => {
      library.onStorageError(e);
    })
    .finally(release);
  leaveGameEntry();
  windowEl.hidden = true;
  libraryEl.hidden = false;
  fullscreenButton.hidden = quitButton.hidden = true;
  touchRight.hidden = touchKeys.hidden = true;
  helpButton.hidden = aboutButton.hidden = false;
  document.title = "JSKINT";
  if (document.fullscreenElement) void document.exitFullscreen();
  if (end.reason === "crash") {
    console.error(end.error);
    const detail =
      end.error instanceof Error ? `${end.error.name}: ${end.error.message}` : String(end.error);
    showMessage(`The program crashed.\n\n${detail}`);
  } else if (end.reason === "unsupported") {
    const hex = end.opcode.toString(16).toUpperCase().padStart(4, "0");
    showMessage(
      `This game uses an instruction that JSKINT does not support (0x${hex}), so it was stopped.`,
    );
  }
  status.textContent = "";
  void renderGames();
}

let starting = false;

async function start(card: GameCard): Promise<void> {
  if (session || starting) return; // e.g. a double click
  starting = true;
  try {
    await startGame(card);
  } finally {
    starting = false;
  }
}

async function startGame(card: GameCard): Promise<void> {
  const game = card.folder;
  audio.unlock(); // inside the click: browsers only start audio from a user gesture
  status.textContent = `${card.title}: loading…`;
  let lock: { release: () => void } | null;
  try {
    await releasing; // the game just quit here: its lock goes once its saves are stored
    lock = await library.openGame(game);
  } catch (e) {
    status.textContent = "";
    leaveGameEntry();
    showMessage(`${card.title} could not be loaded: ${errorText(e)}`);
    return;
  }
  if (!lock) {
    status.textContent = "";
    leaveGameEntry();
    showMessage(`${card.title} is already running in another tab.`);
    return;
  }
  releaseGame = lock.release;
  sessionGame = game;
  enterGameEntry(game);
  libraryEl.hidden = true;
  windowEl.hidden = false;
  fullscreenButton.hidden = quitButton.hidden = false;
  touchRight.hidden = touchKeys.hidden = !touchOnly;
  touchRight.setAttribute("aria-pressed", "false");
  helpButton.hidden = aboutButton.hidden = true;
  try {
    session = new GameSession({
      container: windowEl,
      install: library.install.fs,
      userData: library.appData.fs,
      game,
      audio,
      systemMessage: showMessage,
      onEnd: ended,
      warn: (m) => {
        console.warn(m);
      },
      onProgress: (done, total) => {
        status.textContent = `${card.title}: loading images ${done}/${total}`;
      },
      onTitle: (title) => void library.learnTitle(game, title),
    });
  } catch (error) {
    ended({ reason: "crash", error });
    return;
  }
  await session.run();
  status.textContent = card.title;
}

// ---- links to games, and the browser's history --------------------------------------------
//
// A running game has a history entry of its own (the page's address with ?play=<folder>), so
// Back returns to the library: like Quit, it asks the game to close, which it may refuse.
// A link to a game (bookmark, shortcut) offers it with one click to start: browsers let a page
// play sound only after a click or key press.

/** The game the current history entry is for, or null for the library's. */
function entryGame(): string | null {
  const state: unknown = history.state;
  return typeof state === "object" && state !== null && "play" in state ? String(state.play) : null;
}

/** popstate events still to come from our own history.back() calls. */
let ownPops = 0;

/** Makes the current history entry the game's, so that Back leaves the game. */
function enterGameEntry(folder: string): void {
  if (entryGame() === folder) return;
  history.pushState({ play: folder }, "", gameLink(location.href, folder));
}

/** Goes back to the library's history entry if the current one is a game's. */
function leaveGameEntry(): void {
  if (entryGame() === null) return;
  ownPops++;
  history.back();
}

window.addEventListener("popstate", () => {
  if (ownPops > 0) {
    ownPops--;
    return;
  }
  const folder = entryGame();
  if (session) {
    if (folder === sessionGame) return;
    // Back (or Forward) while a game runs: stay on its entry until it has really ended
    history.pushState({ play: sessionGame }, "", gameLink(location.href, sessionGame));
    session.close();
    return;
  }
  if (launchDialog.open) launchDialog.close("back");
  if (folder !== null) void offerGame(folder);
});

const launchDialog = byId("launch") as HTMLDialogElement;
let launchCard: GameCard | null = null;
byId("launch-hint").textContent = `${touchOnly ? "Tap" : "Click"} anywhere to play`;

/** Offers the game a link asked for (it is in the current history entry). */
async function offerGame(folder: string): Promise<void> {
  await rendering;
  const card = findGame(await library.cards(), folder);
  // Back or Forward meanwhile: the entry is no longer this game's
  if (entryGame() !== folder || launchDialog.open || session) return;
  if (!card) {
    leaveGameEntry();
    showMessage(
      `There is no game "${folder}" in this browser's library. Links to games work only in ` +
        "the browser the game was added to.",
    );
    return;
  }
  // the entry names the folder as the library spells it
  history.replaceState({ play: card.folder }, "", gameLink(location.href, card.folder));
  launchCard = card;
  const icon = document.createElement("div");
  icon.className = "launch-icon";
  icon.append(tileIcon(card));
  const title = document.createElement("span");
  title.textContent = card.title;
  byId("launch-game").replaceChildren(icon, title);
  launchDialog.returnValue = "";
  launchDialog.showModal();
  launchDialog.focus(); // not ✕: Enter and Space start the game
}

/** Starts the offered game: inside the click or key press, which lets it play sound. */
function launch(): void {
  audio.unlock();
  launchDialog.close("play");
}

// a click anywhere starts the game, except on ✕ (back to the library)
launchDialog.addEventListener("click", (e) => {
  if (e.target instanceof Element && e.target.closest("#launch-close")) {
    launchDialog.close("library");
  } else {
    launch();
  }
});
launchDialog.addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target === launchDialog && !e.repeat) {
    e.preventDefault();
    launch();
  }
});
launchDialog.addEventListener("close", () => {
  const card = launchCard;
  launchCard = null;
  if (launchDialog.returnValue === "play" && card) void start(card);
  else if (launchDialog.returnValue !== "back") leaveGameEntry(); // ✕ or Escape
});

async function copyLink(card: GameCard): Promise<void> {
  const link = gameLink(libraryLink(location.href), card.folder);
  const note = "It opens the game in this browser, where it was added.";
  try {
    await navigator.clipboard.writeText(link);
    showMessage(`Link to ${card.title} copied:\n${link}\n\n${note}`);
  } catch {
    showMessage(`Link to ${card.title}:\n${link}\n\n${note}`);
  }
}

fullscreenButton.addEventListener("click", () => {
  void windowEl.requestFullscreen().then(() => session?.display.canvas.focus());
});

quitButton.addEventListener("click", () => {
  session?.close();
  session?.display.canvas.focus();
});

// The touch buttons take no focus: the game (or its on-screen keyboard) keeps it.
for (const b of [touchRight, touchKeys]) {
  for (const type of ["pointerdown", "mousedown"]) {
    b.addEventListener(type, (e) => {
      e.preventDefault();
    });
  }
}
touchRight.addEventListener("click", () => {
  if (!session) return;
  const on = touchRight.getAttribute("aria-pressed") !== "true";
  touchRight.setAttribute("aria-pressed", String(on));
  session.rightClicks = on;
});
touchKeys.addEventListener("click", () => {
  session?.toggleKeyboard();
});

let leaving = false; // the user already agreed to end the game

window.addEventListener("beforeunload", (e) => {
  if (session && !leaving) e.preventDefault();
});
// write what the game saved before the page goes (best effort: the page may not wait)
const flushQuietly = (): void => {
  library.flush().catch((e: unknown) => {
    console.error(e); // the delayed writes report it
  });
};
window.addEventListener("pagehide", flushQuietly);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) flushQuietly();
});

// ---- help, about, and a note for touch devices -------------------------------------------

/** The version or build of JSKINT, and its date (vite.config.ts). */
declare const __JSKINT_BUILD__: string;

const aboutDialog = byId("about") as HTMLDialogElement;
if (!pwaSupport) byId("help-pwa").remove();
byId("about-build").textContent = __JSKINT_BUILD__;
helpButton.addEventListener("click", () => {
  helpDialog.showModal();
});
aboutButton.addEventListener("click", () => {
  aboutDialog.showModal();
});

// The games need a mouse (right button) and a keyboard: devices with neither get a note.
const MOBILE_NOTE = "jskint.mobile-note";
const storedNote = (): string | null => {
  try {
    return localStorage.getItem(MOBILE_NOTE);
  } catch {
    return null;
  }
};
if (touchOnly && storedNote() !== "dismissed") {
  const note = byId("mobile") as HTMLDialogElement;
  note.addEventListener("close", () => {
    if (!(byId("mobile-dismiss") as HTMLInputElement).checked) return;
    try {
      localStorage.setItem(MOBILE_NOTE, "dismissed");
    } catch {
      // not stored: the note comes again
    }
  });
  note.showModal();
}

// ---- a new version (service worker) ------------------------------------------------------

const updateBanner = byId("update");
registerServiceWorker((applyUpdate) => {
  updateBanner.hidden = false;
  byId("update-reload").onclick = () => {
    if (session && !confirm("Reloading ends the running game. Reload now?")) return;
    leaving = true;
    applyUpdate();
  };
});

await renderGames();

// opened by a link to a game: the library's entry first, so that Back returns to it
const linked = linkedGame(location.href);
if (linked !== null) {
  history.replaceState(null, "", libraryLink(location.href));
  history.pushState({ play: linked }, "", gameLink(location.href, linked));
  void offerGame(linked);
}
