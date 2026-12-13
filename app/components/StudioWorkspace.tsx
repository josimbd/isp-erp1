import { createContext, useContext, type ReactNode } from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useRouteLoaderData,
} from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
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
export function StudioWorkspace({
  tools,
  canAppearance,
  children,
}: {
  tools: NativeTool[];
  canAppearance: boolean;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const shell = useRouteLoaderData("root") as
    | {
        studioPages?: ({ id: string } & UiLabel)[];
        sessionRole?: string;
        sessionPermissions?: string[];
      }
    | undefined;
  const globalEditor =
    ["admin", "super_admin"].includes(shell?.sessionRole ?? "") &&
    ["ui.customize", "ui.publish"].every(
      (k) =>
        shell?.sessionPermissions?.includes("*") ||
        shell?.sessionPermissions?.includes(k),
    );
  const { pathname, search } = useLocation(),
    params = new URLSearchParams(search);
  const { t, language } = useUiLanguage();
  const studio = pathname === "/settings/nocode-studio";
  const tool = tools.find(
    (row) =>
      row.href === pathname &&
      (!row.preview || params.get("studio") === "configure"),
  );
  const native =
    !studio &&
    (Boolean(tool) ||
      pathname === "/settings" ||
      pathname.startsWith("/settings/") ||
      pathname.startsWith("/configuration/"));
  const requested = params.get("surface");
  const source =
    requested?.startsWith("/") && !requested.startsWith("//")
      ? requested
      : pathname;
  const panel = (
    <>
      {native && (
        <header
          className="studio-native-nav"
          data-erp-style="studio-page-settings"
        >
          <Link to={studioLink(source)}>{t("studio.inspect.return")}</Link>
          {globalEditor && (
            <nav>
              {["menu", "card", "field", "theme", "text"]
                .filter((k) => k !== "theme" || canAppearance)
                .map((k) => (
                  <Link key={k} to={"/settings/nocode-studio?tab=" + k}>
                    {t("studio." + k)}
                  </Link>
                ))}
            </nav>
          )}
          {!!shell?.studioPages?.length && (
            <label>
              {t("studio.inspect.page")}
              <select
                value={source}
                onChange={(e) => navigate(studioLink(e.target.value))}
              >
                {!shell.studioPages.some((p) => p.id === source) && (
                  <option value={source}>{source}</option>
                )}
                {shell.studioPages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p[language]} · {p.id}
                  </option>
                ))}
              </select>
            </label>
          )}
          {tool && <strong>{tool[language]}</strong>}
          {canAppearance && (
            <button
              type="button"
              onClick={() =>
                window.dispatchEvent(new Event("erp-open-appearance-studio"))
              }
            >
              {t("studio.inspect.appearance")}
            </button>
          )}
        </header>
      )}
      {children}
    </>
  );
  return (
    <StudioControlsContext.Provider value={studio || native}>
      {native ? (
        <section data-studio-workspace="native">{panel}</section>
      ) : (
        panel
      )}
    </StudioControlsContext.Provider>
  );
}
