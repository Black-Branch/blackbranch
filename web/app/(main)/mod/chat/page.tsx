import { redirect } from "next/navigation";
import { isModUser } from "@/app/lib/admin";
import { isSignedIn } from "@/app/lib/authGuard";
import SignInToSee from "@/app/components/SignInToSee";
import { siteName } from "@/app/lib/siteName";
import ChatHistoryPopout from "./ChatHistoryPopout";

export const metadata = { title: `Chat history · ${siteName()}` };

// The Chat history's own pop-out. Mods only — checked here on the server (signed out: "Sign in to
// see this"; not a mod: sent home),
// and again by /api/mod/chat-history and /api/mod/log.
export default async function ChatHistoryPage() {
  if (!(await isSignedIn())) return <SignInToSee />;
  if (!(await isModUser())) redirect("/");
  return <ChatHistoryPopout />;
}
