import { createContext, useContext, useEffect, type ComponentPropsWithoutRef, type CSSProperties, type PropsWithChildren } from "react";
import { appearanceTokens, DEFAULT_APPEARANCE_CONFIG, type AppearanceStudioConfig, type Mode, type ShortcutPlacement } from "../lib/erp-appearance";

const AppearanceContext = createContext<{ config: AppearanceStudioConfig; canEdit: boolean }>({ config: DEFAULT_APPEARANCE_CONFIG, canEdit: false });

export function ThemeAppearanceProvider({config, mode, canEdit, children}: PropsWithChildren<{config?: AppearanceStudioConfig; mode: Mode; canEdit: boolean}>) {
  const current = config ?? DEFAULT_APPEARANCE_CONFIG;
  useEffect(() => {
    const root = document.documentElement;
    const vars = appearanceTokens(current, mode);
    for (const [key, value] of Object.entries(vars)) root.style.setProperty(key, value);
    return () => { for (const key of Object.keys(vars)) root.style.removeProperty(key); };
  }, [current, mode]);
  return <AppearanceContext.Provider value={{config: current, canEdit}}>{children}</AppearanceContext.Provider>;
}

type ShellProps = PropsWithChildren<ComponentPropsWithoutRef<"div"> & { appearance?: AppearanceStudioConfig; mode: Mode; canEdit?: boolean; studioStyle?:Record<string,string|undefined> }>;

export function UnifiedAppShell({appearance, studioStyle, mode, canEdit = false, className, style, children, ...props}: ShellProps) {
  const studio = appearance ?? DEFAULT_APPEARANCE_CONFIG;
  const tokens = appearanceTokens(studio, mode);
  return <ThemeAppearanceProvider config={appearance} mode={mode} canEdit={canEdit}>
    <div {...props} className={`appearance-shell ${className ?? ""}`} data-appearance-active={appearance ? "yes" : undefined}
      data-sidebar-theme={studio.sidebarTheme} data-button-style={studio.buttonStyle}
      style={{...style, ...tokens,...Object.fromEntries(Object.entries(studioStyle??{}).filter(([,v])=>v!==undefined))} as CSSProperties}>{children}</div>
  </ThemeAppearanceProvider>;
}

export function useAppearanceShortcutVisible(placement?: ShortcutPlacement) {
  const {config, canEdit} = useContext(AppearanceContext);
  return canEdit && (placement === undefined || config.button_placements_json[placement] === true);
}

export function AppearanceShortcut({placement, label, description, "data-dash-card": cardKey}: {
  placement?: ShortcutPlacement; label: string; description?: string; "data-dash-card"?: string;
}) {
  if (!useAppearanceShortcutVisible(placement)) return null;
  const position = placement ?? "settings";
  return <button type="button" data-appearance-shortcut={position} data-dash-card={cardKey} data-appearance-editor="" aria-label={label} title={label}
    className={`appearance-shortcut appearance-shortcut--${position}`}
    onClick={() => window.dispatchEvent(new Event("erp-open-appearance-studio"))}>
      <span aria-hidden="true">◐</span>{placement === "pin_top_header" || placement === "pin_floating_drawer" ? null : <strong>{label}</strong>}
      {description && <small>{description}</small>}
    </button>;
}
