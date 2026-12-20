import type { loader as rootLoader } from "../root";
import { createContext, useContext } from "react";
import { Link, useLocation, useRouteLoaderData, type LinkProps } from "react-router";
import { nativeToolLink } from "./StudioWorkspace";

export const MasterDirectoryContext = createContext<ReadonlySet<string> | null>(null);
export function useMasterDirectory() {
  return useContext(MasterDirectoryContext);
}
export function settingsPath(to: string) {
  return to.split(/[?#]/, 1)[0].replace(/\/$/, "") || "/";
}
export function nativeSettingsPath(path: string) {
  return path === "/settings" || path.startsWith("/settings/") || path.startsWith("/configuration/");
}

// Master also offers some operational tools. A bookmark from here restores
// the workspace, while the normal operational menu continues to open its own page.
export function MasterPanelLink({to, ...props}: Omit<LinkProps, "to"> & {to: string}) {
  const directory = useMasterDirectory();
  const path = settingsPath(to);
  if (directory && !directory.has(path) && !nativeSettingsPath(path) && path!=="/payments"&&!path.startsWith("/payments/")&&path!=="/billing/payment-settlements") {
    const [target, hash] = to.split("#", 2);
    to = target + (target.includes("?") ? "&" : "?") + "workspace=master" + (hash ? "#" + hash : "");
  }
  return <Link {...props} to={to}/>;
}

export type SettingsTabVisibility = { payments?: boolean; mfs?: boolean; roles?: boolean; settlements?: boolean };
const tabs = [
  { key: "payments", label: "Payment Gateways", to: "/payments" },
  { key: "mfs", label: "MFS SMS", to: "/payments?tab=mfs" },
  { key: "roles", label: "My ISP & Roles", to: "/staff-permissions" },
  { key: "settlements", label: "View Payment Settlements", to: "/billing/payment-settlements" },
] as const;

export function useIspRolesLabel() {
  const root = useRouteLoaderData<typeof rootLoader>("root");
  const name = root?.brand?.companyName?.trim();
  return name ? `${name} & Roles` : "My ISP & Roles";
}

export function useSettingsMenu() {
  const root = useRouteLoaderData<typeof rootLoader>("root");
  const hidden = root && "hiddenMenuPaths" in root ? root.hiddenMenuPaths : undefined;
  const tokens = root && "menuTokens" in root ? root.menuTokens : undefined;
  const tools = root && "studioTools" in root ? root.studioTools : undefined;
  const smsTool = tools?.find(tool => tool.href === "/modules/sms" && tool.preview);
  return {
    visible: (to:string) => !hidden?.includes(to) && !hidden?.includes(settingsPath(to)) &&
      (settingsPath(to) !== "/modules/sms" || !tools || !!smsTool),
    token: (to:string) => tokens?.[to] ?? tokens?.[to.split(/[?#]/)[0]],
    canManageSms: root && "canManageSms" in root && root.canManageSms === true,
    smsEnabled: root && "smsModuleEnabled" in root && root.smsModuleEnabled === true,
    smsTool,
    studioToolsVisible:root && "tenantStudioTools" in root && root.tenantStudioTools === true,
    smsHref: smsTool ? nativeToolLink(smsTool, smsTool.href) : "/modules/sms",
  };
}

export function SettingsWorkspaceNav({ visible, paymentView = false }: { visible: SettingsTabVisibility; paymentView?: boolean }) {
  const { pathname, search } = useLocation();
  const currentTab = new URLSearchParams(search).get("tab");
  const rolesLabel = useIspRolesLabel();
  const menu = useSettingsMenu();
  const shown = tabs.filter(tab => visible[tab.key] && menu.visible(tab.to));
  if (!shown.length) return null;
  return <nav aria-label="Settings sections" className="settings-workspace-tabs">
    {shown.map(tab => {
      const destination = paymentView && tab.key === "roles" ? "/payments?tab=permissions" : tab.to;
      const [targetPath, query] = destination.split("?");
      const selected = targetPath === pathname &&
        (pathname !== "/payments" || currentTab === new URLSearchParams(query).get("tab"));
      return <MasterPanelLink key={tab.key} to={destination} data-menu-key={menu.token(tab.to)?.key ?? `settings-${tab.key}`}
        aria-current={selected ? "page" : undefined}><span aria-hidden="true">{menu.token(tab.to)?.icon}</span>{tab.key === "roles" ? rolesLabel : tab.label}</MasterPanelLink>;
    })}
  </nav>;
}
