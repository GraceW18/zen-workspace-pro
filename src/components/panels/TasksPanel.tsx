import { useMemo, useState } from "react";
import { Check, Plus, Tag, Trash2 } from "lucide-react";
import { allTags, useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";

const SOURCE_LABEL: Record<string, string> = {
  obsidian: "Obsidian",
  notion: "Notion",
  local: "Local",
};

export function TasksPanel({ dense = false }: { dense?: boolean }) {
  const { state, addTodo, toggleTodo, removeTodo, setActiveTaskId } = useFocus();
  const [title, setTitle] = useState("");
  const [tagInput, setTagInput] = useState("");
  const [estimate, setEstimate] = useState(1);
  const [filter, setFilter] = useState<string | null>(null);

  const tags = useMemo(() => allTags(state.todos), [state.todos]);
  const visible = filter ? state.todos.filter((t) => t.tags.includes(filter)) : state.todos;
  const open = visible.filter((t) => !t.done);
  const done = visible.filter((t) => t.done);

  const submit = () => {
    const t = title.trim();
    if (!t) return;
    addTodo(
      t,
      tagInput
        .split(",")
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean),
      Math.max(1, estimate),
    );
    setTitle("");
    setTagInput("");
    setEstimate(1);
  };

  return (
    <div className="space-y-4">
      <div className="panel space-y-2 p-3">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          placeholder="What needs deep focus?"
          className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        <div className="flex items-center gap-2">
          <input
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
            placeholder="tags, comma separated"
            className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 text-xs outline-none focus:border-primary"
          />
          <input
            type="number"
            min={1}
            max={12}
            value={estimate}
            onChange={(e) => setEstimate(Number(e.target.value))}
            className="w-14 rounded-md border border-border bg-background px-2 py-1.5 text-xs outline-none focus:border-primary"
            aria-label="Pomodoro estimate"
          />
          <button
            onClick={submit}
            className="rounded-md bg-primary p-1.5 text-primary-foreground transition-transform hover:scale-105"
            aria-label="Add task"
          >
            <Plus className="size-4" />
          </button>
        </div>
      </div>

      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          <button
            onClick={() => setFilter(null)}
            className={cn(
              "rounded-full border px-2.5 py-1 text-[0.7rem] transition-colors",
              filter === null
                ? "border-primary bg-primary/15 text-primary"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            All
          </button>
          {tags.map((t) => (
            <button
              key={t}
              onClick={() => setFilter(t === filter ? null : t)}
              className={cn(
                "flex items-center gap-1 rounded-full border px-2.5 py-1 text-[0.7rem] transition-colors",
                filter === t
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              <Tag className="size-3" />
              {t}
            </button>
          ))}
        </div>
      )}

      <ul className={cn("space-y-1.5", dense && "max-h-[42vh] overflow-y-auto scroll-slim pr-1")}>
        {open.map((t) => (
          <li
            key={t.id}
            className="group flex items-start gap-3 rounded-lg border border-border/70 bg-surface px-3 py-2.5"
          >
            <button
              onClick={() => toggleTodo(t.id)}
              className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border border-border transition-colors hover:border-primary"
              aria-label={`Complete ${t.title}`}
            />
            <div className="min-w-0 flex-1">
              <button
                onClick={() => setActiveTaskId(t.id)}
                className="block w-full truncate text-left text-sm hover:text-primary"
              >
                {t.title}
              </button>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[0.68rem] text-muted-foreground">
                <span>{"·".repeat(0)}{t.estimate}×25m</span>
                {t.tags.map((tag) => (
                  <span key={tag} className="rounded-full bg-accent px-1.5 py-0.5">
                    {tag}
                  </span>
                ))}
                {t.source && t.source !== "local" && (
                  <span className="rounded-full border border-primary/40 px-1.5 py-0.5 text-primary">
                    {SOURCE_LABEL[t.source]}
                  </span>
                )}
              </div>
            </div>
            <button
              onClick={() => removeTodo(t.id)}
              className="opacity-0 transition-opacity group-hover:opacity-100"
              aria-label={`Delete ${t.title}`}
            >
              <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
            </button>
          </li>
        ))}
        {open.length === 0 && (
          <li className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
            Nothing queued. What would you like to pour your focus into?
          </li>
        )}
      </ul>

      {done.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[0.7rem] uppercase tracking-[0.2em] text-muted-foreground">
            Done today · {done.length}
          </p>
          {done.map((t) => (
            <div
              key={t.id}
              className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-muted-foreground"
            >
              <button
                onClick={() => toggleTodo(t.id)}
                className="flex size-4 shrink-0 items-center justify-center rounded border border-primary bg-primary/20 text-primary"
                aria-label={`Reopen ${t.title}`}
              >
                <Check className="size-3" />
              </button>
              <span className="truncate line-through">{t.title}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
