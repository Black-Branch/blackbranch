import Link from "next/link";
import { SITE_NAME } from "@/app/lib/legal";

// A page that needs a signed-in person, opened signed out (the Admin Panel, the Mod Panel, the old
// account settings address): one plain line and the sign-in button, the 404 page's shape. It says
// nothing about what the page is — the same words for every one of them (task 62). Server component.
export default function SignInToSee() {
  return (
    <div className="h-dvh overflow-y-auto bg-canvas text-strong flex items-center justify-center px-6">
      <div className="w-full max-w-md text-center">
        <h1 className="text-3xl font-bold tracking-tight text-strong">Sign in to see this</h1>
        <div className="mt-8 flex flex-col items-center gap-3">
          <a
            href="/auth/signin"
            className="inline-block rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90"
          >
            Sign in
          </a>
          <Link href="/" className="text-sm text-muted hover:text-body-dim transition-colors">
            Back to {SITE_NAME}
          </Link>
        </div>
      </div>
    </div>
  );
}
