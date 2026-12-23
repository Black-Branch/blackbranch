// The languages of the subtitles: ONE fixed menu the install's two settings pick from
// (`captions.spokenLanguage`, `captions.translateLanguages`, config/instance-schema.mjs). Each entry
// its code (the transcript's and the subtitle track's language), its name in its own language (the
// player's menu, the Admin Panel) and its English name (the translation prompt).
// Only languages the translation prompt and the player both serve: written left to right, words
// parted by spaces (the after-stream translation is cut into lines at spaces).
//
// stream-api reads it for the live translations and the after-stream text (captions.js,
// after-stream-text.js, recording-subtitles.js); web for the player's menu, the viewer's saved pick,
// a past stream's transcript order and the Admin Panel's words.
//
// Do not import this file from a package: each package carries a GENERATED, byte-identical copy
// (`node tools/gen-instance-schema.mjs`; the package's `check:instance-schema` fails when it drifts):
//   stream-api/captionLanguages.generated.js (CommonJS)
//   web/app/lib/captionLanguages.generated.mjs (ESM)
// So this file imports NOTHING and exports ONE name.

export const CAPTION_LANGUAGES = (() => {
  /** The menu, in the order every list of it is shown and translated in. */
  const MENU = Object.freeze([
    { code: 'en', own: 'English', english: 'English' },
    { code: 'es', own: 'Español', english: 'Spanish' },
    { code: 'pt', own: 'Português', english: 'Portuguese (Brazil)' },
    { code: 'fr', own: 'Français', english: 'French' },
    { code: 'de', own: 'Deutsch', english: 'German' },
    { code: 'it', own: 'Italiano', english: 'Italian' },
    { code: 'nl', own: 'Nederlands', english: 'Dutch' },
    { code: 'pl', own: 'Polski', english: 'Polish' },
    { code: 'sv', own: 'Svenska', english: 'Swedish' },
    { code: 'tr', own: 'Türkçe', english: 'Turkish' },
    { code: 'id', own: 'Bahasa Indonesia', english: 'Indonesian' },
    { code: 'ru', own: 'Русский', english: 'Russian' },
    { code: 'uk', own: 'Українська', english: 'Ukrainian' },
  ].map((l) => Object.freeze(l)));
  const CODES = Object.freeze(MENU.map((l) => l.code));
  /** The settings' defaults: the words as spoken in English, translated into these four. */
  const DEFAULT_SPOKEN = 'en';
  const DEFAULT_TARGETS = Object.freeze(['es', 'pt', 'fr', 'de']);

  const entry = (code) => MENU.find((l) => l.code === code) || null;

  /**
   * The two settings as they apply: `spoken` a code of the menu (anything else: the default), and
   * `targets` the chosen codes in the menu's order, the spoken language never among them (a value
   * that is not a list: the default). `offered`: the spoken language first, then the targets.
   * @param {unknown} spoken
   * @param {unknown} targets
   * @returns {{ spoken: string, targets: string[], offered: string[] }}
   */
  function resolve(spoken, targets) {
    const s = typeof spoken === 'string' && CODES.includes(spoken) ? spoken : DEFAULT_SPOKEN;
    const chosen = Array.isArray(targets) ? targets : DEFAULT_TARGETS;
    const t = CODES.filter((c) => c !== s && chosen.includes(c));
    return { spoken: s, targets: t, offered: [s, ...t] };
  }

  return Object.freeze({ MENU, CODES, DEFAULT_SPOKEN, DEFAULT_TARGETS, entry, resolve });
})();
