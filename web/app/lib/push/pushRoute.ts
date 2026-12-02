// /api/push's handlers with the session and the push actions injected (route.ts wires the real
// ones), so pushRoute.test.ts runs them. Several actions resolve the person's Matrix session, which
// may refresh its token: a session that ENDED there answers the site's one 401 for it
// (endedSessionResponse — "revoked" carries the user and device so the browser wipes only that
// device's store; "signed_out" keeps it). Only a transient failure is anything else.

import { sameOriginRequest } from "../instanceAdminView.ts";
import { readBodyCapped } from "../boundedBody.ts";
import { endedSessionResponse } from "../matrixSessionCore.ts";

const MAX_BODY = 8_192;
type Who = { matrixId: string; sessionId: string };
export type PushRouteDeps = {
  /** The signed-in caller from the site session, or the refusal to answer. */
  who: () => Promise<Who | Response>;
  status: (matrixId: string) => Promise<unknown>;
  action: (who: Who, body: Record<string, unknown>, userAgent: string | null) => Promise<{ status: number; body: unknown }>;
  /** Defaults to the site's own check (the install's origin). */
  sameOrigin?: (headers: Headers) => boolean;
};

/** A session that ended while this request resolved it → its 401; anything else is thrown on. */
async function answering(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (e) {
    const ended = endedSessionResponse(e);
    if (ended) return ended;
    throw e;
  }
}

export function createPushRoute(d: PushRouteDeps) {
  const sameOrigin = d.sameOrigin ?? ((h: Headers) => sameOriginRequest(h));
  return {
    async GET(): Promise<Response> {
      const w = await d.who();
      if (w instanceof Response) return w;
      return answering(async () => Response.json(await d.status(w.matrixId), { headers: { "Cache-Control": "no-store" } }));
    },
    async POST(req: Request): Promise<Response> {
      if (!sameOrigin(req.headers)) return Response.json({ error: "cross-site request refused" }, { status: 403 });
      const w = await d.who();
      if (w instanceof Response) return w;
      const text = await readBodyCapped(req, MAX_BODY);
      let body: Record<string, unknown> | null = null;
      try { body = text ? (JSON.parse(text) as Record<string, unknown>) : null; } catch { body = null; }
      if (!body || typeof body !== "object") return Response.json({ error: "bad request" }, { status: 400 });
      const b = body;
      return answering(async () => {
        const r = await d.action(w, b, req.headers.get("user-agent"));
        return Response.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
      });
    },
  };
}
