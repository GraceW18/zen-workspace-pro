import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CalendarDays, Command, Image as ImageIcon,
  ListTodo, Pause, Play, Plug, ShieldBan,
  SquarePen, Timer, TrendingUp,
} from "lucide-react";
import { useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";

type CmdItem = {
  id: string;
  label: string;
  group: string;
  icon: React.ReactNode;
  keywords: string;
  action: () => void;
  shortcut?: string;
  accentColor?: string;  // "matcha" | "terra"
};

export function CommandPalette({
  open,
  onClose,
  onNavigate,
}: {
  open: boolean;
  onClose: () => void;
  onNavigate?: (page: string) => void;
}) {
  const { start, pause, running, mode, setMode } = useFocus();
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const ITEMS: CmdItem[] = [
    // ── Jump to panels ──────────────────────────────────────
    { id: "timer",    label: "Timer",    group: "Jump to", icon: <Timer />,       keywords: "timer pomodoro focus",    shortcut: "⌘1", action: () => onNavigate?.("timer") },
    { id: "tasks",    label: "Tasks",    group: "Jump to", icon: <ListTodo />,    keywords: "tasks todo list",          shortcut: "⌘2", action: () => onNavigate?.("tasks") },
    { id: "calendar", label: "Calendar", group: "Jump to", icon: <CalendarDays />, keywords: "calendar events schedule",  shortcut: "⌘3", action: () => onNavigate?.("calendar") },
    { id: "blocklist",label: "Shield",   group: "Jump to", icon: <ShieldBan />,   keywords: "shield block site",         shortcut: "⌘4", action: () => onNavigate?.("blocklist") },
    { id: "notes",    label: "Notes",    group: "Jump to", icon: <SquarePen />,   keywords: "notes write anytype",       shortcut: "⌘5", action: () => onNavigate?.("notes") },
    { id: "stats",    label: "Activity", group: "Jump to", icon: <TrendingUp />,  keywords: "stats heatmap activity",     shortcut: "⌘6", action: () => onNavigate?.("stats") },
    { id: "ambience", label: "Ambience", group: "Jump to", icon: <ImageIcon />,   keywords: "ambience background photo",  shortcut: "⌘7", action: () => onNavigate?.("ambience") },
    { id: "connect",  label: "Connect",  group: "Jump to", icon: <Plug />,        keywords: "integrations google notion", shortcut: "⌘8", action: () => onNavigate?.("integrations") },
    // ── Timer actions ────────────────────────────────────────
    {
      id: "start", label: running ? "Pause timer" : "Start focus timer",
      group: "Actions", icon: running ? <Pause /> : <Play />,
      keywords: "start pause timer run focus", accentColor: "matcha",
      action: () => { running ? pause() : start(); onClose(); },
    },
    {
      id: "short", label: "Start short break",
      group: "Actions", icon: <Timer />,
      keywords: "break short rest pause", accentColor: "terra",
      action: () => { setMode("short"); start(); onClose(); },
    },
    {
      id: "long", label: "Start long break",
      group: "Actions", icon: <Timer />,
      keywords: "break long rest pause", accentColor: "terra",
      action: () => { setMode("long"); start(); onClose(); },
    },
  ];

  const filtered = query
    ? ITEMS.filter(i =>
        (i.label + i.keywords).toLowerCase().includes(query.toLowerCase()))
    : ITEMS;

  useEffect(() => { if (open) { setQuery(""); setSel(0); setTimeout(() => inputRef.current?.focus(), 30); } }, [open]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); open ? onClose() : /* lifted up to parent */ null; }
      if (!open) return;
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowDown") { e.preventDefault(); setSel(s => Math.min(s + 1, filtered.length - 1)); }
      if (e.key === "ArrowUp")   { e.preventDefault(); setSel(s => Math.max(s - 1, 0)); }
      if (e.key === "Enter")     { e.preventDefault(); filtered[sel]?.action(); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, sel, filtered, onClose]);

  if (!open) return null;

  const groups = Array.from(new Set(filtered.map(i => i.group)));

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] flex items-start justify-center pt-[15vh] px-4
                 bg-[#2B302A]/70 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[520px] rounded-xl border border-[rgba(230,226,218,0.18)]
                   bg-[#343b32] shadow-[0_24px_60px_rgba(0,0,0,0.5)] overflow-hidden
                   animate-rise"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-[rgba(230,226,218,0.1)]">
          <Command className="size-4 text-[#8A9A86] shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={e => { setQuery(e.target.value); setSel(0); }}
            placeholder="Jump to panel, start timer, add task…"
            className="flex-1 bg-transparent text-[#E6E2DA] placeholder-[rgba(230,226,218,0.35)]
                       text-[0.92rem] outline-none caret-[#8A9A86]"
          />
          <kbd className="text-[0.68rem] text-[rgba(230,226,218,0.38)] bg-[#3D443B]
                          border border-[rgba(230,226,218,0.12)] rounded px-1.5 py-0.5 font-mono">esc</kbd>
        </div>

        <div className="max-h-[340px] overflow-y-auto scroll-slim">
          {groups.map(group => (
            <div key={group}>
              <p className="px-4 pt-3 pb-1 text-[0.67rem] uppercase tracking-[0.1em]
                           text-[rgba(230,226,218,0.4)]">{group}</p>
              {filtered.filter(i => i.group === group).map((item, gi) => {
                const globalIdx = filtered.indexOf(item);
                const isSel = globalIdx === sel;
                const accent = item.accentColor === "terra" ? "#C87A65" : item.accentColor === "matcha" ? "#8A9A86" : null;
                return (
                  <button
                    key={item.id}
                    onClick={item.action}
                    onMouseEnter={() => setSel(globalIdx)}
                    className={cn(
                      "w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors",
                      isSel ? "bg-[rgba(138,154,134,0.13)]" : "hover:bg-[rgba(138,154,134,0.07)]",
                    )}
                  >
                    <span
                      className="size-7 rounded-[7px] flex items-center justify-center shrink-0 [&_svg]:size-3.5"
                      style={{ background: accent ? `${accent}22` : "rgba(230,226,218,0.06)", color: accent ?? "rgba(230,226,218,0.6)" }}
                    >
                      {item.icon}
                    </span>
                    <span className="flex-1 text-[0.87rem] text-[rgba(230,226,218,0.82)]">{item.label}</span>
                    {item.shortcut && (
                      <kbd className="text-[0.68rem] text-[rgba(230,226,218,0.32)] font-mono">{item.shortcut}</kbd>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        <div className="flex items-center gap-3 px-4 py-2.5 border-t border-[rgba(230,226,218,0.1)]
                      text-[0.68rem] text-[rgba(230,226,218,0.35)]">
          <span><kbd className="font-mono">↑↓</kbd> navigate</span>
          <span><kbd className="font-mono">↵</kbd> open</span>
          <span><kbd className="font-mono">⌘K</kbd> close</span>
        </div>
      </div>
    </div>,
    document.body
  );
}