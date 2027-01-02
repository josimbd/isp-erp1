export type Mode = "light" | "dark";
export type Colors = { background?: string; text?: string; border?: string };
export type Palette = Record<string, Colors>;
export type Appearance = {
  revision: string; light: Palette; dark: Palette; hiddenHelp?: string[];
  studio?: AppearanceStudioConfig;
  connectionButton?: ConnectionButtonDesign;
  /** Storage only. Older readers expect exactly four keys in connectionButton. */
  connectionButtonOverrides?: ConnectionButtonOverrides;
};
export const SHORTCUT_PLACEMENTS = ["pin_top_header", "pin_left_sidebar", "pin_dashboard_top_bar", "pin_dashboard_widget", "pin_floating_drawer"] as const;
export type ShortcutPlacement = (typeof SHORTCUT_PLACEMENTS)[number];
type ConnectionButtonOverrides = {
  width?: number;
  height?: number;
  circleSize?: number;
  fontSize?: number;
  onTextColor?: string;
  offTextColor?: string;
};
export type ConnectionButtonDesign = ConnectionButtonOverrides & {
  size: "compact" | "standard" | "large";
  style: "rounded" | "square" | "tactile";
  onColor: string;
  offColor: string;
};
export const DEFAULT_CONNECTION_BUTTON_DESIGN: ConnectionButtonDesign = {
  size: "standard", style: "rounded", onColor: "#047857", offColor: "#B53D4C",
};
const buttonFields = ["size", "style", "onColor", "offColor"];
const overrideFields = ["width", "height", "circleSize", "fontSize", "onTextColor", "offTextColor"];
export const CONNECTION_BUTTON_LIMITS = { width: [44, 96], height: [20, 40], circleSize: [14, 34], fontSize: [9, 14] } as const;
export function connectionButtonDimensions(design: ConnectionButtonDesign) {
  const [presetWidth, presetHeight, presetCircle] = {
    compact: [44, 20, 14], standard: [56, 26, 20], large: [70, 32, 26],
  }[design.size];
  const width = design.width ?? presetWidth;
  const height = design.height ?? presetHeight;
  // Preserve a 3px vertical inset and at least 22px for OFF after borders and padding.
  const maxCircle = Math.min(CONNECTION_BUTTON_LIMITS.circleSize[1], height - 6, width - 30);
  const circleSize = design.circleSize ?? Math.min(presetCircle, maxCircle);
  const maxFont = Math.min(CONNECTION_BUTTON_LIMITS.fontSize[1], Math.floor((width - circleSize - 8) / 2.4));
  const fontSize = design.fontSize ?? Math.min(12, Math.round(height * 0.43), maxFont);
  return { width, height, circleSize, fontSize, maxCircle, maxFont };
}
export function validConnectionButtonDesign(input: unknown): input is ConnectionButtonDesign {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const d = input as ConnectionButtonDesign;
  if (!buttonFields.every(key => Object.hasOwn(d, key)) ||
      !Object.keys(d).every(key => buttonFields.includes(key) || overrideFields.includes(key)) ||
      !["compact", "standard", "large"].includes(d.size) ||
      !["rounded", "square", "tactile"].includes(d.style)) return false;
  for (const key of ["onColor", "offColor", "onTextColor", "offTextColor"] as const) {
    const color = d[key];
    if (Object.hasOwn(d, key) && (typeof color !== "string" || !/^#[\da-f]{6}$/i.test(color))) return false;
  }
  for (const key of ["width", "height", "circleSize", "fontSize"] as const) {
    const n = d[key], [min, max] = CONNECTION_BUTTON_LIMITS[key];
    if (Object.hasOwn(d, key) && (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max)) return false;
  }
  const { circleSize, maxCircle, fontSize, maxFont } = connectionButtonDimensions(d);
  return circleSize <= maxCircle && fontSize <= maxFont;
}
function luminance(color: string): number {
  const channels = (color.slice(1).match(/../g) ?? []).map(channel => {
    const n = Number.parseInt(channel, 16) / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}
function connectionLabelInk(color: string): string {
  return luminance(color) > 0.179 ? "#000000" : "#FFFFFF";
}
export function lowConnectionContrast(design: ConnectionButtonDesign): boolean {
  return ([["onColor", "onTextColor"], ["offColor", "offTextColor"]] as const).some(([bg, fg]) => {
    const custom = design[fg];
    if (!custom) return false;
    const a = luminance(design[bg]), b = luminance(custom);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < 4.5;
  });
}
/** Only presentation tokens; pending/observed states and commands are not configurable. */
export function connectionButtonTokens(input?: ConnectionButtonDesign): Record<string, string> {
  const design = validConnectionButtonDesign(input) ? input : DEFAULT_CONNECTION_BUTTON_DESIGN;
  const { width, height, circleSize, fontSize } = connectionButtonDimensions(design);
  return {
    "--connection-switch-width": width + "px",
    "--connection-switch-height": height + "px",
    "--connection-switch-knob": circleSize + "px",
    "--connection-switch-font": fontSize + "px",
    "--connection-switch-radius": design.style === "square" ? "4px" : "999px",
    "--connection-switch-shadow": design.style === "tactile" ? "inset 0 1px 2px #0003, 0 2px 3px #0004" : "none",
    "--connection-switch-on": design.onColor,
    "--connection-switch-off": design.offColor,
    "--connection-switch-on-ink": design.onTextColor ?? connectionLabelInk(design.onColor),
    "--connection-switch-off-ink": design.offTextColor ?? connectionLabelInk(design.offColor),
  };
}
export type AppearanceStudioConfig = {
  connectionButton?: ConnectionButtonDesign;
  fontScale: number;
  fontWeight: 400 | 500 | 600 | 700;
  fontStyle: "modern" | "corporate" | "system";
  primary: string;
  accent: string;
  text: string;
  sidebarTheme: Mode;
  buttonStyle: "flat" | "tactile";
  tableDensity: "compact" | "comfortable";
  button_placements_json: Record<ShortcutPlacement, boolean>;
};
export const DEFAULT_APPEARANCE_CONFIG: AppearanceStudioConfig = {
  connectionButton: DEFAULT_CONNECTION_BUTTON_DESIGN,
  fontScale: 100, fontWeight: 400, fontStyle: "modern",
  primary: "#0088CC", accent: "#5B1B6B", text: "#1E293B",
  sidebarTheme: "light", buttonStyle: "tactile", tableDensity: "comfortable",
  button_placements_json: {
    pin_top_header: false, pin_left_sidebar: false, pin_dashboard_top_bar: false,
    pin_dashboard_widget: false, pin_floating_drawer: false,
  },
};
/** An untouched copy of the earlier defaults follows the current defaults; any edited value stays as saved. */
export function currentStudioDefaults<T extends AppearanceStudioConfig | undefined | null>(studio: T): T {
  if (!studio || studio.primary.toUpperCase() !== DEFAULT_APPEARANCE_CONFIG.primary || studio.accent.toUpperCase() !== "#7A2382" ||
    studio.sidebarTheme !== "dark" || studio.buttonStyle !== "flat") return studio;
  const { accent, sidebarTheme, buttonStyle } = DEFAULT_APPEARANCE_CONFIG;
  return { ...studio, accent, sidebarTheme, buttonStyle };
}
export function validAppearanceStudio(input: unknown): input is AppearanceStudioConfig {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const value = input as AppearanceStudioConfig;
  const placements = value.button_placements_json;
  return Number.isInteger(value.fontScale) && value.fontScale >= 85 && value.fontScale <= 125 &&
    [400, 500, 600, 700].includes(value.fontWeight) &&
    ["modern", "corporate", "system"].includes(value.fontStyle) &&
    [value.primary, value.accent, value.text].every(color => typeof color === "string" && /^#[\da-f]{6}$/i.test(color)) &&
    ["light", "dark"].includes(value.sidebarTheme) && ["flat", "tactile"].includes(value.buttonStyle) &&
    ["compact", "comfortable"].includes(value.tableDensity) &&
    !!placements && typeof placements === "object" && !Array.isArray(placements) &&
    Object.keys(placements).length === SHORTCUT_PLACEMENTS.length &&
    SHORTCUT_PLACEMENTS.every(key => Object.hasOwn(placements, key) && typeof placements[key] === "boolean") &&
    Object.keys(value).every(key => Object.hasOwn(DEFAULT_APPEARANCE_CONFIG, key)) &&
    Object.keys(DEFAULT_APPEARANCE_CONFIG).every(key => key === "connectionButton" || Object.hasOwn(value, key)) &&
    (!Object.hasOwn(value, "connectionButton") || validConnectionButtonDesign(value.connectionButton));
}
const fontStacks: Record<AppearanceStudioConfig["fontStyle"], string> = {
  modern: '"Plus Jakarta Sans", "Hind Siliguri", system-ui, sans-serif',
  corporate: 'Inter, "Noto Sans Bengali", system-ui, sans-serif',
  system: 'system-ui, "Noto Sans Bengali", sans-serif',
};
/** Generates CSS only from validated scalars and fixed tokens, never arbitrary CSS text. */
export function appearanceTokens(config: AppearanceStudioConfig, mode: Mode): Record<string, string> {
  const c = validAppearanceStudio(config) ? currentStudioDefaults(config) : DEFAULT_APPEARANCE_CONFIG;
  const dark = mode === "dark";
  const primaryLuminance = luminance(c.primary);
  const darkSidebar = dark || c.sidebarTheme === "dark";
  return {
    ...connectionButtonTokens(c.connectionButton),
    "--font-family-base": fontStacks[c.fontStyle],
    "--font-size-scale": String(c.fontScale / 100),
    "--font-weight-body": String(c.fontWeight),
    "--font-weight-heading": String(Math.max(600, c.fontWeight)),
    "--color-primary": c.primary,
    "--color-on-primary": primaryLuminance > 0.179 ? "#000000" : "#FFFFFF",
    "--color-accent": c.accent,
    "--color-text-main": dark && c.text.toUpperCase() === DEFAULT_APPEARANCE_CONFIG.text ? "#E2E8F0" : c.text,
    "--bg-app": dark ? "#0F172A" : "#F4F7FB",
    "--bg-surface": dark ? "#17243A" : "#FFFFFF",
    "--bg-sidebar": dark ? "#0F172A" : darkSidebar ? "#10233F" : "#FFFFFF",
    "--nav-end": dark ? "#17243A" : darkSidebar ? "#13294B" : "#FFFFFF",
    "--surface-border": dark ? "#334155" : "#E2E8F0",
    "--brand-gradient": "linear-gradient(110deg, var(--color-primary), var(--color-accent))",
    "--color-sidebar-text": darkSidebar ? "#E2E8F0" : c.text,
    "--radius-card": "0.75rem",
    "--table-row-density": c.tableDensity === "compact" ? "0.375rem" : "0.625rem",
    "--button-shadow": c.buttonStyle === "tactile" ? "0 3px 0 color-mix(in srgb, var(--color-primary) 65%, #000)" : "none",
  };
}

// Persist the switch preference beside, not inside, the legacy strict Studio
// shape. Older releases can ignore this extension without losing other themes.
export function hydrateConnectionAppearance(value: Appearance): Appearance {
  const { connectionButtonOverrides, ...rest } = value;
  const base = value.studio?.connectionButton ?? value.connectionButton;
  if (!base) return rest;
  const design = { ...base, ...connectionButtonOverrides };
  return { ...rest, connectionButton: design, studio: { ...(value.studio ?? DEFAULT_APPEARANCE_CONFIG), connectionButton: design } };
}
export function storeConnectionAppearance(value: Appearance): Appearance {
  const { studio, connectionButton: stored, ...rest } = hydrateConnectionAppearance(value);
  const design = studio?.connectionButton ?? stored;
  const legacyStudio = studio ? { ...studio } : undefined;
  if (legacyStudio) delete legacyStudio.connectionButton;
  const result: Appearance = { ...rest, ...(legacyStudio ? { studio: legacyStudio } : {}) };
  if (design) {
    const { size, style, onColor, offColor, ...overrides } = design;
    result.connectionButton = { size, style, onColor, offColor };
    if (Object.keys(overrides).length) result.connectionButtonOverrides = overrides;
  }
  return result;
}

export const emptyAppearance: Appearance = {
  revision: "",
  light: {},
  dark: {},
};
export const appearanceKey = "erp.interface.appearance";
export const groups = {
  menu: "Menus",
  dropdown: "Dropdown menus",
  fields: "Form fields",
  labels: "Field labels",
  panels: "Sections and cards",
  page: "Page background",
} as const;
export function validAppearance(input: unknown): input is Appearance {
  if (!input || typeof input !== "object") return false;
  const value = input as Appearance;
  if (typeof value.revision !== "string" || value.revision.length > 80)
    return false;
  if (value.studio !== undefined && !validAppearanceStudio(value.studio)) return false;
  if (value.connectionButton !== undefined && !validConnectionButtonDesign(value.connectionButton)) return false;
  if (Object.hasOwn(value, "connectionButtonOverrides")) {
    const extra = value.connectionButtonOverrides;
    if (!value.connectionButton || value.studio?.connectionButton ||
        !extra || typeof extra !== "object" || Array.isArray(extra) ||
        !Object.keys(extra).every(key => overrideFields.includes(key)) ||
        !validConnectionButtonDesign({ ...value.connectionButton, ...extra })) return false;
  }
  if(value.hiddenHelp!==undefined && (!Array.isArray(value.hiddenHelp) || value.hiddenHelp.length>500 ||
    value.hiddenHelp.some(k=>typeof k!=="string" || !/^[\w%./:#-]{1,360}$/.test(k)))) return false;
  return (["light", "dark"] as const).every((mode) => {
    const items = value[mode];
    if (
      !items ||
      typeof items !== "object" ||
      Array.isArray(items) ||
      Object.keys(items).length > 500
    )
      return false;
    return Object.entries(items).every(
      ([target, colors]) =>
        (Object.hasOwn(groups, target) ||
          /^(field|item):[\w%./:#-]{1,360}$/.test(target)) &&
        colors &&
        typeof colors === "object" &&
        !Array.isArray(colors) &&
        Object.entries(colors).every(
          ([key, v]) =>
            ["background", "text", "border"].includes(key) &&
            typeof v === "string" &&
            /^#[a-f0-9]{6}$/i.test(v),
        ),
    );
  });
}
const selectors: Record<keyof typeof groups, string> = {
  menu: ".j-sidebar,.j-topbar,.j-sidebar :is(summary,a,button),.j-topbar :is(summary,a,button),.profile-detail nav button,.settings-workspace-tabs a,.master-settings-card,.nm-primary a,.nm-secondary a",
  dropdown:
    ".j-account-dropdown,.j-account-dropdown :is(a,button,strong,small),.j-header-preferences[data-open=true] .j-preferences-panel,.j-header-preferences[data-open=true] .j-preferences-panel :is(a,button,strong),.j-search-panel,.j-topbar details[open]>div:not(.j-account-identity) :is(a,button)",
  fields:
    "input:not([type=checkbox],[type=radio],[type=hidden],[type=color],[type=image],[type=submit]),select,textarea",
  labels: ".j-content label,.j-content legend,.j-content .jos-field-caption",
  panels:
    ".j-content :is(section,article,fieldset,dialog,.card,.panel,.stat,.bl-stat,.profile-summary,.profile-detail,.jbd-op-card,.jbd-kpi)",
  page: ".j-content,.j-content>main,.j-content>div>main",
};
export function themeCss(style: Appearance) {
  const declarations = (c: Colors) =>
    [
      c.background && "background:" + c.background + "!important",
      c.text && "color:" + c.text + "!important",
      c.border && "border-color:" + c.border + "!important",
    ]
      .filter(Boolean)
      .join(";");
  const css: string[] = (style.hiddenHelp||[]).map(k=>'[data-help-location="'+k+'"]{display:none!important}');
  for (const mode of ["light", "dark"] as const) {
    const root = '.j-shell[data-theme="' + mode + '"]:not(#erp-theme-priority)';
    const entries = Object.entries(style[mode]);
    for (const [key, c] of entries.sort(
      ([a], [b]) =>
        Number(!Object.hasOwn(groups, a)) - Number(!Object.hasOwn(groups, b)),
    )) {
      const selector = Object.hasOwn(groups, key)
        ? selectors[key as keyof typeof groups]
        : '[data-erp-style="' + key + '"]';
      const priority=Object.hasOwn(groups,key)?"":":not(#erp-item-priority)";
      css.push(root + priority + " :is(" + selector + "){" + declarations(c) + "}");
    }
  }
  return css.join("\n");
}
export function appearanceTarget(
  element: Element,
  path: string,
): { key: string; name: string } | null {
  const el = element.closest<HTMLElement>(
    "input,textarea,select,a,summary,button,[role=tab]",
  );
  if (!el || el.closest("[data-appearance-editor]")) return null;
  const field = el.matches("input,select,textarea");
  if (
    field &&
    el.matches('[type="hidden"]')
  )
    return null;
  const label =
    el.getAttribute("aria-label") ||
    el.querySelector(".j-nav-label")?.textContent ||
    el.textContent ||
    "";
  const keyPart = field
    ? el.getAttribute("name") || el.id || el.getAttribute("aria-label")
    : el.getAttribute("data-menu-key") ||
      el.getAttribute("href")?.split(/[?#]/)[0] ||
      el.id ||
      el.getAttribute("name") ||
      label;
  if (!keyPart) return null;
  const scope = field ? path.replace(/\/\d+(?=\/|$)/g, "/:id") + "#" : "";
  const token = encodeURIComponent(keyPart.trim())
    .replace(/[!'()*~]/g, (c) => "%" + c.charCodeAt(0).toString(16))
    .slice(0, 270);
  const key = (field ? "field:" : "item:") + scope + token;
  if (!/^(field|item):[\w%./:#-]{1,360}$/.test(key)) return null;
  const name = field
    ? el.closest("label")?.firstChild?.textContent || keyPart
    : label || keyPart;
  return { key, name: name.trim().slice(0, 80) };
}
