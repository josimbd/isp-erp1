import { createContext, useContext, type ReactNode } from "react";
import { useLocation } from "react-router";
import type { UiLabel } from "../lib/ui-types";

export type NativeTool = UiLabel & {
  id: string;
  href: string;
  groups: string[];
  preview: boolean;
  permission: string | null;
};
export const StudioControlsContext = createContext(true);
export const useLocalSettingsControls = () => useContext(StudioControlsContext);
export function studioLink(page: string) {
  return (
    "/settings/nocode-studio?tab=inspect&surface=" + encodeURIComponent(page)
  );
}
export function nativeToolLink(tool: NativeTool, page: string) {
  const query = new URLSearchParams({ surface: page });
  if (tool.preview) query.set("studio", "configure");
  return tool.href + "?" + query;
}
// Root data for the editor is location-sensitive. Native navigation without an
// explicit editor intent must never load an inspector catalog.
export function studioNavigationIntent(path: string, search: string) {
  const normalized = path.replace(/\/$/, "") || "/";
  const params = new URLSearchParams(search);
  if (normalized === "/settings/nocode-studio") return "studio";
  if (normalized === "/payments" || normalized.startsWith("/payments/") ||
      normalized === "/billing/payment-settlements") return null;
  if (normalized === "/settings/master" || params.get("workspace") === "master")
    return "master";
  if (params.has("surface")) return "preview";
  return null;
}
export function studioNavigationKey(path: string, search: string) {
  const intent = studioNavigationIntent(path, search);
  return intent ? JSON.stringify([intent, path, search]) : "";
}
export function StudioWorkspace({
  tools,
  children,
}: {
  tools: NativeTool[];
  canAppearance: boolean;
  children: ReactNode;
}) {
  const { pathname, search } = useLocation(),
    params = new URLSearchParams(search);
  const intent = studioNavigationIntent(pathname, search);
  const studio = intent === "studio";
  const tool = intent && tools.find(
    (row) =>
      row.href === pathname &&
      (!row.preview || params.get("studio") === "configure"),
  );
  const native = Boolean(tool);
  // The explicit Studio route supplies its own inspector, tabs and catalog.
  // Native pages keep only their existing local-control context; never inject
  // editor navigation into operational content or duplicate the Studio shell.
  return (
    <StudioControlsContext.Provider value={studio || native}>
      {children}
    </StudioControlsContext.Provider>
  );
}
