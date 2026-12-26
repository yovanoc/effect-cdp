import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { syncGenerated } from "../../scripts/codegen.js";

it("reports edited, missing and extra generated files without writing to them", async () => {
  const directory = mkdtempSync(join(tmpdir(), "effect-cdp-codegen-test-"));
  const path = (file: string): string => join(directory, file);
  const snapshot = () =>
    readdirSync(directory)
      .sort()
      .map((file) => [file, readFileSync(path(file), "utf8")]);
  try {
    await syncGenerated(false, directory);
    const clean = snapshot();
    const obsolete = readFileSync(path("Shared.ts"));
    writeFileSync(path("Obsolete.ts"), obsolete);
    writeFileSync(path("Page.ts"), "// stale\n");
    rmSync(path("DOM.ts"));
    const stale = snapshot();

    await expect(syncGenerated(true, directory)).rejects.toThrow(
      /missing: DOM\.ts\nchanged: Page\.ts\nunexpected: Obsolete\.ts/,
    );
    expect(snapshot()).toEqual(stale);

    await syncGenerated(false, directory);
    expect(snapshot()).toEqual(clean);
  } finally {
    for (const file of readdirSync(directory)) rmSync(path(file));
    rmdirSync(directory);
  }
});
