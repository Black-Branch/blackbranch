"use client";

// THE attach flow of a composer that sends into a Matrix room: pick (or paste) files, each waits as a
// chip with ✕ until Send, Send uploads them in order with the typed text as the first one's caption,
// and an encrypted room gets ciphertext (the key rides inside the encrypted event, never a plaintext
// url). Two composers use it: the Community box (MatrixInput) and the live chat's box while a DM
// holds it (ChatInput, the binding's `attach`; k 2026-11-17: "in a dm within chat there should be an
// attachments button"). One implementation, so a DM in the live chat sends a file exactly as the
// Community DM view does.
//
// SDK-free at runtime (types only, the event type as its literal): the live chat's composer is on
// every page's first load, and matrix-js-sdk must not be (matrixSdkGraph.test.ts).

import React, { useCallback, useEffect, useRef, useState } from "react";
import type { MatrixClient, Room } from "matrix-js-sdk";
import { File as FileIcon, Paperclip, X } from "@phosphor-icons/react/dist/ssr";
import { isEncryptedRoom } from "@/app/lib/roomEncrypted";
import { encryptAttachment } from "@/app/lib/matrixEncryptAttachment";
import { threadRelation } from "@/app/lib/matrixThreads";
import { pickMsgtype, probeMediaInfo, uploadLimitBytes, tooLargeNote, uploadFailedNote } from "@/app/lib/mediaInfo";
import { ctlBox, ctlClass, CTL_ICON } from "@/app/lib/composerControls";
import { keepFocus } from "@/app/lib/keepFocus";
import { CHAT_FONT_SM } from "@/app/lib/chatFont";

const MAX_STAGED = 10;
type StagedFile = { id: number; file: File };
const NO_FILES: StagedFile[] = [];
let stagedSeq = 0;
// EventType.RoomMessage's literal: a value import of the enum would put the SDK on the first load.
const ROOM_MESSAGE = "m.room.message";

/**
 * Upload one file and build its message: `body` is the caption when there is
 * one, else the file name; `filename` always names the file. Encrypted rooms
 * upload ciphertext and carry the key in `file` (no plaintext `url`).
 */
async function uploadAttachment(client: MatrixClient, room: Room, file: File, caption: string): Promise<Record<string, unknown>> {
  const msgtype = pickMsgtype(file.type);
  const info: Record<string, unknown> = { mimetype: file.type, size: file.size, ...(await probeMediaInfo(file)) };
  const base = { msgtype, body: caption || file.name, filename: file.name, info };
  if (isEncryptedRoom(room)) {
    const { data, file: encMeta } = await encryptAttachment(await file.arrayBuffer());
    const up = await client.uploadContent(
      new Blob([data], { type: "application/octet-stream" }),
      { name: file.name, type: "application/octet-stream", includeFilename: false }
    );
    return { ...base, file: { ...encMeta, url: up.content_uri } };
  }
  const up = await client.uploadContent(file, { name: file.name, type: file.type });
  return { ...base, url: up.content_uri };
}

/** A staged file: a thumbnail for a picture, the name for anything else, and its ✕. */
function StagedChip({ file, onRemove }: { file: File; onRemove: () => void }) {
  const isImage = file.type.startsWith("image/");
  const imgRef = useRef<HTMLImageElement>(null);
  // The preview URL lives exactly as long as the chip: made and revoked by one effect.
  useEffect(() => {
    const img = imgRef.current;
    if (!img) return;
    const url = URL.createObjectURL(file);
    img.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return (
    <li data-attachment-chip={file.name} title={file.name} className="relative shrink-0 rounded-lg bg-surface-2 border border-edge">
      {isImage ? (
        <img ref={imgRef} alt={file.name} className="block h-16 w-16 rounded-lg object-cover" />
      ) : (
        <span className="flex h-16 w-32 items-center gap-1.5 px-2 text-secondary" style={{ fontSize: CHAT_FONT_SM }}>
          <FileIcon size={18} weight="bold" className="shrink-0" />
          <span className="truncate">{file.name}</span>
        </span>
      )}
      {/* The corner is placed by the span: tap-hit-44 sets position on the button itself. */}
      <span className="absolute -top-1.5 -right-1.5">
        <button
          type="button"
          onClick={onRemove}
          onMouseDown={keepFocus}
          aria-label={`Remove ${file.name}`}
          title="Remove"
          className="tap-hit-44 flex h-5 w-5 items-center justify-center rounded-full bg-surface-3 border border-edge text-strong hover:brightness-110"
        >
          <X size={12} weight="bold" />
        </button>
      </span>
    </li>
  );
}

export type ComposerAttachments = ReturnType<typeof useComposerAttachments>;

/** The message a file answers: its id, and its sender (mentioned, as a typed reply mentions). */
export type AttachmentReply = { eventId: string; senderUserId: string };

/** The fields a file's message gains as a reply: the relation and the mention buildMatrixMessage
 *  gives a typed reply (a file has no quote fallback: its body is its caption or name). */
function attachmentReplyFields(reply: AttachmentReply): Record<string, unknown> {
  return {
    "m.relates_to": { "m.in_reply_to": { event_id: reply.eventId } },
    ...(reply.senderUserId ? { "m.mentions": { user_ids: [reply.senderUserId] } } : {}),
  };
}

/**
 * The staging state of one composer. `room` absent (no client, no room, a DM with no room yet) =
 * no attaching at all. Staged files and the note belong to the room — and the thread — they were
 * made in: changing either drops them (reset during render, so the new place never paints them).
 */
export function useComposerAttachments({ client, room, thread, reply, value, onChange, onSent, inputRef, dropZoneRef }: {
  client: MatrixClient | null | undefined;
  room: Room | null | undefined;
  /** The thread this box replies in: every file then carries the m.thread relation a typed reply
   *  carries; the first falls back to `latestId()` (read at send time), each later one to the file
   *  sent before it. Absent: the main timeline, no relation. */
  thread?: { rootId: string; latestId: () => string };
  /** Outside a thread, the message the box is replying to (read at send time): the first file
   *  carries the reply relation and mention a typed reply carries. */
  reply?: () => AttachmentReply | undefined;
  /** The box's text: the first file's caption, cleared once that file is sent. */
  value: string;
  onChange: (v: string) => void;
  /** Staged files all went: the last posted event (a failed send reports nothing). */
  onSent?: (eventId: string) => void;
  /** The box: a paste of files stages them. */
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  /** The room around the box: files dropped on it stage like a paste, and it carries
   *  `data-file-drop` while files are dragged over it. Absent: no drop. */
  dropZoneRef?: React.RefObject<HTMLElement | null>;
}) {
  const [uploading, setUploading] = useState(false);
  // Attachments work in both unencrypted channels and E2EE DMs: in encrypted
  // rooms the bytes are AES-CTR encrypted client-side before upload.
  const canUpload = !!room && !!client;
  const scope = room ? (thread ? `${room.roomId}\u0000${thread.rootId}` : room.roomId) : null;
  const [stage, setStage] = useState<{ scope: string | null; files: StagedFile[] }>({ scope, files: [] });
  const [noteState, setNoteState] = useState<{ scope: string | null; forms: string[] } | null>(null);
  const [seenScope, setSeenScope] = useState(scope);
  if (seenScope !== scope) {
    setSeenScope(scope);
    setStage({ scope, files: [] });
    setNoteState(null);
  }
  const staged = stage.scope === scope ? stage.files : NO_FILES;
  const noteForms = noteState && noteState.scope === scope ? noteState.forms : null;
  const noteText = noteForms?.[0] ?? null;
  // The field shows its note only while empty; with a draft kept (a caption
  // whose upload failed) the same line sits under the chips instead.
  const fieldNote = noteText && !value ? { text: noteText, forms: noteForms ?? undefined, onDismiss: () => setNoteState(null) } : null;
  const lineNote = noteText && value ? noteText : null;

  const stageFiles = useCallback(
    async (picked: File[]) => {
      if (!client || !scope || picked.length === 0) return;
      const limit = await uploadLimitBytes(client);
      const fits = limit == null ? picked : picked.filter((f) => f.size <= limit);
      const add = fits.slice(0, Math.max(0, MAX_STAGED - staged.length)).map((file) => ({ id: ++stagedSeq, file }));
      if (limit != null && fits.length < picked.length) setNoteState({ scope, forms: tooLargeNote(limit) });
      else if (add.length < fits.length) setNoteState({ scope, forms: [`Up to ${MAX_STAGED} files at a time`] });
      else setNoteState(null);
      if (add.length === 0) return;
      setStage((s) => ({ scope, files: [...(s.scope === scope ? s.files : []), ...add].slice(0, MAX_STAGED) }));
    },
    [client, scope, staged.length]
  );

  const unstage = useCallback((forScope: string, id: number) => {
    setStage((s) => (s.scope === forScope ? { ...s, files: s.files.filter((f) => f.id !== id) } : s));
  }, []);

  // Enter or Send with files staged: the first file carries the text as its
  // caption, the others go bare. An upload that fails stops here and keeps that
  // file (and the text, if it was not sent yet) for the next Send.
  const sendStaged = useCallback(
    async (text: string) => {
      if (!client || !room || !scope || uploading) return;
      const target = room;
      const at = scope;
      const files = staged;
      setUploading(true);
      setNoteState(null);
      let caption = text.trim();
      // In a thread, the first file falls back to the thread's newest event and
      // each later one to the file before it, so plain clients keep them in order.
      let fallback = thread ? thread.latestId() : null;
      let answers = thread ? undefined : reply?.();
      let lastId: string | null = null;
      try {
        for (const { id, file } of files) {
          let content: Record<string, unknown>;
          try {
            content = await uploadAttachment(client, target, file, caption);
          } catch (e) {
            console.error("[Matrix] upload failed", e);
            setNoteState({ scope: at, forms: uploadFailedNote(file.name) });
            return;
          }
          if (thread && fallback) content["m.relates_to"] = threadRelation(thread.rootId, fallback);
          if (answers) { Object.assign(content, attachmentReplyFields(answers)); answers = undefined; }
          unstage(at, id);
          if (caption) { caption = ""; onChange(""); }
          // A send that fails stays in the timeline as "Not sent" with Retry (localEcho.ts).
          const res = await client
            .sendEvent(target.roomId, ROOM_MESSAGE as never, content as never)
            .catch((e: unknown) => { console.error("[Matrix] attachment send failed", e); return null; });
          if (res?.event_id) { lastId = res.event_id; fallback = res.event_id; }
        }
        if (lastId) onSent?.(lastId);
      } finally {
        setUploading(false);
      }
    },
    [client, room, scope, thread, reply, uploading, staged, unstage, onChange, onSent]
  );

  // Paste stages too: every file on the clipboard, not only the first.
  useEffect(() => {
    const el = inputRef.current;
    if (!el || !canUpload) return;
    function onPaste(e: ClipboardEvent) {
      const files = Array.from(e.clipboardData?.items ?? [])
        .filter((it) => it.kind === "file")
        .map((it) => it.getAsFile())
        .filter((f): f is File => !!f);
      if (files.length) { e.preventDefault(); void stageFiles(files); }
    }
    el.addEventListener("paste", onPaste);
    return () => el.removeEventListener("paste", onPaste);
  }, [inputRef, canUpload, stageFiles]);

  // A drop of files on the room stages them the same way. Only a drag that carries files is
  // taken: text or a link keeps the browser's own drop into the box. The mark is set on every
  // dragover rather than counted over enters and leaves (a child's leave cannot strand it:
  // the next dragover sets it again), and goes on a leave out of the room, a cancelled drag
  // (its last leave has no related target) and a drop.
  useEffect(() => {
    const zone = dropZoneRef?.current;
    if (!zone || !canUpload) return;
    const z = zone;
    const carriesFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const mark = (on: boolean) => { if (on) z.setAttribute("data-file-drop", ""); else z.removeAttribute("data-file-drop"); };
    function onOver(e: DragEvent) {
      if (!carriesFiles(e)) return;
      e.preventDefault(); // a drop target: without it the browser opens the file
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      mark(true);
    }
    function onLeave(e: DragEvent) {
      const to = e.relatedTarget as Node | null; // a drag's related target is an element or null
      if (to && z.contains(to)) return;
      mark(false);
    }
    function onDrop(e: DragEvent) {
      mark(false);
      if (!carriesFiles(e)) return;
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length) void stageFiles(files);
    }
    z.addEventListener("dragenter", onOver);
    z.addEventListener("dragover", onOver);
    z.addEventListener("dragleave", onLeave);
    z.addEventListener("drop", onDrop);
    return () => {
      z.removeEventListener("dragenter", onOver);
      z.removeEventListener("dragover", onOver);
      z.removeEventListener("dragleave", onLeave);
      z.removeEventListener("drop", onDrop);
      mark(false);
    };
  }, [dropZoneRef, canUpload, stageFiles]);

  return { canUpload, uploading, staged, scope, stageFiles, unstage, sendStaged, fieldNote, lineNote };
}

/** The paperclip: the composer's "Attach a file" control (the same size and skin as every other
 *  composer control, lib/composerControls), with its hidden file input. Folds while composing. */
export function AttachButton({ att, disabled, collapsed }: { att: ComposerAttachments; disabled?: boolean; collapsed: boolean }) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  if (!att.canUpload) return null;
  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          e.target.value = "";
          void att.stageFiles(picked);
        }}
      />
      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        onMouseDown={keepFocus}
        disabled={disabled || att.uploading}
        title="Attach a file"
        aria-label="Attach a file"
        className={`composer-collapsible ${ctlClass(false)} ${att.uploading ? "animate-pulse" : ""}`}
        data-collapsed={collapsed ? "true" : "false"}
        style={ctlBox}
      >
        <Paperclip size={CTL_ICON} weight="bold" />
      </button>
    </>
  );
}

/** What the field's `attachments` slot shows: the staged chips and, with a draft kept, the note. */
export function stagedFilesSlot(att: ComposerAttachments): React.ReactNode {
  const { staged, scope, lineNote, unstage } = att;
  if (!((staged.length && scope) || lineNote)) return null;
  return (
    <>
      {staged.length > 0 && scope && (
        <ul className="flex gap-2 overflow-x-auto pt-1.5 pr-1.5" aria-label="Files to send">
          {staged.map((f) => (
            <StagedChip key={f.id} file={f.file} onRemove={() => unstage(scope, f.id)} />
          ))}
        </ul>
      )}
      {lineNote && (
        <p data-attachment-note role="status" className="mt-1 px-1 text-secondary" style={{ fontSize: CHAT_FONT_SM }}>
          {lineNote}
        </p>
      )}
    </>
  );
}
