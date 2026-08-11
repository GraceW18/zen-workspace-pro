import { createFileRoute } from "@tanstack/react-router";
import { ExtensionPanel } from "@/components/ExtensionPanel";

export const Route = createFileRoute("/extension")({
  component: ExtensionView,
});

function ExtensionView() {
  return (
    <div className="flex h-screen w-screen items-center justify-center bg-background overflow-hidden">
      <ExtensionPanel className="!h-full !w-full !rounded-none shadow-none" />
    </div>
  );
}