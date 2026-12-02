export const dynamic = "force-dynamic";

import { getHomePayload } from "@/app/lib/homeCache";
import { choicesFromQuery } from "@/app/lib/homeChoices";

// GET /api/home → HomePayload. Public. The body comes from the cache the server
// render of `/` shares (homeCache.ts says how it is built and why it is one). The query may carry
// the person's Active threads order and forum and News source (to, tf, nf — lib/homeChoices.ts);
// anything this install does not have is the default.
export async function GET(req: Request) {
  return Response.json(await getHomePayload(choicesFromQuery(new URL(req.url).searchParams)));
}
