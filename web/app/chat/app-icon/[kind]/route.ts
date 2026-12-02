import { isChatAppIcon } from "@/app/lib/chatApp";
import { chatAppIconResponse } from "@/app/lib/chatAppIcon";

// The chat app's icons (/chat/app-icon/192 · 512 · maskable · apple), drawn from this install's
// own icon at request time (app/lib/chatAppIcon.tsx).
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ kind: string }> }): Promise<Response> {
  const { kind } = await params;
  if (!isChatAppIcon(kind)) return new Response("Not found", { status: 404 });
  return chatAppIconResponse(kind);
}
