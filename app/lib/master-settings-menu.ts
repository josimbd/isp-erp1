import { defaultMenu, destinations } from "./ui-catalog";
import { isRetiredSidebarRoute, menuNodes } from "./sidebar-menu";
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
  const enabled = (nodes: UiNavItem[]): UiNavItem[] => nodes.filter(n => n.visible).map(n => ({ ...n, children: enabled(n.children) }));
  const visible = enabled(items);
  const master = menuNodes(visible).find(n => n.routeKey === "settings-master");
  if (!master) return { sidebar: visible, master, sections };

  const {folderKey,routes:settingsRoutes} = catalog ??= catalogSettings();
  const isFolder = (item: UiNavItem) => item.routeKey === "modules-settings" || item.key === folderKey;
  const masterEntry = { ...master, children: [] };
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
  return { sidebar: partition(visible), master, sections };
}
