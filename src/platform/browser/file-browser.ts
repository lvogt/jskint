import { listOverlay, type OverlayEntry } from "../../core/vfs/overlay.ts";
import { nameKey } from "../../core/vfs/path.ts";
import { GameBusyError, type Library } from "./library.ts";

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

const formatSize = (n: number): string =>
  n < 1024
    ? `${n} B`
    : n < 1024 * 1024
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1048576).toFixed(1)} MB`;

const formatTime = (seconds: number): string =>
  seconds > 0 ? new Date(seconds * 1000).toLocaleString() : "";

/** Offers a file's contents as a download. */
export function download(name: string, data: Uint8Array, type = "application/octet-stream"): void {
  const url = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type }));
  el("a", { href: url, download: name }).click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 10_000);
}

/**
 * The file browser: the EKS folder as games see it (installed files with the player's
 * AppData copies over them). Files can be downloaded, AppData copies and installed files
 * deleted, and files uploaded into AppData (where KINT looks first).
 */
export class FileBrowser {
  private readonly dialog: HTMLDialogElement;
  private readonly library: Library;
  private readonly showMessage: (text: string) => void;
  private readonly crumbs = el("nav", { className: "crumbs" });
  private readonly rows = el("tbody");
  private readonly upload = el("input", { type: "file", multiple: true, hidden: true });
  private readonly uploadButton = el(
    "label",
    { className: "button" },
    "Upload files…",
    this.upload,
  );
  private path: string[] = [];

  constructor(dialog: HTMLDialogElement, library: Library, showMessage: (text: string) => void) {
    this.dialog = dialog;
    this.library = library;
    this.showMessage = showMessage;
    const close = el("button", { type: "button", textContent: "Close" });
    close.addEventListener("click", () => {
      dialog.close();
    });
    this.upload.addEventListener("change", () => {
      const files = Array.from(this.upload.files ?? []);
      this.upload.value = "";
      void this.act(() => this.uploadFiles(files));
    });
    const head = el(
      "tr",
      {},
      el("th", { textContent: "Name" }),
      el("th", { textContent: "Size" }),
      el("th", { textContent: "Modified" }),
      el("th", { textContent: "Copies" }),
      el("th"),
    );
    dialog.replaceChildren(
      el("header", {}, this.crumbs),
      el("div", { className: "files" }, el("table", {}, el("thead", {}, head), this.rows)),
      el("footer", {}, this.uploadButton, el("span", { className: "spacer" }), close),
    );
  }

  /** Shows a folder ("" segments: the EKS folder). */
  async open(path: string[] = []): Promise<void> {
    this.path = path;
    if (!this.dialog.open) this.dialog.showModal();
    await this.render();
  }

  private async render(): Promise<void> {
    const top = this.path[0];
    if (top !== undefined) {
      await this.library.install.load(top);
      await this.library.appData.load(top);
    }
    this.renderCrumbs();
    this.uploadButton.hidden = top === undefined;
    const entries = top === undefined ? await this.rootEntries() : this.folderEntries();
    if (entries === null) {
      await this.open(this.path.slice(0, -1)); // the folder went away
      return;
    }
    this.rows.replaceChildren(
      ...entries.map((e) => this.row(e)),
      ...(entries.length === 0
        ? [el("tr", {}, el("td", { colSpan: 5, textContent: "(empty)" }))]
        : []),
    );
  }

  private renderCrumbs(): void {
    const parts: (Node | string)[] = [];
    const link = (label: string, path: string[]): HTMLButtonElement => {
      const b = el("button", { type: "button", className: "link", textContent: label });
      b.addEventListener("click", () => {
        void this.open(path);
      });
      return b;
    };
    parts.push(link("EKS", []));
    this.path.forEach((name, i) => {
      parts.push(" / ", link(name, this.path.slice(0, i + 1)));
    });
    this.crumbs.replaceChildren(...parts);
  }

  /** The top-level folders (not loaded: names only). */
  private async rootEntries(): Promise<Row[]> {
    const names = new Map<string, Row>();
    for (const name of await this.library.install.folders()) {
      names.set(nameKey(name), { name, kind: "dir", program: true, appData: false });
    }
    for (const name of await this.library.appData.folders()) {
      const row = names.get(nameKey(name));
      if (row) row.appData = true;
      else names.set(nameKey(name), { name, kind: "dir", program: false, appData: true });
    }
    return [...names.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  private folderEntries(): Row[] | null {
    const entries = listOverlay(this.library.install.fs, this.library.appData.fs, this.path);
    return (
      entries?.map((e: OverlayEntry) => ({
        name: e.name,
        kind: e.effective.kind,
        size: e.effective.size,
        mtime: e.effective.mtime,
        program: e.program !== undefined,
        appData: e.appData !== undefined,
      })) ?? null
    );
  }

  private row(e: Row): HTMLTableRowElement {
    const path = [...this.path, e.name];
    const name =
      e.kind === "dir"
        ? el("button", { type: "button", className: "link", textContent: `${e.name}/` })
        : el("span", { textContent: e.name });
    if (e.kind === "dir") {
      name.addEventListener("click", () => {
        void this.open(path);
      });
    }
    const copies = el("td");
    if (e.program) copies.append(el("span", { className: "badge", textContent: "installed" }));
    if (e.appData) copies.append(el("span", { className: "badge saved", textContent: "saved" }));
    const actions = el("td", { className: "actions" });
    const button = (label: string, title: string, fn: () => Promise<void>): void => {
      const b = el("button", { type: "button", textContent: label, title });
      b.addEventListener("click", () => {
        void this.act(fn);
      });
      actions.append(b);
    };
    if (e.kind === "file") {
      button("Download", "Download the file the game sees", () => {
        this.download(path);
        return Promise.resolve();
      });
    }
    if (e.appData) {
      button(
        "Delete saved",
        e.program
          ? "Delete the AppData copy (back to the installed version)"
          : "Delete it from AppData",
        () => this.remove(path, "appData", e.kind),
      );
    }
    if (e.program) {
      button("Delete installed", "Delete the installed copy", () =>
        this.remove(path, "install", e.kind),
      );
    }
    return el(
      "tr",
      {},
      el("td", {}, name),
      el("td", { textContent: e.kind === "file" ? formatSize(e.size ?? 0) : "" }),
      // folders have no stored time (OPFS keeps none)
      el("td", { textContent: e.kind === "file" ? formatTime(e.mtime ?? 0) : "" }),
      copies,
      actions,
    );
  }

  /** Runs a change, reporting a busy game or an error, then shows the folder again. */
  private async act(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (e) {
      this.showMessage(
        e instanceof GameBusyError
          ? `${e.game} is running in another tab. Quit it there first.`
          : `Failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    await this.render();
  }

  private download(path: string[]): void {
    const data = this.library.appData.fs.readFile(path) ?? this.library.install.fs.readFile(path);
    if (data) download(path.at(-1) ?? "file", data);
  }

  private async remove(
    path: string[],
    from: "install" | "appData",
    kind: "file" | "dir",
  ): Promise<void> {
    const where = from === "install" ? "installed" : "saved (AppData)";
    const what =
      kind === "dir"
        ? `the ${where} folder ${path.join("/")} and everything in it`
        : `the ${where} copy of ${path.join("/")}`;
    if (!confirm(`Delete ${what}?`)) return;
    const volume = from === "install" ? this.library.install : this.library.appData;
    const top = path[0] ?? "";
    await this.library.withGames([top], async () => {
      if (path.length === 1) await volume.removeFolder(top);
      else {
        volume.fs.remove(path, { recursive: true });
        await volume.flush();
      }
    });
  }

  private async uploadFiles(files: File[]): Promise<void> {
    const top = this.path[0];
    if (top === undefined || files.length === 0) return;
    const fs = this.library.appData.fs;
    const existing = files.filter((f) => fs.stat([...this.path, f.name])?.kind === "file");
    if (existing.length > 0 && !confirm(`Replace ${existing.map((f) => f.name).join(", ")}?`))
      return;
    const data = await Promise.all(files.map(async (f) => new Uint8Array(await f.arrayBuffer())));
    await this.library.withGames([top], async () => {
      await this.library.appData.load(top);
      files.forEach((f, i) => {
        fs.writeFile([...this.path, f.name], data[i] ?? new Uint8Array(0), {
          mtime: Math.floor(f.lastModified / 1000),
        });
      });
      await this.library.appData.flush();
    });
  }
}

interface Row {
  name: string;
  kind: "file" | "dir";
  size?: number;
  mtime?: number;
  program: boolean;
  appData: boolean;
}
