import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * A small inline-editable number. Click the displayed value to
 * swap it for a real number input; blur or Enter commits, Esc
 * cancels. Used for the "1×45m" readout in the Tasks panel so
 * users can retune the focus-minutes-at-creation value of an
 * existing task without leaving the list.
 *
 * Why this shape:
 *  - "click to edit" matches the muscle memory of inline edits
 *    (Notion titles, Linear cycles, Things quick-entry) and
 *    doesn't add a second always-visible control next to every
 *    task row.
 *  - a real <input type="number"> is more accessible and
 *    keyboard-friendly than contenteditable; arrow-up/down step
 *    by 1, Tab leaves the field, Esc cancels, Enter commits.
 *  - The displayed value uses tabular-nums so the number doesn't
 *    shift width as the digits change — important when the
 *    readout sits between two static pieces of text ("1×" and
 *    "m") and a wider value would reflow the row.
 */
export function InlineNumber({
  value,
  onCommit,
  min = 1,
  max = 999,
  step = 1,
  className,
  ariaLabel,
}: {
  value: number;
  onCommit: (next: number) => void;
  min?: number;
  max?: number;
  step?: number;
  className?: string;
  ariaLabel?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(value));
  const inputRef = useRef<HTMLInputElement>(null);

  // Whenever the externally-controlled value changes (e.g. from
  // a re-render after a sync from elsewhere), reflect it into
  // the draft if we're not currently editing. This stops the
  // input from "fighting" the source of truth when something
  // else mutates the value mid-edit, while still letting the
  // user freely type while the edit is active.
  useEffect(() => {
    if (!editing) setDraft(String(value));
  }, [value, editing]);

  // Auto-focus + select the existing value when the field
  // opens, so the user can immediately type a replacement
  // (rather than having to backspace the old value out first).
  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const commit = () => {
    setEditing(false);
    // Empty / non-numeric input: revert to the last good value
    // rather than committing a junk number. Same for out-of-
    // range — clamp silently so the displayed value can never
    // be something nonsensical.
    const parsed = Number(draft);
    if (!Number.isFinite(parsed) || draft.trim() === "") {
      setDraft(String(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, parsed));
    if (clamped !== value) onCommit(clamped);
    setDraft(String(clamped));
  };

  if (editing) {
    return (
      <input
        ref={inputRef}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={step}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            setDraft(String(value));
            setEditing(false);
          }
        }}
        // Compact: ~3ch wide so it sits naturally in the
        // "1×[45]m" line without blowing out the row. The
        // negative-margin / z-index lift is so the focused
        // border doesn't push adjacent chips around.
        className={cn(
          "tabular-nums w-10 rounded border border-primary bg-background px-1 py-0.5 text-[0.68rem] text-foreground outline-none",
          className,
        )}
        aria-label={ariaLabel}
      />
    );
  }

  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      // `title` explains what clicking does so the affordance
      // is discoverable for keyboard / screen-reader users who
      // won't see a hover state.
      title={ariaLabel ?? "Click to edit"}
      aria-label={ariaLabel ?? "Click to edit"}
      className={cn(
        "tabular-nums rounded px-1 text-foreground/90 transition-colors hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary",
        className,
      )}
    >
      {value}
    </button>
  );
}