// Post as, read the ONE way everywhere (the snapshot, the announcer's wiring, the community runs'
// seat): announceMe.ts resolvePostingMode over `announce.as` as stored or set by a server
// variable, and whether a separate account is typed. A site that posted through a separate
// account before the choice existed keeps posting through it. SERVER ONLY; no database.

import { instanceIsSet, instanceResolve } from "../instanceConfigServer.ts";
import { resolvePostingMode, type PostingMode } from "./announceMe.ts";

export function announceMode(): PostingMode {
  const r = instanceResolve("announce.as");
  const stored = r.source === "database" || r.source === "env" ? r.value : null;
  return resolvePostingMode(stored, instanceIsSet("announce.accountId") || instanceIsSet("announce.matrixToken"));
}
