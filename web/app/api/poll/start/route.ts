import pool from "@/lib/db";
import { requireUser } from "@/app/lib/authGuard";
import { isModerator } from "@/app/lib/admin";
import { streamApiFetch } from "@/app/lib/streamApi";
import { getActiveTier } from "@/app/lib/entitlements";
import { hasPerk } from "@/app/lib/tiers";
import { classify, type Verdict } from "@/app/lib/blacklist";
import { recordBlocklistHit } from "@/app/lib/blocklistReview";
import { sanitizeChatLine } from "@/app/lib/sanitize";
import { NATIVE_PLATFORM } from "@/app/lib/nativePlatform";
import { NextRequest } from "next/server";

// Start a cross-platform poll. A tier carrying the `polls` perk (incl. gift subs: Supporter)
// and mods/admins can start one; stream-api owns the poll itself (one active
// at a time — a 409 from it means a poll is already running).
// A poll's words reach everyone's chat and the stream overlay, so they pass what a chat line
// passes: the ban check first, then the word filter on the question and every option.

export async function POST(req: NextRequest) {
  const matrixId = await requireUser();
  if (typeof matrixId !== "string") return matrixId;

  // No .catch: a failed ban check refuses the poll (fail closed), as chat/send does.
  const { rows: bans } = await pool.query<{ expires_at: Date | null }>(
    `SELECT expires_at FROM site.bans WHERE matrix_id = $1 AND (expires_at IS NULL OR expires_at > NOW())`,
    [matrixId]
  );
  if (bans.length > 0) return Response.json({ error: "banned", expiresAt: bans[0]!.expires_at }, { status: 403 });

  const [privileged, nameRows] = await Promise.all([
    isModerator(matrixId),
    pool.query<{ display_name: string | null }>(`SELECT display_name FROM site.users WHERE matrix_id = $1`, [matrixId])
      .catch(() => ({ rows: [] as { display_name: string | null }[] })),
  ]);
  if (!privileged && !hasPerk(matrixId, await getActiveTier(matrixId), "polls")) {
    return Response.json({ error: "subscribers_only" }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  if (!body) return new Response("Bad Request", { status: 400 });
  // Cleaned exactly as a chat line is, and the filter reads its filter form (every invisible
  // character out): a zero-width character inside a word must not walk it past.
  const question = typeof body.question === "string" ? sanitizeChatLine(body.question, 200) : "";
  const options: string[] = Array.isArray(body.options)
    ? body.options.map((o: unknown) => sanitizeChatLine(String(o ?? ""), 100)).filter(Boolean).slice(0, 6)
    : [];
  const durationSec = Math.min(3600, Math.max(30, parseInt(String(body.durationSec), 10) || 120));
  if (!question || options.length < 2) {
    return Response.json({ error: "bad_poll" }, { status: 400 });
  }

  // A poll cannot wait for a moderator the way a held chat line does, so a hold refuses it too;
  // the refusal is recorded like a blocked line, so mods see who tried.
  // Each piece is judged on its own, as the line it shows as; the worst verdict decides.
  let worst: { verdict: Extract<Verdict, { action: "hold" | "block" }>; text: string } | null = null;
  for (const text of [question, ...options]) {
    const verdict = classify(text);
    if (verdict.action !== "allow" && (!worst || verdict.severity > worst.verdict.severity)) worst = { verdict, text };
  }
  if (worst) {
    recordBlocklistHit({ verdict: worst.verdict, text: worst.text, matrixId, platform: NATIVE_PLATFORM });
    return Response.json({ error: "word_filter" }, { status: 422 });
  }

  const res = await streamApiFetch("/poll/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      question,
      options,
      durationSec,
      createdBy: matrixId,
      createdByName: nameRows.rows[0]?.display_name ?? matrixId,
    }),
  }).catch(() => null);
  if (!res) return Response.json({ error: "stream_api_down" }, { status: 502 });
  const data = await res.json().catch(() => ({}));
  return Response.json(data, { status: res.status });
}
