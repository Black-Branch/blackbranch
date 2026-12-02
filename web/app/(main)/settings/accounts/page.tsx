import { redirect } from "next/navigation";
import { isSignedIn } from "@/app/lib/authGuard";
import SignInToSee from "@/app/components/SignInToSee";

// Linked-accounts management moved onto the profile card (avatar → card →
// Linked accounts tab — AccountLinkPanel via LinkedAccountsInline). This route
// only survives so old bookmarks land somewhere sensible; the card is one
// click from home. Signed out it says "Sign in to see this" rather than quietly showing the front page.
export default async function AccountsPage() {
  if (!(await isSignedIn())) return <SignInToSee />;
  redirect("/");
}
