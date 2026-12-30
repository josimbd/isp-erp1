import { useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useRouteLoaderData } from "react-router";
import {moduleFor} from "../../src/config/sidebarMenuConfig";
import { groupMasterRows, isMobileSettingsLink, masterGroups,settingsAreaForPath } from "../lib/master-settings-groups";
import { destinations, label } from "../lib/ui-catalog";
import type { UiNavItem } from "../lib/ui-types";
import { useUiLanguage } from "../lib/use-ui-language";
import type { NativeTool } from "./StudioWorkspace";
import { MasterDirectoryContext, masterWorkspaceHref, settingsPath, useSettingsMenu } from "./SettingsWorkspaceNav";
import { UnifiedSearchBar } from "./UnifiedSearchBar";
import "../styles/master-settings-workspace.css";

const masterGroupNumber=(id:string)=>masterGroups.findIndex(group=>group.id===id)+1;
const home = "/settings/master";
export function isMasterSettingsLocation(path: string, search: string, _directory: ReadonlySet<string>, tools?: NativeTool[]) {
  if(path==="/payments"||path.startsWith("/payments/")||path==="/billing/payment-settlements")return false;
  const params = new URLSearchParams(search);
  return path === home || params.get("workspace") === "master" ||
    (params.has("surface") && !!tools?.some(tool => tool.href === path &&
      (!tool.preview || params.get("studio") === "configure")));
}
type Section = { item: UiNavItem; href: string; parents: string; aliases?: readonly string[] };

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
  const shell = useRouteLoaderData("root") as {
    studioTools?: NativeTool[];
    platformOwner?: boolean;
    delegatedStudio?: boolean;
    paymentTabs?: {payments?:boolean;mfs?:boolean;roles?:boolean;settlements?:boolean};
    sessionPermissions?: string[];
    vendorMib?:boolean;
    masterInlineControls?:boolean;
    aiCommandVisible?:boolean;
    opticalSettingsAvailable?:boolean;
    canSeeNagad?:boolean;
    licenseManager?:boolean;
    cacheVisibility?:{read:boolean;manage:boolean;license:boolean};
    groupedSidebar?:boolean;
    showSmsVisibilityControl?:boolean;
    smsModuleEnabled?:boolean;
  } | undefined;
  const [disclosure, setDisclosure] = useState<{at: string; open: boolean} | null>(null);
  const [query, setQuery] = useState("");
  const toggle = useRef<HTMLButtonElement>(null);
  if (!enabled) return <>{children}</>;

  const path = settingsPath(location.pathname);
  const rows = directorySections(menu, language).filter(row => {
    const area=settingsAreaForPath(settingsPath(row.href));
    const target=settingsPath(row.href);
    return target!=="/settings/payments"&&!target.startsWith("/settings/payments/")&&target!=="/payments"&&!target.startsWith("/payments/")&&target!=="/billing/payment-settlements"&&!isMobileSettingsLink(row.href)&&settings.visible(row.href)&&(!area||shell?.platformOwner||area==="ui_studio"&&shell?.delegatedStudio);
  });
  const permissions=shell?.sessionPermissions??[];
  const has=(key:string)=>permissions.includes("*")||permissions.includes(key);
  const hasRow=(href:string)=>rows.some(row=>settingsPath(row.href)===href);
  const add=(href:string,title:string,show:boolean|undefined,parent?:string,aliases?:readonly string[],bnTitle?:string)=>{
    if(!show||!settings.visible(href)||parent&&!hasRow(parent)||rows.some(row=>row.href===href))return;
    rows.push({href,parents:"",aliases,item:{key:"master:"+href,routeKey:null,icon:"link",label:label(title,bnTitle),visible:true,children:[]}});
  };
  add("/settings/ai-command-center","AI Command Center",shell?.aiCommandVisible);
  add("/settings/optical-distribution","Optical Distribution Settings",shell?.opticalSettingsAvailable,undefined,undefined,"অপটিক্যাল ডিস্ট্রিবিউশন সেটিংস");
  add("/network/collector","Vendor MIB",shell?.vendorMib);
  add("/settings/cache-server","Cache Server Settings",shell?.cacheVisibility?.manage);
  add("/settings/cache-licenses","Cache Licenses",shell?.cacheVisibility?.license);
  add("/settings/cache-enrollment","Cache Node Enrollment",shell?.cacheVisibility?.license);
  add("/settings/software-subscription#license-manager","License Manager",shell?.licenseManager,"/settings/software-subscription");
  add("/finance/reseller-wallets","POP & reseller wallets",has("payments.settlement.settings")||has("payments.branch_ledger.view"));
  add("/finance/journal","Accounting & VAT journal",has("finance.journal.manage"));
  add("/field/tasks","Field dispatch",has("field.dispatch.manage")||has("field.dispatch.work"));
  add("/settings/master#report-export-controls","Report export controls",shell?.masterInlineControls);
  add("/settings/master#login-location","Require location at login",shell?.masterInlineControls);
  add("/modules/settings#appearance-display","Appearance Studio",has("settings.appearance.manage"),"/modules/settings");
  const wideStudio=shell?.platformOwner||shell?.delegatedStudio;
  const studioPath="/settings/nocode-studio";
  for(const [view,title] of [["menu","Menus"],["card","Dashboard cards"],["inspect","Page-by-Page Customizer"],["field","Custom fields"]] as const)
    add(studioPath+"?tab="+view,title,wideStudio&&has("ui.customize"),studioPath);
  // These two tenant-safe views deliberately share the old studio URL.
  if(has("ui.customize")&&has("ui.publish")){
    const scopedStudio=(href:string,title:string,allowed:boolean)=>{
      if(!allowed||!settings.studioToolsVisible||rows.some(row=>row.href===href))return;
      rows.push({href,parents:"",item:{key:"master:"+href,routeKey:null,icon:"link",label:label(title),visible:true,children:[]}});
    };
    scopedStudio(studioPath+"?tab=theme","Theme",has("settings.appearance.manage"));
    scopedStudio(studioPath+"?tab=text","UI dictionary",true);
  }
  const directory = new Set(rows.map(row => settingsPath(row.href)));
  if (!isMasterSettingsLocation(path, location.search, directory, shell?.studioTools)) {
    return <>{children}</>;
  }

  const homeTitle = settings.token(home)?.[language] || (language === "bn" ? "মাস্টার সেটিংস" : t("Master Settings"));
  const atHome = path === home;
  const expanded = disclosure?.at === location.key ? disclosure.open : atHome;
  const needle = query.trim().toLocaleLowerCase();
  // Keep native URLs and access checks. Under grouped navigation show only settings
  // belonging to the active module, when the Master directory is explicitly opened.
  const localRows = shell?.groupedSidebar ? rows.filter(r=>moduleFor(r.href)===moduleFor(path)) : rows;
  const availableGroups = groupMasterRows(localRows);
  const groups = availableGroups.map(group=>({...group,rows:group.rows.filter(({item,parents,aliases})=>
    [group.en,group.bn,item.label.en,item.label.bn,parents,...(aliases??[])].some(value=>value.toLocaleLowerCase().includes(needle)))})).filter(group=>group.rows.length);
  function setOpen(open: boolean) {
    setDisclosure({at: location.key, open});
    setQuery("");
  }
  return <MasterDirectoryContext.Provider value={directory}>
    <section className="master-workspace" data-master-settings-workspace>
      <header className="master-workspace-bar">
        {atHome ? <h1>{homeTitle}</h1> : <Link to={home} className="master-workspace-home">{homeTitle}</Link>}
        {availableGroups.length>0&&<button type="button" className="settings-rail-toggle" ref={toggle} aria-expanded={expanded} aria-controls="master-settings-menu"
          onClick={() => setOpen(!expanded)}>
          {t("Settings")} <span aria-hidden="true">{expanded ? "▴" : "▾"}</span>
        </button>}
      </header>
      {atHome && shell?.showSmsVisibilityControl && !shell.smsModuleEnabled &&
        <form action="/modules/sms" method="post" className="module-visibility">
          <input type="hidden" name="intent" value="update_sms_switch"/>
          <input type="hidden" name="sms_module_enabled" value="1"/>
          <button type="submit">{language==="bn"?"এসএমএস মডিউল চালু করুন":"Enable SMS module"}</button>
        </form>}
      <div className="settings-rail-layout" data-mobile-expanded={expanded?"true":"false"}>
      {availableGroups.length>0 && <nav id="master-settings-menu" className="settings-rail-nav" aria-label={homeTitle} onKeyDown={event => {
        if (event.key === "Escape" && expanded && toggle.current?.offsetWidth) { setOpen(false); toggle.current.focus(); }
      }}>
        <UnifiedSearchBar value={query} onQuery={setQuery} placeholder={t("Search settings")}/>
        {groups.map(group=><section key={group.id} aria-labelledby={"master-group-"+group.id} className="master-workspace-group">
          <h2 id={"master-group-"+group.id}>{masterGroupNumber(group.id)}. {group[language]}</h2>
          <ul className="master-workspace-menu">
          {group.rows.map(({item, href, parents}) => <li key={item.key}>
            <Link data-menu-key={item.key} to={masterWorkspaceHref(href === "/modules/sms" ? settings.smsHref : href)} aria-current={settingsPath(href)===path&&(!/[?#]/.test(href)||masterWorkspaceHref(href)===location.pathname+location.search+location.hash)?"page":undefined}
              onClick={() => setOpen(false)}>
              {parents&&!parents.split(" / ").some(x=>x==="Configuration"||x==="কনফিগারেশন")&&<small>{parents}</small>}{item.label[language] || item.label.en}
            </Link>
          </li>)}
          </ul>
        </section>)}
        {!groups.length && <p role="status">{t("No matching sections")}</p>}
      </nav>}
      <div className="master-workspace-panel settings-rail-panel" data-master-section={path}>{children}</div>
      </div>
    </section>
  </MasterDirectoryContext.Provider>;
}
