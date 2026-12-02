"use client";

// The phone keyboard's Send key, whatever shape it reaches the chat box in (task 89, ticket #263:
// "When I hit send after voice to text, it only returns" — from a viewer with limited hand use who
// leans on dictation). A soft keyboard does not always send an Enter KEY: after dictation it can
// commit its own line break ("\n" with no key event, or a key with code 229 then the break), and
// the box took a new line instead of sending. And Enter while an IME is composing (a CJK candidate
// being confirmed — Chrome on a Mac sends key "Enter" then) is the IME's, never a send.
//
//   - `enterIsTheIme(e)`, first thing in the box's keydown: true = leave this Enter to the IME.
//     It also remembers whether this Enter is Shift+Enter, the one line break a person asks for.
//   - beforeinput: a line break that is not Shift+Enter's (insertLineBreak / insertParagraph / an
//     inserted "\n") is the keyboard's Send — the break is cancelled and the form submitted.
//   - compositionend whose committed text ends in a break (not cancellable): the break is taken
//     out of the value (`setValue`) and the form submitted once React has the new value.
// Paste is never touched (insertFromPaste), nor a composition still running.
import { useEffect, useRef, type KeyboardEvent, type RefObject } from "react";

const BREAKS = new Set(["insertLineBreak", "insertParagraph"]);

export function useKeyboardSendKey(inputRef: RefObject<HTMLTextAreaElement | null>, setValue: (v: string) => void) {
  const shiftBreak = useRef(false);
  const setRef = useRef(setValue);
  useEffect(() => { setRef.current = setValue; });

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (fn: () => void) => { const t = setTimeout(() => { timers.delete(t); fn(); }, 0); timers.add(t); };
    const onBeforeInput = (e: InputEvent) => {
      if (e.isComposing) return;
      const isBreak = BREAKS.has(e.inputType) || (e.inputType === "insertText" && e.data === "\n");
      if (!isBreak) return;
      const asked = shiftBreak.current;
      shiftBreak.current = false;
      if (asked) return;
      e.preventDefault();
      el.form?.requestSubmit();
    };
    const onCompositionEnd = (e: CompositionEvent) => {
      if (!e.data?.endsWith("\n") || shiftBreak.current) return;
      // The committed break lands with this composition's last input event: take it out after it.
      later(() => {
        const v = el.value;
        const caret = el.selectionStart ?? v.length;
        const at = v[caret - 1] === "\n" ? caret - 1 : v.lastIndexOf("\n");
        if (at < 0) return;
        setRef.current(v.slice(0, at) + v.slice(at + 1));
        later(() => el.form?.requestSubmit());
      });
    };
    el.addEventListener("beforeinput", onBeforeInput);
    el.addEventListener("compositionend", onCompositionEnd);
    return () => {
      el.removeEventListener("beforeinput", onBeforeInput);
      el.removeEventListener("compositionend", onCompositionEnd);
      for (const t of timers) clearTimeout(t);
    };
  }, [inputRef]);

  /** First thing in the box's keydown: true = this Enter belongs to the IME (composing, or the
   *  key code 229 a keyboard sends mid-composition) and must not send. */
  return function enterIsTheIme(e: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (e.key !== "Enter") return false;
    shiftBreak.current = e.shiftKey;
    return e.nativeEvent.isComposing || e.keyCode === 229;
  };
}
