// The in-house player when the page is put away (ticket #265: "I can't minimize the stream and do
// other things on my phone while I continue to watch it").
//
// WHAT STOPS PLAYBACK ON A HIDDEN PAGE IS THE BROWSER, NOT US. Nothing of ours pauses, mutes,
// tears down or unmounts the player on hide (k's ruling, 2026-09-10: never pause a backgrounded
// player). Read from the engines' own source, 2026-11-19 — not run on a phone:
//  · iOS / iPadOS (every browser there is WebKit): a <video> with a picture and sound is
//    interrupted when the app goes to the background and when the phone locks
//    (MediaSessionManagerIOS.mm: VideoAudio → BackgroundProcessPlaybackRestricted +
//    SuspendedUnderLockPlaybackRestricted). The exceptions: Picture in Picture, AirPlay, and a
//    stream with no video track (the "Audio only" rendition is MediaType Audio — unrestricted).
//  · Android Chrome, the low-latency (WebRTC) path: hiding the page stops painting frames and does
//    NOT pause (web_media_player_ms.cc OnPageHidden; Pause only on SuspendForFrameClosed), so the
//    sound goes on. Compatibility mode (HLS) is an ordinary media player: hidden + video = paused
//    unless in Picture in Picture (web_media_player_impl.cc ShouldPausePlaybackWhenHidden).
//  · Firefox for Android: "If you minimize Firefox while playing video/audio, it will continue to
//    play in the background" (support.mozilla.org, playing-videos-firefox-android).
// So the levers are Picture in Picture, and starting again by ourselves when the viewer comes
// back to a picture the browser paused. Everything here is a pure rule; the player applies it.
import { SOURCE_META, type LiveSource } from "./playerSource.ts";

/** Was the page hidden at any point of an attempt that started at `startedAt`? A frozen or
 *  throttled background page makes an attempt's clock lie — a connect that "took" four minutes
 *  was a phone in a pocket, not a network that blocks WebRTC. An edge AT `startedAt` is not
 *  inside it: a window that starts where the page came back has not been hidden. */
export function attemptWasHidden(s: { hiddenNow: boolean; lastHiddenEdgeAt: number | null; startedAt: number }): boolean {
  return s.hiddenNow || (s.lastHiddenEdgeAt !== null && s.lastHiddenEdgeAt > s.startedAt);
}

/** Coming back to the page: play again when the browser paused it in the background, never
 *  over a pause the viewer made (the player's button, the lock screen's). */
export function resumeOnReturn(s: { paused: boolean; pausedWhileHidden: boolean; viewerPaused: boolean }): boolean {
  return s.paused && s.pausedWhileHidden && !s.viewerPaused;
}

/** "Picture in picture when you leave the page" on this device: a stored "1"/"0" wins, anything
 *  else is absent and takes the device's default (on for a phone, settingsRegistry MOBILE_DEFAULTS). */
export function autoPipOn(raw: string | null, deviceDefault: boolean): boolean {
  if (raw === "1") return true;
  if (raw === "0") return false;
  return deviceDefault;
}

/** The Live menu's one line while the viewer is on an embed and the site's player is offered.
 *  Twitch, YouTube, Kick and the stream.place embed are other people's players in a frame: what
 *  they do on a hidden page is theirs (YouTube stops background play for non-Premium viewers),
 *  so this never switches anyone — it says where background play is, and a tap picks it.
 *  On an iPhone even our player is paused when Safari is left, unless it is in Picture in Picture. */
export function backgroundPlayHint(current: LiveSource, on: readonly LiveSource[], ios: boolean): string | null {
  if (current === "native" || !on.includes("native")) return null;
  // Named exactly as its row two lines up ("<site> player"), so the line points at something on screen.
  const name = SOURCE_META.native.label;
  return ios ? `Keeps playing in Picture in Picture: ${name}` : `Keeps playing when you leave the page: ${name}`;
}

type Artwork = { src: string; sizes?: string; type?: string };

/** What the lock screen and the notification shade show: the stream's own title and streamer,
 *  the streamer's picture first and the site icon behind it (a picture that fails to load must
 *  not leave the shade blank). */
export function mediaMetadataFor(d: {
  streamTitle: string; streamerName: string; streamerAvatar: string | null; site: string; icon: string;
}): { title: string; artist: string; artwork: Artwork[] } {
  const title = d.streamTitle.trim() || `${d.site} — Live`;
  const artist = d.streamerName.trim() || d.site;
  const artwork: Artwork[] = [];
  if (d.streamerAvatar) artwork.push({ src: d.streamerAvatar });
  artwork.push({ src: d.icon, sizes: "512x512", type: "image/png" });
  return { title, artist, artwork };
}
