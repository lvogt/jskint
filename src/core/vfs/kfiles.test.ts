import { beforeEach, describe, expect, it } from "vitest";

import {
  DIR_BACKGNDS,
  DIR_GAME,
  DIR_GAME_IMG,
  DIR_IMAGES,
  DIR_LOSSY,
  DIR_MUSIC,
  DIR_NOEXT,
  DIR_SOUNDS,
  DIR_UI,
  DIR_UI_COMMON,
  O_RDBIN,
  O_WRBIN,
  O_WRBINNEW,
  SEEK_CUR,
  SEEK_END,
  SEEK_SET,
} from "../constants.ts";
import { A_ARCH, A_SUBDIR, getFileName, KFiles } from "./kfiles.ts";
import { MAX_FILE_SIZE, MemFS } from "./memfs.ts";

const enc = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
const dec = (b: Uint8Array | null): string | null => b && String.fromCharCode(...b);

let now: number;
let install: MemFS;
let userData: MemFS;
let k: KFiles;

beforeEach(() => {
  now = 2000;
  install = new MemFS({ now: () => now });
  userData = new MemFS({ now: () => now });
  install.writeFile("MUSIC/THEME.MID", enc("midi"), { mtime: 100 });
  install.writeFile("COMMONUI/DEFAULT.UI", enc("ui"), { mtime: 100 });
  install.writeFile("Baker/MAIN.KE", enc("ke"), { mtime: 100 });
  install.writeFile("Baker/BAKER.CFG", enc("installed cfg"), { mtime: 100 });
  install.writeFile("Baker/BOUNCE.WAV", enc("wav"), { mtime: 100 });
  install.writeFile("Baker/UI/BOARD.BMP", enc("bmp"), { mtime: 100 });
  install.writeFile("Baker/IMAGES/DEFAULT.BMP", enc("img"), { mtime: 100 });
  install.writeFile("Baker/IMAGES/PHOTO.JPG", enc("jpg"), { mtime: 100 });
  install.mkdir("Baker/IMAGES/SUB");
  k = new KFiles({ install, userData, game: "BAKER" });
});

function readAll(fd: number): string {
  const buf = new Uint8Array(1000);
  const n = k.read(fd, buf);
  return dec(buf.subarray(0, n)) ?? "";
}

describe("buildPath", () => {
  it.each([
    ["SAVE.DAT", DIR_GAME, "SAVE.DAT"],
    ["SUB/X.DAT", DIR_GAME, "SUB\\X.DAT"],
    ["BOARD", DIR_UI, "UI\\BOARD.BMP"],
    ["PHOTO", DIR_IMAGES | DIR_LOSSY, "IMAGES\\PHOTO.JPG"],
    ["PHOTO.PNG", DIR_IMAGES | DIR_NOEXT, "IMAGES\\PHOTO.PNG"],
    ["WOOD", DIR_BACKGNDS, "BACKGNDS\\WOOD.BMP"],
    ["THEME", DIR_MUSIC, "..\\MUSIC\\THEME.MID"],
    ["THEME", DIR_MUSIC | DIR_LOSSY, "..\\MUSIC\\THEME.MID"],
    ["BOUNCE", DIR_SOUNDS, "BOUNCE.WAV"],
    ["LOGO", DIR_GAME_IMG, "LOGO.BMP"],
    ["b_tan", DIR_UI_COMMON | DIR_LOSSY, "..\\COMMONUI\\b_tan.JPG"],
    ["x", 8, null],
    ["..\\x", DIR_GAME, null],
    ["..\\x", DIR_SOUNDS, null],
  ])("%s in folder %i -> %s", (name, folder, expected) => {
    expect(k.buildPath(name, folder)).toBe(expected);
  });

  it("GetFileName only allows paths below the game folder", () => {
    for (const bad of ["\\abs", "a..b", "a//b", "C:x"]) {
      expect(getFileName(bad)).toBeNull();
    }
    expect(getFileName("/x/y")).toBe("\\x\\y");
  });
});

describe("open for reading", () => {
  it("reads program files from every folder, case-insensitively", () => {
    expect(readAll(k.open("main.ke", O_RDBIN, DIR_GAME))).toBe("ke");
    expect(readAll(k.open("board", O_RDBIN, DIR_UI))).toBe("bmp");
    expect(readAll(k.open("photo", O_RDBIN, DIR_IMAGES | DIR_LOSSY))).toBe("jpg");
    expect(readAll(k.open("theme", O_RDBIN, DIR_MUSIC))).toBe("midi");
    expect(readAll(k.open("default.ui", O_RDBIN, DIR_UI_COMMON | DIR_NOEXT))).toBe("ui");
    expect(readAll(k.open("bounce", O_RDBIN, DIR_SOUNDS))).toBe("wav");
  });

  it("prefers the AppData copy and never opens folders or missing files", () => {
    userData.writeFile("BAKER/BAKER.CFG", enc("user cfg"));
    expect(readAll(k.open("baker.cfg", O_RDBIN, DIR_GAME))).toBe("user cfg");
    // A folder in AppData does not hide the program file when reading.
    userData.mkdir("BAKER/MAIN.KE");
    expect(readAll(k.open("MAIN.KE", O_RDBIN, DIR_GAME))).toBe("ke");
    expect(k.open("IMAGES", O_RDBIN, DIR_GAME)).toBe(-1);
    expect(k.open("missing", O_RDBIN, DIR_GAME)).toBe(-1);
    expect(k.open("*.KE", O_RDBIN, DIR_GAME)).toBe(-1);
    expect(k.open("x", O_RDBIN, 9)).toBe(-1);
  });

  it("refuses writes on read-only handles", () => {
    const fd = k.open("MAIN.KE", O_RDBIN, DIR_GAME);
    expect(k.write(fd, enc("x"))).toBe(-1);
    expect(dec(install.readFile("Baker/MAIN.KE"))).toBe("ke");
  });

  it("hands out the lowest free descriptor from 3", () => {
    const a = k.open("MAIN.KE", O_RDBIN, DIR_GAME);
    const b = k.open("MAIN.KE", O_RDBIN, DIR_GAME);
    expect([a, b]).toEqual([3, 4]);
    k.close(a);
    expect(k.open("MAIN.KE", O_RDBIN, DIR_GAME)).toBe(3);
    expect(k.openCount).toBe(2);
  });
});

describe("open for writing", () => {
  it("copies a program file to AppData first (keeping its time) and writes there", () => {
    const fd = k.open("baker.cfg", O_WRBIN, DIR_GAME);
    expect(fd).toBe(3);
    expect(userData.stat("BAKER/baker.cfg")?.mtime).toBe(100);
    expect(readAll(fd)).toBe("installed cfg");
    now = 3000;
    expect(k.seek(fd, 0, SEEK_SET)).toBe(0);
    expect(k.write(fd, enc("USER"))).toBe(4);
    k.close(fd);
    expect(dec(userData.readFile("BAKER/BAKER.CFG"))).toBe("USERalled cfg");
    expect(userData.stat("BAKER/BAKER.CFG")?.mtime).toBe(3000);
    expect(dec(install.readFile("Baker/BAKER.CFG"))).toBe("installed cfg");
  });

  it("copies with the DIR_GAME path like KCopyFile, so other folders are not copied", () => {
    expect(k.open("BOARD", O_WRBIN, DIR_UI)).toBe(-1);
    expect(userData.stat("BAKER/UI")?.kind).toBe("dir");
    expect(userData.stat("BAKER/UI/BOARD.BMP")).toBeNull();
    // ...unless a same-named file exists in the game folder.
    install.writeFile("Baker/BOARD", enc("game folder file"), { mtime: 100 });
    const fd = k.open("BOARD", O_WRBIN, DIR_UI);
    expect(readAll(fd)).toBe("game folder file");
  });

  it("O_WRBINNEW creates or truncates; O_WRBIN needs an existing file", () => {
    expect(k.open("NEW.SAV", O_WRBIN, DIR_GAME)).toBe(-1);
    const fd = k.open("saves/NEW.SAV", O_WRBINNEW, DIR_GAME);
    expect(k.write(fd, enc("12345"))).toBe(5);
    k.close(fd);
    expect(userData.stat("BAKER/saves/NEW.SAV")?.size).toBe(5);
    const again = k.open("SAVES/new.sav", O_WRBINNEW, DIR_GAME);
    expect(k.stat("saves/new.sav", DIR_GAME)?.size).toBe(0);
    k.close(again);
    expect(userData.list("BAKER/saves")?.map((e) => e.name)).toEqual(["NEW.SAV"]);
  });

  it("honours the CRT access, append and exclusive bits", () => {
    const O_WRONLY = 0x8001;
    const O_APPEND = 0x0008;
    const O_EXCL = 0x0400;
    const w = k.open("log.txt", O_WRONLY | 0x0100, DIR_GAME);
    expect(k.write(w, enc("ab"))).toBe(2);
    expect(k.read(w, new Uint8Array(4))).toBe(-1);
    k.close(w);
    const a = k.open("log.txt", O_WRBIN | O_APPEND, DIR_GAME);
    k.seek(a, 0, SEEK_SET);
    k.write(a, enc("cd"));
    k.close(a);
    expect(dec(userData.readFile("BAKER/log.txt"))).toBe("abcd");
    expect(k.open("log.txt", O_WRBINNEW | O_EXCL, DIR_GAME)).toBe(-1);
    expect(k.open("log.txt", 0x8003, DIR_GAME)).toBe(-1);
  });

  it("fails on folders and names the game cannot use", () => {
    userData.mkdir("BAKER/SAVES");
    expect(k.open("saves", O_WRBINNEW, DIR_GAME)).toBe(-1);
    // Like Kopen, a program folder does not stop the game creating an AppData file.
    expect(k.open("IMAGES", O_WRBINNEW, DIR_GAME)).toBe(3);
    expect(k.open("a*b", O_WRBINNEW, DIR_GAME)).toBe(-1);
    expect(k.open("..\\..\\x", O_WRBINNEW, DIR_UI)).toBe(-1);
  });

  it("notifies user-data subscribers of game writes (for persistence)", () => {
    const paths: string[] = [];
    userData.subscribe((c) => paths.push(`${c.op} ${c.path}`));
    const fd = k.open("S.SAV", O_WRBINNEW, DIR_GAME);
    k.write(fd, enc("x"));
    expect(paths).toEqual(["create Baker/S.SAV", "update Baker/S.SAV"]);
  });
});

describe("seek, read, write, eof", () => {
  it("follows _lseek/_read/_write/_eof", () => {
    const fd = k.open("F", O_WRBINNEW, DIR_GAME);
    expect(k.eof(fd)).toBe(1);
    k.write(fd, enc("hello"));
    expect(k.seek(fd, -2, SEEK_CUR)).toBe(3);
    expect(k.eof(fd)).toBe(0);
    expect(readAll(fd)).toBe("lo");
    expect(k.eof(fd)).toBe(1);
    expect(k.seek(fd, 0xfffffffe, SEEK_END)).toBe(3); // offset is a signed 32-bit value
    expect(k.seek(fd, -10, SEEK_SET)).toBe(-1);
    expect(k.seek(fd, 0, 3)).toBe(-1);
    expect(k.seek(fd, 8, SEEK_SET)).toBe(8);
    expect(k.eof(fd)).toBe(0); // _eof is 1 only exactly at the end, not past it
    expect(k.read(fd, new Uint8Array(4))).toBe(0);
    k.write(fd, enc("!"));
    expect(Array.from(userData.readFile("BAKER/F") ?? [])).toEqual([
      104, 101, 108, 108, 111, 0, 0, 0, 33,
    ]);
    expect(k.write(fd, new Uint8Array(0))).toBe(0);
    k.close(fd);
    for (const bad of [fd, 99]) {
      expect(k.read(bad, new Uint8Array(1))).toBe(-1);
      expect(k.write(bad, enc("x"))).toBe(-1);
      expect(k.seek(bad, 0, SEEK_SET)).toBe(-1);
      expect(k.eof(bad)).toBe(-1);
    }
    k.close(99);
  });

  it("fails a write that would grow a file beyond MAX_FILE_SIZE, like a full disk", () => {
    const fd = k.open("F", O_WRBINNEW, DIR_GAME);
    k.write(fd, enc("abc"));
    expect(k.seek(fd, 0x7ffffff0, SEEK_SET)).toBe(0x7ffffff0);
    expect(k.write(fd, enc("x"))).toBe(-1);
    expect(k.seek(fd, 0, SEEK_CUR)).toBe(0x7ffffff0); // position unchanged
    expect(k.seek(fd, MAX_FILE_SIZE - 1, SEEK_SET)).toBe(MAX_FILE_SIZE - 1);
    expect(k.write(fd, enc("yz"))).toBe(-1);
    expect(k.write(fd, enc("y"))).toBe(1); // exactly MAX_FILE_SIZE is allowed
    k.seek(fd, 1, SEEK_SET);
    expect(k.write(fd, enc("B"))).toBe(1); // overwriting inside a full-size file still works
    k.close(fd);
    expect(userData.readFile("BAKER/F")?.length).toBe(MAX_FILE_SIZE);
  });
});

describe("stat", () => {
  it("reports size and time, AppData first, and fails for folders", () => {
    expect(k.stat("BOUNCE", DIR_SOUNDS)).toEqual({ size: 3, mtime: 100, type: 1 });
    userData.writeFile("BAKER/BOUNCE.WAV", enc("user wav"), { mtime: 500 });
    expect(k.stat("bounce", DIR_SOUNDS)).toEqual({ size: 8, mtime: 500, type: 1 });
    expect(k.stat("IMAGES", DIR_GAME)).toBeNull();
    expect(k.stat("missing", DIR_GAME)).toBeNull();
    // An AppData folder of the same name hides the program file (_stat finds it first).
    userData.mkdir("BAKER/MAIN.KE");
    expect(k.stat("MAIN.KE", DIR_GAME)).toBeNull();
  });
});

describe("findFirst / findNext", () => {
  function findAll(spec: string, folder: number): string[] {
    const out: string[] = [];
    for (let f = k.findFirst(spec, folder); f; f = k.findNext()) {
      out.push(`${f.name}:${f.attrib.toString(16)}:${f.layer}`);
    }
    return out;
  }

  it("lists AppData first, once per name, stripping extensions outside DIR_GAME", () => {
    userData.writeFile("BAKER/IMAGES/DEFAULT.BMP", enc("u"));
    userData.writeFile("BAKER/IMAGES/MINE.BMP", enc("u"));
    expect(findAll("*", DIR_IMAGES)).toEqual([
      `DEFAULT:${A_ARCH.toString(16)}:appData`,
      "MINE:20:appData",
    ]);
    expect(findAll("*", DIR_IMAGES | DIR_LOSSY)).toEqual(["PHOTO:20:program"]);
    expect(findAll("*", DIR_IMAGES | DIR_NOEXT)).toEqual([
      ".:10:appData",
      "..:10:appData",
      "DEFAULT.BMP:20:appData",
      "MINE.BMP:20:appData",
      "PHOTO.JPG:20:program",
      `SUB:${A_SUBDIR.toString(16)}:program`,
    ]);
  });

  it("matches DIR_GAME patterns and keeps extensions", () => {
    expect(findAll("*.ke", DIR_GAME)).toEqual(["MAIN.KE:20:program"]);
    expect(findAll("b*.*", DIR_GAME)).toEqual(["BAKER.CFG:20:program", "BOUNCE.WAV:20:program"]);
    expect(findAll("IMAGES\\*.jpg", DIR_GAME)).toEqual(["PHOTO.JPG:20:program"]);
    expect(findAll("nothing*", DIR_GAME)).toEqual([]);
    expect(findAll("*.", DIR_GAME)).toEqual([
      ".:10:appData",
      "..:10:appData",
      "IMAGES:10:program",
      "UI:10:program",
    ]);
  });

  it("finds shared music and stops after findClose", () => {
    expect(findAll("*", DIR_MUSIC)).toEqual(["THEME:20:program"]);
    expect(k.findFirst("*", DIR_MUSIC)?.name).toBe("THEME");
    k.findClose();
    expect(k.findNext()).toBeNull();
    expect(k.findFirst("x", 12)).toBeNull();
  });
});

describe("delete and folders", () => {
  it("deletes only the AppData copy, and not while it is open", () => {
    userData.writeFile("BAKER/BAKER.CFG", enc("u"));
    const fd = k.open("BAKER.CFG", O_RDBIN, DIR_GAME);
    k.delete("baker.cfg", DIR_GAME);
    expect(userData.stat("BAKER/BAKER.CFG")).not.toBeNull();
    k.close(fd);
    k.delete("baker.cfg", DIR_GAME);
    expect(userData.stat("BAKER/BAKER.CFG")).toBeNull();
    expect(readAll(k.open("BAKER.CFG", O_RDBIN, DIR_GAME))).toBe("installed cfg");
    k.delete("BAKER.CFG", DIR_GAME);
    expect(install.stat("Baker/BAKER.CFG")).not.toBeNull();
  });

  it("makes and removes AppData folders like CreateDirectory/RemoveDirectory", () => {
    expect(k.makeFolder("SAVES")).toBe(true);
    expect(k.makeFolder("saves")).toBe(false);
    expect(k.makeFolder("A/B")).toBe(false);
    expect(k.makeFolder("..\\X")).toBe(false);
    expect(k.makeFolder("../COMMONUI")).toBe(true);
    expect(userData.stat("COMMONUI")?.kind).toBe("dir");
    userData.writeFile("BAKER/SAVES/x", enc(""));
    k.delFolder("SAVES");
    expect(userData.stat("BAKER/SAVES")).not.toBeNull();
    userData.remove("BAKER/SAVES/x");
    k.delFolder("saves");
    expect(userData.stat("BAKER/SAVES")).toBeNull();
  });
});

describe("setup and direct reads", () => {
  it("creates the AppData game folder and needs an installed game folder", () => {
    expect(k.game).toBe("Baker");
    expect(userData.stat("Baker")?.kind).toBe("dir");
    expect(() => new KFiles({ install, userData, game: "NOPE" })).toThrow();
  });

  it("readProgramFile ignores AppData (PlayMusic / KPlaySound)", () => {
    userData.writeFile("BAKER/BOUNCE.WAV", enc("user"));
    expect(dec(k.readProgramFile("BOUNCE", DIR_SOUNDS))).toBe("wav");
    expect(dec(k.readProgramFile("THEME", DIR_MUSIC))).toBe("midi");
    expect(k.readProgramFile("NOPE", DIR_MUSIC)).toBeNull();
  });
});
