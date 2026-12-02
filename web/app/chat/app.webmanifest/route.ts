import { chatAppManifest } from "@/app/lib/chatApp";

// The chat app's manifest (/chat/app.webmanifest), linked from /chat alone — the site's own is
// /manifest.webmanifest (app/manifest.ts). Per request: every value is this install's.
export const dynamic = "force-dynamic";

export function GET(): Response {
  return new Response(JSON.stringify(chatAppManifest()), {
    headers: { "Content-Type": "application/manifest+json", "Cache-Control": "public, max-age=0, must-revalidate" },
  });
}
