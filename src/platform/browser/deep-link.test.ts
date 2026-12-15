import { describe, expect, it } from "vitest";

import { findGame, gameLink, libraryLink, linkedGame } from "./deep-link.ts";

describe("deep links", () => {
  const page = "https://example.org/jskint/";

  it("adds and reads the game folder, keeping the page's other parameters", () => {
    expect(gameLink(page, "BAKER")).toBe("https://example.org/jskint/?play=BAKER");
    expect(gameLink(`${page}?lang=de#x`, "Sherlock 7")).toBe(
      "https://example.org/jskint/?lang=de&play=Sherlock+7",
    );
    expect(linkedGame(gameLink(page, "Sherlock 7"))).toBe("Sherlock 7");
    expect(linkedGame(`${page}?play=Watson%27s`)).toBe("Watson's");
  });

  it("finds no game in an address without one", () => {
    expect(linkedGame(page)).toBeNull();
    expect(linkedGame(`${page}?play=`)).toBeNull();
    expect(linkedGame(`${page}?play=%20`)).toBeNull();
  });

  it("returns to the library address", () => {
    expect(libraryLink(`${page}?play=BAKER`)).toBe(page);
    expect(libraryLink(`${page}?lang=de&play=BAKER#x`)).toBe(`${page}?lang=de`);
  });

  it("matches game folders without regard to case", () => {
    const games = [{ folder: "BAKER" }, { folder: "Moriarty" }];
    expect(findGame(games, "baker")).toBe(games[0]);
    expect(findGame(games, "MORIARTY")).toBe(games[1]);
    expect(findGame(games, "WATSON")).toBeUndefined();
  });
});
