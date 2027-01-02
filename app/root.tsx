import {JoslinkLicenseModal,JoslinkLicenseOverlay} from "./components/JoslinkLicenseModal";
import {isJoslinkActivation} from "./lib/joslink-license-client";
import {btrcReportItems} from "../src/config/sidebarMenuConfig";
import {resources} from "./lib/access-levels";
import {inventoryPanels,inventoryPanelHref} from "./lib/inventory-navigation";
import {hasStudioTables} from "./lib/ui-fields.server";
import {StudioWorkspace,studioNavigationIntent,studioNavigationKey} from "./components/StudioWorkspace";
import {MasterSettingsWorkspace,isMasterSettingsLocation} from "./components/MasterSettingsWorkspace";
import {settingsPath} from "./components/SettingsWorkspaceNav";
import {masterSettingsNavigation} from "./lib/master-settings-menu";
import {platformSettingsOwner,settingsAreaAccess,tenantSettingsAdmin} from "./lib/master-settings-access.server";
import {systemHubOwner} from "./lib/system-hub-owner.server";
import {isMobileSettingsLink,isPlatformHubOnlyPath,isSystemHubArea,platformSettingsRoutes} from "./lib/master-settings-groups";
import {settingsTabAccess} from "./lib/payment-settings-access.server";
import {readPaymentPolicy,permitsGateway} from "./lib/payment-tenant-policy.server";
import {canManageFeatures} from "./lib/enterprise-controls.server";
import {canManageLicenses} from "./lib/commercial-license-registry.server";
import {openStudio,studioState,dictionary,nativeTools,pageGrid} from "./services/zeroCodeEngine.server";
import {StudioGridContext} from "./components/StudioTable";
import {StudioDictionaryContext} from "./lib/ui-language-context";
import {moduleAccess} from "./lib/module-access.server";
import {centralControls} from "./lib/enterprise-controls.server";
import {canonicalRoute,menuNodes} from "./lib/sidebar-menu";
import type {UiNavItem} from "./lib/ui-types";
import { isSmsModuleEnabled } from "./lib/sms";
import {FeatureFlagProvider} from "./components/FeatureFlagProvider";
import {GlobalLoadingProvider, GlobalRouteSkeleton} from "./components/GlobalLoadingProvider";
import {NavigationIntentWarmup} from "./components/NavigationIntentWarmup";
import {useUiLanguage} from "./lib/use-ui-language";
import {requestLanguage} from "./lib/language-preference";
import {published,sidebarPublication,staffProjection} from "./lib/ui-settings.server";
import {validateUi} from "./lib/ui-contract";
import {imageUrl,routeKey,loginIdentity,defaultUi,defaultMenu,destinations,iconText,label} from "./lib/ui-catalog";
import {hardwareRouteRights,hardwareRights,hardwareAllowed,type HardwareRight} from "./lib/hardware-permissions";
import {referencePaths} from "./components/ReferenceDesign";
import {PageWidgets,PublishedMenu,PublishedRules,themeVariables} from "./components/PublishedUi";
import "./styles/ui-customizer.css";
import {canVisitClientMonitoring,clientMonitoringLink,inactivePendingClientsLink,clientLifecycleLinks,clientLifecycleStatus,dashboardRoleTitle,navGroups,systemHubLink,type NavItem,type DashboardHeaderReceipt} from "./lib/ui-navigation";
import { NetworkManagementNav, NetworkWorkspaceNav, networkMenuForStaff, isNetworkManagementPath } from "./components/NetworkManagementNav";
import { AppearanceShortcut, UnifiedAppShell } from "./components/ThemeAppearanceProvider";
import "./styles/theme-tokens.css";
import {AppearanceModeToggle, ErpAppearance} from "./components/ErpAppearance";
import {DEFAULT_APPEARANCE_CONFIG, type Appearance} from "./lib/erp-appearance";
import {readShellAppearanceSnapshot} from "./lib/presentation-cache.server";
import { StaffAccountMenu } from "./components/StaffAccountMenu";
import { CustomerSearch } from "./components/CustomerSearch";
import { Links, Meta, Outlet, Scripts, ScrollRestoration, NavLink, useLoaderData, useRouteLoaderData, useLocation, useRouteError, isRouteErrorResponse } from "react-router";
import type { LoaderFunctionArgs, MetaFunction, ShouldRevalidateFunction } from "react-router";
import { getDashboardStats } from "./lib/db";
import { readPendingClientCount } from "./lib/pending-clients.server";
import { getStaffSession, sessionVerifyReason, hasPermission, type AuthEnv } from "./lib/auth.server";
import { permittedStaffDocumentAction } from "./lib/hrm-staff-document-access.server";
import { readSoftwareSubscription } from "./lib/software-subscription";
import { Fragment, useEffect, useRef, useState } from "react";
import { translateText } from "./locales";
import { UiLanguageContext } from "./lib/ui-language-context";
import { GlobalDatePicker } from "./components/GlobalDatePicker";
import SessionLocationGuard from "./components/SessionLocationGuard";
import StaffErpPageAudit from "./components/StaffErpPageAudit";
import "./styles/jupiter-reference-ui.css";
import "./styles/reference-workspaces.css";
import "./styles/jupiter-brand.css";
import "./styles/erp-responsive.css";
import "./styles/client-list-shell.css";
import "./styles/settings-workspace.css";
import "./styles/global-layout-margins.css";
import "./styles/unified-search.css";
import "./styles/support-assistant.css";
import "./styles/monitoring-product.css";
import "./styles/workspace-theme.css";
import "./styles/client-workflow.css";
import "./styles/client-form-reference.css";
import { SidebarSearch } from "./components/SidebarSearch";
import {defaultTopMenu,topMenuItems} from "./lib/dashboard-layout";
import { SupportLauncher } from "./components/SupportLauncher";
import { GlobalAutoSync } from "./components/GlobalAutoSync";

// Each installation shows its own ISP name, including before scripts run.
export const meta: MetaFunction = ({data}) => {
  const name=(data as {brand?:{companyName?:string}|null}|undefined)?.brand?.companyName?.trim()||"ISP ERP";
  return [{ title: name+" | ISP Management" },{ name: "description", content: name+" ISP Management System" }];
};

import {isInventoryVerifyPath} from "./lib/inventory-public-path";
const dashboardRootPath = (path:string) => path === "/" || path === "/_root.data";
const publicShellPath = (path: string) => ["/login", "/new-connection", "/forgot-password", "/internet-expired", "/pay/expired", "/billing/lookup", "/install", "/signup"].includes(path) || path === "/client" || path.startsWith("/client/") || (path.replace(/\.data$/, "").startsWith("/verify/") || path.replace(/\.data$/, "").startsWith("/inventory/verify/"));

// React Router can reuse parent loaders on sibling navigation. Never reuse a
// previous editor's location-specific tool payload on an ordinary page (or
// leave a newly opened explicit editor without its permitted tool registry).
// Entering Dashboard also needs its fresh scoped pending badge; leaving it
// for an ordinary sibling does not force another shell read.
export const shouldRevalidate: ShouldRevalidateFunction = ({ currentUrl, nextUrl, defaultShouldRevalidate }) =>
  (dashboardRootPath(nextUrl.pathname)&&!dashboardRootPath(currentUrl.pathname)) ||
  studioNavigationKey(currentUrl.pathname,currentUrl.search) !==
  studioNavigationKey(nextUrl.pathname,nextUrl.search) || defaultShouldRevalidate;

export async function loader({ context, request }: LoaderFunctionArgs) {
  const language=requestLanguage(request.headers.get("Cookie"));
  const requestUrl = new URL(request.url);
  const pathname = requestUrl.pathname;
  const runtime = context.cloudflare.env as Env;
  // Published UI customization is presentation-only; its unavailable revision or
  // D1 read failure must not crash every ERP route or change staff authentication.
  const publicShell=publicShellPath(pathname) || pathname === "/api/login" || pathname === "/api/bootstrap-admin";
  const [licenseAuthority,snapshot]=await Promise.all([
    (runtime as {MASTER_INSTALLATION?:string}).MASTER_INSTALLATION==="true"
      ? import("./lib/commercial-license-config.server").then(m=>m.isLicenseAuthority(runtime as AuthEnv,request))
      : false,
    (publicShell?published(runtime.DB):sidebarPublication(runtime)).catch(() => null)
  ]);
  const watchLicense=!licenseAuthority;
  // Published revisions and KV JSON can be stale or malformed despite a
  // successful read. The shared menu/theme renderers dereference deeply nested
  // values (preset palettes, typography, navigation children, widget styles).
  // Validate against the existing publication contract rather than assuming
  // a few top-level arrays make the snapshot safe to render.
  let uiSnapshot: typeof snapshot = null;
  if (snapshot?.revision) {
    try {
      validateUi(snapshot.config);
      uiSnapshot = snapshot;
    } catch {
      // Presentation-only failure: retain default menu and auth/RBAC checks.
    }
  }
  const brand=uiSnapshot&&!['/internet-expired','/pay/expired','/billing/lookup'].includes(pathname)?{...uiSnapshot.config.branding,address:"",helpline:"",publicTheme:uiSnapshot.config.theme}:null;
  if (publicShellPath(pathname) || pathname === "/api/login" || pathname === "/api/bootstrap-admin") {
    const studio = publicShellPath(pathname) ? (await readShellAppearanceSnapshot(runtime))?.hydrated.studio : null;
    // Public presentation shares only design tokens, never staff preferences or navigation grants.
    const portalStudio = studio ? {...studio, button_placements_json: DEFAULT_APPEARANCE_CONFIG.button_placements_json} : null;
    return { watchLicense,language,ui:null,brand,portalStudio,appearance:null as Appearance|null, stats: null, subscription: null, sessionRole: null, assignedRoleNames:[] as string[], staffPhotoId:null, staffName:"", staffEmail:"", sessionPermissions: [] as string[] };
  }
  const env = context.cloudflare.env as Env;
  // Fail closed on session-store/DB outages without falsely declaring logout.
  // An actually missing or revoked session still returns null as before.
  const session = await getStaffSession(env as AuthEnv, request, false, {throwOnError:true})
    .catch((error) => { throw new Response("Session verification temporarily unavailable", {status:503,headers:{"X-Verify-Reason":sessionVerifyReason(error),"Retry-After":"10"}}); });
  if (!session) return { watchLicense,language,ui:null,brand,portalStudio:null,appearance:null as Appearance|null, stats: null, subscription: null, sessionRole: null, assignedRoleNames:[] as string[], staffPhotoId:null, staffName:"", staffEmail:"", sessionPermissions: [] as string[] };
  // Everything below is request-local and starts only after the session is
  // verified. Independent reads overlap; each keeps its own fail-closed default.
  const ownerJob=platformSettingsOwner(env,session);
  // Never grant an exemption via wildcard permissions or a tenant admin role.
  // Include inactive unscoped accounts so disabling a peer cannot grant the exemption.
  const captureExemptJob=ownerJob.then(async owner=>owner && Boolean(await env.DB.prepare(`
    SELECT 1 WHERE NOT EXISTS (
      SELECT 1 FROM staff s WHERE s.role='super_admin' AND s.id<>?
      AND NOT EXISTS (SELECT 1 FROM enterprise_staff_scopes e WHERE e.staff_id=s.id)
      AND NOT EXISTS (SELECT 1 FROM staff_branch_scopes b WHERE b.staff_id=s.id)
      AND NOT EXISTS (SELECT 1 FROM staff_direct_pop_scopes p WHERE p.staff_id=s.id)
    )`).bind(session.staffId).first().catch(()=>null)));
  if((runtime as {ISP_PRODUCT_MODE?:string}).ISP_PRODUCT_MODE==="monitoring"){
    const [captureExempt,shell]=await Promise.all([captureExemptJob,readShellAppearanceSnapshot(env)]);
    return {
      watchLicense,monitoring:true,captureExempt,staffId:session.staffId,language,ui:null,brand,portalStudio:null,appearance:shell?.hydrated??null,stats:null,subscription:null,
      sessionRole:session.role,assignedRoleNames:[] as string[],staffPhotoId:null,staffName:session.name,staffEmail:session.email,sessionPermissions:session.permissions
    };
  }
  const isAdmin=session.role==="admin"||session.role==="super_admin";
  const readBilling=isAdmin||hasPermission(session,"billing.view")||hasPermission(session,"payments.view");
  const readSupport=isAdmin||hasPermission(session,"support.view")||hasPermission(session,"tickets.view");
  // Request-local, authenticated scope result; never shared across staff or requests.
  let installationAdminRead:Promise<boolean>|undefined;
  const installationAdmin=()=>installationAdminRead??=tenantSettingsAdmin(env,session);

  // Results that other checks depend on.
  const appearanceJob=readShellAppearanceSnapshot(env);
  const enterpriseFlagsJob=import("./lib/enterprise-controls.server").then(m=>m.enterpriseFeatures(env)).catch(()=>[]);
  // Mobile field support menu: checked only while the feature is ON, alongside the other reads.
  const fieldTicketJob=enterpriseFlagsJob.then(flags=>flags.some(f=>f.id==="field_mobile_support"&&f.enabled)?import("./lib/field-tickets.server").then(m=>m.fieldTicketMenuVisible(env,session)):false).catch(()=>false);
  const accessJob=moduleAccess(env);
  const rightsJob=import("./lib/cascade.server").then(m=>m.cascade(env,session));
  const centralMenuJob=centralControls(env).catch(()=>null);
  const inventoryAccess=isAdmin||hasPermission(session,"inventory.view");
  const inventoryJob=inventoryAccess?import("./lib/inventory-workspace-settings.server")
    .then(async m=>{
      const tenant=await import("./lib/installation-identity.server").then(x=>x.installationTenant(env as AuthEnv));
      return {tenant,flags:await m.readInventoryWorkspaceFlags(env.DB,tenant)};
    }).catch(()=>null):null;

  // One batch keeps every rejection observed: a failed required check (module
  // access, cascade, tenant scope) still rejects the whole loader.
  const [
    [platformOwner,captureExempt,popViewName,stats,subscription,photo,assignedRoles,appearanceSnapshot],
    [showNocDesk,devicesVisible,enterpriseFlags,hardware,cacheVisibility],
    [aiCommandVisible,opticalVisible,opticalSettingsAvailable,btrcTrafficVisible,oltMonitorVisible],
    [suiteStatus,inventory,settingsAllowed,catalogAvailable,canWholeBtrc],
    [access,rights,centralMenu,centralOverviewVisible,installationAdminAllowed,delegatedStudio],
    [paymentTabs,paymentPolicy,masterInlineControls,licenseManager,smsModuleEnabled],
    [collectorManager,vendorMib,collectorOperator],
    studioRead,syncOwner
  ]=await Promise.all([
    Promise.all([
      ownerJob,
      captureExemptJob,
      // A Super Admin looking as this POP sees a banner with the way back.
      isAdmin?null:import("./lib/pop-view.server").then(m=>m.popView(env as AuthEnv,request)).then(view=>view?.name??null).catch(()=>null),
      readBilling||readSupport?getDashboardStats(env.DB,session,{customers:false,invoices:readBilling,invoiceTotals:false,payments:false,support:readSupport,network:false,staff:false}).catch(() => null):null,
      ownerJob.then(owner=>owner && (hasPermission(session, "settings.subscription.view") || hasPermission(session, "settings.subscription.manage"))
        ? readSoftwareSubscription(env.DB).catch(() => null) : null),
      permittedStaffDocumentAction(session,session.staffId,"view")
        ? env.DB.prepare("SELECT id FROM hrm_staff_documents WHERE staff_id=? AND document_type='photo' AND content_type IN ('image/jpeg','image/png','image/webp') ORDER BY created_at DESC,id DESC LIMIT 1")
          .bind(session.staffId).first<{id:number}>().catch(()=>null)
        : null,
      !isAdmin && hasPermission(session,"dashboard.view")
        ? env.DB.prepare(`SELECT DISTINCT trim(r.role_name) AS name FROM staff_role_assignments a
            JOIN roles r ON r.id=a.role_id WHERE a.staff_id=? AND trim(r.role_name)<>''
            ORDER BY name COLLATE NOCASE`).bind(session.staffId).all<{name:string}>()
          .then(rows=>rows.results.map(row=>row.name)).catch(()=>[] as string[])
        : [] as string[],
      appearanceJob
    ]),
    Promise.all([
      (isAdmin||session.role==="technician"||hasPermission(session,"tickets.manage"))?import("./lib/support-assistant.server").then(async support=>{
        const config=await support.assistantConfig(env.DB,await support.supportTenant(env));
        return !!(config.portal_enabled||config.app_enabled);
      }).catch(()=>false):false,
      import("./lib/device-workspace.server").then(m=>m.deviceWorkspaceVisible(env,session)).catch(()=>false),
      enterpriseFlagsJob,
      Promise.all([import("./lib/hardware-permissions.server").then(m=>m.hardwareAccess(env.DB,session)),enterpriseFlagsJob]).then(([allowed,flags])=>{
        const mikrotikVisible=flags.some(f=>f.id==="mikrotik_workspace"&&f.enabled);
        return (Object.keys(hardwareRights) as HardwareRight[]).filter(r=>(mikrotikVisible||!r.startsWith("mikrotik."))&&hardwareAllowed(allowed,r));
      }).catch(()=>[] as HardwareRight[]),
      // New cache module is hidden on missing schema, scope, entitlement or OFF.
      import("./lib/cache-server/identity.server").then(async m=>{
        const allowed=async(mode:"read"|"manage"|"license")=>{if(!hasPermission(session,"cache.server."+(mode==="read"?"view":mode)))return false;try{await m.cacheScope(env,request,mode);return true;}catch{return false;}};
        const [read,manage,license]=await Promise.all([allowed("read"),allowed("manage"),allowed("license")]);
        return {read,manage,license};
      }).catch(()=>({read:false,manage:false,license:false}))
    ]),
    Promise.all([
      hasPermission(session,"ai.command.view")&&import("./lib/ai-command/identity.server").then(async m=>{
        try{await m.aiCommandScope(env,request,"read");return true;}catch{}
        try{await m.aiCommandScope(env,request,"configure");return true;}catch{return false;}
      }).catch(()=>false),
      import("./lib/optical/optical-identity.server").then(m=>m.opticalMenuVisible(env,session)).catch(()=>false),
      // Configuration remains reachable for authorized administrators while the optical module is OFF.
      isAdmin&&hasPermission(session,"network.nms.view")&&hasPermission(session,"network.nms.topology.manage")&&import("./lib/optical/optical-identity.server").then(m=>m.opticalScopeForActor(env,session,"configure")).then(()=>true).catch(()=>false),
      import("./lib/btrc-traffic-module.server").then(m=>m.btrcTrafficAvailable()).catch(()=>false),
      import("./lib/olt-optical-monitor-module.server").then(m=>m.oltOpticalMonitorVisible(env,session,key=>hasPermission(session,key))).catch(()=>false)
    ]),
    Promise.all([
      isAdmin?installationAdmin().then(async allowed=>{
        if(!allowed)return {setup:false,crm:false,vendors:false};
        const setup=await import("./lib/enterprise-inventory.server").then(async m=>{
          const tenant=await m.inventorySetupAccess(env);
          return {tenant,published:await m.readInventorySetup(env.DB,tenant)};
        });
        return {setup:setup.published!==undefined,vendors:!!setup.published&&hasPermission(session,"inventory.manage"),crm:!!setup.published&&hasPermission(session,"inventory.pos.manage")&&
          await import("./lib/inventory-crm.server").then(m=>m.crmAvailable(env,setup.tenant))};
      }).catch(()=>({setup:false,crm:false,vendors:false})):{setup:false,crm:false,vendors:false},
      inventoryJob,
      isAdmin&&hasPermission(session,"inventory.manage")&&installationAdmin().catch(()=>false),
      isAdmin&&!!inventoryJob&&inventoryJob.then(found=>!!found&&!!found.flags?.inventory&&!!found.flags.industryCatalog&&
        import("./lib/inventory-industry.server").then(m=>m.hasIndustryAssignment(env as AuthEnv,found.tenant,session))).catch(()=>false),
      // Installation-wide historical/upstream records have no per-Branch evidence.
      // Scoped staff retain the current downstream/IP/graph views permitted by their roles.
      isAdmin&&env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId).first().then(row=>!row).catch(()=>false)
    ]),
    Promise.all([
      accessJob,rightsJob,centralMenuJob,
      Promise.all([accessJob,rightsJob,enterpriseFlagsJob]).then(([modules,granted,flags])=>
        modules.has("dashboard")&&granted.pathLevel("/")>0&&granted.cards("widget.central-overview")&&hasPermission(session,"dashboard.view")&&flags.some(f=>f.id==="central_overview"&&f.enabled)&&
        import("../src/core/cacheLayer").then(m=>m.unrestrictedDashboardScope(env.DB,session)).catch(()=>false)),
      isAdmin&&installationAdmin(),
      Promise.all([ownerJob,centralMenuJob]).then(([owner,controls])=>!owner&&settingsAreaAccess(env,session,"ui_studio",controls))
    ]),
    Promise.all([
      settingsTabAccess(env,session).catch(()=>({payments:false,mfs:false,roles:false,settlements:false})),
      readPaymentPolicy(env).catch(()=>new Set<string>()),
      canManageFeatures(env,session).catch(()=>false),
      ownerJob.then(owner=>owner&&canManageLicenses(env,request,session).catch(()=>false)),
      accessJob.then(modules=>modules.has("notifications")&&isSmsModuleEnabled(env.DB).catch(()=>false))
    ]),
    ownerJob.then(owner=>Promise.all([
      owner && import("./lib/collector-profiles.server").then(m=>m.canManageCollector(env as AuthEnv,session)).catch(()=>false),
      owner||(isAdmin&&installationAdmin().then(allowed=>allowed&&import("./lib/collector-profiles.server").then(async m=>await m.canSelectPreset(env,session,"OLT")||await m.canSelectPreset(env,session,"SWITCH")).catch(()=>false))),
      owner && import("./lib/collector-profiles.server").then(m=>m.canOperateCollector(env as AuthEnv,session)).catch(()=>false)
    ])),
    (async()=>{
      const studioStore=await hasStudioTables(env.DB)?await openStudio(env):null;
      const [studio,grid]=studioStore?await Promise.all([
        appearanceJob.then(shell=>studioState(studioStore,true,"presentation",shell?.canonical??null)),
        pageGrid(studioStore,pathname.replace(/\/$/,"")||"/")
      ]):[null,null];
      return {studio,grid};
    })().catch(()=>null),
    import("./lib/installation-identity.server").then(({installationTenant})=>installationTenant(env as AuthEnv)).then(tenant=>JSON.stringify([tenant,session.staffId])).catch(()=>null)
  ]);
  const appearance=appearanceSnapshot?.hydrated??null;

  // From here the menu is derived from the results above, without waiting.
  const enterpriseRoutes=[
    ...(enterpriseFlags.some(f=>f.id==="night_boost"&&f.enabled)&&["customers.view","customers.update","network.mikrotik.manage"].every(p=>hasPermission(session,p))?["/customers/turbo-boost"]:[]),
    ...(enterpriseFlags.some(f=>f.id==="churn_optical"&&f.enabled)&&hasPermission(session,"customers.retention.manage")?["/customer-retention"]:[])
  ];
  const hiddenEnterpriseRoutes=new Set(["/customers/turbo-boost","/customer-retention"].filter(p=>!enterpriseRoutes.includes(p)));
  if(!showNocDesk) hiddenEnterpriseRoutes.add("/support/noc");
  if(!await fieldTicketJob)hiddenEnterpriseRoutes.add("/field/tasks?view=tickets");
  if(!cacheVisibility.read)hiddenEnterpriseRoutes.add("/network/cache-server");
  if(!cacheVisibility.manage)hiddenEnterpriseRoutes.add("/settings/cache-server");
  if(!cacheVisibility.license){hiddenEnterpriseRoutes.add("/settings/cache-licenses");hiddenEnterpriseRoutes.add("/settings/cache-enrollment");}
  if(!aiCommandVisible)hiddenEnterpriseRoutes.add("/settings/ai-command-center");
  if(!btrcTrafficVisible)hiddenEnterpriseRoutes.add("/reports/btrc-traffic-graph");
  if(!oltMonitorVisible)hiddenEnterpriseRoutes.add("/network/olt-snmp-monitoring");
  if(!opticalVisible)hiddenEnterpriseRoutes.add("/network/optical-distribution");
  if(!opticalSettingsAvailable)hiddenEnterpriseRoutes.add("/settings/optical-distribution");
  if(!isAdmin) hiddenEnterpriseRoutes.add("/settings/master");
  if(!suiteStatus.setup)hiddenEnterpriseRoutes.add("/settings/enterprise-control");
  if(!suiteStatus.crm)hiddenEnterpriseRoutes.add("/inventory/customers");
  if(!suiteStatus.vendors)hiddenEnterpriseRoutes.add("/inventory/vendors");
  const inventoryFlags=inventory?.flags;
  for(const panel of inventoryPanels){
    const allowed=!!inventoryFlags?.inventory&&(panel.id==="settings"?settingsAllowed:
      panel.id==="catalog"?catalogAvailable:panel.id==="pos"?inventoryFlags.pos&&hasPermission(session,"inventory.pos.manage"):
      panel.id==="vendors"?suiteStatus.vendors:inventoryAccess);
    if(!allowed)hiddenEnterpriseRoutes.add(panel.policyPath);
  }
  if(!inventoryFlags?.inventory){hiddenEnterpriseRoutes.add("/inventory/items");hiddenEnterpriseRoutes.add("/inventory/customers");}
  if(!canWholeBtrc){hiddenEnterpriseRoutes.add("/reports/btrc-dis");hiddenEnterpriseRoutes.add("/reports/btrc-upstream");}
  const routePermission=(context as {routePermission?:(p:string,m:string)=>string|null}).routePermission;
  const menuSource=uiSnapshot||(snapshot?.revision===0?snapshot:null);
  if(!rights.allowed.has("clients.import"))hiddenEnterpriseRoutes.add("/customers/bulk-import");
  for(const to of [...Object.values(destinations).map(d=>d.path),"/payments","/settings/payments","/settings/payments/bkash-v2","/settings/payments/bkash-paybill-v14","/backup-settings","/storage-governance","/settings/attendance-shifts","/modules/sms","/branches","/finance/journal","/finance/reseller-wallets","/field/tasks","/settings/enterprise-control"]){
    if(!access.pathAllowed(to)||!rights.pathLevel(to))hiddenEnterpriseRoutes.add(to);
  }
  for(const r of Object.values(resources)){
    if(r.path&&!rights.pathLevel(r.path))hiddenEnterpriseRoutes.add(r.path);
  }
  // Apply the Worker policy to published links, dashboard actions and fallback menus.
  for(const to of [...Object.values(destinations).map(d=>d.path),...Object.values(resources).map(r=>r.path)]){
    if(!to)continue;
    const permission=routePermission?.(to.split(/[?#]/)[0],"GET");
    if(permission&&(!hasPermission(session,permission)||!rights.permission(permission)))hiddenEnterpriseRoutes.add(to);
  }
  if(!hasPermission(session,"customers.view")||!hasPermission(session,"customers.create"))hiddenEnterpriseRoutes.add("/customers/new");
  if(!installationAdminAllowed)hiddenEnterpriseRoutes.add("/staff-permissions");
  if(!installationAdminAllowed||!hasPermission(session,"payments.settlement.settings")||
    (session.role!=="super_admin"&&!hasPermission(session,"payment.configure")))hiddenEnterpriseRoutes.add("/settings/expired-access");
  const canSeeNagad=paymentTabs.payments&&(permitsGateway(paymentPolicy,"nagad")||permitsGateway(paymentPolicy,"NAGAD_PAYBILL"));
  const systemHub=await systemHubOwner(env,session,platformOwner);
  const restrictedPaths=Object.entries(platformSettingsRoutes).filter(([,area])=>isSystemHubArea(area)?!systemHub:!platformOwner&&!(area==="ui_studio"&&delegatedStudio)).map(([to])=>to);
  // Use the normal publication first for the shared Theme/Dictionary tabs.
  const studioPath="/settings/nocode-studio";
  for(const to of restrictedPaths)if(to!==studioPath)hiddenEnterpriseRoutes.add(to);
  for(const {path:to} of Object.values(destinations))if(isMobileSettingsLink(to))hiddenEnterpriseRoutes.add(to);
  const studioUnavailable=studioRead===null;
  const studio=studioRead?.studio??null,grid=studioRead?.grid??null;
  const rawProjection=!studioUnavailable&&menuSource&&centralMenu?await staffProjection(env.DB,session,menuSource,routePermission,centralMenu,hiddenEnterpriseRoutes,studio?.items.filter(i=>i.kind==="menu"),platformOwner).catch(()=>null):null;
  const tenantStudioTools=!!rawProjection&&menuNodes(rawProjection.navigation.items).some(node=>destinations[node.routeKey||""]?.path===studioPath)&&
    hasPermission(session,"ui.customize")&&hasPermission(session,"ui.publish")&&(isAdmin?installationAdminAllowed:await installationAdmin());
  const stripPlatformStudio=(items:UiNavItem[]):UiNavItem[]=>items.flatMap(item=>{
    if(destinations[item.routeKey||""]?.path===studioPath)return [];
    return [{...item,children:stripPlatformStudio(item.children)}];
  });
  const projection=rawProjection&&restrictedPaths.includes(studioPath)
    ? {...rawProjection,navigation:{...rawProjection.navigation,items:stripPlatformStudio(rawProjection.navigation.items)}} : rawProjection;
  if(restrictedPaths.includes(studioPath))hiddenEnterpriseRoutes.add(studioPath);
  const contextualMenu = studioUnavailable || centralMenu === null || (!projection && (menuSource || Object.keys(centralMenu).some(k => k.startsWith("menu."))))
    ? [] : studio ? projection?.navigation.items??[] : routePermission?projection?.navigation.items:null;
  // Contextual shortcuts share the same published visibility as the sidebar.
  const projectedItems = contextualMenu ?? projection?.navigation.items;
  const projectedNodes = menuNodes(projectedItems ?? []);
  const visibleKeys = new Set(projectedNodes.map(item => item.routeKey));
  const menuTokens:Record<string,{key:string;icon:string;en:string;bn:string}> = {};
  for(const item of projectedNodes) {
    const path = item.routeKey && destinations[item.routeKey]?.path;
    if(path) menuTokens[path]={key:item.key,en:item.label.en,bn:item.label.bn,icon:iconText[item.icon] || ""};
  }
  const configuredItems = [...defaultMenu(), ...(menuSource?.config.navigation.items ?? [])];
  const hiddenMenuPaths = projectedItems ? [...new Set(menuNodes(configuredItems).flatMap(item =>
    item.routeKey && !visibleKeys.has(canonicalRoute(item.routeKey)) && destinations[item.routeKey]
      ? [destinations[item.routeKey].path] : []))] : [];
  const canManageSms = access.has("notifications") && isAdmin && hasPermission(session, "roles.manage") && installationAdminAllowed;
  if ((!canManageSms || !smsModuleEnabled) && !hiddenMenuPaths.includes("/modules/sms")) hiddenMenuPaths.push("/modules/sms");
  for(const to of hiddenEnterpriseRoutes)if(!hiddenMenuPaths.includes(to))hiddenMenuPaths.push(to);
  // Badge reads share the actual pending scope and projected menu visibility.
  const pendingBadgeJob = dashboardRootPath(pathname) && hasPermission(session,"customers.view") && !hiddenMenuPaths.includes(inactivePendingClientsLink.to)
    ? readPendingClientCount(env.DB,session).catch(()=>null) : null;
  const editorIntent=studioNavigationIntent(pathname,requestUrl.search);
  const masterEditor=editorIntent==="master"&&isAdmin&&Boolean(rights.pathLevel("/settings/master"))&&!hiddenMenuPaths.includes("/settings/master");
  const previewEditor=editorIntent==="preview"&&(platformOwner||delegatedStudio)&&hasPermission(session,"ui.customize")&&hasPermission(session,"ui.publish");
  // The explicit Studio route already reads its own inspector catalog in its
  // authorized loader. Only the legacy Master directory and matching native
  // preview need its separate tool registry here; never load it on normal pages.
  const [pendingBadge,studioTools]=await Promise.all([pendingBadgeJob,studio ? ((masterEditor||previewEditor)
    ? nativeTools(env.DB,previewEditor?pathname:undefined).catch(()=>[]).then(tools=>tools.filter(tool=>!hiddenMenuPaths.includes(tool.href)&&!isMobileSettingsLink(tool.href)&&
        (!tool.permission||hasPermission(session,tool.permission))&&
        (editorIntent!=="preview"||tool.href===pathname)))
    : []) : undefined]);
  return { popViewName,syncOwner,grid,studioUnavailable,centralOverviewVisible,hiddenWidgets:Object.keys(resources).filter(k=>k.startsWith("widget.")&&!rights.cards(k)).map(k=>k.slice(7)),canManageTeam:rights.canManage,capabilities:[...rights.allowed],groupedSidebar:!!projectedItems,showSmsVisibilityControl:canManageSms&&visibleKeys.has("modules-sms")&&!hiddenEnterpriseRoutes.has("/modules/sms"),studioAvailable:!!studio,studioTools,studioWords:studio?dictionary(studio.items):undefined,studioTheme:studio?.items.find(i=>i.kind==="theme"),studioCards:studio?.items.filter(i=>i.kind==="card"),watchLicense,collectorManager,collectorOperator,captureExempt,platformOwner,systemHub,delegatedStudio,tenantStudioTools,vendorMib,paymentTabs,canSeeNagad,masterInlineControls,cacheVisibility,aiCommandVisible,opticalSettingsAvailable,licenseManager,enterpriseRoutes,contextualMenu,hiddenMenuPaths,menuTokens,devicesVisible,showBackupShortcut:access.has("backup_restore")&&!!projection&&!menuNodes(menuSource?.config.navigation.items??[]).some(n=>n.routeKey===routeKey("/backup-settings")),
    showMenuManager:(platformOwner||delegatedStudio)&&!!projection&&hasPermission(session,"ui.customize")&&menuNodes(projection.navigation.items).some(n=>n.routeKey===routeKey("/settings/customizer")),hardware,showNocDesk,smsModuleEnabled,canManageSms,language,ui:uiSnapshot?projection:null,brand,portalStudio:null,appearance, stats:{openTickets:readSupport?stats?.openTickets??null:null,
    unpaidInvoices:readBilling?stats?.unpaidInvoices??null:null,
    pendingShortcutAllowed:pendingBadge?.allowed===true,pendingClientCount:pendingBadge?.allowed?pendingBadge.count:null},
    subscription:subscription?.enabled ? subscription : null,staffId:session.staffId,sessionRole:session.role,assignedRoleNames:assignedRoles,staffPhotoId:photo?.id??null,staffName:session.name,staffEmail:session.email,sessionPermissions:session.permissions };
}

export function Layout({ children }: { children: React.ReactNode }) {
  const rootData=useRouteLoaderData<typeof loader>("root");
  const language=rootData?.language||"bn";
  const loadingScope=JSON.stringify([rootData?.sessionRole??null,rootData&&"staffId" in rootData?rootData.staffId:null,rootData?.sessionPermissions??[]]);
  return (
    <html lang={language} translate="no">
      <head>
        <meta charSet="utf-8" />
        <meta name="google" content="notranslate" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
        <style>{`
          @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Hind+Siliguri:wght@400;500;600;700&display=swap');
          :root{font-family:'Plus Jakarta Sans',Inter,'Noto Sans Bengali','Hind Siliguri',Arial,sans-serif;color:#172033;background:#f5f7fb;font-synthesis:none;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
          *{box-sizing:border-box}html,body{margin:0;min-height:100%;}body{font-size:15px;line-height:1.45}a{color:inherit;text-decoration:none}button,input{font:inherit}
          :root{--navy:#12344a;--navy2:#1b526e;--blue:#079bd3;--muted:#68758a;--line:#dce6ed;--surface:#fff;--brand-accent:#8d278f;--jupiter-purple:#8d278f;--jupiter-purple-dark:#65216f;--jupiter-cyan:#079bd3;--jupiter-cyan-soft:#e8f8ff}
          /* Shared ERP theme: dashboard, sidebar, header, content and common controls. */
          .j-shell[data-theme="dark"]{background:#0b1426;color:#e2e8f0;--surface:#17243a;--line:#334155;--muted:#cbd5e1;color-scheme:dark}
          .j-shell[data-theme="dark"] .j-nav a,
          .j-shell[data-theme="dark"] .j-nav summary{color:#e2e8f0}
          .j-shell[data-theme="dark"] .j-nav-label{color:#a9bdd4}
          .j-shell[data-theme="dark"] .j-nav a:hover,
          .j-shell[data-theme="dark"] .j-nav summary:hover{background:#233650;color:#fff}
          .j-shell[data-theme="dark"] .j-nav a.active{background:#342b55;color:#f5c8f3}
          .j-shell[data-theme="dark"] .j-content,
          .j-shell[data-theme="dark"] .j-main{background:#0b1426;color:#e2e8f0}
          .j-shell[data-theme="dark"] .j-topbar{background:#0c233d}
          .j-shell[data-theme="dark"] .j-menu-toggle,
          .j-shell[data-theme="dark"] .j-mobile-logout button{background:#17243a;color:#e2e8f0;border-color:#334155}
          .j-shell[data-theme="dark"] .j-content :is(input,select,textarea){background:#17243a;color:#e2e8f0;border-color:#475569}
          .j-shell[data-theme="dark"] .j-content :is(table,th,td){border-color:#334155}
          .j-shell[data-theme="dark"] .j-content :is(th){background:#243550;color:#e2e8f0}
          .j-shell[data-theme="dark"] .j-content :is(a,button):focus-visible{outline:2px solid #93c5fd;outline-offset:2px}

          /* User-selected accent affects navigation and focus, not semantic status colors. */
          .j-shell[data-accent="blue"]{--erp-accent:#1689d5}
          .j-shell[data-accent="green"]{--erp-accent:#159c75}
          .j-shell[data-accent="purple"]{--erp-accent:#8857d9}
          .j-shell[data-accent="gold"]{--erp-accent:#d7a13d}
          .j-shell[data-accent="teal"]{--erp-accent:#0a9eac}
          .j-shell[data-accent="pink"]{--erp-accent:#d85c8b}
          .j-shell[data-accent="amber"]{--erp-accent:#d78b27}
          .j-shell[data-accent="gray"]{--erp-accent:#708199}
          .j-shell .j-nav a.active{box-shadow:inset 3px 0 var(--erp-accent,#1689d5)}
          .j-shell .j-content :is(a,button):focus-visible{outline:2px solid var(--erp-accent,#1689d5);outline-offset:2px}
          .j-shell[data-theme="dark"] .j-nav a.active{box-shadow:inset 3px 0 var(--erp-accent,#1689d5)}
          /* Make the chosen accent visible beyond the focus outline. Keep status semantics unchanged. */
          .j-shell .j-nav a.active{color:var(--erp-accent,#1689d5);background:color-mix(in srgb,var(--erp-accent,#1689d5) 12%,transparent);font-weight:800}
          .j-shell .j-sidebar{border-right:3px solid var(--erp-accent,#1689d5)}
          .j-shell .j-topbar{border-bottom:2px solid var(--erp-accent,#1689d5)}
          .j-shell .j-content :is(input,select,textarea):focus-visible{outline:2px solid var(--erp-accent,#1689d5);outline-offset:1px}
          .j-shell[data-theme="dark"] .j-nav a.active{color:color-mix(in srgb,var(--erp-accent,#1689d5) 75%,white);background:color-mix(in srgb,var(--erp-accent,#1689d5) 20%,transparent)}

          /* Reference-matched Command Center sidebar: visual-only; keep navigation, RBAC and handlers intact. */
          .j-shell:not([data-theme="dark"]) .j-sidebar{background:linear-gradient(180deg,#192a53 0%,#28245b 52%,#342266 100%);color:#e9eafa;border-right:1px solid #554b8c!important;box-shadow:3px 0 18px #14234718!important}
          .j-shell:not([data-theme="dark"]) .j-brand{background:#16264b;border-bottom:1px solid #425b8a!important}
          .j-shell:not([data-theme="dark"]) .j-nav-label{color:#9fb2e4;font-size:10px;letter-spacing:1.1px}
          .j-shell:not([data-theme="dark"]) .j-nav a,.j-shell:not([data-theme="dark"]) .j-nav summary{color:#e3e9fc;border-radius:9px;margin:2px 5px;padding:10px 11px}
          .j-shell:not([data-theme="dark"]) .j-nav a:hover,.j-shell:not([data-theme="dark"]) .j-nav summary:hover{background:#ffffff1a;color:#fff}
          .j-shell:not([data-theme="dark"]) .j-nav a.active{background:linear-gradient(100deg,#7058e9,#4c65d9);color:#fff;box-shadow:0 4px 14px #090c3638,inset 3px 0 #bcb0ff;font-weight:800}
          .j-shell:not([data-theme="dark"]) .j-side-foot{background:#251e53;color:#aebde3;border-color:#534881}
          .j-shell:not([data-theme="dark"]) .j-nav .j-subnav{border-left:1px solid #7063a2;margin-left:19px;padding-left:8px}
          .j-shell:not([data-theme="dark"]) .j-nav .j-subnav a{color:#cbd5f4}
          .j-shell:not([data-theme="dark"]) .j-nav .j-subnav a.active{color:#fff}
          .j-shell:not([data-theme="dark"]) .j-topbar{background:linear-gradient(100deg,#15264a,#233a70);border-bottom:1px solid #3c5891}
          .j-shell:not([data-theme="dark"]) .j-content{background:#f4f6fc}
          .j-shell:not([data-theme="dark"]) .j-sidebar .j-mobile-logout{background:#251e53;border-color:#534881}
          @media(width < 1101px){.j-shell:not([data-theme="dark"]) .j-sidebar{box-shadow:12px 0 35px #07142c55!important}}
          .j-shell{min-height:100vh;display:flex;background:#f3f6fa}
          .j-sidebar{width:205px;background:#fff;color:#173047;display:flex;flex-direction:column;flex-shrink:0;min-height:100vh;position:sticky;top:0;height:100vh;border:0!important;border-right:0!important;box-shadow:none!important;outline:0!important;box-sizing:border-box}
          .j-brand{height:62px;min-height:62px;flex:0 0 62px;padding:2px 8px;display:flex;align-items:center;justify-content:center;gap:0;background:#12344a;border:0!important;border-bottom:3px solid #079bd3!important;border-radius:0!important;box-shadow:none!important;outline:0!important;overflow:hidden;box-sizing:border-box}
          .j-brand-logo{width:112px;height:56px;max-width:100%;object-fit:contain;object-position:center;border-radius:0;background:transparent;padding:0;flex:0 0 112px;filter:none}.j-brand>div{display:none!important}
          .j-brand-name{font-size:12px;font-weight:800;letter-spacing:0;color:#fff}.j-brand-sub{font-size:9px;color:#d0deea;letter-spacing:0;margin-top:1px}
          .j-nav{padding:8px 5px;overflow:auto;flex:1}.j-nav-group{margin-bottom:12px}.j-nav-label{font-size:11px;font-weight:700;letter-spacing:1px;color:#788693;padding:9px 10px 6px}
          .j-nav a{display:flex;align-items:center;gap:10px;padding:10px;border-radius:4px;color:#173047;margin:1px 0;font-size:13px;font-weight:600;transition:.18s}
          .j-nav a:hover{background:#fbedf8;color:#941b81}.j-nav a.active{background:#f7e8f3;color:#941b81;box-shadow:inset 3px 0 #941b81}.j-nav details{margin:3px 0}.j-nav summary{display:flex;align-items:center;gap:10px;padding:10px;border-radius:4px;color:#173047;font-size:13px;font-weight:600;cursor:pointer;list-style:none}.j-nav summary::-webkit-details-marker{display:none}.j-nav summary:hover{background:#e5e9ec;color:#173047}.j-nav .j-subnav{padding:3px 0 5px 24px}.j-nav .j-subnav a{font-size:12.5px;padding:8px 12px;margin:2px 0;border-radius:7px}
          .j-nav-icon{width:20px;text-align:center;font-size:15px}.j-side-foot{padding:14px 12px;border-top:1px solid #d6dce0;font-size:11px;color:#72808d}
          .j-main{min-width:0;flex:1;border:0;box-shadow:none;outline:0}.j-topbar{height:62px;min-height:62px;box-sizing:border-box;background:#12344a;color:#fff;border-bottom:3px solid #079bd3;display:flex;align-items:center;justify-content:flex-start;padding:0 14px;gap:10px}
          .j-menu-toggle{display:none;width:40px;height:40px;border:1px solid var(--line);border-radius:10px;background:#fff;color:#24324b;font-size:21px;cursor:pointer;align-items:center;justify-content:center;flex-shrink:0}.j-sidebar-backdrop{display:none}\n          .j-top-search-wrap{position:relative;flex:0 1 230px;width:min(230px,20vw);min-width:125px}.j-top-search{display:flex;align-items:center;background:white;border-radius:18px;overflow:hidden;width:100%}.j-search-results{position:absolute;top:calc(100% + 7px);left:0;width:min(360px,88vw);max-height:360px;overflow:auto;background:#fff;color:#24364a;border:1px solid #d8e0e7;border-radius:8px;box-shadow:0 10px 28px #07142c33;z-index:1200}.j-search-state{padding:12px 14px;color:#718096;font-size:13px}.j-search-result{display:block;padding:10px 14px;border-bottom:1px solid #edf0f3}.j-search-result:hover,.j-search-all:hover{background:#f2f6f9}.j-search-result strong{display:block;font-size:13px;color:#1e415c}.j-search-result small{display:block;font-size:11px;color:#718096;margin-top:3px}.j-search-all{display:block;padding:10px 14px;color:#147da7;font-size:12px;font-weight:700}.j-top-search input{min-width:0;flex:1;border:0;outline:0;padding:8px 12px;font-size:13px;color:#24364a}.j-top-search button{border:0;background:white;color:#1e415c;font-size:19px;padding:0 9px;cursor:pointer}.j-top-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-left:auto;min-width:0}.j-language-toggle{border:1px solid #ffffff55;background:#ffffff14;color:#fff;border-radius:7px;padding:7px 10px;font-size:11px;font-weight:700;white-space:nowrap;cursor:pointer}.j-language-toggle:hover{background:#ffffff28}.j-invoice-message{font-size:12px;font-weight:700;white-space:nowrap}.j-top-alert,.j-next-bill{background:#ffc400;color:#182531;border-radius:18px;padding:7px 10px;font-size:11px;font-weight:700;white-space:nowrap}.j-top-link{color:#fff;background:#ffffff12;border-radius:5px;padding:8px 9px;font-size:11px;font-weight:700;white-space:nowrap}.j-top-icon{position:relative;width:29px;height:29px;display:grid;place-items:center;border-radius:50%;background:#ffffff14;color:#fff;font-size:14px}.j-top-icon small{position:absolute;right:-3px;top:-4px;min-width:14px;height:14px;padding:0 3px;border-radius:7px;background:#101820;color:white;font-size:9px;text-align:center;line-height:13px}.j-top-title{font-weight:700;font-size:14px;color:#fff}.j-top-sub{font-size:12px;color:#cfdae2;margin-top:3px}.j-live{display:flex;align-items:center;gap:7px;color:#e4f4ed;font-size:12px;font-weight:700;background:#ffffff12;padding:8px 11px;border-radius:5px}
          .j-live-dot{width:7px;height:7px;border-radius:50%;background:#20b879;box-shadow:0 0 0 3px #20b87922}
          .j-avatar{width:36px;height:36px;border-radius:12px;background:#eaf0ff;color:#275bd4;display:grid;place-items:center;font-weight:800}.j-mobile-logout{display:none}.j-mobile-logout button{width:100%;border:1px solid #d5dee8;background:#fff;color:#173047;border-radius:8px;padding:12px 14px;font-weight:700;text-align:left;cursor:pointer}
          .j-pop-view{position:sticky;top:var(--ws-bar,0);z-index:30;display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;justify-content:center;padding:8px 16px;background:#5b1b6b;color:#fff;font-size:.9rem}.j-pop-view button{min-height:34px;padding:4px 14px;border:0;border-bottom:3px solid #004c73;border-radius:9px;background:#006fa8;color:#fff;font:inherit;font-weight:700;cursor:pointer}
          .j-content{padding:20px 24px;max-width:1600px;margin:0 auto;background:#f3f7fa;min-height:calc(100vh - 62px)}
          @media(width < 1101px){.j-shell{display:block}.j-sidebar{position:fixed;z-index:1001;left:0;top:0;bottom:0;width:min(82vw,320px);height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;min-height:0;display:flex!important;flex-direction:column!important;overflow:hidden;transform:translateX(-105%);transition:transform .24s ease;box-shadow:12px 0 35px #07142c35;padding-bottom:env(safe-area-inset-bottom)}.j-sidebar.j-sidebar-open{transform:translateX(0)}.j-brand{height:62px;min-height:62px;flex:0 0 62px}.j-nav{display:block;flex:1 1 auto;height:calc(100dvh - 62px - env(safe-area-inset-bottom));min-height:0;max-height:calc(100dvh - 62px - env(safe-area-inset-bottom));gap:0;padding:10px 12px 28px;overflow-y:scroll;overflow-x:hidden;overscroll-behavior-y:contain;-webkit-overflow-scrolling:touch;touch-action:pan-y;scrollbar-width:thin}.j-nav-group{display:block;margin:0 0 10px}.j-nav-label,.j-side-foot{display:none}.j-nav a{white-space:normal;padding:11px 13px;margin:3px 0}.j-nav summary{padding:11px 13px}.j-sidebar-backdrop{display:block;position:fixed;inset:0;z-index:1000;background:#08132680;opacity:0;visibility:hidden;transition:opacity .2s ease,visibility .2s ease}.j-sidebar-backdrop.j-backdrop-open{opacity:1;visibility:visible}.j-menu-toggle{display:inline-flex}.j-topbar{height:62px;padding:0 14px;justify-content:flex-start}.j-topbar>div:first-child{min-width:0;flex:1}.j-top-actions{gap:6px}.j-top-search-wrap{width:165px;flex-basis:165px;min-width:0}.j-top-link{display:none}.j-invoice-message,.j-next-bill{display:none}.j-top-alert{font-size:9px;padding:7px}.j-live{display:none}.j-logout{display:flex;flex:0 0 auto}.j-top-actions > .j-logout button{width:32px;height:32px;padding:0!important;min-width:32px;border:1px solid #7bd5dc!important;border-radius:10px!important;background:linear-gradient(135deg,#ffffff,#d9fbf7)!important;color:#123c56!important;font-size:19px!important;display:grid;place-items:center;box-shadow:0 2px 8px #061b2a30}.j-mobile-logout{display:block;flex:0 0 auto;padding:12px 12px calc(12px + env(safe-area-inset-bottom));border-top:1px solid #d6dce0;background:#f1f1f1}.j-content{padding:14px 12px}}@media(max-width:620px){.j-language-toggle{font-size:10px;padding:6px 7px}.j-top-search-wrap{width:125px;flex-basis:125px}.j-top-actions{gap:5px}.j-top-alert{display:none}.j-top-icon{width:25px;height:25px}}@media(min-width:1101px){.j-menu-toggle{display:none!important}.j-sidebar{transform:none!important}.j-sidebar-backdrop{display:none!important}}@media(width < 1101px){.j-menu-toggle{display:inline-flex!important}.j-sidebar:not(.j-sidebar-open){visibility:hidden;pointer-events:none}.j-sidebar.j-sidebar-open{visibility:visible;pointer-events:auto}}\n          /* Android browsers can expose a desktop-sized CSS viewport on narrow phones. */\n          @media(max-device-width:760px){.j-shell{display:block!important;width:100%;min-width:0;overflow-x:hidden}.j-sidebar{position:fixed!important;left:0;top:0;bottom:0;width:min(82vw,320px)!important;height:100dvh!important;min-height:0!important;transform:translateX(-105%)!important;z-index:1001}.j-sidebar.j-sidebar-open{transform:translateX(0)!important}.j-menu-toggle{display:inline-flex!important}.j-sidebar-backdrop{display:block!important}.j-sidebar-backdrop.j-backdrop-open{opacity:1;visibility:visible}.j-main{width:100%;min-width:0;margin:0}.j-topbar{width:100%;min-width:0;padding-left:10px;padding-right:10px}.j-top-search-wrap{width:min(34vw,165px);flex:0 1 min(34vw,165px)}.j-content{width:100%;max-width:100%;min-width:0;padding:12px 10px;overflow-x:hidden}}
        .j-language-tabs{display:inline-flex;align-items:center;flex-shrink:0;border:1px solid #d6dded;border-radius:999px;overflow:hidden;background:#fff;margin-left:4px}.j-language-tabs button{border:0;background:transparent;color:#475569;padding:8px 10px;min-height:34px;font-size:11px;font-weight:800;cursor:pointer;white-space:nowrap}.j-language-tabs button.active{background:#6536bd;color:#fff}.j-language-tabs button:focus-visible{outline:2px solid #21b6e8;outline-offset:-2px}@media(max-width:620px){.j-language-tabs button{padding:7px 8px;font-size:10px}}`}</style>
      </head>
      <body><StudioGridContext.Provider value={rootData&&"grid" in rootData?rootData.grid??null:null}><StudioDictionaryContext.Provider value={rootData&&"studioWords" in rootData?rootData.studioWords:undefined}><UiLanguageContext.Provider value={language}><FeatureFlagProvider ui={rootData?.ui}><GlobalLoadingProvider scope={loadingScope}>{children}<GlobalDatePicker /></GlobalLoadingProvider></FeatureFlagProvider></UiLanguageContext.Provider></StudioDictionaryContext.Provider></StudioGridContext.Provider><ScrollRestoration /><Scripts /></body>
    </html>
  );
}

export default function App() {
  const rootData=useLoaderData<typeof loader>();
  const smsEnabled=Boolean(rootData && "canManageSms" in rootData && rootData.canManageSms===true && rootData.smsModuleEnabled===true);
  const menuTokens = rootData && "menuTokens" in rootData ? rootData.menuTokens : undefined;
  const menuToken = (path:string) => menuTokens?.[path] ?? menuTokens?.[path.split(/[?#]/)[0]];
  const menuVisible = (href:string) => {
    if(isMobileSettingsLink(href))return false;
    if(href===inactivePendingClientsLink.to&&!(rootData?.sessionPermissions??[]).some(p=>p==="*"||p==="customers.view"))return false;
    if(href===clientMonitoringLink.to&&!canVisitClientMonitoring(rootData?.sessionRole,rootData?.sessionPermissions??[]))return false;
    const hidden = rootData && "hiddenMenuPaths" in rootData ? rootData.hiddenMenuPaths : undefined;
    const panel=inventoryPanels.find(item=>inventoryPanelHref(item.id)===href);
    return panel?!hidden?.includes(panel.policyPath):!hidden?.includes(href)&&!hidden?.includes(href.split(/[?#]/)[0]);
  };
  const hardwareVisible=(path:string)=>{if(!menuVisible(path))return false;if(path==="/network/collector/ubuntu")return !!(rootData&&"collectorOperator" in rootData&&rootData.collectorOperator);if(path==="/network/collector")return !!(rootData&&"vendorMib" in rootData&&rootData.vendorMib);if(["/customers/turbo-boost","/customer-retention"].includes(path))return !!(rootData&&"enterpriseRoutes" in rootData&&rootData.enterpriseRoutes?.includes(path));if(path==="/network/devices")return !!(rootData&&"devicesVisible" in rootData&&rootData.devicesVisible);const rights=hardwareRouteRights(path);return !rights.length||rights.some(r=>rootData&&"hardware" in rootData&&rootData.hardware?.includes(r));};
  const showNocLink=rootData&&"showNocDesk" in rootData&&rootData.showNocDesk&&menuVisible("/support/noc");
  const visibleMenu=(items:UiNavItem[]):UiNavItem[]=>items.flatMap(item=>{
    if(!item.visible)return [];
    const path=item.routeKey&&destinations[item.routeKey]?.path;
    // Reserved owner-only fixed System Hub is rendered once at the bottom, never from a custom menu.
    if(path===systemHubLink.to)return [];
    if(path&&isPlatformHubOnlyPath(path))return [];
    if(path&&(!menuVisible(path)||(!smsEnabled&&path==="/modules/sms")))return [];
    const children=visibleMenu(item.children);
    const routeKey=path&&!hardwareVisible(path)?null:item.routeKey;
    return routeKey||children.length?[{...item,routeKey,children}]:[];
  });
  const { ui,brand,appearance,portalStudio, stats, subscription, sessionRole, sessionPermissions, assignedRoleNames, staffPhotoId, staffName } = rootData ?? { ui:null,brand:null,appearance:null,portalStudio:null, stats: null, subscription: null, sessionRole: null, assignedRoleNames:[] as string[], staffPhotoId:null, staffName:"", staffEmail:"", sessionPermissions: [] as string[] };
  const monitoring=Boolean(rootData&&"monitoring" in rootData&&rootData.monitoring);
  const location = useLocation();
  const pendingRouteVisible=Boolean(location.pathname==="/"&&sessionRole&&!monitoring&&menuVisible(inactivePendingClientsLink.to));
  const initialPendingAllowed=stats?.pendingShortcutAllowed===true;
  const initialPendingCount=stats?.pendingClientCount??null;
  const [pendingBadge,setPendingBadge]=useState({allowed:initialPendingAllowed,count:initialPendingCount});
  useEffect(()=>{
    setPendingBadge({allowed:initialPendingAllowed,count:initialPendingCount});
    if(!pendingRouteVisible||!initialPendingAllowed||!sessionPermissions.some(p=>p==="*"||p==="dashboard.view"))return;
    let lastCheck=Date.now(),active:AbortController|undefined,disposed=false,revoked=false;
    const refresh=async()=>{
      if(disposed||revoked||document.visibilityState!=="visible"||active||Date.now()-lastCheck<60_000)return;
      lastCheck=Date.now();
      const controller=new AbortController();active=controller;
      const timeout=window.setTimeout(()=>{if(!disposed)setPendingBadge(current=>({...current,count:null}));controller.abort();},10_000);
      try{
        const response=await fetch("/api/dashboard?view=pending-clients",{credentials:"same-origin",cache:"no-store",signal:controller.signal});
        if(controller.signal.aborted)return;
        if(response.status===401||response.status===403){revoked=true;setPendingBadge({allowed:false,count:null});return;}
        const value=response.ok?await response.json() as {success?:boolean;data?:{allowed?:boolean;count?:number|null}}:null;
        if(controller.signal.aborted)return;
        if(value?.success===true&&value.data?.allowed===true){
          const count=value.data.count;
          setPendingBadge({allowed:true,count:typeof count==="number"&&Number.isSafeInteger(count)&&count>=0?count:null});
        } else setPendingBadge(current=>({...current,count:null}));
      }catch{if(!controller.signal.aborted)setPendingBadge(current=>({...current,count:null}));}
      finally{window.clearTimeout(timeout);active=undefined;}
    };
    const timer=window.setInterval(refresh,60_000);
    document.addEventListener("visibilitychange",refresh);
    return ()=>{disposed=true;window.clearInterval(timer);document.removeEventListener("visibilitychange",refresh);active?.abort();};
  },[initialPendingAllowed,initialPendingCount,pendingRouteVisible,sessionPermissions]);
  const pendingStatus=pendingRouteVisible&&initialPendingAllowed&&pendingBadge.allowed
    ? {count:pendingBadge.count,menuKey:menuToken(inactivePendingClientsLink.to)?.key??inactivePendingClientsLink.key} : null;
  const showSupportShortcut=Boolean(sessionRole&&menuVisible("/support")&&(sessionRole==="admin"||sessionRole==="super_admin"||sessionPermissions.some(p=>["*","support.view","tickets.view"].includes(p))));
  const headerBadgeText=(count:number|null|undefined)=>typeof count==="number"&&Number.isSafeInteger(count)&&count>=0?String(count):"—";
  const watchLicense=rootData?.watchLicense===true;
  useEffect(()=>{
    if(!watchLicense)return;
    let lastCheck=Date.now(),pending:AbortController|undefined;
    const check=async()=>{
      if(document.visibilityState!=="visible"||pending||Date.now()-lastCheck<30_000)return;
      lastCheck=Date.now();
      const controller=new AbortController();
      pending=controller;
      const timeout=window.setTimeout(()=>controller.abort(),10_000);
      try{
        const response=await fetch("/api/license/status",{cache:"no-store",credentials:"omit",mode:"same-origin",
          referrerPolicy:"no-referrer",redirect:"error",signal:controller.signal});
        if(!controller.signal.aborted&&response.status===403&&response.headers.get("X-ERP-License")==="locked")
          window.location.replace("/license/activate");
      }catch{/* The Worker enforces access. Network failures never trigger a redirect. */}
      finally{window.clearTimeout(timeout);pending=undefined;}
    };
    const timer=window.setInterval(check,60_000);
    document.addEventListener("visibilitychange",check);
    return ()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",check);pending?.abort();};
  },[watchLicense]);
  const [dashboardHeaderReceipt,setDashboardHeaderPills]=useState<DashboardHeaderReceipt|null>(null);
  const currentStaffId=rootData&&"staffId" in rootData?rootData.staffId:null;
  const exempt=!!(rootData && "captureExempt" in rootData && rootData.captureExempt===true);
  const staffMark=sessionRole && currentStaffId!=null && !exempt ? (
    <svg aria-hidden="true" focusable="false" width="100%" height="100%"
      style={{position:"fixed",inset:0,pointerEvents:"none",userSelect:"none",zIndex:2147483646,opacity:0.12}}>
      <defs><pattern id="erp-staff-mark" width="290" height="165" patternUnits="userSpaceOnUse">
        <text x="40" y="105" transform="rotate(-24 40 105)" fill="currentColor" fontSize="13">Staff #{currentStaffId}</text>
      </pattern></defs>
      <rect width="100%" height="100%" fill="url(#erp-staff-mark)" />
    </svg>
  ) : null;
  const [appliedAppearance, setAppliedAppearance] = useState<Appearance | null>(null);
  useEffect(() => { setAppliedAppearance(null); }, [appearance]);
  const canEditAppearance = Boolean(sessionRole && (sessionPermissions.includes("*") || sessionPermissions.includes("settings.appearance.manage")));
  const networkWorkspaceActive=isNetworkManagementPath(location.pathname);
  useEffect(()=>{if(!brand)return;
    const favicon=document.querySelector<HTMLLinkElement>("link[rel=icon]")||document.head.appendChild(document.createElement("link"));
    favicon.rel="icon";favicon.href=imageUrl(brand.faviconMode,brand.faviconAsset,"/jupiter-logo.svg")||"data:,";
    if(location.pathname!=="/login")document.title=brand.companyName+(monitoring?" | Network monitoring":" | ISP ERP");
  },[brand,location.pathname,monitoring]);
  const [drawerLayout, setDrawerLayout] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(false);
  const sidebarOpen = drawerLayout ? drawerOpen : desktopSidebarOpen;
  const sidebarTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const media = window.matchMedia("(width < 1101px), (max-device-width: 760px)");
    const syncLayout = () => {
      setDrawerLayout(media.matches);
      setDrawerOpen(false);
    };
    syncLayout();
    if(typeof media.addEventListener==="function"&&typeof media.removeEventListener==="function"){
      media.addEventListener("change",syncLayout);
      return ()=>media.removeEventListener("change",syncLayout);
    }
    if(typeof media.addListener==="function"&&typeof media.removeListener==="function"){
      media.addListener(syncLayout);
      return ()=>media.removeListener(syncLayout);
    }
    let previousMatches=media.matches;
    const fallback=()=>{if(media.matches===previousMatches)return;previousMatches=media.matches;syncLayout();};
    window.addEventListener("resize",fallback);
    return ()=>window.removeEventListener("resize",fallback);
  }, []);
  useEffect(() => {
    if (!drawerLayout || !drawerOpen) return;
    const dismiss = (event:KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      setDrawerOpen(false);
      sidebarTrigger.current?.focus();
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [drawerLayout, drawerOpen]);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const preferencesMenu = useRef<HTMLDivElement>(null);
  const preferencesTrigger = useRef<HTMLButtonElement>(null);
  const [erpTheme,setErpTheme]=useState<"light"|"dark">("light");
  const [erpAccent,setErpAccent]=useState("blue");
  useEffect(()=>{
    const read=()=>{
      try {
        const mode=window.localStorage.getItem("jupiter-dashboard-theme")||ui?.theme.mode||brand?.publicTheme.mode;
        setErpTheme(mode==="dark"||(mode==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches)?"dark":"light");
        const accent=window.localStorage.getItem("jupiter-erp-accent")||"blue";
        setErpAccent(["blue","green","purple","gold","teal","pink","amber","gray"].includes(accent)?accent:"blue");
      } catch {}
    };
    read();
    const media=window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener?.("change",read);
    window.addEventListener("jupiter-theme-change",read);
    window.addEventListener("storage",read);
    return ()=>{media.removeEventListener?.("change",read);window.removeEventListener("jupiter-theme-change",read);window.removeEventListener("storage",read);};
  },[ui?.theme.mode,brand?.publicTheme.mode]);

  const {language:uiLanguage,t,select:setUiLanguage}=useUiLanguage();
  const centralized=Boolean(rootData&&(("studioAvailable" in rootData&&rootData.studioAvailable)||("studioTools" in rootData&&rootData.studioTools?.length)));
  // Dashboard actions come from the saved, permission-filtered dashboard menu.
  // Off the dashboard, only use projected destinations. No extra telemetry requests.
  let headerShortcuts:DashboardHeaderReceipt["pills"]=[];
  if(location.pathname!=="/"){
    const granted=(permission:string)=>sessionPermissions.includes("*")||sessionPermissions.includes(permission);
    const projected=(path:string)=>(!!menuToken(path)||(rootData&&"groupedSidebar" in rootData&&rootData.groupedSidebar===false))&&hardwareVisible(path);
    headerShortcuts=topMenuItems.filter(item=>defaultTopMenu.includes(item.id)&&(
      item.id==="tickets"?showSupportShortcut:projected(item.to)&&(
      item.id==="routers"?granted("network.mikrotik.view"):
      item.id==="newClient"?granted("customers.create")&&granted("customers.view"):
      item.id==="receive"&&granted("billing.view"))))
      .map(item=>({id:item.id,to:item.to,label:item.id==="routers"?t("Router Online"):
        (item.id==="newClient"?"＋ ":"")+t(item.label)}));
  }else if(sessionRole&&dashboardHeaderReceipt&&dashboardHeaderReceipt.staffId===currentStaffId&&
      dashboardHeaderReceipt.permissions===JSON.stringify([...sessionPermissions].sort())){
    headerShortcuts=dashboardHeaderReceipt.pills.filter(item=>
      item.to!==clientMonitoringLink.to&&hardwareVisible(item.to)&&
      (item.id!=="tickets"||showSupportShortcut)&&
      (item.id!=="newClient"||sessionPermissions.some(p=>p==="*"||p==="customers.create")));
  }
  // Apply the same collection policy to dashboard receipts and other pages.
  if(!["billing.view","payments.create","payments.view"].every(key=>sessionPermissions.includes("*")||sessionPermissions.includes(key))){
    headerShortcuts=headerShortcuts.filter(item=>item.id!=="receive");
  }
  // Reuse scoped loader badges; no additional polling or notification payloads.
  const [tickerPaused,setTickerPaused]=useState(false);
  const notificationItems:{id:string;to:string;label:string;count:number}[]=[];
  const addNotification=(id:string,to:string,label:string,count:number|null|undefined)=>{
    if(typeof count==="number"&&Number.isSafeInteger(count)&&count>0)notificationItems.push({id,to,label,count});
  };
  if(sessionRole&&!monitoring){
    if(pendingStatus)addNotification("pending",clientLifecycleLinks.pending.to,t("Pending Client"),pendingStatus.count);
    if(showSupportShortcut)addNotification("tickets","/support",t("Open tickets"),stats?.openTickets);
    if(menuVisible("/billing/list"))addNotification("billing","/billing/list?payment_status=due",t("Unpaid invoices"),stats?.unpaidInvoices);
  }
  const tickerLabel=uiLanguage==="bn"?"নোটিফিকেশন":"Notifications";
  const tickerPauseLabel=uiLanguage==="bn"?"নোটিফিকেশন স্ক্রল থামান":"Pause notifications";
  const appearanceLabel = uiLanguage === "bn" ? "অ্যাপের চেহারা ও ডিসপ্লে" : "Appearance & Display";
  const appearanceHint = uiLanguage === "bn" ? "ফন্ট, রং ও টেবিলের ঘনত্ব বদলান" : "Customize fonts, colors, and table density";
  useEffect(()=>{
    if(location.pathname==="/login")document.title=loginIdentity(brand,uiLanguage).title||(uiLanguage==="bn"?"লগইন":"Sign in");
  },[location.pathname,brand,uiLanguage]);
  useEffect(()=>{
    document.documentElement.lang=uiLanguage;
    if(requestLanguage(document.cookie)!==uiLanguage)setUiLanguage(uiLanguage);
  },[uiLanguage,setUiLanguage]);
  const baseRole=(sessionRole || "").split(/[_\s-]+/).filter(Boolean).map(word=>
    ["hr","hrm","noc","it","isp","pop"].includes(word.toLowerCase())?word.toUpperCase():word.charAt(0).toUpperCase()+word.slice(1)).join(" ");
  const names=assignedRoleNames?.length?assignedRoleNames:baseRole?[baseRole]:[];
  const roleLabel=[...new Set(names.map(t))].join(" / ");
  const dashboardTitle=dashboardRoleTitle(sessionRole,assignedRoleNames??[],uiLanguage);
  useEffect(() => { setDrawerOpen(false); setPreferencesOpen(false); }, [location.pathname]);
  useEffect(() => {
    if (!preferencesOpen) return;
    const dismiss = (event:PointerEvent) => {
      if (event.target instanceof Node && !preferencesMenu.current?.contains(event.target)) setPreferencesOpen(false);
    };
    const escape = (event:KeyboardEvent) => {
      if (event.key === "Escape") { setPreferencesOpen(false); preferencesTrigger.current?.focus(); }
    };
    document.addEventListener("pointerdown",dismiss);
    document.addEventListener("keydown",escape);
    return () => { document.removeEventListener("pointerdown",dismiss); document.removeEventListener("keydown",escape); };
  },[preferencesOpen]);
  useEffect(()=>{
    if(!sessionRole)return;
    const previous=window.fetch;
    let active=true;
    const checked:typeof window.fetch=async(input,init)=>{
      const response=await previous.call(window,input,init);
      if(active&&response.status===401&&response.headers.get("X-Jupiter-Staff-Session")==="expired"&&
         response.url&&new URL(response.url).origin===window.location.origin){
        active=false;
        window.location.replace("/login?reason=expired");
      }
      return response;
    };
    window.fetch=checked;
    return ()=>{active=false;if(window.fetch===checked)window.fetch=previous;};
  },[sessionRole]);
  // No inactivity logout; server revocation and location verification remain enforced.
  useEffect(() => {
    const client=location.pathname==="/client"||["/client/usage","/client/jos-ai"].includes(location.pathname);
    if(!client&&!sessionRole)return;
    let disposed=false,inFlight=false;
    const heartbeat=async()=>{
      if(disposed||inFlight||document.visibilityState!=="visible")return;
      inFlight=true;
      try{
        const response=await fetch(client?"/api/client/session-heartbeat":"/api/session-heartbeat",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:"{}"});
        if(response.status===401&&(await response.json() as {should_logout?:boolean}).should_logout===true&&!disposed)window.location.assign(client?"/client/login":"/login?reason=expired");
      }catch{/* Retry a transient failure on the next foreground heartbeat. */}finally{inFlight=false;}
    };
    void heartbeat();
    const timer=window.setInterval(heartbeat,60_000);
    document.addEventListener("visibilitychange",heartbeat);
    return ()=>{disposed=true;window.clearInterval(timer);document.removeEventListener("visibilitychange",heartbeat);};
  },[location.pathname,sessionRole]);
  useEffect(()=>{
    const bar=document.querySelector<HTMLElement>(".j-main>.j-topbar");
    const shell=bar?.closest<HTMLElement>(".j-shell");
    if(!bar||!shell)return;
    const measure=()=>{const rect=bar.getBoundingClientRect();shell.style.setProperty("--erp-topbar-height",Math.ceil(rect.height)+"px");if(location.pathname==="/")shell.style.setProperty("--account-bar-width",Math.ceil(rect.width)+"px");};
    measure();
    const cleanup=()=>{shell.style.removeProperty("--erp-topbar-height");shell.style.removeProperty("--account-bar-width");};
    if(typeof ResizeObserver!=="function"){
      window.addEventListener("resize",measure);
      return ()=>{window.removeEventListener("resize",measure);cleanup();};
    }
    const observer=new ResizeObserver(measure);
    observer.observe(bar);
    return ()=>{observer.disconnect();cleanup();};
  },[location.pathname]);
  useEffect(()=>{
    if(erpTheme!=="dark")return;
    const root=document.querySelector<HTMLElement>(".j-shell,.erp-public");
    if(!root)return;
    let disposed=false;
    let stop:(()=>void)|undefined;
    void import("./lib/readable-ink").then(({watchReadableInk})=>{if(!disposed)stop=watchReadableInk(root);});
    return ()=>{disposed=true;stop?.();};
  },[erpTheme,location.pathname]);
  const hasDirectorySearch = ["/customers", inactivePendingClientsLink.to, "/customers/left", "/billing/list", "/billing/collections", "/network/online-clients"].includes(location.pathname.replace(/\/$/, ""));
  const monitoringVisible=hardwareVisible(clientMonitoringLink.to);
  // Publishing a menu or table layout does not itself select custom colours.
  // Upgrade the shipped palette too, while retaining intentionally edited ones.
  const selectedPreset = ui && (ui.theme.presets.find(preset=>preset.key===ui.theme.activePreset)||ui.theme.presets[0]);
  const shippedTheme = ui && defaultUi().theme;
  const shippedPreset = selectedPreset && shippedTheme?.presets.find(preset=>preset.key===selectedPreset.key);
  const usesDefaultPalette = !ui || Boolean(selectedPreset && shippedPreset &&
    Object.entries(shippedPreset[erpTheme]).every(([key,value])=>String(selectedPreset[erpTheme][key as keyof typeof selectedPreset.light]).toLowerCase()===value.toLowerCase()));
  const hasReferencePalette=hasDirectorySearch&&usesDefaultPalette;
  useEffect(()=>{
    const focusSearch=(event:KeyboardEvent)=>{
      if(event.defaultPrevented||event.altKey||!(event.ctrlKey||event.metaKey)||event.key.toLowerCase()!=="k")return;
      const input=document.querySelector<HTMLInputElement>("[data-global-search]");
      if(!input)return;
      event.preventDefault();input.focus();input.select();
    };
    document.addEventListener("keydown",focusSearch);
    return()=>document.removeEventListener("keydown",focusSearch);
  },[location.pathname]);
  if(monitoring)return <UnifiedAppShell className="monitor-shell" appearance={appearance?.studio} mode={erpTheme} data-theme={erpTheme} style={brand?.publicTheme?themeVariables(brand.publicTheme,erpTheme):undefined}>
    {staffMark}<header><strong>{brand?.companyName} · Network monitoring</strong><nav aria-label="Monitoring"><a href="#monitor-inventory">Inventory</a><a href="#network-map">Fiber map</a><a href="#nms-devices">Devices &amp; agents</a></nav>
    <button type="button" onClick={async()=>{const response=await fetch("/api/logout",{method:"POST",credentials:"same-origin"});if(response.ok)window.location.assign("/login");}}>Sign out</button></header><Outlet context={{stats:null}}/>
  </UnifiedAppShell>;
  if (publicShellPath(location.pathname)) return <UnifiedAppShell className="erp-public" appearance={portalStudio ?? undefined} mode={erpTheme} data-theme={erpTheme} style={brand?.publicTheme?themeVariables(brand.publicTheme,erpTheme):undefined}><Outlet context={{ stats }} />{["/client","/client/usage"].includes(location.pathname)&&<SupportLauncher company={brand?.companyName}/>}</UnifiedAppShell>;
  const configuredMenu = (rootData && "contextualMenu" in rootData ? rootData.contextualMenu : undefined)
    ?? (ui?.customNav ? ui.navigation.items : undefined);
  const publishedMenu = configuredMenu && visibleMenu(configuredMenu);
  const canUseMaster = sessionRole === "admin" || sessionRole === "super_admin";
  // The legacy sidebar predates published navigation. Use only its existing Settings
  // entries and permission checks when no publication is available.
  const legacySettingsGroup = !publishedMenu && canUseMaster
    ? navGroups.flatMap(group => group.items).find(item => item.to === "/modules/settings")
    : undefined;
  const legacyReports=publishedMenu?[]:btrcReportItems.filter(item=>menuVisible(item.path)&&
    (canUseMaster||sessionPermissions.includes("*")||sessionPermissions.includes(item.permission)));
  const legacyPaths = new Set<string>(legacySettingsGroup ? [legacySettingsGroup.to] : []);
  function includeLegacy(children: NavItem[]) {
    for (const child of children) {
      if (isPlatformHubOnlyPath(child.to) || !hardwareVisible(child.to) || (child.to === "/modules/sms" && !smsEnabled)) continue;
      const permission = child.to.startsWith("/settings/list-layout/") ? "settings.list_layout.manage"
        : ({"/settings/customizer":"ui.customize","/settings/invoice-brand":"settings.invoice_brand.manage",
            "/settings/billing-grace":"settings.billing_grace.manage"} as Record<string,string>)[child.to];
      if (permission && !sessionPermissions.includes("*") && !sessionPermissions.includes(permission)) continue;
      if (child.to === "/settings/software-subscription" && sessionRole !== "super_admin" &&
          !sessionPermissions.includes("*") && !sessionPermissions.includes("settings.subscription.manage")) continue;
      legacyPaths.add(child.to);
      if (child.children) includeLegacy(child.children);
    }
  }
  if (legacySettingsGroup?.children) includeLegacy(legacySettingsGroup.children);
  function legacyMenu(items: UiNavItem[]): UiNavItem[] {
    return items.flatMap(item => {
      const children = legacyMenu(item.children);
      const path = item.routeKey && destinations[item.routeKey]?.path;
      const allowed = path && legacyPaths.has(path);
      return allowed || children.length ? [{...item,routeKey:allowed ? item.routeKey : null,children}] : [];
    });
  }
  const masterLocation = isMasterSettingsLocation(settingsPath(location.pathname), location.search,
    undefined, rootData && "studioTools" in rootData ? rootData.studioTools : undefined);
  const workspace = masterSettingsNavigation(publishedMenu ?? (legacySettingsGroup ? legacyMenu(defaultMenu()) : []));
  const showBackup = Boolean(rootData && "showBackupShortcut" in rootData && rootData.showBackupShortcut &&
    menuVisible("/backup-settings") && (canUseMaster || sessionPermissions.includes("backup.view")));
  const masterSections = showBackup && workspace.master && !menuNodes(workspace.sections).some(n => n.routeKey === "backup-settings")
    ? [...workspace.sections, {key:"backup-settings",routeKey:"backup-settings",icon:"settings",label:label("Backup & Recovery"),visible:true,children:[]}]
    : workspace.sections;
  const masterActive = Boolean(workspace.master && masterLocation);
  const studioTheme=rootData&&"studioTheme" in rootData?rootData.studioTheme:undefined;
  const s=studioTheme?.spec;
  const radius=s?.radius==="sharp"?"0":s?.radius==="pill"?"999px":"0.75rem";
  const studioStyle=s&&studioTheme?.revision?{
    "--radius-card":radius,"--studio-sidebar-card":s.sidebar,
    
    "--erp-primary":s.primary,"--erp-secondary":s.secondary,
    
  }:undefined;
  // Select a contextual tab only from the staff member's existing projected menu.
  const currentTool = networkDockTools.find(({path})=>location.pathname===path || location.pathname.startsWith(path+"/"));
  // In the legacy catalog Collector lives under Settings, not the Network group.
  const legacyCollector = currentTool?.path==="/network/collector/ubuntu" && sessionRole==="super_admin";
  const toolMenu = currentTool && sessionRole && hardwareVisible(currentTool.path)
    ? menuNodes(publishedMenu ?? (legacyCollector ? defaultMenu() : networkMenuForStaff({allowed:hardwareVisible,role:sessionRole,permissions:sessionPermissions})))
        .find(n=>n.visible && n.routeKey && destinations[n.routeKey]?.path===currentTool.path)
    : undefined;
  const dockTool = toolMenu && currentTool;
  const mobileItems:DockItem[] = staffDock.filter(({path,permission})=>hardwareVisible(path) &&
    (sessionPermissions.includes("*") || sessionPermissions.includes(permission)));
  const networkIndex = mobileItems.findIndex(item=>item.path==="/network");
  if(dockTool)mobileItems.splice(networkIndex<0?mobileItems.length:networkIndex,0,dockTool);
  const studio = (appliedAppearance ?? appearance)?.studio;
  const typography = ui?.theme.typography;
  const usesDefaultType = (!typography || (typography.fontFamily===shippedTheme?.typography.fontFamily &&
    typography.body.weight===shippedTheme?.typography.body.weight && typography.table.weight===shippedTheme?.typography.table.weight)) &&
    (!studio || (studio.fontStyle===DEFAULT_APPEARANCE_CONFIG.fontStyle && studio.fontWeight===DEFAULT_APPEARANCE_CONFIG.fontWeight));
  const defaultSurfaces = usesDefaultPalette && !studioStyle &&
    (!studio || (studio.primary.toUpperCase()===DEFAULT_APPEARANCE_CONFIG.primary &&
      studio.accent.toUpperCase()===DEFAULT_APPEARANCE_CONFIG.accent));
  const referenceChrome=defaultSurfaces&&erpTheme==="light";
  // The dashboard reads these colors only when a color itself was edited.
  // A saved background, typography, menu or Studio radius must not replace
  // the logo palette with the unrelated global ERP primary/accent aliases.
  const changedColor=(color:unknown,defaultColor?:string)=>typeof color==="string"&&/^#[0-9a-f]{6}$/i.test(color)&&
    color.toLowerCase()!==defaultColor?.toLowerCase()?color:undefined;
  const dashboardPrimary=changedColor(studio?.primary??(studioStyle?s?.primary:undefined),DEFAULT_APPEARANCE_CONFIG.primary)??
    changedColor(selectedPreset?.[erpTheme].accent,shippedPreset?.[erpTheme].accent)??
    changedColor(selectedPreset?.[erpTheme].primary,shippedPreset?.[erpTheme].primary);
  const dashboardSecondary=changedColor(studio?.accent??(studioStyle?s?.secondary:undefined),DEFAULT_APPEARANCE_CONFIG.accent)??
    changedColor(selectedPreset?.[erpTheme].secondary,shippedPreset?.[erpTheme].secondary);
  return (
    <UnifiedAppShell data-workspace-surface={defaultSurfaces?"default":"custom"} data-staff-typography={usesDefaultType?"default":undefined} data-reference-chrome={referenceChrome||undefined} data-studio-theme={studioStyle?"active":undefined} data-studio-compact={s?.compact||undefined} studioStyle={studioStyle} data-jupiter-brand={usesDefaultPalette?"default":"tenant"} className="j-shell" appearance={(appliedAppearance ?? appearance)?.studio} mode={erpTheme} canEdit={canEditAppearance} data-list-page={hasDirectorySearch?"true":undefined} data-list-reference={hasReferencePalette?"true":undefined} data-theme={erpTheme} data-customized={ui?"yes":undefined} data-nav-placement={ui?.navigation.placement} data-nav-mode={ui?.navigation.behavior} data-nav-color={ui?.navigation.appearance} style={{...(ui?themeVariables(ui.theme,erpTheme):undefined),"--dashboard-custom-cyan":dashboardPrimary,"--dashboard-custom-plum":dashboardSecondary} as React.CSSProperties} data-accent={erpAccent}>
      <style>{`.studio-native-nav{display:flex;flex-wrap:wrap;align-items:center;gap:.75rem;padding:.75rem;margin-block-end:.75rem;border:1px solid var(--surface-border);border-radius:var(--radius-card);background:var(--bg-surface);color:var(--color-text-main)}
      .studio-native-nav nav{display:flex;flex-wrap:wrap;gap:.65rem}.studio-native-nav label,.studio-native-nav select{min-width:0;max-width:100%}
      .studio-native-nav label{display:grid;gap:.25rem}.studio-native-nav a{color:inherit}
      .j-shell[data-studio-theme=active] .j-sidebar :is([data-menu-key],.j-subnav a){background:var(--studio-sidebar-card)!important}
      .j-shell[data-studio-theme=active] :is(.jbd-panel,.bl-card,.bill-card,.studio-item){border-radius:var(--radius-card)!important}
      @media(max-width:640px){.j-shell[data-studio-compact=true] .j-content{padding:.4rem}.j-shell[data-studio-compact=true] :is(.studio-item,.bill-card,.bl-card){padding:.45rem}}`}</style>
      {ui&&<PublishedRules ui={ui} path={location.pathname}/>}
      {sessionRole && sessionRole!=="admin" && sessionRole!=="super_admin" && <SessionLocationGuard />}
      {sessionRole && <StaffErpPageAudit />}
      {staffMark}
      <NavigationIntentWarmup enabled={Boolean(sessionRole)&&!monitoring}/>
      <button type="button" aria-label={t("Close navigation menu")} className={"j-sidebar-backdrop" + (drawerLayout && drawerOpen ? " j-backdrop-open" : "")} onClick={() => {setDrawerOpen(false); sidebarTrigger.current?.focus();}} />
      <aside id="staff-sidebar" className={"j-sidebar" + (sidebarOpen ? " j-sidebar-open" : "")}>
        <SidebarSearch key={location.pathname+uiLanguage} bn={uiLanguage==="bn"}/>
        <nav className="j-nav"
          style={exempt ? undefined : { userSelect: "none", WebkitUserSelect: "none" }}
          onCopy={event => { if (!exempt) event.preventDefault(); }}
          onDragStart={event => { if (!exempt) event.preventDefault(); }}
          onContextMenu={event => { if (!exempt) event.preventDefault(); }}
          onClick={(event) => { if ((event.target as HTMLElement).closest("a")) setDrawerOpen(false); }}>
          {publishedMenu?<PublishedMenu items={workspace.sidebar} lang={uiLanguage}
            directory={{
              sections:masterSections,
              analyzer:canUseMaster&&Boolean(rootData&&"centralOverviewVisible" in rootData&&rootData.centralOverviewVisible),
              health:Boolean(rootData&&"platformOwner" in rootData&&rootData.platformOwner&&(sessionPermissions.includes("*")||sessionPermissions.includes("roles.manage"))),
              licenses:Boolean(rootData&&"licenseManager" in rootData&&rootData.licenseManager),
              payments:Boolean(rootData&&"paymentTabs" in rootData&&rootData.paymentTabs?.payments),
            }}
            activeRouteKey={masterActive?"settings-master":["/payments/bkash-v2","/payments/bkash-paybill-v14"].includes(location.pathname.replace(/\/$/,""))?"payments":undefined}/>:navGroups.map((group) => (
            <section className="j-nav-group" key={group.title}>
              <div className="j-nav-label">{t(group.title)}</div>
              {group.items.filter(item=>!isPlatformHubOnlyPath(item.to)).filter(item=>(item.to==="/network"||hardwareVisible(item.to)||(item.to==="/support"&&showNocLink))&&(item.to!=="/modules/sms"||smsEnabled)&&(!["/settings/payments","/payments"].includes(item.to)||sessionPermissions.includes("*")||(sessionPermissions.includes("payment.view")&&(sessionPermissions.includes("payments.settlement.view")||sessionPermissions.includes("payments.settlement.settings"))))).filter(item=>item.label!=="HR & Payroll"
                      ||sessionRole==="admin"||sessionRole==="super_admin"
                      ||sessionPermissions.includes("hrm.view")
                      ||sessionPermissions.includes("hrm.attendance.self")).map((item) => item.to === "/modules/settings" && workspace.master
                        ? <details key={item.to} className="j-nav-parent" open={masterActive||location.pathname.startsWith("/settings")}>
                          <summary data-menu-key="Settings"><StaffMenuIcon path={item.to}/>{t("Settings")}</summary>
                          <div className="j-subnav"><PublishedMenu items={[workspace.master]} lang={uiLanguage} activeRouteKey={masterActive?"settings-master":undefined}/></div>
                        </details> : item.label === "Report" ? (
                <Fragment key={item.to}>
                  <NavLink to="/modules/reports"><StaffMenuIcon path={item.to}/>{t("Report Overview")}</NavLink>
                  {legacyReports.length>0&&<details className="j-nav-parent" open={legacyReports.some(({path})=>path===location.pathname)}>
                    <summary data-menu-key="BTRC"><StaffMenuIcon path="/modules/reports"/>{uiLanguage==="bn"?"বিটিআরসি রিপোর্ট":"BTRC Reports"}</summary>
                    <div className="j-subnav">{legacyReports.map(report=><NavLink key={report.path} to={report.path}>{report[uiLanguage]}</NavLink>)}</div>
                  </details>}
                </Fragment>
              ) : item.label === "Network" ? (
          <NetworkManagementNav key={item.to} allowed={path=>hardwareVisible(path)&&(path!==clientMonitoringLink.to||!hardwareVisible("/customers"))} role={sessionRole} permissions={sessionPermissions} lang={uiLanguage}/>
              ) : item.children ? (
                <details
                  key={item.to}
                  className="j-nav-parent"
                  open={item.label === "Clients"
                    ? location.pathname.startsWith("/customers") || location.pathname === "/modules/client-portal-manage" || (monitoringVisible&&location.pathname===clientMonitoringLink.to)
                    : item.label === "Billing"
                      ? location.pathname.startsWith("/billing") || (location.pathname.startsWith("/payments/") && !["/payments/bkash-v2","/payments/bkash-paybill-v14"].includes(location.pathname.replace(/\/$/,""))) || ["/finance-controls", "/demo-finance"].includes(location.pathname)
                      : item.label === "Settings"
                        ? location.pathname === item.to || item.children.some(child => location.pathname === child.to || child.children?.some(nested => location.pathname === nested.to)) || location.pathname.startsWith("/settings/") || location.pathname.startsWith("/configuration/")
                        : item.to==="/support"?location.pathname.startsWith("/support"):undefined}
                >
                  <summary data-menu-key={item.label}><StaffMenuIcon path={item.to} fallback={item.icon}/>{t(item.label)}<span style={{marginLeft:"auto"}}>⌄</span></summary>
                  <div className="j-subnav">
                    {item.label==="Clients"&&<>
                      {item.children.filter(child=>["/customers/requests","/customers/new"].includes(child.to)&&menuVisible(child.to)&&
                        (child.to!=="/customers/new"||sessionPermissions.some(p=>p==="*"||p==="customers.create")))
                        .map(child=><NavLink key={child.to} to={child.to} end>{t(child.label)}</NavLink>)}
                      {menuVisible(inactivePendingClientsLink.to)&&<a href={clientLifecycleLinks.pending.to} data-menu-key={inactivePendingClientsLink.key} data-client-lifecycle="pending"
                        aria-current={clientLifecycleStatus(location.pathname,location.search)==="pending"?"page":undefined} className={clientLifecycleStatus(location.pathname,location.search)==="pending"?"active":undefined}>{uiLanguage==="bn"?clientLifecycleLinks.pending.bn:clientLifecycleLinks.pending.label}</a>}
                      {menuVisible("/customers")&&<NavLink to="/customers" end>{t("Client List")}</NavLink>}
                      {monitoringVisible&&<NavLink to={clientMonitoringLink.to} end data-menu-key={clientMonitoringLink.key}>{uiLanguage==="bn"?clientMonitoringLink.bn:clientMonitoringLink.label}</NavLink>}
                      {menuVisible(inactivePendingClientsLink.to)&&<a href={clientLifecycleLinks.inactive.to} data-menu-key={inactivePendingClientsLink.key} data-client-lifecycle="inactive"
                        aria-current={clientLifecycleStatus(location.pathname,location.search)==="inactive"?"page":undefined} className={clientLifecycleStatus(location.pathname,location.search)==="inactive"?"active":undefined}>{uiLanguage==="bn"?clientLifecycleLinks.inactive.bn:clientLifecycleLinks.inactive.label}</a>}
                      {menuVisible("/customers/left")&&<NavLink to="/customers/left" end>{t("Left Client")}</NavLink>}
                    </>}
                    {item.children.filter(child=>{
                      if(isPlatformHubOnlyPath(child.to)||!menuVisible(child.to))return false;
                      if(item.label==="Clients"&&["/customers/requests","/customers/new","/customers",inactivePendingClientsLink.to,clientMonitoringLink.to,"/customers/left"].includes(child.to))return false;
                      if(item.to==="/support"&&(!menuVisible(item.to)||!menuVisible(child.to)))return false;
                      if(child.to==="/modules/sms"&&!smsEnabled)return false;
                      if(child.to==="/network/collector"||child.to==="/network/collector/ubuntu")return hardwareVisible(child.to);
                      if(child.to.startsWith("/settings/list-layout/"))return sessionPermissions.includes("*")||sessionPermissions.includes("settings.list_layout.manage");
                      if(child.to==="/settings/customizer")return sessionPermissions.includes("*")||sessionPermissions.includes("ui.customize");
                      if(child.to==="/settings/invoice-brand")return sessionPermissions.includes("*")||sessionPermissions.includes("settings.invoice_brand.manage");
                      if(child.to==="/settings/billing-grace")return sessionPermissions.includes("*")||sessionPermissions.includes("settings.billing_grace.manage");
                      if(child.to==="/settings/master")return menuVisible(child.to)&&(sessionRole==="admin"||sessionRole==="super_admin");
                      if(child.to==="/settings/software-subscription")return sessionRole==="super_admin"||sessionPermissions.includes("*")||sessionPermissions.includes("settings.subscription.manage");
                      if(item.label==="Settings"&&child.to==="/settings/payments")
                        return sessionRole==="admin"||sessionRole==="super_admin"||sessionPermissions.includes("payments.settlement.view");
                      if(item.label==="Billing"&&child.to==="/billing/payment-settlements")
                        return sessionRole==="admin"||sessionRole==="super_admin"||sessionPermissions.includes("payments.settlement.view");
                      if(item.label==="Settings"&&child.to==="/settings/automatic-activity")
                        return sessionRole==="admin"||sessionRole==="super_admin";
                      if(item.label!=="HR & Payroll")return true;
                      const isAdmin=sessionRole==="admin"||sessionRole==="super_admin";
                      if(isAdmin)return true;
                      const can=(p:string)=>sessionPermissions.includes(p)||sessionPermissions.includes("*");
                      if(child.to==="/modules/hrm-my-attendance")return can("hrm.attendance.self");
                      if(child.to==="/modules/hrm-my-payslips")return can("hrm.payroll.payslip.self");
                      if(child.to==="/modules/hrm-payroll-payments")return can("hrm.payroll.payment.view");
                      if(child.to==="/modules/hrm-final-settlements")return can("hrm.settlement.view");
                      if(child.to==="/modules/leave")return can("hrm.leave.self")||can("hrm.leave.manage");
                      if(child.to==="/modules/hrm-attendance-report")return can("hrm.attendance.report");
                      if(child.to==="/modules/hrm-staff")return can("hrm.staff.view")||can("hrm.staff.manage");
                      if(child.to==="/modules/hrm-locations")return can("hrm.attendance.locations.manage");
                      if(child.to==="/modules/hrm-attendance-devices")return can("hrm.devices.view");
                      if(child.to==="/modules/hrm-device-enrollment")return can("hrm.devices.enroll");

                      return false;
                    }).map((child) => child.children ? (
                    <details key={child.label} className="j-nav-parent" open={location.pathname===child.to || child.children.some(nested=>location.pathname===nested.to) || location.pathname.startsWith("/configuration/")}>
                      <summary data-menu-key={child.to}>{t(child.label)}<span style={{marginLeft:"auto"}}>⌄</span></summary>
                      <div className="j-subnav">{child.children.filter(nested=>!isPlatformHubOnlyPath(nested.to)).map((nested) => <NavLink key={nested.to} to={nested.to}>{t(nested.label)}</NavLink>)}</div>
                    </details>
                  ) : <NavLink key={child.label} to={child.to} end={child.end||child.to==="/settings"||child.to==="/network"||(child.to==="/customers"&&(location.pathname===inactivePendingClientsLink.to||/^\/customers\/left(?:\/|$)/.test(location.pathname)))}>{uiLanguage==="bn"&&child.bn?child.bn:t(child.label)}</NavLink>)}
                    {item.to==="/support" && showNocLink &&
                      <NavLink data-menu-key="smart-noc" to="/support/noc">{t("Smart NOC & Live Chat")}</NavLink>}
                  </div>
                </details>
              ) : (
                item.to === "/" ? (
                <a key={item.to} href="/" className={location.pathname === "/" ? "active" : ""} aria-current={location.pathname === "/" ? "page" : undefined}>
                  <StaffMenuIcon path={item.to} fallback={item.icon}/><span className="j-dashboard-nav-label">{dashboardTitle}</span>
                </a>
              ) : (
                <NavLink key={item.to} to={item.to} end={item.to==="/payments"&&["/payments/bkash-v2","/payments/bkash-paybill-v14"].includes(location.pathname.replace(/\/$/,""))?false:item.end}>
                  <StaffMenuIcon path={item.to} fallback={item.icon}/>{t(item.label)}
                </NavLink>
              )
              ))}
            </section>
          ))}
          {sessionRole&&menuVisible("/field/tasks?view=tickets")&&<section className="j-nav-group">
            <a href="/field/tasks?view=tickets" aria-current={location.pathname==="/field/tasks"&&new URLSearchParams(location.search).get("view")==="tickets"?"page":undefined}><StaffMenuIcon path="/support"/>{uiLanguage==="bn"?"আমার নির্ধারিত টিকিট":"My assigned tickets"}</a>
          </section>}
          {showBackup && !workspace.master && <section className="j-nav-group">
            <div className="j-nav-label">SYSTEM</div>
            <NavLink to="/backup-settings"><span className="j-nav-icon">▣</span>{t("Backup & Recovery")}</NavLink>
          </section>}
          {!centralized&&<AppearanceShortcut placement="pin_left_sidebar" label={appearanceLabel}/>}
          {rootData&&"systemHub" in rootData&&rootData.systemHub&&<section className="j-nav-group"><NavLink data-menu-key={systemHubLink.key} to={systemHubLink.to}><span className="j-nav-icon" aria-hidden="true">▣</span>{uiLanguage==="bn"?systemHubLink.bn:systemHubLink.label}</NavLink></section>}
        </nav>
        <form className="j-mobile-logout" action="/api/logout" method="post" onSubmit={async (event) => { event.preventDefault(); try { await fetch("/api/logout", { method: "POST", credentials: "same-origin", cache: "no-store" }); } finally { window.location.replace("/login"); } }}><button type="submit"><svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M10 3H4v18h6m-1-9h12m-5-5 5 5-5 5"/></svg>{t("Logout")}</button></form>

      </aside>
      <section className="j-main">
        <header className="j-topbar" data-dashboard={location.pathname==="/"}>
          
          <button type="button" ref={sidebarTrigger} className="j-menu-toggle" aria-controls="staff-sidebar" aria-label={sidebarOpen ? "Close menu" : "Open menu"} aria-expanded={sidebarOpen} onClick={() => drawerLayout ? setDrawerOpen(v => !v) : setDesktopSidebarOpen(v => !v)}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" aria-hidden="true">
              <path d={sidebarOpen?"M5 5l14 14M19 5 5 19":"M3 5h18M3 12h18M3 19h18"}/>
            </svg>
          </button>
        <a href={menuVisible("/")?"/":undefined} className="j-brand" aria-label={brand?.companyName||t("Dashboard")}>
          {brand?.logoMode!=="hidden"&&<span className="j-brand-mark" aria-hidden="true"><img className="j-brand-logo" src={brand?imageUrl(brand.logoMode,brand.logoAsset,"/jupiter-logo.svg"):"/jupiter-logo.svg?v=20261122-ref"} alt="" /></span>}
          <div className="j-brand-identity"><div className="j-brand-name">{brand?.companyName||"JupiterBD ERP"}</div><div className="j-brand-sub">{brand?(brand.tagline[uiLanguage]||brand.tagline.en):"Jupiter Online Services"}</div></div>
        </a>
          {sessionRole&&<span className="ref-mobile-title">
            {location.pathname==="/billing/list"?<>
              <b>{t("Billing")}</b><small className="ref-bill-platform">{brand?.companyName||"JupiterBD ERP"}</small>
            </>:location.pathname.startsWith("/configuration")?<>
              <span className="ref-config-long">{t("Configuration")}</span>
              <span className="ref-config-short" title={t("Configuration")}>{uiLanguage==="bn"?"কনফিগ":"Config"}</span>
            </>:t(location.pathname==="/"?"Dashboard":
              location.pathname.startsWith("/customers")?"Clients":location.pathname.startsWith("/billing")?"Billing":
              location.pathname.includes("vpn")?"VPN":location.pathname.includes("collector")?"Ubuntu":
              location.pathname.includes("mikrotik")?"MikroTik":location.pathname.startsWith("/network")?"Network":
              brand?.companyName||"JupiterBD ERP")}
          </span>}
          {hasDirectorySearch&&menuVisible("/")&&<a className="j-list-mobile-brand" data-menu-key="list-dashboard" href="/" aria-label={t("Dashboard")}>{brand?.companyName||"JupiterBD"}</a>}
          {sessionRole && <CustomerSearch key={location.pathname} t={t}/>}
          {notificationItems.length>0&&<div className="j-notification-ticker" role="region" aria-label={tickerLabel} data-paused={tickerPaused}>
            <button type="button" className="j-ticker-toggle" aria-label={tickerPauseLabel} aria-pressed={tickerPaused} onClick={()=>setTickerPaused(value=>!value)}>
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor">{tickerPaused?<path d="M8 5v14l11-7z"/>:<path d="M6 5h4v14H6zm8 0h4v14h-4z"/>}</svg>
            </button>
            <div className="j-ticker-viewport"><div className="j-ticker-track">
              {notificationItems.map(item=><NavLink key={item.id} to={item.to} data-ticker-notice={item.id}>{item.label}: <b>{item.count}</b></NavLink>)}
            </div></div>
          </div>}
          {sessionRole && <AppearanceModeToggle mode={erpTheme} t={t}/>}
          {headerShortcuts.length>0&&<nav className="j-header-shortcuts" aria-label={t("Quick actions")}>
            {headerShortcuts.map(item=>item.id==="tickets"?
              <NavLink key={item.id} data-menu-key={menuToken(item.to)?.key} to={item.to} title={item.label} data-header-shortcut="support"
                aria-label={t("Open tickets")+" "+(stats?.openTickets==null?t("Unavailable"):headerBadgeText(stats.openTickets))}>
                {<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4Z M15 6v2m0 3v2m0 3v2"/>
                </svg>}
                <span>{item.label}</span><b>{headerBadgeText(stats?.openTickets)}</b>
              </NavLink>:
              <NavLink key={item.id} data-menu-key={menuToken(item.to)?.key} to={item.to} data-header-shortcut={item.id}
                aria-label={item.label} title={[item.label,item.title].filter(Boolean).join(" · ")}
                data-observed={item.id==="routers"&&/^● [1-9১-৯]/.test(item.label)||undefined}>
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d={item.id==="routers"?referencePaths.router:item.id==="newClient"?"M4 12h16M12 4v16":referencePaths.invoice}/>
                </svg><span>{item.label.replace(/^(?:[＋৳] |[●○] )/,"")}</span>
              </NavLink>)}
          </nav>}
          <div className="j-top-actions">
            {!centralized&&(location.pathname !== "/" || !(appliedAppearance ?? appearance)?.studio?.button_placements_json.pin_dashboard_top_bar) && (
              <AppearanceShortcut placement="pin_top_header" label={appearanceLabel}/>
            )}
            <div className="j-language-tabs" role="group" aria-label={t("Select interface language")}><button type="button" className={uiLanguage==="en"?"active":""} aria-pressed={uiLanguage==="en"} onClick={()=>setUiLanguage("en")}>EN</button><span aria-hidden="true">|</span><button type="button" className={uiLanguage==="bn"?"active":""} aria-pressed={uiLanguage==="bn"} onClick={()=>setUiLanguage("bn")}>বাংলা</button></div>
            <div className="j-header-preferences" hidden={!subscription||!menuVisible("/settings/software-subscription")} ref={preferencesMenu} data-open={preferencesOpen} onBlur={event=>{
              if(event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setPreferencesOpen(false);
            }}>
              <button type="button" className="j-preferences-trigger" data-menu-key="display-language" ref={preferencesTrigger} aria-label={t("Display & language")} aria-expanded={preferencesOpen} aria-controls="j-header-preferences-panel" onClick={()=>setPreferencesOpen(value=>!value)}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3" fill="var(--jos-chrome-surface,var(--jos-paper))"/><circle cx="15" cy="17" r="3" fill="var(--jos-chrome-surface,var(--jos-paper))"/></svg>
              </button>
              <div className="j-preferences-panel" id="j-header-preferences-panel" role="group" aria-label={t("Display & language")}>
                <div className="j-preferences-heading"><strong>{t("Display & language")}</strong><button type="button" aria-label={t("Close")} onClick={()=>{setPreferencesOpen(false);preferencesTrigger.current?.focus();}}>×</button></div>
{subscription && menuVisible("/settings/software-subscription") && <a className="j-next-bill" data-menu-key="software-subscription" href={subscription.portalUrl} target="_blank" rel="noopener noreferrer" aria-label={t("Software Subscription") + (subscription.dueDate ? " · " + subscription.dueDate : "") + " · CRM"}>
              <span>{t("Software Subscription")}</span>{subscription.dueDate && <time dateTime={subscription.dueDate}>{new Intl.DateTimeFormat(uiLanguage==="bn"?"bn-BD":"en-GB",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"}).format(new Date(subscription.dueDate))}</time>} ↗
            </a>}</div></div>{menuVisible("/billing/list") && <NavLink className="j-top-icon" data-menu-key={menuToken("/billing/list")?.key} to="/billing/list?payment_status=due" aria-label={t("Unpaid invoices")} title={t("Unpaid invoices")}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M5 10a7 7 0 1 1 14 0q0 4 2 7H3q2-3 2-7ZM10 20q2 3 4 0"/></svg><small>{stats?.unpaidInvoices==null?"—":Number(stats.unpaidInvoices)}</small></NavLink>}{sessionRole ? <StaffAccountMenu
            canManageTeam={!!(rootData&&"canManageTeam" in rootData&&rootData.canManageTeam)} name={staffName} roleLabel={roleLabel} photoId={staffPhotoId} t={t}/>
          : <NavLink className="j-account-button" to="/login">{t("Sign in")} →</NavLink>}</div>
        </header>
        {rootData&&"popViewName" in rootData&&rootData.popViewName&&<form className="j-pop-view" role="status" method="post" action="/api/pop-view">
          <input type="hidden" name="intent" value="exit"/><span>{uiLanguage==="bn"?"আপনি এখন POP হিসেবে দেখছেন: ":"You are viewing as POP: "}<strong>{rootData.popViewName}</strong></span>
          <button>{uiLanguage==="bn"?"POP View থেকে বের হোন":"Exit POP View"}</button></form>}
        <main className="j-content" data-network-page={networkWorkspaceActive||undefined}><UiLanguageContext.Provider value={uiLanguage}>
          <GlobalAutoSync owner={rootData&&"syncOwner" in rootData?rootData.syncOwner??null:null} allowed={Boolean(sessionRole)&&!monitoring&&!(rootData&&"studioUnavailable" in rootData&&rootData.studioUnavailable)&&menuVisible(location.pathname)} revision={rootData}><MasterSettingsWorkspace menu={masterSections} enabled={masterActive}>
          {networkWorkspaceActive&&sessionRole&&<NetworkWorkspaceNav allowed={hardwareVisible} role={sessionRole} permissions={sessionPermissions} lang={uiLanguage}
            items={publishedMenu}/>}
          {location.pathname === "/modules/settings" && canEditAppearance && !centralized && <section id="appearance-display" className="appearance-settings-entry">
            {!centralized&&<AppearanceShortcut label={appearanceLabel} description={appearanceHint}/>}
          </section>}
          {rootData&&"studioUnavailable" in rootData&&rootData.studioUnavailable?<section role="alert" style={{padding:20,border:"1px solid var(--jos-line)",borderRadius:14,background:"var(--jos-paper)",color:"var(--jos-ink)"}}><h2>{t("Service temporarily unavailable (503)")}</h2><p>{uiLanguage==="bn"?"এই পৃষ্ঠার সেটিংস যাচাই করা যায়নি। আপনার সেশন চালু আছে। কিছুক্ষণ পরে আবার চেষ্টা করুন।":"Page settings could not be verified. Your session is still signed in. Please try again shortly."}</p><NavLink className="j-account-button" to={location.pathname+location.search} replace>{t("Retry this page")}</NavLink></section>:centralized?<StudioWorkspace tools={rootData&&"studioTools" in rootData?rootData.studioTools||[]:[]} canAppearance={canEditAppearance}>
            <Outlet context={{ stats, dashboardTitle, roleLabel, pendingStatus, setDashboardHeaderPills, showMenuManager:rootData&&"showMenuManager" in rootData&&rootData.showMenuManager }}/>
          </StudioWorkspace>:<Outlet context={{ stats, dashboardTitle, roleLabel, pendingStatus, setDashboardHeaderPills, showMenuManager:rootData&&"showMenuManager" in rootData&&rootData.showMenuManager }}/>}{ui&&!(rootData&&"studioUnavailable" in rootData&&rootData.studioUnavailable)&&<PageWidgets ui={ui} path={location.pathname} lang={uiLanguage}/>}
          </MasterSettingsWorkspace></GlobalAutoSync><GlobalRouteSkeleton/><JoslinkLicenseOverlay/></UiLanguageContext.Provider></main>
      </section>
      {sessionRole && <ErpAppearance saved={appearance||null} mode={erpTheme} path={location.pathname} canEdit={canEditAppearance} t={t} onAppliedChange={setAppliedAppearance}/>}
      {!centralized&&<AppearanceShortcut placement="pin_floating_drawer" label={appearanceLabel}/>}
      {sessionRole&&<nav className="jbd-bottom-nav j-staff-dock" data-network={networkWorkspaceActive&&location.pathname!==clientMonitoringLink.to||undefined} aria-label={t("Mobile navigation")}>
       {mobileItems.map(({path,name,icon})=>{
         const token=menuToken(path);
         const dockLabel=path===dockTool?.path?name:token?.[uiLanguage]??t(name);
         const compactLabel=uiLanguage==="en" && dockLabel===name
           ? (name==="Dashboard"?"Home":name==="Monitoring"?"Monitor":undefined)
           : undefined;
         const exact=path==="/" || (path==="/network" && (!!dockTool || /^\/network\/online-clients(?:\/|$)/.test(location.pathname)));
         return <NavLink key={path} to={path} end={exact} aria-label={compactLabel?dockLabel:undefined} data-menu-key={token?.key??(path===dockTool?.path?toolMenu?.key:undefined)}
           data-erp-style={"mobile.nav."+(path.slice(1).replace(/\//g,".")||"dashboard")} title={token?.[uiLanguage]??t(name)}>
           <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={dockIconPaths[icon]}/></svg>
           <small>{compactLabel?<><span className="dock-label-full">{dockLabel}</span><span className="dock-label-compact">{compactLabel}</span></>:dockLabel}</small>
         </NavLink>;
       })}
       <button type="button" onClick={()=>setDrawerOpen(true)} aria-label={t("Open menu")} aria-controls="staff-sidebar" aria-expanded={drawerOpen}>
         <svg width="22" height="20" viewBox="0 0 24 20" fill="currentColor" aria-hidden="true">
          <circle cx="4" cy="10" r="2.5"/><circle cx="12" cy="10" r="2.5"/><circle cx="20" cy="10" r="2.5"/>
         </svg><small>{t("More")}</small>
       </button>
      </nav>}
    </UnifiedAppShell>
  );
}


type DockItem = {path:string;name:string;icon:string};
const staffDock:(DockItem & {permission:string})[]=[
 {path:"/",name:"Dashboard",icon:"⌂",permission:"dashboard.view"},
 {path:"/customers",name:"Clients",icon:"♙",permission:"customers.view"},
 {path:"/billing/list",name:"Billing",icon:"▤",permission:"billing.view"},
 {path:"/network/online-clients",name:"Monitoring",icon:"⌁",permission:"network.view"},
 {path:"/network",name:"Network",icon:"◇",permission:"network.view"}
];
const networkDockTools:DockItem[]=[
 {path:"/modules/mikrotik",name:"MikroTik",icon:"router"},
 {path:"/network/collector/ubuntu",name:"Ubuntu",icon:"host"},
 {path:"/network/vpn-nodes",name:"VPN",icon:"shield"}
];
const dockIconPaths:Record<string,string>={
 "router":"M3 14h18v7H3zM6 17.5h1m3 0h1M5 6a10 10 0 0 1 14 0M8 9a6 6 0 0 1 8 0M12 11h.01",
 "host":"M3 3h18v7H3zM3 14h18v7H3zM7 6.5h1m-1 11h1M15 6.5h2m-2 11h2",
 "shield":"M12 2 3 6v6c0 5 5 9 9 10 4-1 9-5 9-10V6zM8 11l3 3 5-5",
 "⌂":"M3 10 12 3l9 7M5 9v12h5v-7h4v7h5V9",
 "♙":"M17 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M14 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M17 6a3 3 0 0 1 0 6m1 3a4 4 0 0 1 3 4v2",
 "▤":"M5 3h14v18l-3-2-4 2-4-2-3 2V3Zm4 5h6m-6 4h6",
 "⌁":"M2 12h5l3-8 4 16 3-8h5",
 "◇":"M9 2h6v5H9zM3 17h6v5H3zM15 17h6v5h-6zM12 7v5M6 17v-5h12v5"
};
// The legacy menu has no icon picker. Keep published, user-selected icons intact.
const sidebarIconPaths:Record<string,string>={
 "/":dockIconPaths["⌂"],
 "/customers":referencePaths.clients,
 "/billing/list":referencePaths.invoice,
 "/network":referencePaths.network,
 "/modules/hr-payroll":"M3 6h18v15H3zM9 6V3h6v3M3 11l9 2 9-2M12 12v3",
 "/branches":"M19 10c0 5-7 12-7 12S5 15 5 10a7 7 0 1 1 14 0M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
 "/support":"M3 14v-3a9 9 0 0 1 18 0v5a5 5 0 0 1-5 5h-4M3 12h4v6H5a2 2 0 0 1-2-2zM21 12h-4v6h3",
 "/modules/bandwidth-buy":"M3 18a10 10 0 1 1 18 0H3Zm9-4 5-6M6 12h1m5-6v1",
 "/modules/inventory":referencePaths.stack,
 "/modules/accounting":"M5 2h14v20H5zM8 5h8v4H8zM9 13h.1m3 0h.1m3 0h.1M9 17h.1m3 0h.1m3 0h.1",
 "/modules/reports":referencePaths.revenue,
 "/modules/settings":"M4 6h5m4 0h7M4 12h10m4 0h2M4 18h3m4 0h9M9 4h4v4H9zM14 10h4v4h-4zM7 16h4v4H7z"
};
function StaffMenuIcon({path,fallback}:{path:string;fallback?:string}){
 const d=sidebarIconPaths[path];
 return <span className="j-nav-icon" aria-hidden="true">{d
   ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={d}/></svg>
   : fallback}</span>;
}
export function ErrorBoundary() {
  const { t } = useUiLanguage();
  const error = useRouteError();
  const status = isRouteErrorResponse(error) ? error.status : 500;
  const title = status === 401 ? "Sign in required"
    : status === 402 ? "Commercial license activation required"
    : status === 403 ? "Access denied (403)"
    : status === 404 ? "Page not found (404)"
    : status === 503 ? "Service temporarily unavailable (503)" : "Unexpected server error";
  const message = status === 401 ? "Your session has expired or you are not signed in. Please sign in to continue."
    : status === 402 ? "New provisioning was not started. Activate the commercial license or contact your ISP administrator."
    : status === 403 ? "Access to this page is restricted. Contact your administrator if you need access."
    : status === 404 ? "The requested page was not found."
    : status === 503 ? "The service could not verify this request right now. Retry this page; a temporary outage does not mean your session expired."
    : "Please try again or contact support.";
  useEffect(() => {
    console.error("Route Error:", { status });
  }, [error, status]);
  if(status===402&&isRouteErrorResponse(error)&&isJoslinkActivation(error.data))return <JoslinkLicenseModal/>;
  return (
    <main role="alert" style={{ maxWidth: 640, margin: "10vh auto", padding: 24, fontFamily: "sans-serif" }}>
      <h1>{t(title)}</h1>
      <p>{t(message)}</p>
      {status === 402 && <p><a className="j-account-button" href="/joslink-license/activate">{t("Open activation")}</a></p>}
      {status === 401 && <p style={{textAlign:"right"}}><a className="j-account-button" href="/login">{t("Sign in")} →</a></p>}
      {status === 503 && <p><button type="button" onClick={() => window.location.reload()}>{t("Retry this page")}</button></p>}
      <a href="/">{t("Return to Dashboard")}</a>
    </main>
  );
}


