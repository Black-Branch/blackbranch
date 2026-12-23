// The subtitle languages this site's viewers ask for, forwarded to stream-api (captions.js), which
// translates only into a language asked for in the last 2 minutes. Every open tab's 30 s status poll
// carries its pick (`cc`); this process forwards each language at most once per 30 s, however many
// tabs ask, so stream-api hears about it well inside its window. SERVER ONLY, fire-and-forget: the
// status route never waits on it, and a failure costs at most one 30 s round of translation.

import { streamApiFetch } from "./streamApi.ts";
import { instanceResolve } from "./instanceConfigServer.ts";
import { CAPTION_LANGUAGES } from "./captionLanguages.generated.mjs";

const EVERY_MS = 30_000;

/** The install's translation languages now (`captions.spokenLanguage`, `captions.translateLanguages`). */
function installTargets(): readonly string[] {
  return CAPTION_LANGUAGES.resolve(instanceResolve("captions.spokenLanguage").value, instanceResolve("captions.translateLanguages").value).targets;
}

/**
 * One poll's `cc` value. Forwards it when it is a language to translate into (`targets`, read at
 * each poll) and it was not forwarded in the last 30 s. `send` is the forward.
 * @test-only captionsWant.test.ts gives it a forward and languages of its own; production uses noteCaptionLang, below.
 */
export function createCaptionsWant(send: (lang: string) => Promise<unknown>, targets: () => readonly string[] = () => CAPTION_LANGUAGES.DEFAULT_TARGETS) {
  const last = new Map<string, number>();
  return function note(raw: string | null, now: number = Date.now()): void {
    if (!raw || !targets().includes(raw)) return;
    const at = last.get(raw);
    if (at !== undefined && now - at < EVERY_MS) return;
    last.set(raw, now);
    // A failed forward is retried by the next poll that asks, not 30 s later.
    send(raw).catch(() => { last.delete(raw); });
  };
}

/** This process's one forwarder. */
export const noteCaptionLang = createCaptionsWant(async (lang) => {
  const res = await streamApiFetch("/captions/want", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ langs: [lang] }),
  }, 3000);
  // 404: the captions module is off; nothing to translate, and nothing to retry soon.
  if (!res.ok && res.status !== 404) throw new Error(`stream-api answered ${res.status}`);
}, installTargets);
