import { describe, expect, it } from "vitest";

import { fitClient, MIN_CLIENT } from "./display.ts";

describe("fitClient", () => {
  it("uses a container of the minimum size or more as it is", () => {
    expect(fitClient(1100, 762)).toEqual({ w: 1100, h: 762, scale: 1 });
    expect(fitClient(MIN_CLIENT.w, MIN_CLIENT.h)).toEqual({ ...MIN_CLIENT, scale: 1 });
    // what a game draws past its window does not matter unscaled (as in Windows)
    expect(fitClient(1024, 768, { w: 1043, h: 0 })).toEqual({ w: 1024, h: 768, scale: 1 });
  });

  it("gives a smaller container a larger client area of its shape, scaled down", () => {
    const landscape = fitClient(915, 372); // a phone, on its side
    expect([landscape.w, landscape.h]).toEqual([1180, 480]);
    expect(landscape.scale).toBeCloseTo(372 / 480);
    const portrait = fitClient(412, 800);
    expect([portrait.w, portrait.h]).toEqual([640, 1242]);
    expect(portrait.scale).toBeCloseTo(412 / 640);
  });

  it("widens a scaled client area for a game that draws past it, letterboxed", () => {
    const fit = fitClient(412, 800, { w: 1740, h: 0 });
    expect([fit.w, fit.h]).toEqual([1740, 1242]);
    expect(fit.scale).toBeCloseTo(412 / 1740); // all of it fits: bars above and below
    expect(fit.h * fit.scale).toBeLessThan(800);
  });

  it("copes with an empty container", () => {
    expect(fitClient(0, 0)).toEqual({ w: 0, h: 0, scale: 1 });
  });
});
