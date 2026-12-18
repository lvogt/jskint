import { readFile } from "node:fs/promises";

import { expect, type JSHandle, type Locator, type Page, type TestInfo } from "@playwright/test";

import { crc32, ZipArchive } from "../src/core/vfs/zip.ts";

/** The width (px) of the tool bar Kaser's games have at the left. */
const TOOLBAR = 100;

/**
 * More changed pixels than this mean the game did something: a blinking text cursor changes
 * fewer than 200, a game's clock about 50.
 */
const CHANGED = 500;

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
   * that all is well: the picture changed (more than a cursor or clock), and nothing was reported.
   */
  async step(name: string, action: () => Promise<void>): Promise<void> {
    const before = await this.picture();
    await action();
    await this.settle();
    await this.screenshot(name);
    await this.expectFine();
    const after = await this.picture();
    expect(await changedPixels(before, after), `${name}: changed pixels`).toBeGreaterThan(CHANGED);
    await before.dispose();
    await after.dispose();
  }

  /** The most pixels that changed from one picture to the next, taken 200 ms apart for `ms`. */
  async motion(ms: number): Promise<number> {
    const start = Date.now();
    let last = await this.picture();
    let most = 0;
    while (Date.now() - start < ms) {
      await this.page.waitForTimeout(200);
      const now = await this.picture();
      most = Math.max(most, await changedPixels(last, now));
      await last.dispose();
      last = now;
    }
    await last.dispose();
    return most;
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

  /**
   * The colours of a rectangle of the game's picture, given in page coordinates, as
   * [red, green, blue] per pixel, row by row.
   */
  async pixels(x: number, y: number, width = 1, height = 1): Promise<[number, number, number][]> {
    return this.canvas.evaluate(
      (canvas: HTMLCanvasElement, r) => {
        const box = canvas.getBoundingClientRect();
        const scale = canvas.width / box.width;
        const copy = document.createElement("canvas"); // see picture()
        copy.width = canvas.width;
        copy.height = canvas.height;
        const ctx = copy.getContext("2d", { willReadFrequently: true });
        if (!ctx) return [];
        ctx.drawImage(canvas, 0, 0);
        const left = Math.round((r.x - box.left) * scale);
        const top = Math.round((r.y - box.top) * scale);
        const w = Math.max(1, Math.round(r.width * scale));
        const h = Math.max(1, Math.round(r.height * scale));
        const data = ctx.getImageData(left, top, w, h).data;
        const result: [number, number, number][] = [];
        for (let i = 0; i < data.length; i += 4)
          result.push([data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0]);
        return result;
      },
      { x, y, width, height },
    );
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

  /**
   * Clicks (one in four with the right button) and drags (a third of the actions: some games
   * are played by dragging) at places that are the same in every run.
   */
  async playAround(count: number): Promise<void> {
    const box = await this.canvas.boundingBox();
    if (!box) throw new Error("The game has no window");
    let seed = 42;
    const random = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 8) % n;
    };
    // not on the tool bar at the left: its menu has Exit
    const x = (): number => box.x + TOOLBAR + random(box.width - TOOLBAR);
    const y = (): number => box.y + random(box.height);
    const mouse = this.page.mouse;
    for (let i = 0; i < count; i++) {
      if (random(3) === 0) {
        const [x1, y1] = [x(), y()];
        const [dx, dy] = [random(301) - 150, random(301) - 150];
        await mouse.move(x1, y1);
        await mouse.down();
        await mouse.move(x1 + dx, y1 + dy, { steps: 5 });
        await mouse.up();
      } else {
        await mouse.click(x(), y(), { button: random(4) === 0 ? "right" : "left", delay: 20 });
      }
      await this.page.waitForTimeout(30);
    }
  }

  async screenshot(name: string): Promise<void> {
    const path = this.testInfo.outputPath(`${++this.shots}-${name}.png`);
    await this.page.screenshot({ path });
    await this.testInfo.attach(name, { path, contentType: "image/png" });
  }

  /**
   * Quits the game. It may ask whether to save a puzzle in progress: Enter is Yes. It refuses
   * while a dialog of its own is open (one the clicks brought up): Escape closes that.
   */
  async quit(): Promise<void> {
    const library = this.page.locator("#library");
    const back = (): Promise<boolean> =>
      library.waitFor({ timeout: 2000 }).then(
        () => true,
        () => false,
      );
    const quit = this.page.getByRole("button", { name: "Quit", exact: true });
    for (let attempt = 0; attempt < 3; attempt++) {
      await quit.hover(); // the mouse leaving the game can change its picture too
      await this.settle();
      const before = await this.picture();
      await quit.click();
      if (await back()) return;
      const after = await this.picture();
      const asks = (await changedPixels(before, after)) > CHANGED;
      await before.dispose();
      await after.dispose();
      await this.screenshot(asks ? "quit" : "quit refused");
      if (asks) {
        await this.page.keyboard.press("Enter");
        await expect(library).toBeVisible();
        return;
      }
      await this.page.keyboard.press("Escape");
      await this.settle();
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
