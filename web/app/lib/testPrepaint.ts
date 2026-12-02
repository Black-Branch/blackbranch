// @test-only test infrastructure — the first-paint script of app/layout.tsx, as the browser gets it.
// layout.tsx writes the script as one template literal with two injected parts (the legacy-storage
// carry and the readable-text function). Tests that RUN the pre-paint take its body from the source
// and fill the injections here, so a new injection is added in one place.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inkScript } from "./textInk.ts";

/** The pre-paint script's text, injections filled (the carry step is empty: tests run as a fresh
 *  install). Reads app/layout.tsx relative to the web package (the test runner's cwd).
 *  @test-only the tests that run the real pre-paint are its consumers. */
export function prepaintScript(): string {
  const layout = readFileSync(join(process.cwd(), "app/layout.tsx"), "utf8");
  const start = layout.indexOf("__html: `");
  const end = layout.indexOf("`}}", start);
  const body = layout.slice(start + "__html: `".length, end)
    .replace("${carryLegacyStorageScript()}", "")
    .replace("${inkScript()}", "/*@@INK@@*/");
  const script = (0, eval)("`" + body + "`") as string;
  return script.replace("/*@@INK@@*/", () => inkScript());
}
