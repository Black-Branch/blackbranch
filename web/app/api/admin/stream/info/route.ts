import { requireAdminMutation, requireAdminResponse } from "@/app/lib/instanceAdminServer";
import { NO_STORE } from "@/app/lib/streamTabServer";
import { createCooldown } from "@/app/lib/rateLimit";
import { isStreamerAccount } from "@/app/lib/platformOAuth";
import { parseInfoForm } from "@/app/lib/streamInfo";
import { streamInfoPlan, streamInfoView, type Thumbnail } from "@/app/lib/streamInfoServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The Stream tab's Stream info card (ROADMAP 28). ADMIN ONLY — the same gate as every Stream tab
// route; the writes use the streamer's own linked accounts.
//   GET  ?refresh=1 — what each connected platform has now (cached 5 min; Refresh asks again).
//   POST multipart  form=<JSON> [thumbnail=<image>] — the per-platform diff, writing NOTHING;
//                   with send=<JSON list of platforms> — writes those platforms, each on its own.

const THUMB_MAX_BYTES = 8 * 1024 * 1024;
const sendCooldown = createCooldown(5_000);

export async function GET(req: Request) {
  const admin = await requireAdminResponse();
  if (admin instanceof Response) return admin;
  const refresh = new URL(req.url).searchParams.get("refresh") === "1";
  const view = await streamInfoView(refresh);
  return Response.json({ ...view, canReconnect: isStreamerAccount(admin) }, { headers: NO_STORE });
}

export async function POST(req: Request) {
  const admin = await requireAdminMutation(req);
  if (admin instanceof Response) return admin;
  const data = await req.formData().catch(() => null);
  if (!data) return Response.json({ error: "send the form as multipart form data" }, { status: 400 });
  const form = parseInfoForm(parseJson(data.get("form")));
  if (!form) return Response.json({ error: "the form is not readable" }, { status: 400 });
  const sendRaw = data.get("send");
  let picked: string[] | null = null;
  if (sendRaw !== null) {
    const list = parseJson(sendRaw);
    if (!Array.isArray(list) || !list.every((p) => typeof p === "string")) return Response.json({ error: "send must be a list of platforms" }, { status: 400 });
    picked = list;
  }
  const file = data.get("thumbnail");
  let thumb: Thumbnail | null = null;
  if (file && typeof file !== "string" && file.size > 0) {
    if (file.size > THUMB_MAX_BYTES) return Response.json({ error: "That image is too big — YouTube takes thumbnails up to 2 MB." }, { status: 413 });
    thumb = { type: file.type, bytes: new Uint8Array(await file.arrayBuffer()) };
  }
  if (picked && sendCooldown.hit(admin)) return Response.json({ error: "sent a moment ago — wait a few seconds" }, { status: 429, headers: { "Retry-After": "5" } });
  return Response.json(await streamInfoPlan(form, thumb, picked, admin), { headers: NO_STORE });
}

function parseJson(v: FormDataEntryValue | null): unknown {
  if (typeof v !== "string") return null;
  try { return JSON.parse(v); } catch { return null; }
}
