"use client";

import { useRouter } from "next/navigation";
import { AdminWindow, type AdminSection } from "@/app/features/instance";
import { closePopoutPage } from "@/app/components/PopoutClose";

// /admin?at=<address> and /admin/<section> — the admin window as its own page, with the open place
// kept in the URL. Neither named: the panel reopens where it was left.
export default function AdminPopout({ section, sub, at }: { section?: AdminSection; sub?: string; at?: string }) {
  const router = useRouter();
  return (
    <AdminWindow popout section={section} sub={sub} at={at}
      // Opens a Mod Panel place that the admin search found.
      onOpenMod={(p) => router.push(`/mod?place=${encodeURIComponent(p)}`)}
      onClose={() => closePopoutPage(() => router.push("/"))} />
  );
}
