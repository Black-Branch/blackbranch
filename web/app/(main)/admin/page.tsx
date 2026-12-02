import { redirect } from "next/navigation";
import { requireAdmin } from "@/app/lib/admin";
import { isSignedIn } from "@/app/lib/authGuard";
import SignInToSee from "@/app/components/SignInToSee";
import { isAddress } from "@/app/features/instance";
import { siteName } from "@/app/lib/siteName";
import AdminPopout from "./[section]/AdminPopout";

export const metadata = { title: `Admin panel · ${siteName()}` };
export const dynamic = "force-dynamic";

// /admin?at=<address> opens the place, card or setting the address names (adminAddress.ts);
// bare /admin reopens where this person left the panel on this device. ADMIN ONLY — checked here
// on the server, the same as /admin/<section>, and again by every API route the panel calls.
export default async function AdminIndex({ searchParams }: { searchParams: Promise<{ at?: string | string[] }> }) {
  if (!(await isSignedIn())) return <SignInToSee />;
  if (!(await requireAdmin())) redirect("/");
  const { at } = await searchParams;
  return <AdminPopout at={isAddress(at) ? at : undefined} />;
}
