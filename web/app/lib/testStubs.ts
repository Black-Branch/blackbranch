// Test infrastructure, not product code: run a REAL route under node --test with its outside-world
// modules (the database, sign-in, stream-api) replaced at their import specifiers. Importing
// ./testTsx.ts first resolves every other "@/" import to the real file.
//
// `.ts` extensions are required on imports of this module: node --test cannot resolve
// extensionless TypeScript specifiers.

import * as nodeModule from "node:module";
import "./testTsx.ts";

type Hooks = {
  resolve(s: string, c: unknown, next: (s: string, c: unknown) => { url: string }): { url: string; shortCircuit?: boolean };
  load(u: string, c: unknown, next: (u: string, c: unknown) => unknown): unknown;
};

/** Replace each specifier (exactly as the route writes it) with the module source given.
 *  @test-only the route run tests (their files are its only callers) mount real routes with it. */
export function stubModules(stubs: Record<string, string>): void {
  (nodeModule as unknown as { registerHooks: (h: Hooks) => void }).registerHooks({
    resolve(specifier, context, next) {
      return specifier in stubs ? { url: `stub:${specifier}`, shortCircuit: true } : next(specifier, context);
    },
    load(url, context, next) {
      return url.startsWith("stub:") ? { format: "module", source: stubs[url.slice(5)], shortCircuit: true } : next(url, context);
    },
  });
}
