import { notFound } from "next/navigation";
import { modulesOff } from "@/app/lib/moduleRunningServer";
import { siteName } from "@/app/lib/siteName";
import { CaptionsPopout } from "@/app/features/player";

export const metadata = { title: `Subtitles · ${siteName()}` };

// The subtitles' window popped out to a browser window (features/player/Captions.tsx): its own
// caption feed, held as long as the page that opened it holds them. Nothing here where the
// captions module is off.
export default async function SubtitlesPopoutPage() {
  if ((await modulesOff()).includes("captions")) notFound();
  return <CaptionsPopout />;
}
