import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

test("the download page always offers the version in latest.json", () => {
  const site = mkdtempSync(join(tmpdir(), "site-")), android = join(site, "android");
  copyFileSync(join(import.meta.dirname, "../public/download.php"), join(site, "download.php"));
  const page = () => execFileSync("php", [join(site, "download.php")]).toString();
  const release = (version: string, file: string) => writeFileSync(join(android, "latest.json"), JSON.stringify({ version, file, size: 1 }));
  expect(page()).toContain("isn't available");
  mkdirSync(android);
  for (const v of ["1.4", "1.5"]) {
    writeFileSync(join(android, `OpenMarks-${v}.apk`), Buffer.alloc(3_460_000));
    release(v, `OpenMarks-${v}.apk`);
    expect(page()).toContain(`<a href="/android/OpenMarks-${v}.apk" download="OpenMarks-${v}.apk">Download version ${v}</a>`);
    expect(page()).toContain("3.5 MB");
  }
  // A version whose file is missing, or somewhere else, isn't offered.
  for (const file of ["OpenMarks-1.6.apk", "../download.php", "latest.json"]) {
    release("1.6", file);
    expect(page(), file).toContain("isn't available");
  }
  release('"><script>', "OpenMarks-1.5.apk");
  expect(page()).not.toContain("<script>");
});
