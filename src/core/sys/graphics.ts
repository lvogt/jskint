/**
 * SysFunc() graphics and text functions (pmach.c): bitmaps (SYS_CREBM ... SYS_STRETCHMBM,
 * SYS_LOADLOSSYBM, SYS_INVDRAW*, SYS_MASKBM, SYS_SAVEBM, SYS_ORIENTBM), drawing (SYS_RECT*,
 * SYS_LINES, SYS_OVAL, SYS_*PIXEL, SYS_COLORIZE, SYS_LINESTYLE, SYS_CLIP, SYS_GETCLIP),
 * colours (SYS_RGB2HSL, SYS_HSL2RGB), text (SYS_GETTEXTSIZE ... SYS_ENDTEXT) and the screen
 * and window (SYS_GETWINDOWPOS ... SYS_FLUSHSCREEN).
 */
import type { SysGroup } from "./env.ts";

export const graphicsSysFuncs: SysGroup = () => ({});
