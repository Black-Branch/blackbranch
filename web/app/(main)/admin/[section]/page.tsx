import { notFound, redirect } from "next/navigation";
import { requireAdmin } from "@/app/lib/admin";
import { isSignedIn } from "@/app/lib/authGuard";
import SignInToSee from "@/app/components/SignInToSee";
import { isAdminSection, isAddress } from "@/app/features/instance";
import { siteName } from "@/app/lib/siteName";
import AdminPopout from "./AdminPopout";

export const metadata = { title: `Admin panel · ${siteName()}` };
export const dynamic = "force-dynamic";

// The Admin Panel's page form: the same window as the floating one, as a page. ADMIN ONLY — checked
// here on the server (signed out: "Sign in to see this"; signed in without the role: sent home, before
// anything renders), and again by every API route
// the panel calls. Switching places inside it uses history.pushState and does not come back here.
// The old address form, kept so every link made before addresses (/admin?at=…) still lands: a
// group's name, or a section name from before the regroup (adminMoves.ts says where each opens).
export default async function AdminSectionPage({ params, searchParams }: {
  params: Promise<{ section: string }>;
  searchParams: Promise<{ sub?: string | string[]; at?: string | string[] }>;
}) {
  if (!(await isSignedIn())) return <SignInToSee />;
  if (!(await requireAdmin())) redirect("/");
  const { section } = await params;
  if (!isAdminSection(section)) notFound();
  const { sub, at } = await searchParams;
  return <AdminPopout section={section} sub={typeof sub === "string" ? sub : undefined} at={isAddress(at) ? at : undefined} />;
}
