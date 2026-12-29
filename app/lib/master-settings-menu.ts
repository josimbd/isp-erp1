import { defaultMenu, destinations } from "./ui-catalog";
import { isRetiredSidebarRoute, menuNodes } from "./sidebar-menu";
import {hubOwnerNativePath} from "./master-settings-groups";
import type { UiNavItem } from "./ui-types";

function catalogSettings() {
  const folder = defaultMenu().find(item => item.routeKey === "modules-settings");
  return {folderKey:folder?.key,routes:new Set(menuNodes(folder?.children ?? []).map(item => item.routeKey))};
}
let catalog: ReturnType<typeof catalogSettings> | undefined;

// Partition the staff member's actual menu, after the installation, role and
// hardware filters. Never reconstruct a hidden destination from the catalog.
export function masterSettingsNavigation(items: UiNavItem[]) {
  const sections: UiNavItem[] = [];
  const seen = new Set<string>();
  const enabled = (nodes: UiNavItem[]): UiNavItem[] => nodes.filter(n => n.visible).flatMap(n => {
    const href=n.routeKey&&destinations[n.routeKey]?.path;
    if(href&&hubOwnerNativePath(href))return [];
    return [{...n,children:enabled(n.children)}];
  });
  const enabledMenu = enabled(items);
  // Adopted No-Code Studio rows can still place the original SMS entry under
  // Settings. Promote only the already-authorized, visible entry before the
  // Master Settings partition drops its old location. Never seed a missing/OFF
  // entry or lift one out of a denied/hidden ancestor.
  const sms = menuNodes(enabledMenu).find(n => n.routeKey === "modules-sms");
  const withoutSms = (nodes: UiNavItem[]): UiNavItem[] => nodes
    .filter(n => n.routeKey !== "modules-sms")
    .map(n => ({ ...n, children: withoutSms(n.children) }));
  const smsLabel = sms?.label.en === "SMS Service"
    ? defaultMenu().find(n => n.routeKey === "modules-sms")?.label ?? sms.label
    : sms?.label;
  const visible = sms && smsLabel
    ? [...withoutSms(enabledMenu), { ...sms, label: smsLabel }]
    : enabledMenu;
  const master = menuNodes(visible).find(n => n.routeKey === "settings-master");
  if (!master) return { sidebar: visible, master, sections };

  const {folderKey,routes:settingsRoutes} = catalog ??= catalogSettings();
  const isFolder = (item: UiNavItem) => item.routeKey === "modules-settings" || item.key === folderKey;
  const masterEntry = { ...master, label:{en:master.label.en==="Master Settings"?"ISP Settings":master.label.en,bn:master.label.bn==="মাস্টার সেটিংস"?"আইএসপি সেটিংস":master.label.bn}, children: [] };
  function section(node: UiNavItem): UiNavItem[] {
    const children = node.children.flatMap(section);
    if(node.routeKey==="modules-sms"||node.routeKey==="settings-sms-management")return children;
    if (!node.routeKey || node.routeKey === "settings-master" || isRetiredSidebarRoute(node.routeKey) || seen.has(node.routeKey)) {
      return children.length && !node.routeKey ? [{ ...node, children }] : children;
    }
    seen.add(node.routeKey);
    return [{ ...node, children }];
  }
  function partition(nodes: UiNavItem[]): UiNavItem[] {
    return nodes.flatMap(node => {
      if (node.routeKey === "modules-sms") return [node];
      if (isFolder(node)) {
        if (node.routeKey) sections.push(...section({ ...node, children: [] }));
        sections.push(...node.children.flatMap(section));
        return menuNodes(node.children).some(item => item === master) ? [masterEntry] : [];
      }
      if (node === master) {
        sections.push(...node.children.flatMap(section));
        return [masterEntry];
      }
      const path = node.routeKey && destinations[node.routeKey]?.path;
      if (path && (settingsRoutes.has(node.routeKey) || path.startsWith("/settings/") ||
          path.startsWith("/configuration/") || path.endsWith("/settings") || path === "/backup-settings")) {
        sections.push(...section({ ...node, children: [] }));
        return partition(node.children);
      }
      const children = partition(node.children);
      return node.routeKey || children.length ? [{ ...node, children }] : [];
    });
  }
  return { sidebar: partition(visible), master:masterEntry, sections };
}
