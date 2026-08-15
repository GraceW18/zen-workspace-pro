import type { LucideIcon } from "lucide-react";
import {
  CalendarDays,
  Image as ImageIcon,
  LayoutGrid,
  ListTodo,
  Plug,
  Settings,
  ShieldBan,
  SquarePen,
  Timer,
  TrendingUp,
} from "lucide-react";

export type PageId =
  | "today"
  | "timer"
  | "tasks"
  | "calendar"
  | "blocklist"
  | "notes"
  | "stats"
  | "ambience"
  | "integrations"
  | "settings";

export const PAGES: { id: PageId; label: string; icon: LucideIcon; blurb: string }[] = [
  { id: "today", label: "Today", icon: LayoutGrid, blurb: "Your whole day on one surface" },
  { id: "timer", label: "Timer", icon: Timer, blurb: "Pomodoro, tuned to your rhythm" },
  { id: "tasks", label: "Tasks", icon: ListTodo, blurb: "Tagged, estimated, focused" },
  { id: "calendar", label: "Calendar", icon: CalendarDays, blurb: "Google Calendar, quieted" },
  { id: "blocklist", label: "Shield", icon: ShieldBan, blurb: "Site blocking during rounds" },
  { id: "notes", label: "Notes", icon: SquarePen, blurb: "Write, then sync to your vault" },
  { id: "stats", label: "Activity", icon: TrendingUp, blurb: "Heatmap and weekly rhythm" },
  { id: "ambience", label: "Ambience", icon: ImageIcon, blurb: "Background and timing" },
  { id: "integrations", label: "Connect", icon: Plug, blurb: "Google Calendar, Obsidian, Notion" },
  { id: "settings", label: "Settings", icon: Settings, blurb: "Account and preferences" },
];

export const EXTENSION_PAGES = PAGES.filter((p) => p.id !== "today");