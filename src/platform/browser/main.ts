// The page: import games, pick one, run it. Files live in memory for now (no persistence).
import type { ProgramEnd } from "../../core/program/program.ts";
import type { ImportEntry } from "../../core/vfs/install.ts";
import { listGames } from "../../core/vfs/install.ts";
import { MemFS } from "../../core/vfs/memfs.ts";
import { BrowserAudio } from "./audio.ts";
import { droppedEntries, importEntries, pickedFolderEntries, zipEntries } from "./import.ts";
import { GameSession } from "./session.ts";

function byId(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el;
}

const status = byId("status");
const library = byId("library");
const gamesList = byId("games") as HTMLUListElement;
const windowEl = byId("window");
const fullscreenButton = byId("fullscreen") as HTMLButtonElement;
const quitButton = byId("quit") as HTMLButtonElement;
const drop = byId("drop");
const dialog = byId("message") as HTMLDialogElement;
const dialogText = byId("message-text");

const install = new MemFS();
const userData = new MemFS();
const audio = new BrowserAudio();
let session: GameSession | null = null;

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

function renderGames(): void {
  gamesList.replaceChildren(
    ...listGames(install).map((g) => {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = g.name;
      button.addEventListener("click", () => {
        void play(g.name);
      });
      li.append(button);
      return li;
    }),
  );
}

async function runImport(jobs: { name: string; entries: Promise<ImportEntry[]> }[]): Promise<void> {
  status.textContent = "Importing…";
  try {
    for (const job of jobs) {
      const report = await importEntries(install, await job.entries, job.name);
      if (report.games.length === 0) showMessage(`No game (MAIN.KE) found in ${job.name}.`);
      for (const f of report.failed) console.warn(`Import: ${f.path}: ${f.error}`);
    }
  } catch (error) {
    showMessage(`Import failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  status.textContent = "";
  renderGames();
}

byId("pick-folder").addEventListener("change", (e) => {
  const input = e.currentTarget as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  const name = files[0]?.webkitRelativePath.split("/")[0] ?? "GAME";
  void runImport([{ name, entries: Promise.resolve(pickedFolderEntries(files)) }]);
});

byId("pick-zip").addEventListener("change", (e) => {
  const input = e.currentTarget as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  void runImport(
    files.map((f) => ({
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

// ---- running a game -----------------------------------------------------------------------

function ended(end: ProgramEnd): void {
  session?.display.remove();
  session = null;
  windowEl.hidden = true;
  library.hidden = false;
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
}

async function play(game: string): Promise<void> {
  if (session) return;
  audio.unlock(); // inside the click: browsers only start audio from a user gesture
  library.hidden = true;
  windowEl.hidden = false;
  fullscreenButton.hidden = quitButton.hidden = false;
  status.textContent = `${game}: loading images…`;
  session = new GameSession({
    container: windowEl,
    install,
    userData,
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

renderGames();
