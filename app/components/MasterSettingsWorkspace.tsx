import { useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useRouteLoaderData } from "react-router";
import { destinations } from "../lib/ui-catalog";
import type { UiNavItem } from "../lib/ui-types";
import { useUiLanguage } from "../lib/use-ui-language";
import type { NativeTool } from "./StudioWorkspace";
import { MasterDirectoryContext, nativeSettingsPath, settingsPath, useSettingsMenu } from "./SettingsWorkspaceNav";
import { UnifiedSearchBar } from "./UnifiedSearchBar";
import "../styles/master-settings-workspace.css";

const home = "/settings/master";
export function isMasterSettingsLocation(path: string, search: string, directory: ReadonlySet<string>, tools?: NativeTool[]) {
  const params = new URLSearchParams(search);
  return nativeSettingsPath(path) || directory.has(path) || params.get("workspace") === "master" ||
    (params.has("surface") && !!tools?.some(tool => tool.href === path &&
      (!tool.preview || params.get("studio") === "configure")));
}
type Section = { item: UiNavItem; href: string; parents: string };

function directorySections(menu: UiNavItem[], language: "en" | "bn", parents = ""): Section[] {
  return menu.flatMap(item => {
    if (!item.visible) return [];
    const path = item.routeKey && destinations[item.routeKey]?.path;
    const href = path === "/settings/customizer" ? path + "?tab=menu" : path || "";
    const label = item.label[language] || item.label.en;
    return [
      ...(href && settingsPath(href) !== home ? [{ item, href, parents }] : []),
      ...directorySections(item.children, language, parents ? parents + " / " + label : label),
    ];
  });
}

/** Keep the native route's loaders, actions, error boundary and form URLs inside one staff workspace. */
export function MasterSettingsWorkspace({ menu, enabled, children }: {
  menu: UiNavItem[];
  enabled: boolean;
  children: ReactNode;
}) {
  const location = useLocation();
  const { t, language } = useUiLanguage();
  const settings = useSettingsMenu();
  const shell = useRouteLoaderData("root") as { studioTools?: NativeTool[] } | undefined;
  const [disclosure, setDisclosure] = useState<{at: string; open: boolean} | null>(null);
  const [query, setQuery] = useState("");
  const toggle = useRef<HTMLButtonElement>(null);
  if (!enabled) return <>{children}</>;

  const path = settingsPath(location.pathname);
  const rows = directorySections(menu, language).filter(row => settings.visible(row.href));
  const directory = new Set(rows.map(row => settingsPath(row.href)));
  if (!isMasterSettingsLocation(path, location.search, directory, shell?.studioTools)) {
    return <>{children}</>;
  }

  const homeTitle = settings.token(home)?.[language] || (language === "bn" ? "মাস্টার সেটিংস" : t("Master Settings"));
  const atHome = path === home;
  const expanded = disclosure?.at === location.key ? disclosure.open : atHome;
  const needle = query.trim().toLocaleLowerCase();
  const matches = rows.filter(({item, parents}) =>
    [item.label.en, item.label.bn, parents].some(label => label.toLocaleLowerCase().includes(needle)));
  function setOpen(open: boolean) {
    setDisclosure({at: location.key, open});
    setQuery("");
  }
  return <MasterDirectoryContext.Provider value={directory}>
    <section className="master-workspace" data-master-settings-workspace>
      <header className="master-workspace-bar">
        {atHome ? <h1>{homeTitle}</h1> : <Link to={home} className="master-workspace-home">{homeTitle}</Link>}
        <button type="button" ref={toggle} aria-expanded={expanded} aria-controls="master-settings-menu"
          onClick={() => setOpen(!expanded)}>
          {t("Settings")} <span aria-hidden="true">{expanded ? "▴" : "▾"}</span>
        </button>
      </header>
      {expanded && <nav id="master-settings-menu" aria-label={homeTitle} onKeyDown={event => {
        if (event.key === "Escape") { setOpen(false); toggle.current?.focus(); }
      }}>
        <UnifiedSearchBar value={query} onQuery={setQuery} placeholder={t("Search settings")}/>
        <ul className="master-workspace-menu">
          {matches.map(({item, href, parents}) => <li key={item.key}>
            <Link data-menu-key={item.key} to={href === "/modules/sms" ? settings.smsHref : href} aria-current={settingsPath(href) === path ? "page" : undefined}
              onClick={() => setOpen(false)}>
              {parents && <small>{parents}</small>}{item.label[language] || item.label.en}
            </Link>
          </li>)}
        </ul>
        {!matches.length && <p role="status">{t("No matching sections")}</p>}
      </nav>}
      <div className="master-workspace-panel" data-master-section={path}>{children}</div>
    </section>
  </MasterDirectoryContext.Provider>;
}
