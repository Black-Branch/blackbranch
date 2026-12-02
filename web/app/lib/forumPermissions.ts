// What the Forums tab OFFERS a viewer on a post or a comment. The homeserver decides in the end —
// an edit counts only from the message's own sender (the reader reads no one else's), a delete only
// with the power to redact — so this is the menu, not the guard; it must never offer more than the
// room would (the community row's rules: MatrixMessageRow canEdit / maySendRedactionForEvent).
//
// `.ts` relative imports: node --test loads this module (dockState.ts says why).

export type ForumViewer = { matrixId: string | null; canModerate: boolean };
type Msg = { sender: string; removed?: boolean; content: Record<string, unknown> };

/** Own message, not removed — a post (its title and words) or a comment, a picture's caption among
 *  them: the edit keeps the file (buildEditContent). The room's rule since the same change. */
export function canEdit(v: ForumViewer, m: Msg): boolean {
  return !!v.matrixId && !m.removed && m.sender === v.matrixId;
}

/** Own message, or anyone's for a viewer whose power reaches the room's redact level. */
export function canDelete(v: ForumViewer, m: Msg): boolean {
  if (!v.matrixId || m.removed) return false;
  return m.sender === v.matrixId || v.canModerate;
}

/** A vote on someone else's message (your own carries its fixed +1). */
export function canVote(v: ForumViewer, m: Msg): boolean {
  return !!v.matrixId && !m.removed && m.sender !== v.matrixId;
}
