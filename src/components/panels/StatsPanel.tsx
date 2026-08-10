import { useMemo } from "react";
import { Flame, Target, Timer } from "lucide-react";
import { dayKey, useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";

const WEEKS = 19;

function levelFor(minutes: number) {
  if (!minutes) return 0;
  if (minutes < 40) return 1;
  if (minutes < 90) return 2;
  if (minutes < 150) return 3;
  return 4;
}

const LEVEL_STYLE = [
  "bg-accent/50",
  "bg-primary/25",
  "bg-primary/45",
  "bg-primary/70",
  "bg-primary",
];

export function StatsPanel({ dense = false }: { dense?: boolean }) {
  const { state } = useFocus();

  const grid = useMemo(() => {
    const today = new Date();
    const end = new Date(today);
    end.setDate(end.getDate() + (6 - end.getDay()));
    const cells: { key: string; date: Date; minutes: number }[] = [];
    for (let i = WEEKS * 7 - 1; i >= 0; i--) {
      const d = new Date(end);
      d.setDate(end.getDate() - i);
      const key = dayKey(d);
      cells.push({ key, date: d, minutes: state.history[key] ?? 0 });
    }
    const weeks: (typeof cells)[] = [];
    for (let w = 0; w < WEEKS; w++) weeks.push(cells.slice(w * 7, w * 7 + 7));
    return weeks;
  }, [state.history]);

  const totals = useMemo(() => {
    const entries = Object.entries(state.history);
    const total = entries.reduce((a, [, v]) => a + v, 0);
    const todayMin = state.history[dayKey(new Date())] ?? 0;
    let streak = 0;
    const d = new Date();
    for (;;) {
      const v = state.history[dayKey(d)] ?? 0;
      if (v < 15) {
        if (streak === 0 && dayKey(d) === dayKey(new Date())) {
          d.setDate(d.getDate() - 1);
          continue;
        }
        break;
      }
      streak += 1;
      d.setDate(d.getDate() - 1);
    }
    const last7 = Array.from({ length: 7 }, (_, i) => {
      const day = new Date();
      day.setDate(day.getDate() - (6 - i));
      return { label: day.toLocaleDateString([], { weekday: "narrow" }), v: state.history[dayKey(day)] ?? 0 };
    });
    return { total, todayMin, streak, last7 };
  }, [state.history]);

  const max7 = Math.max(...totals.last7.map((d) => d.v), 60);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-3 gap-2">
        {[
          { icon: Timer, label: "Today", value: `${Math.floor(totals.todayMin / 60)}h ${totals.todayMin % 60}m` },
          { icon: Flame, label: "Streak", value: `${totals.streak}d` },
          {
            icon: Target,
            label: "All time",
            value: `${Math.round(totals.total / 60)}h`,
          },
        ].map((s) => (
          <div key={s.label} className="panel px-3 py-3">
            <s.icon className="size-3.5 text-primary" />
            <p className="mt-2 text-display text-xl leading-none">{s.value}</p>
            <p className="mt-1 text-[0.65rem] uppercase tracking-[0.18em] text-muted-foreground">
              {s.label}
            </p>
          </div>
        ))}
      </div>

      <div className="panel p-4">
        <div className="flex items-baseline justify-between">
          <h3 className="text-sm">Focus heatmap</h3>
          <span className="text-[0.68rem] text-muted-foreground">last {WEEKS} weeks</span>
        </div>
        <div className="mt-3 flex gap-[3px] overflow-x-auto scroll-slim pb-1">
          {grid.map((week, wi) => (
            <div key={wi} className="flex flex-col gap-[3px]">
              {week.map((cell) => (
                <span
                  key={cell.key}
                  title={`${cell.key} · ${cell.minutes}m focused`}
                  className={cn(
                    "rounded-[3px] transition-colors",
                    dense ? "size-[9px]" : "size-[11px]",
                    LEVEL_STYLE[levelFor(cell.minutes)],
                    cell.date > new Date() && "opacity-25",
                  )}
                />
              ))}
            </div>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-1.5 text-[0.65rem] text-muted-foreground">
          less
          {LEVEL_STYLE.map((s, i) => (
            <span key={i} className={cn("size-[9px] rounded-[3px]", s)} />
          ))}
          more
        </div>
      </div>

      <div className="panel p-4">
        <h3 className="text-sm">This week</h3>
        <div className="mt-4 flex h-28 items-stretch gap-2">
          {totals.last7.map((d, i) => (
            <div key={i} className="flex h-full flex-1 flex-col items-center justify-end gap-2">
              <div
                className="w-full rounded-t-md bg-primary/70 transition-all"
                style={{ height: `${Math.max(4, (d.v / max7) * 100)}%` }}
                title={`${d.v} minutes`}
              />
              <span className="text-[0.65rem] text-muted-foreground">{d.label}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
