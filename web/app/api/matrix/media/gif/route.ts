import { NextRequest } from "next/server";
import { installValue } from "@/app/lib/installValues";
import { relayGif } from "@/app/lib/gifRelay";
import { gifGate, relayAddressKey } from "@/app/lib/relayGates";

// A bridged Discord GIF, fetched by the site so the viewer's browser never asks the GIF host
// (app/lib/bridgedGif.ts, app/lib/gifRelay.ts). Under the media proxy's prefix on purpose:
// proxy.ts gives every path there the media sandbox CSP. Its own gate, so GIFs never take the
// slots avatars and attachments wait on. No sign-in is needed here, so the gate is shared fairly
// by address (relayGates.ts): one caller that never finishes reading cannot hold the slots.

export async function GET(req: NextRequest) {
  const key = relayAddressKey(req);
  return relayGif(req.nextUrl.searchParams.get("u"), {
    fetch: (url, init) => fetch(url, init),
    acquire: () => gifGate.acquire([key]),
    origin: installValue("site.origin"),
  });
}
