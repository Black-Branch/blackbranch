// The chat box's words while a DM window holds it: "Message <name>" (Discord's "Message @name"),
// which is also the field's screen-reader name. One line at 390 px: a long name is cut here.
const MAX_LABEL = 24;

export function dmPlaceholder(label: string): string {
  return `Message ${label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL - 1)}…` : label}`;
}

/** The chat box's words while the help desk holds it (its greeting, `/support`): the next line goes
 *  to the help desk, not to chat. Short: one line at 390 px beside the help desk mark (look, task 62).
 *  @test-only outside this file: pinned by dmPlaceholder.test.ts. */
export const HELP_DESK_PLACEHOLDER = "Ask for help";

/** The chat box's words: who the next line goes to. A DM window holding the box wins (the line goes
 *  to it), then the help desk, else chat. */
export function composerPlaceholder({ dmLabel, helpDesk }: { dmLabel: string | null; helpDesk: boolean }): string {
  if (dmLabel !== null) return dmPlaceholder(dmLabel);
  return helpDesk ? HELP_DESK_PLACEHOLDER : "Send a message…";
}

/** A conversation with no messages yet, as a value (the open conversation's own empty state says
 *  "No messages yet"): the DM window's draft and the Community's DM draft pane print it from here,
 *  so the two never drift (task 105: one source for a shared line). */
export function conversationStart(name: string): string {
  return `No messages with ${name} yet`;
}
