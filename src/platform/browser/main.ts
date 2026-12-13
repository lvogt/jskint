// The page: the game library (import, play, saves, files) and the running game.
import type { ProgramEnd } from "../../core/program/program.ts";
import type { ImportEntry } from "../../core/vfs/install.ts";
import { BrowserAudio } from "./audio.ts";
import { download, FileBrowser } from "./file-browser.ts";
import { directoryEntries, droppedEntries, pickedFolderEntries, zipEntries } from "./import.ts";
import { GameBusyError, Library } from "./library.ts";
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
const storageInfo = byId("storage");
const windowEl = byId("window");
const fullscreenButton = byId("fullscreen") as HTMLButtonElement;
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

// ---- library ------------------------------------------------------------------------------

const button = (label: string, onClick: () => void, title = ""): HTMLButtonElement => {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.title = title;
  b.addEventListener("click", onClick);
  return b;
};

let rendering = Promise.resolve();

function renderGames(): Promise<void> {
  rendering = rendering.then(async () => {
    const games = await library.games();
    gamesList.replaceChildren(
      ...games.map((game) => {
        const li = document.createElement("li");
        const name = document.createElement("strong");
        name.textContent = game;
        const play = button("Play", () => void start(game));
        play.className = "primary";
        li.append(
          name,
          play,
          button("Files", () => void files.open([game]), "Browse the game's files"),
          button("Export saves", () => void exportSaves(game), "Download the saved data as a zip"),
          button(
            "Import saves",
            () => {
              importSaves(game);
            },
            "Replace the saved data from a zip",
          ),
          button("Delete", () => void deleteGame(game)),
        );
        return li;
      }),
    );
    if (games.length === 0) {
      const li = document.createElement("li");
      li.textContent = "No games yet.";
      gamesList.append(li);
    }
    const estimate = await navigator.storage.estimate().catch(() => null);
    const used =
      estimate?.usage === undefined ? "" : `${(estimate.usage / 1048576).toFixed(0)} MB stored`;
    storageInfo.textContent = library.persistent
      ? used
      : "This browser cannot store files: imported games are lost when the page closes.";
  });
  return rendering;
}

library.onChange = () => void renderGames();

byId("browse-files").addEventListener("click", () => void files.open([]));

async function runImport(jobs: { name: string; entries: Promise<ImportEntry[]> }[]): Promise<void> {
  status.textContent = "Importing…";
  for (const job of jobs) {
    try {
      const report = await library.import(await job.entries, job.name);
      if (!report) showMessage(`No game (MAIN.KE) found in ${job.name}.`);
      else {
        for (const f of report.failed) console.warn(`Import: ${f.path}: ${f.error}`);
        if (report.failed.length > 0) {
          showMessage(
            `${report.failed.length} files of ${job.name} could not be imported (see the console).`,
          );
        }
      }
    } catch (e) {
      showMessage(
        e instanceof GameBusyError
          ? `${e.game} is running in another tab. Quit it there to import it again.`
          : `Import of ${job.name} failed: ${errorText(e)}`,
      );
    }
  }
  status.textContent = "";
  await renderGames();
}

const pickFolder = byId("pick-folder") as HTMLInputElement;
pickFolder.addEventListener("change", () => {
  const picked = Array.from(pickFolder.files ?? []);
  pickFolder.value = "";
  const name = picked[0]?.webkitRelativePath.split("/")[0] ?? "GAME";
  void runImport([{ name, entries: Promise.resolve(pickedFolderEntries(picked)) }]);
});

// Chromium: a real folder dialog (the file input asks to "upload" every file)
const showDirectoryPicker = window.showDirectoryPicker?.bind(window);
if (showDirectoryPicker) {
  byId("pick-folder-label").addEventListener("click", (e) => {
    e.preventDefault();
    showDirectoryPicker({ mode: "read" }).then(
      (dir) => void runImport([{ name: dir.name, entries: directoryEntries(dir) }]),
      () => undefined, // cancelled
    );
  });
}

const pickZip = byId("pick-zip") as HTMLInputElement;
pickZip.addEventListener("change", () => {
  const picked = Array.from(pickZip.files ?? []);
  pickZip.value = "";
  void runImport(
    picked.map((f) => ({
      name: f.name,
      entries: f.arrayBuffer().then((b) => zipEntries(new Uint8Array(b))),
    })),
  );
});

drop.addEventListener("dragover", (e) => {
  e.preventDefault();
  drop.classList.add("over");
});
drop.addEventListener("dragleave", () => {
  drop.classList.remove("over");
});
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  if (!e.dataTransfer) return;
  const names = Array.from(e.dataTransfer.items, (i) => i.getAsFile()?.name ?? "GAME");
  const jobs = droppedEntries(e.dataTransfer).map((entries, i) => ({
    name: names[i] ?? "GAME",
    entries,
  }));
  void runImport(jobs);
});

async function exportSaves(game: string): Promise<void> {
  const zip = await library.exportSaves(game);
  if (!zip) {
    showMessage(`${game} has no saved data yet.`);
    return;
  }
  const d = new Date();
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  download(`${game}-saves-${date}.zip`, zip, "application/zip");
}

const pickSaves = byId("pick-saves") as HTMLInputElement;
let savesFor = "";

function importSaves(game: string): void {
  savesFor = game;
  pickSaves.click();
}

pickSaves.addEventListener("change", () => {
  const file = pickSaves.files?.[0];
  pickSaves.value = "";
  const game = savesFor;
  if (!file) return;
  if (!confirm(`Replace the saved data of ${game} with ${file.name}?`)) return;
  void (async () => {
    try {
      const n = await library.importSaves(
        game,
        zipEntries(new Uint8Array(await file.arrayBuffer())),
      );
      showMessage(`${n} files restored for ${game}.`);
    } catch (e) {
      showMessage(
        e instanceof GameBusyError
          ? `${game} is running in another tab. Quit it there first.`
          : `Restoring the saves failed: ${errorText(e)}`,
      );
    }
  })();
});

async function deleteGame(game: string): Promise<void> {
  if (!confirm(`Delete ${game}?`)) return;
  const saves = confirm(`Also delete the saved data of ${game}? (Cancel keeps it.)`);
  try {
    await library.deleteGame(game, saves);
  } catch (e) {
    showMessage(
      e instanceof GameBusyError
        ? `${game} is running in another tab.`
        : `Delete failed: ${errorText(e)}`,
    );
  }
  await renderGames();
}

// ---- running a game -----------------------------------------------------------------------

let releaseGame = (): void => undefined;

function ended(end: ProgramEnd): void {
  session?.display.remove();
  session = null;
  releaseGame();
  void library.flush();
  windowEl.hidden = true;
  libraryEl.hidden = false;
  fullscreenButton.hidden = quitButton.hidden = true;
  document.title = "JSKINT";
  if (document.fullscreenElement) void document.exitFullscreen();
  if (end.reason === "crash") {
    console.error(end.error);
    const detail =
      end.error instanceof Error ? `${end.error.name}: ${end.error.message}` : String(end.error);
    showMessage(`The program crashed.\n\n${detail}`);
  }
  status.textContent = "";
  void renderGames();
}

async function start(game: string): Promise<void> {
  if (session) return;
  audio.unlock(); // inside the click: browsers only start audio from a user gesture
  status.textContent = `${game}: loading…`;
  let lock: { release: () => void } | null;
  try {
    lock = await library.openGame(game);
  } catch (e) {
    status.textContent = "";
    showMessage(`${game} could not be loaded: ${errorText(e)}`);
    return;
  }
  if (!lock) {
    status.textContent = "";
    showMessage(`${game} is already running in another tab.`);
    return;
  }
  releaseGame = lock.release;
  libraryEl.hidden = true;
  windowEl.hidden = false;
  fullscreenButton.hidden = quitButton.hidden = false;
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
      status.textContent = `${game}: loading images ${done}/${total}`;
    },
  });
  await session.run();
  status.textContent = game;
}

fullscreenButton.addEventListener("click", () => {
  void windowEl.requestFullscreen().then(() => session?.display.canvas.focus());
});

quitButton.addEventListener("click", () => {
  session?.close();
  session?.display.canvas.focus();
});

window.addEventListener("beforeunload", (e) => {
  if (session) e.preventDefault();
});
// write what the game saved before the page goes (best effort: the page may not wait)
window.addEventListener("pagehide", () => void library.flush());
document.addEventListener("visibilitychange", () => {
  if (document.hidden) void library.flush();
});

await renderGames();
