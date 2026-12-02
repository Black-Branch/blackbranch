// The pre-link with the real pool, MAS admin API and stream-api (signinPrelink.ts). SERVER ONLY.
import pool from "@/lib/db";
import { masAdmin } from "@/app/lib/matrixMasAdmin";
import { matrixServerName } from "@/app/lib/matrixConfig";
import { claimPlatformAccount } from "@/app/lib/platformAccountLink";
import { streamApiFetch } from "@/app/lib/streamApi";
import { prelinkOnSignIn } from "@/app/lib/signinPrelink";

/** After a sign-in to `matrixId` on our own server: link the platform identities MAS proves. */
export async function prelinkAfterSignIn(matrixId: string): Promise<void> {
  await prelinkOnSignIn(matrixId, {
    admin: masAdmin(),
    serverName: matrixServerName(),
    claim: (c) => claimPlatformAccount(pool, c),
    query: (sql, params) => pool.query(sql, params),
    merge: async (m) => {
      await streamApiFetch("/identity/merge", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ matrixId: m }),
      });
    },
    log: console,
  });
}
