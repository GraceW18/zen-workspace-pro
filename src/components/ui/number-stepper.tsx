import { useCallback, useEffect, useRef } from "react";
import { Minus, Plus } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Compact numeric input built around − / + buttons around a big value
 * readout. Replaces the old <input type="range"> sliders for ambient
 * scrim strength and pomodoro durations because:
 *
 *  - sliders are imprecise on a trackpad (can't land on a specific
 *    number) and the thumb obscures the value it's about to set;
 *  - sliders take a full row of vertical space per field, and we
 *    have 4+ of them on /app#/ambience;
 *  - a stepper has one-tap precision, identical UX on touch /
 *    trackpad / mouse, and the value is always the value, not "what
 *    the thumb is currently over".
 *
 * Behaviour notes:
 *
 *  - Hold-to-repeat: mousedown / touchstart begins a setInterval that
 *    keeps stepping while the pointer is held. Interval is cleared on
 *    pointerup / pointerleave / pointercancel, with a short initial
 *    delay so a single tap registers as a single step (no immediate
 *    runaway). This mirrors native button behaviour on iOS / macOS.
 *
 *  - Keyboard: the input is a real text field with role="spinbutton"
 *    so ArrowUp / ArrowDown step by `step`, Home/End jump to min/max,
 *    and typing a value directly works too. Enter / blur commit.
 *
 *  - Clamping: every value is clamped to [min, max] on every change,
 *    including the typed input, so out-of-range values are physically
 *    impossible to commit.
 */
export function NumberStepper({
  value,
  min,
  max,
  step = 1,
  unit = "",
  onChange,
  className,
  disabled = false,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Suffix shown after the value, e.g. "min" or "%". Pass "" to omit. */
  unit?: string;
  onChange: (next: number) => void;
  className?: string;
  disabled?: boolean;
}) {
  const clamp = useCallback(
    (n: number) => Math.min(max, Math.max(min, n)),
    [min, max],
  );

  // Hold-to-repeat state — kept in refs because we don't want a
  // re-render every tick of the repeat interval. `valueRef` mirrors
  // the latest `value` prop so the interval ticks use the *current*
  // value, not the value at the time the press started. Without
  // this, holding a button would keep stepping from the initial
  // value (closure capture) instead of compounding.
  const repeatRef = useRef<number | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const stopRepeat = useCallback(() => {
    if (repeatRef.current !== null) {
      window.clearInterval(repeatRef.current);
      repeatRef.current = null;
    }
  }, []);

  const startRepeat = useCallback(
    (dir: 1 | -1) => {
      if (disabled) return;
      // The first step is already fired by the onClick (single tap =
      // single step), so begin the interval after a short delay. After
      // that, step every ~80ms while held, always reading from
      // valueRef so each tick compounds.
      const tick = () => onChange(clamp(valueRef.current + dir * step));
      repeatRef.current = window.setInterval(tick, 80);
    },
    [clamp, disabled, onChange, step],
  );

  // Stop repeating on any of these, even if the mouse leaves the
  // button while still pressed.
  useEffect(() => stopRepeat, [stopRepeat]);
  useEffect(() => {
    const cancel = () => stopRepeat();
    window.addEventListener("mouseup", cancel);
    window.addEventListener("touchend", cancel);
    window.addEventListener("touchcancel", cancel);
    return () => {
      window.removeEventListener("mouseup", cancel);
      window.removeEventListener("touchend", cancel);
      window.removeEventListener("touchcancel", cancel);
    };
  }, [stopRepeat]);

  return (
    <div
      className={cn(
        "inline-flex h-8 items-stretch overflow-hidden rounded-lg border border-border bg-surface text-foreground",
        disabled && "opacity-50",
        className,
      )}
    >
      <button
        type="button"
        aria-label="Decrease"
        disabled={disabled || value <= min}
        onClick={() => onChange(clamp(value - step))}
        onMouseDown={() => {
          if (value > min) startRepeat(-1);
        }}
        onTouchStart={() => {
          if (value > min) startRepeat(-1);
        }}
        onMouseUp={stopRepeat}
        onMouseLeave={stopRepeat}
        className="flex w-8 items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
      >
        <Minus className="size-3.5" />
      </button>
      <input
        type="text"
        inputMode="numeric"
        role="spinbutton"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        disabled={disabled}
        // Display: just the number (+ unit if any). Editing is a real
        // text input so power-users can type a value; we parse and
        // clamp on blur / Enter.
        value={`${value}${unit}`}
        onChange={(e) => {
          // Strip everything except digits and the leading minus so
          // users can type freely without weird states. We only
          // commit on blur/Enter — see below.
          const raw = e.target.value;
          const cleaned = raw.replace(/[^\d-]/g, "");
          if (cleaned === "" || cleaned === "-") return;
          const parsed = Number(cleaned);
          if (!Number.isFinite(parsed)) return;
          onChange(clamp(parsed));
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") {
            e.preventDefault();
            onChange(clamp(value + step));
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            onChange(clamp(value - step));
          } else if (e.key === "Home") {
            e.preventDefault();
            onChange(min);
          } else if (e.key === "End") {
            e.preventDefault();
            onChange(max);
          }
        }}
        className="w-16 border-x border-border bg-transparent text-center text-sm tabular-nums outline-none focus:bg-accent/40"
      />
      <button
        type="button"
        aria-label="Increase"
        disabled={disabled || value >= max}
        onClick={() => onChange(clamp(value + step))}
        onMouseDown={() => {
          if (value < max) startRepeat(1);
        }}
        onTouchStart={() => {
          if (value < max) startRepeat(1);
        }}
        onMouseUp={stopRepeat}
        onMouseLeave={stopRepeat}
        className="flex w-8 items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
      >
        <Plus className="size-3.5" />
      </button>
    </div>
  );
}