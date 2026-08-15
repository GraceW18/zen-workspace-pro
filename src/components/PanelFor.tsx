import type { PageId } from "./pages";
import { TimerPanel } from "./panels/TimerPanel";
import { TasksPanel } from "./panels/TasksPanel";
import { CalendarPanel } from "./panels/CalendarPanel";
import { BlockPanel } from "./panels/BlockPanel";
import { NotesPanel } from "./panels/NotesPanel";
import { StatsPanel } from "./panels/StatsPanel";
import { AmbiencePanel } from "./panels/AmbiencePanel";
import { IntegrationsPanel } from "./panels/IntegrationsPanel";
import { SettingsPanel } from "./panels/SettingsPanel";

export function PanelFor({ page, dense = false }: { page: PageId; dense?: boolean }) {
  switch (page) {
    case "timer":
      return <TimerPanel dense={dense} />;
    case "tasks":
      return <TasksPanel dense={dense} />;
    case "calendar":
      return <CalendarPanel dense={dense} />;
    case "blocklist":
      return <BlockPanel />;
    case "notes":
      return <NotesPanel dense={dense} />;
    case "stats":
      return <StatsPanel dense={dense} />;
    case "ambience":
      return <AmbiencePanel />;
    case "integrations":
      return <IntegrationsPanel />;
    case "settings":
      return <SettingsPanel />;
    default:
      return null;
  }
}