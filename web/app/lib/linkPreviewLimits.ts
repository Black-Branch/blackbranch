// Which urls in a message become link-preview cards.

/** A message that already carries a bridged Discord embed gets no cards — the
 *  embed IS the preview, and a card per href would duplicate it several times
 *  over (up to a dozen /api/og fetches for one FixTweet-style message).
 *  Otherwise the message's own preview links as textFormat.ts's uniqueUrls gives
 *  them: one card per thing shown (every address of one tweet is one), the first
 *  three, in message order. */
export function previewCandidates(urls: string[], hasEmbed: boolean): string[] {
  return hasEmbed ? [] : urls;
}
