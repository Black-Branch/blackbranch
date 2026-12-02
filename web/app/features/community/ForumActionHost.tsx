"use client";

import { useEffect, useRef, useState } from "react";
import { EventType } from "matrix-js-sdk";
import type { MatrixEvent, Room, TimelineEvents } from "matrix-js-sdk";
import { useMatrixClient, useStartMatrixClient, MATRIX_READINESS_KEY } from "@/app/lib/MatrixClientContext";
import { BootSequence, Window } from "@/app/components/chrome";
import { MatrixInput } from "@/app/components/MatrixInput";
import { buildEditContent, buildMatrixMessage } from "@/app/lib/buildMatrixMessage";
import { threadRelation, threadReplyTo } from "@/app/lib/matrixThreads";
import { useEmotes } from "@/app/lib/useEmotes";
import { postJson } from "@/app/lib/http";
import { dropEcho, echoState, localEchoOf, retryEcho } from "@/app/lib/localEcho";
import { NotSentLine } from "@/app/components/NotSentLine";
import type { ForumAction, ForumReplyTarget } from "@/app/lib/forumModel";
import { matrixServerName } from "@/app/lib/matrixConfig";
import { useRoomActions } from "@/app/lib/useRoomActions";
import { stripReplyFallback } from "@/app/lib/stripReplyFallback";
import { NewPostModal } from "./NewPostModal";

// Forum ACTIONS from the Forums tab: reading never boots the client;
// a signed-in viewer's action mounts this, which starts the client
// (deliberate intent — an allowlisted starter in matrixIdentity.test.ts),
// shows the boot sequence until the room is in the store, joins it if the
// viewer is not a member yet, then does what the room does: the same NewPostModal
// (also to edit a post), a thread composer that sends exactly what ThreadPanel sends
// (a reply to one comment adds the real m.in_reply_to Timeline sends), the shared edit
// builder, and the room's own react / un-react / delete (useRoomActions — Matrix power
// decides a delete; never a second delete path).
// Loaded with next/dynamic by the tab, so the SDK stays off its static graph.
const BOOT_KEYS = [MATRIX_READINESS_KEY] as const;

const TITLES: Record<ForumAction["kind"], string> = {
  post: "New post", reply: "Reply", editPost: "Edit post", editComment: "Edit comment",
  react: "React", unreact: "React", delete: "Delete",
};

export function ForumActionHost({ action, onDone, onClose }: {
  action: ForumAction;
  /** The new event's id (null when the send answered without one, or for a reaction/delete). */
  onDone: (eventId: string | null) => void;
  onClose: () => void;
}) {
  useStartMatrixClient();
  const { client, status, retry } = useMatrixClient();
  const [joinError, setJoinError] = useState(false);
  const [joined, setJoined] = useState(false);
  const joining = useRef(false);
  const room = client?.getRoom(action.roomId) ?? null;
  const member = room?.getMyMembership() === "join";

  useEffect(() => {
    if (!client || status !== "ready" || member || joining.current) return;
    joining.current = true;
    client.joinRoom(action.roomId, { viaServers: [matrixServerName()] })
      .then(() => setJoined(true))
      .catch((e: unknown) => { console.error("[forum] join failed", e); setJoinError(true); })
      .finally(() => { joining.current = false; });
  }, [client, status, member, action.roomId]);

  if (!client || status !== "ready" || !room || (!member && !joined)) {
    return (
      <Window presentation="dialog" name="Forum" title={TITLES[action.kind]} onClose={onClose} width={420}>
        <div className="p-5">
          {joinError
            ? <p className="text-sm text-secondary">Couldn&apos;t join this forum. Try again in a moment.</p>
            : <BootSequence keys={BOOT_KEYS} label={action.kind === "post" || action.kind === "reply" ? "Preparing to post" : "Getting ready"} onRetry={retry} />}
        </div>
      </Window>
    );
  }
  switch (action.kind) {
    case "post":
      return <NewPostModal room={room} onClose={onClose} onPosted={(id) => onDone(id)} />;
    case "editPost":
      return (
        <NewPostModal room={room} onClose={onClose} onPosted={(id) => onDone(id)}
          edit={{ eventId: action.eventId, original: action.original }}
          initialTitle={action.title} initialBody={action.body} initialTags={action.tags} />
      );
    case "reply":
      return (
        <ReplyComposer
          roomId={action.roomId}
          rootId={action.rootId}
          latestId={action.latestId}
          rootSenderName={action.rootSenderName}
          replyTo={action.replyTo ?? null}
          onDone={onDone}
          onClose={onClose}
        />
      );
    case "editComment":
      return <EditComment room={room} eventId={action.eventId} body={action.body} original={action.original} onDone={onDone} onClose={onClose} />;
    default:
      return <QuickAction room={room} action={action} onDone={onDone} />;
  }
}

/** React, un-react and delete: no dialog once the client is up — the room's own handlers, then done. */
function QuickAction({ room, action, onDone }: {
  room: Room;
  action: Extract<ForumAction, { kind: "react" | "unreact" | "delete" }>;
  onDone: (id: string | null) => void;
}) {
  const { client } = useMatrixClient();
  const { handleReactTo, handleDeleteById } = useRoomActions(client, room);
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    const run = async () => {
      if (action.kind === "react") await handleReactTo(action.eventId, action.key, action.mxc ? { mxc: action.mxc, shortcode: action.key } : undefined);
      else if (action.kind === "unreact") await handleDeleteById(action.reactionId);
      else {
        // A message's grouped files go first, its words last: a stop half way leaves a message
        // that still shows and can be deleted again — never pictures under nothing.
        for (const id of action.attachmentIds) await handleDeleteById(id);
        await handleDeleteById(action.eventId);
      }
    };
    void run().finally(() => onDone(null));
  }, [action, handleReactTo, handleDeleteById, onDone]);
  return null;
}

/** A comment's words, edited with the room's edit builder (m.replace, the "(edited)" mark). */
function EditComment({ room, eventId, body, original, onDone, onClose }: {
  room: Room; eventId: string; body: string; original: Record<string, unknown>; onDone: (id: string | null) => void; onClose: () => void;
}) {
  const { client } = useMatrixClient();
  const emotes = useEmotes();
  const [input, setInput] = useState(() => stripReplyFallback(body));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  const save = async () => {
    const text = input.trim();
    if (!client || !text || sending) return;
    setSending(true);
    setError(false);
    try {
      const content = buildEditContent(text, emotes, eventId, [], original);
      await client.sendEvent(room.roomId, EventType.RoomMessage, content as unknown as TimelineEvents[EventType.RoomMessage]);
      onDone(eventId);
    } catch (e) {
      console.error("forum edit failed", e);
      setError(true);
    } finally {
      setSending(false);
    }
  };
  return (
    <Window presentation="dialog" name="Edit comment" title="Edit comment" onClose={onClose} width={512}>
      <form className="p-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {error && <p className="mb-2 text-sm text-secondary">Couldn&apos;t save the edit. Try again.</p>}
        <MatrixInput value={input} onChange={setInput} onSubmit={() => { void save(); }} placeholder="Edit comment…" disabled={sending} isSignedIn hideUserMenu />
      </form>
    </Window>
  );
}


function ReplyComposer({ roomId, rootId, latestId, rootSenderName, replyTo, onDone, onClose }: {
  roomId: string; rootId: string; latestId: string; rootSenderName: string; replyTo: ForumReplyTarget | null;
  onDone: (id: string | null) => void; onClose: () => void;
}) {
  const { client } = useMatrixClient();
  const emotes = useEmotes();
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  // A reply that did not reach the server: kept here with Retry/Delete, never put back in the box
  // (a second press would send it twice) — the community's one rule for a failed send.
  const [failed, setFailed] = useState<{ ev: MatrixEvent; body: string } | null>(null);
  const [, rerender] = useState(0);
  const room = client?.getRoom(roomId) ?? undefined;
  const posted = (nid: string | null) => {
    // Reddit-style: your own comment starts auto-upvoted (+1, immutable).
    if (nid) postJson("/api/forum/vote", { roomId, eventId: nid, vote: 1 }).catch(() => {});
    onDone(nid);
  };
  const send = async () => {
    const body = input.trim();
    if (!client || !body || sending || failed) return;
    setSending(true);
    setInput("");
    const txnId = client.makeTxnId();
    try {
      // The same relation ThreadPanel writes: tied to the root, falling back as
      // a reply to the latest event so plain clients still show it in context. Answering one
      // comment: Timeline's reply (its quote fallback and mention) plus the real m.in_reply_to.
      const replyCtx = replyTo
        ? { eventId: replyTo.eventId, roomId, senderUserId: replyTo.sender, senderLabel: replyTo.senderName, body: stripReplyFallback(replyTo.body) }
        : undefined;
      const content = buildMatrixMessage(body, emotes, replyCtx) as Record<string, unknown>;
      content["m.relates_to"] = replyTo ? threadReplyTo(rootId, replyTo.eventId) : threadRelation(rootId, latestId);
      const res = await client.sendEvent(roomId, EventType.RoomMessage, content as unknown as TimelineEvents[EventType.RoomMessage], txnId);
      posted(res?.event_id ?? null);
    } catch (e) {
      console.error("forum reply failed", e);
      const echo = room ? localEchoOf(room, txnId) : null;
      // No echo means nothing was made: then, and only then, the text goes back in the box.
      if (echo) setFailed({ ev: echo, body });
      else setInput(body);
    } finally {
      setSending(false);
    }
  };
  const retry = async () => {
    if (!client || !room || !failed) return;
    setSending(true);
    await retryEcho(client, room, failed.ev);
    setSending(false);
    if (echoState(failed.ev) === "sent") posted(failed.ev.getId() ?? null);
    else rerender((n) => n + 1);
  };
  const drop = () => {
    if (!client || !failed) return;
    dropEcho(client, failed.ev);
    setFailed(null);
  };
  return (
    <Window presentation="dialog" name="Reply" title={replyTo ? `Reply to ${replyTo.senderName}` : `Reply to ${rootSenderName}'s thread`} onClose={onClose} width={512}>
      <form className="p-4" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        {replyTo && (
          // The comment being answered, as the reply will show it (the room's quote line).
          <div data-replying-to="" className="mb-2 pl-2 border-l-2 border-control text-muted truncate" style={{ fontSize: "var(--text-chat-xs)" }}>
            <span className="text-secondary font-medium">{replyTo.senderName}</span> {stripReplyFallback(replyTo.body).split("\n")[0]}
          </div>
        )}
        {failed && (
          <div className="mb-3">
            <p className="text-body opacity-60 whitespace-pre-wrap break-words" style={{ fontSize: "var(--text-chat-sm)" }}>{failed.body}</p>
            {echoState(failed.ev) === "failed" && <NotSentLine onRetry={() => void retry()} onDelete={drop} />}
          </div>
        )}
        <MatrixInput
          value={input}
          onChange={setInput}
          onSubmit={() => { void send(); }}
          placeholder={replyTo ? `Reply to ${replyTo.senderName}…` : `Reply to ${rootSenderName}'s thread…`}
          // One reply per dialog: a failed one is retried or deleted first.
          disabled={sending || !!failed}
          isSignedIn
          hideUserMenu
          room={room}
          // A file reply is a reply, not a new post: the same relation send() writes.
          thread={{ rootId, latestId: () => replyTo?.eventId ?? latestId }}
          onSent={posted}
        />
      </form>
    </Window>
  );
}
