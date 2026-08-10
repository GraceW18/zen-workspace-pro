import { Pause, Play, RotateCcw, SkipForward, Target } from "lucide-react";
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
        <select
          value={activeTaskId ?? ""}
          onChange={(e) => setActiveTaskId(e.target.value || null)}
          className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-primary"
        >
          <option value="">Nothing selected</option>
          {open.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>
        {activeTask && (
          <p className="text-xs text-muted-foreground">
            {activeTask.estimate} pomodoro{activeTask.estimate === 1 ? "" : "s"} estimated ·{" "}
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
