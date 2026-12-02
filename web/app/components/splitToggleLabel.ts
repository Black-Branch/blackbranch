import { COMMUNITY } from "../lib/communityName.ts";

/**
 * The split toggle's name. Joined, the button stays (pressed) and UN-joins the pair: k, 2026-11-17,
 * "no button to unjoin live + community tab?" — before, the bar's split button was drawn only while
 * the pair was apart, and the one way back was clicking a pane header, which says "Expand" and is
 * not there at all once page tabs share the bar ("Live · Community"). ChatTabBar renders the toggle in
 * the bar; FoldedTabControl renders the SAME toggle in its floating pill once the bar is folded. One
 * function, so the two cannot drift apart. Since task 95 any two tabs can be the pair: `names` are
 * the pair's (joined) or the pair a press would make (apart), in the bar's order (useChatSplitView).
 */
export function splitToggleLabel(split: boolean, names: readonly [string, string] = ["Live", COMMUNITY]): string {
  const [a, b] = names;
  return split ? `Unsplit — show ${a} or ${b}, one at a time` : `Split view — ${a} and ${b} side by side`;
}
