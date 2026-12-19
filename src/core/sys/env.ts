import type { KCPU } from "../cpu/cpu.ts";
import type { Gfx } from "../gfx/gfx.ts";
import type { JpegDecoder } from "../gfx/jpeg.ts";
import type { SysFontRenderer } from "../gfx/sysfont.ts";
import type { KE } from "../ke.ts";
import type { MessageQueue } from "../msg-queue.ts";
import type { KFiles } from "../vfs/kfiles.ts";
import type { Host } from "./host.ts";

/** What the SysFuncs of one running program work with (C: pmach.c / main.c globals). */
export interface SysEnv {
  readonly cpu: KCPU;
  /** Graphics state: screen, bitmaps, fonts, colours (see src/core/gfx). */
  readonly gfx: Gfx;
  /** The game's files (Kopen ... over the install and user-data volumes). */
  readonly files: KFiles;
  /** Decodes the .JPG files LoadJPEG reads (the platform pre-decodes them, see JpegCache). */
  readonly jpeg: JpegDecoder;
  /** Renders system font text (InitSysFonts ... DrawSysFontText, SYS_GETSYSTEMDATA 30-32). */
  readonly sysFontRenderer: SysFontRenderer;
  readonly host: Host;
  /** KINT's message queue (KINTmsgs), which SYS_GETSYSTEMDATA 90 (KeyMsg) searches. */
  readonly messages: MessageQueue;
  /** Diagnostics for the developer (unported SysFuncs ...), not shown to the player. */
  readonly warn: (message: string) => void;
  /** JSKINT's version, which the OS text (SYS_GETSYSTEMDATA 2) names; none: left out. */
  readonly version?: string;
}

/**
 * One SysFunc (a `case SYS_xxx:` of SysFunc() in pmach.c). `ke` is the running .KE (C: pKE),
 * the registers are in `env.cpu`.
 */
export type SysHandler = (ke: KE) => void;

/** The SysFuncs of one group, by SYS_* number. */
export type SysMap = Readonly<Partial<Record<number, SysHandler>>>;

/**
 * A group of SysFuncs (one file): creates its handlers for one program. Group state (open
 * search handles, the INI buffer, ...) lives in the closure.
 */
export type SysGroup = (env: SysEnv) => SysMap;
