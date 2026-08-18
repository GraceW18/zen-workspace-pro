import { ChevronDown, Pause, Play, RotateCcw, SkipForward, Target } from "lucide-react";
import { fmt, useFocus, type TimerMode } from "@/lib/focus-store";
import { cn } from "@/lib/utils";

const MODES: { id: TimerMode; label: string }[] = [
  { id: "focus", label: "Focus" },
  { id: "short", label: "Short break" },
  { id: "long", label: "Long break" },
];

export function TimerPanel({ dense = false }: { dense?: boolean }) {
  const {
    state,
    mode,
    running,
    remaining,
    totalForMode,
    start,
    pause,
    reset,
    skip,
    setMode,
    activeTaskId,
    setActiveTaskId,
  } = useFocus();

  const progress = totalForMode ? 1 - remaining / totalForMode : 0;
  const size = dense ? 208 : 268;
  const stroke = dense ? 8 : 10;
  const r = (size - stroke * 2) / 2;
  const c = 2 * Math.PI * r;
  const open = state.todos.filter((t) => !t.done);
  const activeTask = state.todos.find((t) => t.id === activeTaskId);
  const nextEvent = [...state.events]
    .filter((e) => new Date(e.start).getTime() > Date.now())
    .sort((a, b) => +new Date(a.start) - +new Date(b.start))[0];

  return (
    <div className="flex flex-col items-center gap-6">
      <div className="flex rounded-full border border-border bg-surface p-1">
        {MODES.map((m) => (
          <button
            key={m.id}
            onClick={() => setMode(m.id)}
            className={cn(
              "rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
              mode === m.id
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {m.label}
          </button>
        ))}
      </div>

      <div className="relative" style={{ width: size, height: size }}>
        <div
          className={cn(
            "absolute inset-6 rounded-full warm-wash blur-2xl",
            running && "animate-breathe",
          )}
        />
        <svg width={size} height={size} className="relative -rotate-90">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="var(--border)"
            strokeWidth={stroke}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={mode === "focus" ? "var(--ochre)" : "var(--sage)"}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - progress)}
            style={{ transition: "stroke-dashoffset 1s linear" }}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span
            className={cn(
              "text-display tabular-nums leading-none",
              dense ? "text-5xl" : "text-6xl",
            )}
          >
            {fmt(remaining)}
          </span>
          <span className="mt-2 text-[0.7rem] uppercase tracking-[0.22em] text-muted-foreground">
            round {state.completedRounds + 1} · {state.settings.roundsBeforeLong} per set
          </span>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <button
          onClick={reset}
          className="rounded-full border border-border bg-surface p-3 text-muted-foreground transition-colors hover:text-foreground"
          aria-label="Reset timer"
        >
          <RotateCcw className="size-4" />
        </button>
        <button
          onClick={running ? pause : start}
          className="flex items-center gap-2 rounded-full bg-primary px-7 py-3 text-sm font-semibold text-primary-foreground transition-transform hover:scale-[1.02]"
        >
          {running ? <Pause className="size-4" /> : <Play className="size-4" />}
          {running ? "Pause" : "Start focus"}
        </button>
        <button
          onClick={skip}
          className="rounded-full border border-border bg-surface p-3 text-muted-foreground transition-colors hover:text-foreground"
          aria-label="Skip interval"
        >
          <SkipForward className="size-4" />
        </button>
      </div>

      <div className="w-full space-y-2">
        <label className="flex items-center gap-2 text-[0.7rem] uppercase tracking-[0.2em] text-muted-foreground">
          <Target className="size-3.5" /> Working on
        </label>
        {/* Wrapping the native <select> in a `relative` div lets
            us replace the browser's built-in dropdown chevron
            (which sits flush with the right edge and can't be
            styled or positioned) with our own icon. The chevron
            is positioned at `right-2.5` (10px from the right
            edge) — the user asked for the arrow to be moved
            ~10px to the left of its native position, so this
            is the literal answer. */}
        <div className="relative">
          <select
            value={activeTaskId ?? ""}
            onChange={(e) => setActiveTaskId(e.target.value || null)}
            // `appearance-none` strips the native chevron so
            // only OUR ChevronDown shows. `pr-9` (36px right
            // padding) reserves room for the icon without the
            // selected task title clipping into it.
            className="w-full appearance-none rounded-lg border border-border bg-surface px-3 py-2 pr-9 text-sm outline-none focus:border-primary"
          >
            <option value="">Nothing selected</option>
            {open.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </select>
          <ChevronDown
            aria-hidden
            className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
        </div>
        {activeTask && (
          <p className="text-xs text-muted-foreground">
            {/* "N pomodoros of Mm estimated · [tag list]" — the
                "of Mm" mirrors the `focusMinutesAtCreation` value
                that the Tasks panel already displays, so the timer
                view tells the user the same thing the task row
                does: the cadence this task was planned at, not
                whatever the user's current rhythm happens to be. */}
            {activeTask.estimate} pomodoro{activeTask.estimate === 1 ? "" : "s"} of {activeTask.focusMinutesAtCreation}m estimated ·{" "}
            {activeTask.tags.join(", ") || "untagged"}
          </p>
        )}
        {nextEvent && (
          <p className="rounded-lg border border-border/60 bg-surface/60 px-3 py-2 text-xs text-muted-foreground">
            Next up ·{" "}
            <span className="text-foreground">{nextEvent.title}</span> at{" "}
            {new Date(nextEvent.start).toLocaleTimeString([], {
              hour: "numeric",
              minute: "2-digit",
            })}
          </p>
        )}
      </div>
    </div>
  );
}