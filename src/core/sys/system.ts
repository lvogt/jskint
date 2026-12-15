// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

/**
 * SysFunc() system functions (pmach.c): SYS_GETSYSTEMDATA (system strings, %f, trigonometry,
 * system fonts, KeyMsg, the INI file functions, the clipboard hooks), time (SYS_TIMEREG,
 * SYS_TIMERSTR, SYS_TIMEMILLI, SYS_SLEEP), sound and music, the timer, the cursor, the title,
 * mouse capture, SYS_GETEOL and SYS_SYSTEMMSG. The INI buffer is in `ini.ts`, the msvcrt
 * number formatting in `msvcrt.ts`, the platform side (main.c) behind `env.host`.
 *
 * Deliberate differences and assumptions (C: Windows or undefined behaviour):
 * - SYS_GETSYSTEMDATA 0 / 1 / 2 / 3 report virtual Windows values: `AppDataPath` is
 *   `C:\Users\Player\Documents\EKS\<game>\`, `PgmPath` is `C:\EKS\<game>\` (<game> =
 *   `files.game`), the OS text names KINT 5.0 and JSKINT with R16 = 0 (OS type Windows,
 *   version bytes 0), `OSctrl_cmdSTR` is "Ctrl" (GetKeyNameText on an English Windows; this
 *   is unverified for other languages), followed by the extra 0 byte of the Windows build.
 * - Sub 8 / 9 (clipboard) only call `host.writeClipboard` / `host.readClipboard`. Text
 *   crosses as Latin-1 (CF_TEXT is ANSI text; characters above U+00FF become '?'). Without
 *   clipboard text (`readClipboard()` null) the buffer is left alone, as in C.
 * - Sub 10, 20-23: see `msvcrt.ts` (unverified).
 * - Sub 90: when KeyMsg finds no key message, C still stores the four DWORDs of the last
 *   message it looked at (see `MessageQueue.keyMsg`), or uninitialized stack values if the
 *   queue was empty; here they are 0 then.
 * - SYS_PLAYSOUND from K memory: C passes only the pointer to sndPlaySound, which takes the
 *   WAV's size from its RIFF header (R14, "length" since KINT 4.8, is ignored); here the
 *   8 + chunk-size bytes are copied (MemoryFault if they leave the block), and memory that
 *   does not start with "RIFF" plays nothing (unverified: sndPlaySound fails silently on it).
 *   A missing sound or music file does nothing (sndPlaySound with SND_NODEFAULT and
 *   PlayMidi fail silently).
 * - SYS_STARTTIMER while a timer runs does nothing (as C); the state is kept here.
 * - The INI file functions leak the file handle of an INI file shorter than 10 bytes (C does
 *   too); see `ini.ts` for the faults raised where C would read or write outside its buffer.
 */
import {
  DIR_MUSIC,
  DIR_SOUNDS,
  REG_0,
  REG_13,
  REG_14,
  REG_15,
  REG_16,
  REG_17,
  REG_18,
  REG_32,
  REG_33,
  REG_34,
  REG_35,
  REG_36,
  REG_37,
  REG_38,
  REG_39,
  REG_52,
  REG_95,
  REG_96,
  SYS_CAPTUREMOUSE,
  SYS_GETEOL,
  SYS_GETSYSTEMDATA,
  SYS_ISMUSIC,
  SYS_PLAYMUSIC,
  SYS_PLAYSOUND,
  SYS_SETCURSOR,
  SYS_SETPGMTITLE,
  SYS_SLEEP,
  SYS_STARTTIMER,
  SYS_STOPMUSIC,
  SYS_STOPTIMER,
  SYS_SYSTEMMSG,
  SYS_TIMEMILLI,
  SYS_TIMEREG,
  SYS_TIMERSTR,
} from "../constants.ts";
import { sx16 } from "../cpu/bits.ts";
import { drawSysFontText, freeSysFonts, initSysFonts } from "../gfx/sysfont.ts";
import { decodeUtf8 } from "../vfs/utf8.ts";
import { HandleFault, memblkPtr, RegisterFault } from "./args.ts";
import type { SysGroup } from "./env.ts";
import { IniBuffer } from "./ini.ts";
import { formatFixed16, mathBits } from "./msvcrt.ts";

/** "RIFF" as a little-endian DWORD: the start of a .WAV file. */
const RIFF = 0x46464952;

/** The JSKINT version the OS text (SYS_GETSYSTEMDATA 2) names. */
export const JSKINT_VERSION = "0.1";

const pad = (n: number, width: number): string => String(n).padStart(width, "0");

/** The bytes of a JS string as Latin-1 (characters above U+00FF become '?'). */
function latin1Bytes(text: string): Uint8Array {
  return Uint8Array.from(text, (ch) => {
    const c = ch.charCodeAt(0);
    return c < 0x100 ? c : 0x3f;
  });
}

export const systemSysFuncs: SysGroup = (env) => {
  const { cpu, host, files, gfx } = env;
  const space = cpu.space;
  const ini = new IniBuffer();
  /** C's TimerID != 0: a timer is running (StartTimer ignores a second start). */
  let timerRunning = false;

  /** A K string (without its NUL). */
  const kString = (p: number): Uint8Array => space.getBytes(p, space.strlen(p));
  /** `(char *)GETREGD(4*(DWORD)sel) + GETREGD(off)` with a selector given as a value. */
  const memblkAt = (sel: number, off: number): number => {
    const reg = 4 * sel;
    if (reg > 252)
      throw new RegisterFault(`memblk selector ${String(sel)} is beyond the registers`);
    return (cpu.getRegU32(reg) + cpu.getRegU32(off)) >>> 0;
  };

  /** SYS_GETSYSTEMDATA: `pMem = (BYTE *)GETREGD(REG_0) + GETREGD(REG_15)`, sub-function R95. */
  const getSystemData = (): void => {
    const pMem = (cpu.getRegU32(REG_0) + cpu.getRegU32(REG_15)) >>> 0;
    const setR16 = (v: number): void => {
      cpu.setRegU32(REG_16, v);
    };
    const text = (s: string | Uint8Array, extraNul = false): void => {
      const bytes = typeof s === "string" ? latin1Bytes(s) : s;
      const out = new Uint8Array(bytes.length + (extraNul ? 2 : 1));
      out.set(bytes);
      space.setBytes(pMem, out);
    };
    const maxlen = (): number => cpu.getRegU16(REG_39);
    const store = (r: { r16: number; out: Uint8Array | null }): void => {
      if (r.out) space.setBytes(pMem, r.out);
      setR16(r.r16);
    };
    const iniText = (fn: (max: number) => { r16: number; out: Uint8Array | null }): void => {
      const r = fn(maxlen());
      store(r);
    };

    switch (cpu.getRegU8(REG_95)) {
      case 0:
        text(`C:\\Users\\Player\\Documents\\EKS\\${files.game}\\`);
        break;
      case 1:
        text(`C:\\EKS\\${files.game}\\`);
        break;
      case 2:
        text(`KINT 5.0 - JSKINT ${JSKINT_VERSION} (browser port of the MS Windows version)`);
        setR16(0);
        break;
      case 3:
        text("Ctrl", true); // byte after the NUL == 0 for WINDOWS, == 1 for MAC OS
        break;

      case 8: {
        // write pMem (0:R15) to the clipboard as TEXT
        const bytes = kString(pMem);
        host.writeClipboard(Array.from(bytes, (c) => String.fromCharCode(c)).join(""));
        break;
      }
      case 9: {
        // read the clipboard TEXT to pMem (C: buffer untouched if there is no CF_TEXT)
        const clip = host.readClipboard();
        if (clip === null) break;
        const bytes = latin1Bytes(clip);
        const siz = bytes.length + 1; // GlobalSize: with the NUL
        let n = bytes.indexOf(0);
        if (n < 0) n = bytes.length;
        if (siz >= maxlen()) text(new Uint8Array(0));
        else text(bytes.subarray(0, n));
        break;
      }

      case 10: // sprintf("%.16f")
        text(formatFixed16(cpu.getRegU64(REG_52)));
        break;
      case 20:
        cpu.setRegU64(REG_52, mathBits(Math.sin, cpu.getRegU64(REG_52)));
        break;
      case 21:
        cpu.setRegU64(REG_52, mathBits(Math.cos, cpu.getRegU64(REG_52)));
        break;
      case 22:
        cpu.setRegU64(REG_52, mathBits(Math.asin, cpu.getRegU64(REG_52)));
        break;
      case 23:
        cpu.setRegU64(REG_52, mathBits(Math.acos, cpu.getRegU64(REG_52)));
        break;

      case 30: // InitSysFonts()
        initSysFonts(gfx, env.sysFontRenderer, cpu.getRegU16(REG_32), cpu.getRegU16(REG_33));
        break;
      case 31: // FreeSysFonts()
        freeSysFonts(gfx);
        break;
      case 32: {
        // DWORD DrawSysFontText(pBM, pText, x, y, w, h, flags, bclr, fclr, pW): pW is not used
        const handle = cpu.getRegU32(REG_14);
        const bm = gfx.bitmaps.get(handle);
        if (bm === undefined) throw new HandleFault(`not a bitmap handle: ${String(handle)}`);
        setR16(
          drawSysFontText(
            gfx,
            bm,
            space.bytes(pMem, space.strlen(pMem) + 1),
            sx16(cpu.getRegU16(REG_32)),
            sx16(cpu.getRegU16(REG_33)),
            cpu.getRegU16(REG_34),
            cpu.getRegU16(REG_35),
            cpu.getRegU16(REG_36),
            cpu.getRegU32(REG_17),
            cpu.getRegU32(REG_18),
          ),
        );
        break;
      }

      case 90: {
        // get the first KEY message: R16, and four DWORDs at pMem
        space.at(pMem, 16);
        const { found, message: m } = env.messages.keyMsg();
        setR16(found ? 1 : 0);
        space.setU32(pMem, m?.cmd ?? 0);
        space.setU32(pMem + 4, m?.arg1 ?? 0);
        space.setU32(pMem + 8, m?.arg2 ?? 0);
        space.setU32(pMem + 12, m?.arg3 ?? 0);
        break;
      }

      // the INI file functions
      case 100:
        setR16(ini.read(space.getCString(pMem), files));
        break;
      case 101:
        setR16(ini.write(space.getCString(pMem), files));
        break;
      case 102:
        ini.close();
        break;
      case 103:
        setR16(ini.findSec(kString(pMem)));
        break;
      case 104:
        setR16(ini.findVar(kString(pMem)));
        break;
      case 105: {
        const r = ini.getNum();
        setR16(r.r16);
        if (r.value !== null) space.setU32(pMem, r.value);
        break;
      }
      case 106:
        iniText((max) => ini.getStr(max));
        break;
      case 107:
        setR16(ini.setSec(kString(pMem)));
        break;
      case 108: {
        const pMem2 = (cpu.getRegU32(REG_0) + cpu.getRegU32(REG_14)) >>> 0;
        setR16(ini.setVar(kString(pMem), kString(pMem2)));
        break;
      }
      case 109:
        ini.delSec();
        break;
      case 110:
        setR16(ini.delVar(kString(pMem)));
        break;
      case 111:
        iniText((max) => ini.nextSec(max));
        break;
      case 112:
        ini.delAll();
        break;
      case 113:
        setR16(ini.endVar());
        break;
      case 114:
        setR16(ini.badSum());
        break;
      case 115:
        setR16(ini.addVarNum(kString(pMem), cpu.getRegU32(REG_14), cpu.getRegU32(REG_13)));
        break;
      case 116: {
        const pMem2 = (cpu.getRegU32(REG_0) + cpu.getRegU32(REG_14)) >>> 0;
        setR16(ini.addVarStr(kString(pMem), kString(pMem2)));
        break;
      }
      case 117:
        iniText((max) => ini.nextVar(max));
        break;
      default:
        break;
    }
  };

  return {
    [SYS_TIMEREG]: () => {
      // R38 is wMonth, 1-12 (the C comment says 0-11: the code wins)
      const t = host.localTime();
      cpu.setRegU16(REG_39, t.year);
      cpu.setRegU16(REG_38, t.month);
      cpu.setRegU16(REG_37, t.day);
      cpu.setRegU16(REG_36, t.hour);
      cpu.setRegU16(REG_35, t.minute);
      cpu.setRegU16(REG_34, t.second);
    },
    [SYS_TIMERSTR]: () => {
      // KTimeToString: "%4.4d-%2.2d-%2.2d %2.2d:%2.2d:%2.2d"
      const p = memblkPtr(cpu, REG_95, REG_15);
      const t = host.localTime();
      space.setCString(
        p,
        `${pad(t.year, 4)}-${pad(t.month, 2)}-${pad(t.day, 2)} ${pad(t.hour, 2)}:${pad(t.minute, 2)}:${pad(t.second, 2)}`,
      );
    },
    [SYS_TIMEMILLI]: () => {
      cpu.setRegU32(REG_15, host.ticks());
    },
    [SYS_SLEEP]: () => {
      if (host.sleep(cpu.getRegU32(REG_15), cpu.canSuspend)) cpu.suspend();
    },
    [SYS_SETCURSOR]: () => {
      host.setCursor(cpu.getRegU16(REG_39));
    },
    [SYS_SETPGMTITLE]: () => {
      host.setTitle(space.getCString(memblkPtr(cpu, REG_95, REG_15)));
    },
    [SYS_PLAYSOUND]: () => {
      const sel = cpu.getRegU8(REG_95);
      if (sel < 3) {
        // KPlaySound: the file in the home folder
        const wav = files.readProgramFile(
          space.getCString(memblkPtr(cpu, REG_95, REG_15)),
          DIR_SOUNDS,
        );
        if (wav) host.playSound(wav, false);
      } else {
        // KPlaySoundMem: a RAM copy of the .WAV (its size from the RIFF header, C ignores
        // R14); R96 = don't stop a playing sound
        const p = memblkAt(sel - 3, REG_15);
        const riff = space.getU32(p) === RIFF;
        const size = space.getU32((p + 4) >>> 0);
        if (riff) host.playSound(space.getBytes(p, 8 + size), cpu.getRegU8(REG_96) !== 0);
      }
    },
    [SYS_PLAYMUSIC]: () => {
      const dw = cpu.getRegU32(REG_15);
      if (dw) {
        // PlayMusic: StopMusic, then play the file from the shared MUSIC folder
        const name = space.getCString(memblkPtr(cpu, REG_95, REG_15));
        host.stopMusic();
        const midi = files.readProgramFile(name, DIR_MUSIC);
        if (midi) host.playMusic(midi);
      } else if (cpu.getRegU8(REG_95)) host.resumeMusic();
      else host.pauseMusic();
    },
    [SYS_STOPMUSIC]: () => {
      host.stopMusic();
    },
    [SYS_ISMUSIC]: () => {
      cpu.setRegU16(REG_39, host.musicPlaying() ? 1 : 0);
    },
    [SYS_CAPTUREMOUSE]: () => {
      host.captureMouse(cpu.getRegU32(REG_15) !== 0);
    },
    [SYS_STARTTIMER]: () => {
      if (!timerRunning) {
        timerRunning = true;
        host.startTimer(cpu.getRegU32(REG_15));
      }
    },
    [SYS_STOPTIMER]: () => {
      if (timerRunning) host.stopTimer();
      timerRunning = false;
    },
    [SYS_GETEOL]: () => {
      // GetSystemEOL on Windows: CR LF (not NUL terminated), R15 moves past it
      const r15 = cpu.getRegU32(REG_15);
      space.setBytes((cpu.getRegU32(REG_0) + r15) >>> 0, Uint8Array.of(13, 10));
      cpu.setRegU32(REG_15, r15 + 2);
    },
    [SYS_SYSTEMMSG]: () => {
      const p = (cpu.getRegU32(REG_0) + cpu.getRegU32(REG_15)) >>> 0;
      host.systemMessage(decodeUtf8(kString(p)));
    },
    [SYS_GETSYSTEMDATA]: getSystemData,
  };
};
