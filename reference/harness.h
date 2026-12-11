/* Globals and hooks the original ExecKE() expects; defined in harness.c. */
#ifndef JSKINT_HARNESS_H
#define JSKINT_HARNESS_H

extern BYTE Kregs[256];
extern DWORD result;
extern BYTE signedmath;
extern BYTE killpgm;
extern WORD *PC;

/* Called before every instruction fetch; non-zero stops execution (step limit). */
int harness_step(void);

#endif
