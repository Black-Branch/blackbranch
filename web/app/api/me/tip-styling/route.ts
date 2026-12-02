import { auth } from "@/auth";
import { requireUser } from "@/app/lib/authGuard";
import pool from "@/lib/db";
import { createTipStylingPref } from "@/app/lib/tipStylingPref";

// The tip page's remembered "Hide my username styling" box (ADR 0150), per account
// (site.users.tip_hide_styling — tipStylingPref.ts). GET answers a signed-out caller softly
// (`hideStyling: false`, the box is never shown to them); PUT { hideStyling: boolean } remembers it.
// Not a money route: the tip carries its own copy of the choice to its checkout.
const pref = createTipStylingPref({ query: (sql, params) => pool.query(sql, params) });

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ hideStyling: false, authed: false });
  return Response.json({ hideStyling: await pref.read(session.user.id), authed: true });
}

export async function PUT(req: Request) {
  const matrixId = await requireUser();
  if (typeof matrixId !== "string") return matrixId;
  const body = (await req.json().catch(() => null)) as { hideStyling?: unknown } | null;
  if (typeof body?.hideStyling !== "boolean") return Response.json({ error: "hideStyling must be true or false" }, { status: 400 });
  await pref.save(matrixId, body.hideStyling);
  return Response.json({ ok: true, hideStyling: body.hideStyling });
}
