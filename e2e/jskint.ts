import { readFile } from "node:fs/promises";

import { expect, type JSHandle, type Locator, type Page, type TestInfo } from "@playwright/test";

import { crc32, ZipArchive } from "../src/core/vfs/zip.ts";

/** The width (px) of the tool bar Kaser's games have at the left. */
const TOOLBAR = 100;

/** How many pixels differ between two pictures (of one size, or all). */
const changedPixels = (a: JSHandle<Uint32Array>, b: JSHandle<Uint32Array>): Promise<number> =>
  a.evaluate((before, after) => {
    if (before.length !== after.length) return Math.max(before.length, after.length);
    return before.reduce((n, pixel, i) => (pixel === after[i] ? n : n + 1), 0);
  }, b);

/** The JSKINT page as a player uses it, and what went wrong in it. */
export class Jskint {
  /** Page errors, and errors and warnings on the console. */
  readonly problems: string[] = [];
  readonly canvas: Locator;
  readonly message: Locator;
  private readonly page: Page;
  private readonly testInfo: TestInfo;
  private shots = 0;

  constructor(page: Page, testInfo: TestInfo) {
    this.page = page;
    this.testInfo = testInfo;
    this.canvas = page.locator("#window canvas");
    this.message = page.locator("#message-text");
    page.on("pageerror", (e) => this.problems.push(String(e)));
    page.on("console", (m) => {
      if (m.type() !== "error" && m.type() !== "warning") return;
      if (!m.text().includes("execution of microtasks on this page was reordered"))
        this.problems.push(m.text());
    });
  }

  /** Opens the library, or reloads it. */
  async open(): Promise<void> {
    await this.page.goto("./");
    await expect(this.page.locator("#games > li, #empty:visible").first()).toBeVisible();
  }

  tile(title: string): Locator {
    return this.page.getByRole("button", { name: title, exact: true });
  }

  /** Adds a download through the "Add games" dialog. */
  async add(installer: string): Promise<void> {
    await this.page.locator("#add-first:visible, #add-games:visible").first().click();
    await this.page.locator("#pick-archive").setInputFiles(installer);
    await expect(this.page.locator("#games > .adding")).toHaveCount(0, { timeout: 60_000 });
  }

  /** Starts a game from its tile and waits for its first screen. */
  async play(title: string): Promise<void> {
    await this.tile(title).click();
    await expect(this.page.locator("#status")).toHaveText(title, { timeout: 60_000 });
    await this.settle();
  }

  /**
   * Waits until the game's picture has been still for 0.8 s (at most 5 s: some games move).
   * Small changes do not count: the text cursor blinks.
   */
  async settle(): Promise<void> {
    const start = Date.now();
    let last = await this.picture();
    let since = start;
    while (Date.now() - since < 800 && Date.now() - start < 5000) {
      await this.page.waitForTimeout(100);
      const now = await this.picture();
      if ((await changedPixels(last, now)) > 200) since = Date.now();
      await last.dispose();
      last = now;
    }
    await last.dispose();
  }

  /**
   * Does something in the game, waits for the result, keeps a screenshot of it and checks
   * that all is well: the picture changed (more than a cursor), and nothing was reported.
   */
  async step(name: string, action: () => Promise<void>): Promise<void> {
    const before = await this.picture();
    await action();
    await this.settle();
    await this.screenshot(name);
    await this.expectFine();
    const after = await this.picture();
    expect(await changedPixels(before, after), `${name}: changed pixels`).toBeGreaterThan(1000);
    await before.dispose();
    await after.dispose();
  }

  /** The pixels of the game's picture, in the page. */
  private picture(): Promise<JSHandle<Uint32Array>> {
    return this.canvas.evaluateHandle((canvas: HTMLCanvasElement) => {
      // from a copy: reading the game's own canvas would make the browser draw it differently
      const copy = document.createElement("canvas");
      copy.width = canvas.width;
      copy.height = canvas.height;
      const ctx = copy.getContext("2d", { willReadFrequently: true });
      if (!ctx || copy.width === 0 || copy.height === 0) return new Uint32Array(0);
      ctx.drawImage(canvas, 0, 0);
      return new Uint32Array(ctx.getImageData(0, 0, copy.width, copy.height).data.buffer);
    });
  }

  /** Fails if the game has ended, shows nothing, or anything was reported. */
  async expectFine(): Promise<void> {
    expect(await this.message.allTextContents(), "message box").toEqual([""]);
    expect(this.problems, "errors and warnings").toEqual([]);
    await expect(this.canvas, "the game runs").toBeVisible();
    const picture = await this.picture();
    const colours = await picture.evaluate((pixels) => new Set(pixels).size);
    // a blank window has one; a plain first dialog can have as few as five
    expect(colours, "colours on the screen").toBeGreaterThan(2);
    await picture.dispose();
  }

  /** Clicks (one in four with the right button) at places that are the same in every run. */
  async clickAround(count: number): Promise<void> {
    const box = await this.canvas.boundingBox();
    if (!box) throw new Error("The game has no window");
    let seed = 42;
    const random = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 8) % n;
    };
    for (let i = 0; i < count; i++) {
      // not on the tool bar at the left: its menu has Exit
      const x = box.x + TOOLBAR + random(box.width - TOOLBAR);
      const y = box.y + random(box.height);
      await this.page.mouse.click(x, y, { button: random(4) === 0 ? "right" : "left", delay: 20 });
      await this.page.waitForTimeout(30);
    }
  }

  async screenshot(name: string): Promise<void> {
    const path = this.testInfo.outputPath(`${++this.shots}-${name}.png`);
    await this.page.screenshot({ path });
    await this.testInfo.attach(name, { path, contentType: "image/png" });
  }

  /** Quits the game. It may ask whether to save a puzzle in progress: Enter is Yes. */
  async quit(): Promise<void> {
    const library = this.page.locator("#library");
    await this.page.getByRole("button", { name: "Quit", exact: true }).click();
    const asks = await library.waitFor({ timeout: 2000 }).then(
      () => false,
      () => true,
    );
    if (asks) {
      await this.screenshot("quit");
      await this.page.keyboard.press("Enter");
    }
    await expect(library).toBeVisible();
  }

  /** What "Export saves…" downloads: each file with its time, size and checksum. */
  async exportSaves(title: string): Promise<string[]> {
    await this.page.getByRole("button", { name: `More for ${title}`, exact: true }).click();
    const download = this.page.waitForEvent("download");
    await this.page.getByRole("button", { name: "Export saves…" }).click();
    const zip = ZipArchive.open(await readFile(await (await download).path()));
    const files: string[] = [];
    for (const e of zip.entries) {
      if (e.isDirectory) continue;
      const data = await zip.read(e);
      files.push(`${e.name} ${e.mtime} ${data.length} ${crc32(data)}`);
    }
    return files;
  }
}
