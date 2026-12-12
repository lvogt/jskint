import { describe, expect, it } from "vitest";

import { KFiles } from "../vfs/kfiles.ts";
import { MemFS } from "../vfs/memfs.ts";
import { fixCsvDates, fixCsvText } from "./fix-csv-dates.ts";

const enc = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
const fix = (s: string): string | null => {
  const r = fixCsvText(enc(s));
  return r && String.fromCharCode(...r);
};

describe("fixCsvText", () => {
  it("rewrites month-day-year dates as year-month-day and keeps the header", () => {
    expect(fix("Date,Score\r\n12-25-2005,10\r\n1-2-2006,7\r\n")).toBe(
      "Date,Score\r\n2005-12-25,10\r\n2006-01-02,7\r\n",
    );
  });

  it("returns null when no date was reversed (also for an empty file)", () => {
    expect(fix("Date\n2005-12-25,10\n")).toBeNull();
    expect(fix("")).toBeNull();
  });

  it("reformats the correct dates of a file it rewrites", () => {
    expect(fix("h\n2005-1-2\n3-4-2006\n")).toBe("h\n2005-01-02\n2006-03-04\n");
  });

  it("keeps what follows the third number, after skipping digits only", () => {
    // atol skips the blank, the digit skip does not
    expect(fix("h\n1-2- 2006x\n")).toBe("h\n2006-01-02 2006x\n");
  });

  it("formats negative numbers like %4.4d", () => {
    // y = -1, the '-' search stops at its sign: m = 1, d = 5
    expect(fix("h\n-1-5-7\n")).toBe("h\n0005--01-01-7\n");
  });

  it("stops at a NUL and lets atol run into the next line", () => {
    expect(fix("h\n1-2-\n2007\0\n9-9-1\n")).toBe("h\n2007-01-02\n2007-00-00");
  });
});

describe("fixCsvDates", () => {
  const setup = (): KFiles => {
    const install = new MemFS();
    install.mkdir(["G"]);
    const userData = new MemFS();
    return new KFiles({ install, userData, game: "G" });
  };

  it("fixes AppData files in place without truncating them", () => {
    const files = setup();
    files.userData.writeFile(["G", "LOG.CSV"], enc("h\n1-2-2006\n"));
    files.userData.writeFile(["G", "OK.csv"], enc("h\n2006-01-02\n"));
    fixCsvDates(files);
    // 11 bytes became 13: the file grows
    expect(String.fromCharCode(...(files.userData.readFile(["G", "LOG.CSV"]) ?? []))).toBe(
      "h\n2006-01-02\n",
    );
    expect(String.fromCharCode(...(files.userData.readFile(["G", "OK.csv"]) ?? []))).toBe(
      "h\n2006-01-02\n",
    );
  });

  it("leaves files that exist only in the program folder alone", () => {
    const files = setup();
    files.install.writeFile(["G", "LOG.CSV"], enc("h\n1-2-2006\n"));
    fixCsvDates(files);
    expect(files.userData.stat(["G", "LOG.CSV"])).toBeNull();
    expect(String.fromCharCode(...(files.install.readFile(["G", "LOG.CSV"]) ?? []))).toBe(
      "h\n1-2-2006\n",
    );
  });

  it("writes from the start, leaving a longer tail in place", () => {
    const files = setup();
    files.userData.writeFile(["G", "A.CSV"], enc("h\n012-025-2005,a\n"));
    fixCsvDates(files);
    expect(String.fromCharCode(...(files.userData.readFile(["G", "A.CSV"]) ?? []))).toBe(
      "h\n2005-12-25,a\na\n",
    );
  });
});
