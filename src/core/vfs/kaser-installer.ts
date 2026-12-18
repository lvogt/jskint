import { requiresNewerInterpreter } from "../ke.ts";
import type { Archive } from "./archive.ts";
import { type ImportEntry, zipImportEntries } from "./install.ts";
import { isValidName, nameKey } from "./path.ts";
import { ZipArchive } from "./zip.ts";

/**
 * Kaser's Windows installers (e.g. `baker.exe` from kaser.com, or a licensed `bs100.exe`).
 *
 * The .exe is a self-extractor, made with WinZip or, in recent years, 7-Zip: a zip or 7z
 * archive (ZipArchive and SevenZipArchive open the .exe as is) of SETUP.EXE, its control
 * file SETUP.CTL and .EPK packages. An .EPK is a zip XORed with a 256-byte key
 * repeating with the file position; the key is 128 words of an MS-style LCG, seeded with
 * "KE" for shareware packages and from the game's index for licensed ones (SETUP.EXE:
 * Info-ZIP's unzip reading through the XOR). SETUP.CTL lists the games:
 *
 *   #26695827 LL           checksum, kind
 *   L06=Baker Street       a game: S (shareware) or L (licensed), index, title
 *    V=100                 version
 *    F=BAKER               folder (in the EKS folder) the next commands work in
 *    Z=bsl.epk             unpack a package into it
 *    C=setup.exe=eks0.ebk  copy a file of the installer into it
 *    M=baker.exe=Baker Street   a Start menu shortcut
 *
 * MUSIC.EPK and COMMONUI.EPK, when present, are unpacked into the shared folders.
 * Installing produces import entries under "EKS/", for `importInstall`.
 */

export class InstallerError extends Error {
  override name = "InstallerError";
}

/** The seed of shareware packages, MUSIC.EPK and COMMONUI.EPK ("KE"). */
export const SHAREWARE_SEED = 0x454b;

/**
 * The digits of a game's index in SETUP.CTL, base 32 (SETUP.EXE: the alphabet of its License
 * IDs, without I, L, O, S and Z): `S0J=Falling Hero` is game 18, `S0@=Reichenbach Falls` 31,
 * `S11=Jonah's Journey` 33. Old installers (2002) have one digit.
 */
const INDEX_DIGITS = "0123456789ABCDEFGHJKMNPQRTUVWXY@";

/** The seed of a licensed game's package, from its index in SETUP.CTL. */
export const licensedSeed = (index: number): number =>
  (((index & 1) << 16) | (1 << ((index >>> 1) & 31))) >>> 0;

/** The 256-byte XOR key of a seed. */
export function epkKey(seed: number): Uint8Array {
  const key = new Uint8Array(256);
  let s = seed >>> 0;
  for (let i = 0; i < 256; i += 2) {
    s = (Math.imul(s, 214013) + 2531011) >>> 0;
    key[i] = (s >>> 16) & 0xff;
    key[i + 1] = s >>> 24;
  }
  return key;
}

/** Decrypts (or encrypts: XOR) an .EPK image. */
export function decryptEpk(data: Uint8Array, seed: number): Uint8Array {
  const key = epkKey(seed);
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = (data[i] ?? 0) ^ (key[i & 0xff] ?? 0);
  return out;
}

export type SetupCommand =
  | { readonly op: "folder"; readonly folder: string }
  | { readonly op: "unpack"; readonly epk: string }
  | { readonly op: "copy"; readonly from: string; readonly to: string }
  | { readonly op: "shortcut"; readonly exe: string; readonly name: string };

export interface SetupGame {
  readonly licensed: boolean;
  /** The index after S/L (INDEX_DIGITS); it seeds a licensed package's key. */
  readonly index: number;
  readonly title: string;
  readonly version?: number;
  readonly commands: readonly SetupCommand[];
}

/** A game's index in SETUP.CTL; undefined if it has a character SETUP.EXE does not know. */
function gameIndex(digits: string): number | undefined {
  let index = 0;
  for (let i = 0; i < digits.length; i++) {
    const digit = INDEX_DIGITS.indexOf(digits.charAt(i));
    if (digit < 0) return undefined;
    index = index * 32 + digit;
  }
  return index;
}

interface ParsedGame {
  licensed: boolean;
  index: number;
  title: string;
  version?: number;
  commands: SetupCommand[];
}

/** Parses SETUP.CTL. Unknown commands, and games with an invalid index, are skipped. */
export function parseSetupCtl(text: string): SetupGame[] {
  const games: ParsedGame[] = [];
  let current: ParsedGame | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const game = /^([SL])([^=]{1,2})=(.*)$/i.exec(line);
    if (game) {
      const index = gameIndex(game[2] ?? "");
      current =
        index === undefined
          ? undefined
          : {
              licensed: game[1]?.toUpperCase() === "L",
              index,
              title: (game[3] ?? "").trim(),
              commands: [],
            };
      if (current) games.push(current);
      continue;
    }
    const command = /^([A-Z])=(.*)$/i.exec(line);
    if (!current || !command) continue;
    const args = (command[2] ?? "").split("=").map((a) => a.trim());
    const [a = "", b = ""] = args;
    switch (command[1]?.toUpperCase()) {
      case "V":
        current.version = parseInt(a, 10);
        break;
      case "F":
        current.commands.push({ op: "folder", folder: a });
        break;
      case "Z":
        current.commands.push({ op: "unpack", epk: a });
        break;
      case "C":
        current.commands.push({ op: "copy", from: a, to: b || a });
        break;
      case "M":
        current.commands.push({ op: "shortcut", exe: a, name: b });
        break;
    }
  }
  return games;
}

/** A game an installer installs. */
export interface InstalledGame {
  readonly title: string;
  /** Its folder in the EKS folder. */
  readonly folder: string;
  readonly licensed: boolean;
  /** The program its shortcut starts (e.g. "baker.exe"), if named. */
  readonly exe?: string;
}

export interface Installation {
  readonly games: InstalledGame[];
  /** The installed files, paths under "EKS/" (for `importInstall`). */
  readonly entries: ImportEntry[];
}

/** Whether an archive (e.g. a self-extracting .exe) is a Kaser installer. */
export function isKaserInstaller(archive: Archive): boolean {
  return archive.entries.some((e) => nameKey(e.name) === "SETUP.CTL");
}

/** Sizes no real SETUP.CTL or package comes near (a damaged or hostile installer). */
const MAX_CTL = 1 << 20;
const MAX_PACKAGE = 512 << 20;

const SHARED_PACKAGES: readonly [string, string][] = [
  ["MUSIC.EPK", "Music"],
  ["COMMONUI.EPK", "CommonUI"],
];

/**
 * What an installer installs, like SETUP.EXE: each game whose packages are all in the
 * installer (a licensed one in preference to the shareware one in the same folder), and
 * the shared music and UI packages. Games that need a newer KINT (KINT 6) are left out.
 * Throws an InstallerError if no game is left to install or a package does not decrypt.
 */
export async function installerContents(source: Archive): Promise<Installation> {
  const files = new Map(
    source.entries.filter((e) => !e.isDirectory).map((e) => [nameKey(e.name), e] as const),
  );
  const ctl = files.get("SETUP.CTL");
  if (!ctl) throw new InstallerError("No SETUP.CTL: not a Kaser installer");
  if (ctl.size > MAX_CTL) throw new InstallerError("SETUP.CTL is too large");
  const setup = parseSetupCtl(latin1(await source.read(ctl)));

  const installable = setup.filter((g) => {
    const packages = g.commands.filter((c) => c.op === "unpack");
    return packages.length > 0 && packages.every((c) => files.has(nameKey(c.epk)));
  });
  const chosen = new Map<string, SetupGame>();
  for (const g of installable) {
    const key = nameKey(firstFolder(g) ?? g.title);
    const other = chosen.get(key);
    if (!other || (g.licensed && !other.licensed)) chosen.set(key, g);
  }
  if (chosen.size === 0) {
    throw new InstallerError("The installer holds none of the games its SETUP.CTL lists");
  }

  const entries: ImportEntry[] = [];
  const folders = new Set<string>();
  const addFolder = (folder: string): void => {
    if (folders.has(nameKey(folder))) return;
    folders.add(nameKey(folder));
    entries.push({
      path: `EKS/${folder}`,
      kind: "dir",
      mtime: 0,
      read: () => Promise.resolve(new Uint8Array(0)),
    });
  };
  const unpack = async (epk: string, folder: string, seed: number): Promise<void> => {
    const entry = files.get(nameKey(epk));
    if (!entry) return;
    if (entry.size > MAX_PACKAGE) throw new InstallerError(`${epk} is too large`);
    const data = decryptEpk(await source.read(entry), seed);
    if (data[0] !== 0x50 || data[1] !== 0x4b || data[2] !== 0x03 || data[3] !== 0x04) {
      throw new InstallerError(`${epk}: unknown package encryption`);
    }
    let archive: ZipArchive;
    try {
      archive = ZipArchive.open(data);
    } catch (e) {
      throw new InstallerError(`${epk} is damaged: ${e instanceof Error ? e.message : String(e)}`);
    }
    addFolder(folder);
    for (const e of zipImportEntries(archive)) {
      entries.push({ ...e, path: `EKS/${folder}/${e.path}` });
    }
  };

  const games: InstalledGame[] = [];
  const tooNew: string[] = [];
  for (const g of chosen.values()) {
    const seed = g.licensed ? licensedSeed(g.index) : SHAREWARE_SEED;
    let folder: string | undefined;
    let exe: string | undefined;
    const firstEntry = entries.length;
    for (const c of g.commands) {
      if (c.op === "folder") {
        folder = checkedFolder(c.folder);
        addFolder(folder);
      } else if (c.op === "shortcut") exe ??= c.exe;
      else if (folder === undefined) continue;
      else if (c.op === "unpack") await unpack(c.epk, folder, seed);
      else {
        const from = files.get(nameKey(c.from));
        if (!from || !isPlainName(c.to)) continue;
        entries.push({
          path: `EKS/${folder}/${c.to}`,
          kind: "file",
          mtime: from.mtime,
          read: () => source.read(from),
        });
      }
    }
    const gameFolder = firstFolder(g);
    if (gameFolder !== undefined) {
      const path = nameKey(`EKS/${gameFolder}/MAIN.KE`);
      const ke = await entries.find((e) => nameKey(e.path) === path)?.read();
      if (ke && requiresNewerInterpreter(ke[6] ?? 0, ke[7] ?? 0)) {
        entries.length = firstEntry;
        tooNew.push(g.title);
        continue;
      }
      games.push({
        title: g.title,
        folder: gameFolder,
        licensed: g.licensed,
        ...(exe === undefined ? {} : { exe }),
      });
    }
  }
  if (games.length === 0 && tooNew.length > 0) {
    throw new InstallerError(
      `${tooNew.join(", ")} needs a newer KINT than JSKINT has: KINT 6 games do not run`,
    );
  }
  for (const [epk, folder] of SHARED_PACKAGES) await unpack(epk, folder, SHAREWARE_SEED);
  return { games, entries };
}

/** Windows text as Latin-1 (SETUP.CTL's titles are ASCII in practice). */
function latin1(bytes: Uint8Array): string {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return text;
}

function firstFolder(game: SetupGame): string | undefined {
  for (const c of game.commands) if (c.op === "folder") return c.folder;
  return undefined;
}

/** A name without folders in it. */
const isPlainName = (name: string): boolean => isValidName(name) && !/[/\\]/.test(name);

function checkedFolder(folder: string): string {
  if (!isPlainName(folder)) throw new InstallerError(`Bad folder name in SETUP.CTL: ${folder}`);
  return folder;
}
