"use client";

import React, { useCallback, useRef, useState } from "react";
import type { Room } from "matrix-js-sdk";
import { useEmotes } from "@/app/lib/useEmotes";
import { useEmoteAutocomplete } from "@/app/lib/useEmoteAutocomplete";
import { useMatrixClient } from "@/app/lib/MatrixClientContext";
import { EmoteCompletionList } from "./EmoteCompletionList";
import { ChatComposerField } from "./ChatComposerField";
import UserMenu from "./UserMenu";
import { PaperPlaneRight } from "@phosphor-icons/react/dist/ssr";
import { ctlBox, CTL_ICON } from "@/app/lib/composerControls";
import { keepFocus } from "@/app/lib/keepFocus";
import { AttachButton, stagedFilesSlot, useComposerAttachments, type AttachmentReply } from "./composerAttachments";
import { useMatrixGif } from "./useMatrixGif";
import { useSetting } from "@/app/lib/useSetting";

export function MatrixInput({
  value,
  onChange,
  onSubmit,
  onEscape,
  placeholder,
  disabled,
  inputRef: externalRef,
  isSignedIn,
  hideUserMenu,
  railBeside = false,
  room,
  thread,
  reply,
  onSent,
  onFilesSent,
  dropZoneRef,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  onEscape?: () => void;
  placeholder?: string;
  disabled?: boolean;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
  isSignedIn?: boolean;
  /** Split view: the live chat column already shows the user settings. */
  hideUserMenu?: boolean;
  /** The Community rail is docked beside this box (modes 2 and 3): its profile tile opens the same
   *  card, so the box draws no second one (#255). The UserMenu stays mounted headless — it is the
   *  hub that answers the tile and every other bb:open-* sender. */
  railBeside?: boolean;
  /** Current room — enables attachments (encrypted rooms upload ciphertext). */
  room?: Room;
  /**
   * The thread this box replies in (the thread panel, the forum Reply dialog).
   * Every file then carries the m.thread relation a typed reply carries; the
   * first falls back to `latestId()` (read at send time), each later one to
   * the file sent before it. Absent: the main channel, no relation.
   */
  thread?: { rootId: string; latestId: () => string };
  /** Outside a thread, the message the box replies to (read at send time): the first file answers it. */
  reply?: () => AttachmentReply | undefined;
  /** Staged files all went: the last posted event (a failed send reports nothing). */
  onSent?: (eventId: string) => void;
  /** Staged files all went (never a GIF): the Reply strip they answered clears. */
  onFilesSent?: () => void;
  /** The room around this box: files dropped on it are attached (composerAttachments). */
  dropZoneRef?: React.RefObject<HTMLElement | null>;
}) {
  const emotes = useEmotes();
  const { client } = useMatrixClient();
  const internalRef = useRef<HTMLTextAreaElement>(null);
  const inputRef = externalRef ?? internalRef;
  const [showEmotePicker, setShowEmotePicker] = useState(false);
  // Community › Return key (settingsRegistry communityReturnKey; default "send").
  const newlineMode = useSetting("chatStyle_mxReturnKey") === "newline";
  // Same rule as the live-chat composer: expanded = focused AND has text, so a
  // draft you have clicked away from hands its space back.
  const [focused, setFocused] = useState(false);
  const composing = focused && value.trim().length > 0;
  // The attach flow (composerAttachments.tsx — shared with the live chat's box while a DM holds it).
  // Staged files went: the box's own onSent, then onFilesSent (a GIF pick never calls the latter).
  const onAttachSent = useCallback((id: string) => { onSent?.(id); onFilesSent?.(); }, [onSent, onFilesSent]);
  const att = useComposerAttachments({ client, room, thread, reply, value, onChange, onSent: onAttachSent, inputRef, dropZoneRef });
  const { uploading, staged, sendStaged, fieldNote } = att;
  const gif = useMatrixGif({ client, room, thread, onSent });

  const {
    overlayMatches, overlaySel,
    isMentionMode, hoverSelect, applyOverlayItem,
    handleOverlayKeyDown, onSelectionChange, clearOverlayState,
  } = useEmoteAutocomplete({
    value,
    setValue: onChange,
    emotes,
    inputRef,
  });

  function submit() {
    clearOverlayState();
    setShowEmotePicker(false);
    if (staged.length) void sendStaged(value);
    else onSubmit();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Escape" && showEmotePicker) { setShowEmotePicker(false); return; }
    if (handleOverlayKeyDown(e)) return;
    if (e.key === "Escape" && onEscape) { onEscape(); return; }
    if (e.key === "Enter" && !e.shiftKey) {
      // New-line mode: Enter keeps its own action (a line); Ctrl/⌘+Enter sends.
      if (newlineMode && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      submit();
      return;
    }
  }

  return (
    <div className="relative">
      {/* Unified emote autocomplete overlay */}
      {overlayMatches.length > 0 && (
        <EmoteCompletionList
          matches={overlayMatches}
          selected={overlaySel}
          onSelect={applyOverlayItem}
          onChangeSelected={hoverSelect}
          isMention={isMentionMode}
          listboxId="matrix-emote-listbox"
        />
      )}

      {/* minHeight mirrors the live-chat row — see ChatInput: pins the bar
          against the composing-collapse 1-2px dip on the first typed letter. */}
      <div className={`flex ${staged.length ? "items-end" : "items-center"} min-w-0`} style={{ gap: "var(--composer-gap)", minHeight: "var(--composer-ctl)" }}>
        {isSignedIn && !hideUserMenu && <UserMenu button={!railBeside} />}
        {/* Attachments work in both unencrypted channels and E2EE DMs (ciphertext in encrypted rooms). */}
        <AttachButton att={att} disabled={disabled} collapsed={composing} />
        <ChatComposerField
          value={value}
          onChange={onChange}
          onKeyDown={handleKeyDown}
          onSelect={onSelectionChange}
          inputRef={inputRef}
          emotes={emotes}
          maxLength={2000}
          placeholder={placeholder}
          disabled={disabled}
          showEmotePicker={showEmotePicker}
          setShowEmotePicker={setShowEmotePicker}
          expanded={composing}
          enterKeyHint={newlineMode ? "enter" : "send"}
          note={fieldNote}
          gif={gif}
          attachments={stagedFilesSlot(att)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          combobox={{
            expanded: overlayMatches.length > 0,
            controls: overlayMatches.length > 0 ? "matrix-emote-listbox" : undefined,
            activeDescendant: overlayMatches.length > 0 ? `matrix-emote-listbox-opt-${overlaySel}` : undefined,
          }}
        />
        {/* self-stretch: follows the input bar's height as the font grows */}
        {/* Keeps the keyboard, like the live-chat send button — same R-11 call,
            and the two composers are held to parity on purpose. */}
        <button
          type="button"
          onClick={submit}
          onMouseDown={keepFocus}
          disabled={disabled || uploading || (!value.trim() && !staged.length)}
          className="press chat-send-btn shrink-0 inline-flex items-center justify-center disabled:opacity-30 rounded-full text-on-accent hover:brightness-110"
          style={{ ...ctlBox, backgroundColor: "var(--accent)" }}
          aria-label="Send"
          // New-line mode has no Return-to-send, so the arrow shows whatever the Send-button setting says.
          data-send-button={newlineMode ? "always" : undefined}
        >
          <PaperPlaneRight size={CTL_ICON} weight="fill" />
        </button>
      </div>

    </div>
  );
}
