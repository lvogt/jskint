// The reference builds are local-only (KINT license). Without them the differential tests
// skip, so a green run can mean nothing was compared: REQUIRE_REFERENCE=1 turns that into a
// failure (use it wherever the reference is expected, e.g. before merging CPU/graphics work).

/** Returns undefined for a missing reference build, or throws with REQUIRE_REFERENCE=1. */
export function missingReference(what: string): undefined {
  if (process.env["REQUIRE_REFERENCE"] === "1") {
    throw new Error(`${what} is not built (REQUIRE_REFERENCE=1): run pnpm build:reference`);
  }
  return undefined;
}
