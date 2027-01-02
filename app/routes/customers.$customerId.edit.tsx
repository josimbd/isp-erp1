import {clientVatContext,readVatOverride,hasVatRate} from "../lib/billing-vat.server";
import {readCustomerReleaseFields} from "../lib/customer-staff-identity-schema.server";
import {releaseTenantSql} from "../lib/customer-release-fields";
import {ClientBypassControl} from "../components/cache-management/ClientBypassControl";
import {discountInput,discountRates,discountCustomerGuard} from "../lib/permanent-discount.server";
import {permanentDiscountFields} from "../lib/billing-discount";
import {PermanentDiscountFields} from "../components/PermanentDiscountFields";
import { ClientQuickAddProvider, ClientQuickAddButton } from "../components/ClientQuickAdd";
import { ClientFieldIcon, ClientGroupedSections, isReferenceContactLayout, referenceServiceNote, referenceServiceConnectionFields, renderClientRows } from "../components/ClientFormPresentation";
import {entryTools,traceWrite} from "../lib/onboarding-data.server";
import {clientLifecycle,displayedLifecycle,lifecyclePair,lifecycleSnapshot,lifecycleTransition} from "../lib/client-lifecycle";
import {FiberTrace,CoreColor,Cycle,ClientLifecycleStatus,Chips} from "../components/ClientWorkflow";
import {committedSummaryChange} from "../../src/core/cacheLayer";
import {studioWritesFor, studioFieldsFor} from "../lib/ui-fields.server";
import {DynamicCustomFields} from "../components/DynamicCustomFields";
import { EmployeeChoice } from "../components/EmployeeChoice";
import {configuredProtocols,choicesSql,optionValue,invalidConfiguration} from "../lib/configuration-options";
import {customerPackageQuote} from "../lib/customer-package-price.server";
import {networkPolicy,networkInventory} from "../lib/package-network.server";
import {networkFormInput,resolveExistingPackageNetwork,replacedNetworkFields,type AppliedNetwork} from "../lib/package-network";
import {ClientNetworkFields} from "../components/ClientNetworkFields";
import {ClientParentPlace} from "../components/ClientParentPlace";
import {headquarters} from "../lib/package-network.server";
import {staffPickerOptions,resolveStaffAssignment,staffAssignmentFields,assignmentSnapshot,assignmentIds,staffAssignmentGuard,existingStaffAssignment,parseCustomerStaffIds,customerConnectorOptions,type StaffAssignment,type StaffAssignmentField,customerPackages,routerPlaces,type RouterPlaces} from "../lib/customer-onboarding-options.server";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import {attachEntryValues,entryValueTable} from "../lib/customer-entry-storage";
import {normalizeCustomerBanglaName,readCustomerBanglaName,writeCustomerBanglaName} from "../lib/customer-bangla-name.server";
import {readEntryLayout} from "../lib/customer-entry.server";
import {customValueError,entryRequired,conditionSources,type EntryField,type EntrySection} from "../lib/customer-entry";
import CustomerKycOcr from "../components/CustomerKycOcr";
import CustomerAgeField from "../components/CustomerAgeField";
import CustomerNidDocuments from "../components/CustomerNidDocuments";
import CustomerMacScanner from "../components/CustomerMacScanner";
import {CustomerFieldIssues,CustomerFieldMessage} from "../components/CustomerFieldIssues";
import {CustomerEntrySettings} from "../components/CustomerEntrySettings";
import {PublishedFields} from "../components/PublishedFields";
import {readCustomerEditFields,editFieldSections,captureCustomerEditFields,fieldWrites} from "../lib/ui-fields.server";
import {action as addCustomerAction} from "./customers.new";
import { ConnectionDuration } from "../components/connection-duration";
import { loadClientConnectionHistory } from "../lib/online-client-monitoring.server";
import { CustomerConnectionControl } from "../components/customer-connection-control";
import { CustomerStatusToggle } from "../components/customer-status-toggle";
import { useUiLanguage } from "../lib/use-ui-language";
import React, { useEffect, useRef, useState } from "react";
import { decryptPppoeSecret, encryptPppoeSecret } from "../lib/pppoe-secret.server";
import { encryptNid } from "../lib/nid-encryption.server";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { getLatestNidBackDocument, nidBackHistoryStatement, validateCustomerImageUploads } from "../lib/customer-documents.server";
import {netMonthlyBill,priceLockError} from "../lib/price-lock.server";
import {PriceLockOverride} from "../components/PriceLockOverride";
import { Form, Link, redirect, useActionData, useFetcher, useLoaderData } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";

const editable = ["name","phone","email","address","client_code","username","package_id","status","billing_status","connection_date","expire_date","billing_start_month","billing_day","box_id","occupation","special_note","registration_form_no","gender","date_of_birth","father_name","mother_name","mobile_number","district","upazila","present_address","permanent_address","road_number","house_number","facebook_url","linkedin_url","twitter_url","server_name","protocol_type","mikrotik_profile","connection_type","cable_requirement_m","fiber_code","core_number","core_color","device_type","device_serial","vendor","purchase_date","client_profile","client_type","reference_by","connected_by","assigned_to","affiliate_id"] as const;

const selectedStaffNames = (value: unknown) => String(value || "").split(/\s*(?:\|\||[;,])\s*/).map((name) => name.trim()).filter(Boolean);

type CustomerLocationSelection={zone_id:number|null;sub_zone_id:number|null;box_id:number|null};
function locationOptionId(value:unknown):number|null{
  if(typeof value!=="number"&&!(typeof value==="string"&&/^\d+$/.test(value)))return null;
  const id=Number(value);return Number.isSafeInteger(id)&&id>0?id:null;
}
async function readCustomerLocation(db:D1Database,customerId:number,boxId:unknown):Promise<CustomerLocationSelection>{
  const currentBox=locationOptionId(boxId);
  if(currentBox){
    const box=await db.prepare("SELECT sz.id AS sub_zone_id,z.id AS zone_id FROM config_options b JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' WHERE b.id=? AND b.category='box'")
      .bind(currentBox).first<{zone_id:number;sub_zone_id:number}>();
    return {zone_id:box?.zone_id??null,sub_zone_id:box?.sub_zone_id??null,box_id:currentBox};
  }
  const audit=await db.prepare("SELECT changes_json FROM customer_audit_logs WHERE customer_id=? AND action IN ('customer_created','location_updated') ORDER BY id DESC LIMIT 1")
    .bind(customerId).first<{changes_json:string}>();
  let saved:{zone_id?:unknown;sub_zone_id?:unknown}|null=null;
  if(audit){try{const value=JSON.parse(audit.changes_json);if(value&&typeof value==="object"&&!Array.isArray(value))saved=value;}catch{/* Never resurrect an older location after an invalid latest snapshot. */}}
  return {zone_id:locationOptionId(saved?.zone_id),sub_zone_id:locationOptionId(saved?.sub_zone_id),box_id:null};
}

async function readNetworkProfile(db:D1Database,id:number){
  return db.prepare("SELECT pppoe_server,ip_pool FROM customer_network_profiles WHERE customer_id=?")
    .bind(String(id)).first<{pppoe_server:string|null;ip_pool:string|null}>();
}

export async function loader({ context, params, request }: LoaderFunctionArgs) {
  const id = Number(params.customerId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Response("Customer not found", { status: 404 });
  const db = (context.cloudflare.env as Env).DB;
  const session = await getStaffSession(context.cloudflare.env as AuthEnv, request);
  if (!session || !hasPermission(session, "customers.update")) throw new Response("Customer edit permission required", { status: 403 });
  if (!await headquarters(db,session)) {
    const scoped = await db.prepare(`SELECT c.id FROM customers c WHERE c.id=? AND ${STAFF_CUSTOMER_SCOPE_SQL}`).bind(id, session.staffId).first();
    if (!scoped) throw new Response("Customer not found", { status: 404 });
  }
  const [customer, packages, boxes, zones, subZones, staffPicker, configRows] = await Promise.all([
    db.prepare("SELECT * FROM customers WHERE id=?").bind(id).first<any>(),
    customerPackages(db,session),
    db.prepare("SELECT b.id,b.name,b.parent_id AS sub_zone_id,sz.parent_id AS zone_id FROM config_options b JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' AND sz.status='active' JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' AND z.status='active' WHERE b.category='box' AND b.status='active' ORDER BY b.name").all(),
    db.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name").all(),
    db.prepare("SELECT id,name,parent_id FROM config_options WHERE category='sub-zone' AND status='active' ORDER BY name").all(),
    staffPickerOptions(db,session),
    db.prepare(choicesSql).all<{category:string;name:string;code:string|null;status:string}>()
  ]);
  if (!customer) throw new Response("Customer not found", { status: 404 });
  Object.assign(customer,await readCustomerReleaseFields(db,id));
  await attachEntryValues(db,customer);
  const hasPppoeSecret = Boolean(customer.pppoe_secret_ciphertext);
// BEGIN owner-freeze: customer-zone-loader
  const selectedBox = (boxes.results as any[]).find((b:any) => Number(b.id) === Number(customer.box_id));
  // Creation and edit snapshots retain exact IDs for Zone-only customers. An
  // explicitly cleared latest snapshot overrides the original creation audit.
  const savedLocation=!customer.box_id?await readCustomerLocation(db,id,null):null;
  const savedZone=savedLocation?.zone_id?(zones.results as any[]).find(z=>Number(z.id)===savedLocation.zone_id):null;
  const savedSubZone=savedZone&&savedLocation?.sub_zone_id?(subZones.results as any[]).find(z=>Number(z.id)===savedLocation.sub_zone_id&&Number(z.parent_id)===savedLocation.zone_id):null;
  const selectedZoneId=selectedBox?.zone_id??savedZone?.id??"",selectedSubZoneId=selectedBox?.sub_zone_id??savedSubZone?.id??"";
// END owner-freeze: customer-zone-loader
  const canViewKyc = Boolean(session && hasPermission(session,"customers.nid.view"));
  let nidBackAvailable = false;
  let nidBackUnavailable = false;
  let kycDocuments:{id:number;document_type:string;size_bytes:number;created_at:string;source:"standard"|"extended"}[]=[];
  let onboardingConsents:{id:number;onboarding_type:string;consent_version:string;accepted_at:string;signature_size_bytes:number;otp_status:string}[]=[];
  if(canViewKyc){
    try { nidBackAvailable = Boolean(await getLatestNidBackDocument(db, id)); }
    catch { nidBackUnavailable = true; }
    try{
      const rows=await db.prepare("SELECT id,document_type,size_bytes,created_at FROM customer_kyc_documents WHERE customer_id=? AND is_archived=0 ORDER BY created_at DESC,id DESC LIMIT 200")
        .bind(id).all<{id:number;document_type:string;size_bytes:number;created_at:string}>();
      kycDocuments=(rows.results||[]).map(doc=>({...doc,source:"standard" as const}));
    }catch(error){console.error("Optional KYC history lookup unavailable; customer profile remains available",error);}
    try{
      const rows=await db.prepare("SELECT id,document_type,size_bytes,created_at FROM customer_kyc_extended_documents WHERE customer_id=? AND is_archived=0 ORDER BY created_at DESC,id DESC LIMIT 200")
        .bind(id).all<{id:number;document_type:string;size_bytes:number;created_at:string}>();
      kycDocuments.push(...(rows.results||[]).map(doc=>({...doc,source:"extended" as const})));
    }catch(error){console.error("Optional extended KYC history lookup unavailable; customer profile remains available",error);}
    kycDocuments.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))||b.id-a.id);
    kycDocuments=kycDocuments.slice(0,200);
    try {
      const rows=await db.prepare("SELECT c.id,c.onboarding_type,c.consent_version,c.accepted_at,c.signature_size_bytes,CASE WHEN v.consent_id IS NOT NULL THEN 'verified' ELSE c.otp_status END AS otp_status FROM customer_onboarding_consents c LEFT JOIN customer_onboarding_phone_verifications v ON v.consent_id=c.id WHERE c.customer_id=? ORDER BY c.created_at DESC,c.id DESC LIMIT 100")
        .bind(id).all<{id:number;onboarding_type:string;consent_version:string;accepted_at:string;signature_size_bytes:number;otp_status:string}>();
      onboardingConsents=rows.results||[];
    } catch(error) { console.error("Optional onboarding consent history unavailable; customer profile remains available",error); }
  }
  try { const state=await db.prepare("SELECT connection_status,online_since,offline_since,last_checked_at FROM customer_connection_state WHERE customer_id=?").bind(id).first<any>(); if(state){customer.connection_status=state.last_checked_at && Date.now()-Date.parse(String(state.last_checked_at).replace(" ","T")+"Z")<300000?state.connection_status:"unknown";customer.online_since=state.online_since;customer.offline_since=state.offline_since;} } catch(error){ console.error("Optional connection duration lookup unavailable",error); }
  const canInternet = Boolean(session && hasPermission(session,"customers.update") && hasPermission(session,"network.mikrotik.manage"));
  const isAdmin = session?.role==="admin" || session?.role==="super_admin";
  if(canInternet)customer.connection_history=(await loadClientConnectionHistory(db,[id],{staffId:session.staffId,allBranches:isAdmin},Date.now(),context.cloudflare.env)).get(id);
  const routerOptions = canInternet ? await db.prepare(`SELECT r.id,r.name,r.connection_mode FROM erp_mikrotik_routers r
    WHERE r.is_active=1 AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id)))
    ORDER BY r.name`).bind(isAdmin?1:0,session!.staffId).all<{id:number;name:string;connection_mode:string}>():{results:[] as {id:number;name:string;connection_mode:string}[]};
  const entryLayout=await readEntryLayout(db);
  if(entryLayout.fields.some(field=>field.id==="name_bn"&&!field.hidden))customer.name_bn=await readCustomerBanglaName(db,id);
  const canManageLocations=Boolean(isAdmin);
  const canManageFields=hasPermission(session,"customers.create")&&(canManageLocations||hasPermission(session,"customers.form.manage"));
  const used=canManageFields?(await db.prepare("SELECT DISTINCT v.key FROM "+await entryValueTable(db)+" c,json_each(c.custom_form_data) v WHERE c.custom_form_data <> '{}'").all<{key:string}>()).results.map(r=>r.key):[];
  const published=await readCustomerEditFields(db,id);
  const policy=configuredProtocols(await networkPolicy(db),configRows.results);
  if(policy)Object.assign(customer,await readNetworkProfile(db,id));
  const hasSavedNid = Boolean(customer.nid_number_ciphertext || customer.nid_number);
  // A blank Edit input is not proof that the saved identity number is absent.
  delete customer.nid_number;
  delete customer.nid_number_ciphertext;
  const discountVatRates=await discountRates(context.cloudflare.env as AuthEnv,session,packages.results.map(p=>Number(p.id)));
  const vatControls=discountVatRates!==null?await clientVatContext(context.cloudflare.env as AuthEnv,session,[...new Set([...packages.results.map(p=>Number(p.id)),...(customer.package_id?[Number(customer.package_id)]:[])])],id):undefined;
  const discountInitial=discountVatRates!==null?Object.fromEntries(permanentDiscountFields.map(k=>[k,customer[k]])):null;
  for(const key of permanentDiscountFields)delete customer[key];
  const staffAssignmentState=staffPicker.identities?Object.fromEntries(await Promise.all(staffAssignmentFields.map(async field=>[field,await existingStaffAssignment(customer[field],customer[field+"_staff_ids"],staffPicker.identities!)]))):null;
  for(const field of staffAssignmentFields)delete customer[field+"_staff_ids"];

  return { discountVatRates,discountInitial,vatControls,tools:await entryTools(context.cloudflare.env,session,entryLayout,id),studio:await studioFieldsFor(context.cloudflare.env,"customer",id),hasSavedNid,proposedBilling:new URL(request.url).searchParams.get("billing_status"),places:await routerPlaces(db,session).catch(()=>({} as RouterPlaces)),policy,inventory:policy?await networkInventory(db,session):null,publishedSections:editFieldSections(published.sections,published.values),publishedValues:published.values,publishedRevision:published.revision,entryLayout,canManageLocations,canQuickConfigure:canManageLocations&&hasPermission(session,"roles.manage"),canManageFields,used, extraFields:entryLayout.fields.filter(f=>f.kind!=="standard" && !f.hidden),customer, packages: packages.results, boxes: boxes.results, zones: zones.results, subZones: subZones.results, staff:staffPicker.names.map(name=>({name})),staffIdentities:staffPicker.identities,staffAssignmentState, configOptions:configRows.results.map(r=>({...r,value:optionValue(r)})), routerOptions:routerOptions.results||[], selectedZoneId, selectedSubZoneId, hasPppoeSecret, kycDocuments, onboardingConsents, canViewKyc, nidBackAvailable, nidBackUnavailable, canViewSensitiveDocuments: Boolean(session && hasPermission(session,"customers.nid.view")), canToggle: Boolean(session && (session.role === "admin" || session.role === "super_admin" || hasPermission(session,"customers.update"))), canInternet };
}

export async function action({ context, params, request }: ActionFunctionArgs) {
  if (request.method !== "POST") throw new Response("Method not allowed", { status: 405 });
  const id = Number(params.customerId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Response("Customer not found", { status: 404 });
  const form = await request.formData();
  const env = context.cloudflare.env as Env & AuthEnv & { PPPOE_ENCRYPTION_KEY?: string; NID_ENCRYPTION_KEY?: string; CUSTOMER_DOCUMENTS?: R2Bucket };
  const db = env.DB;
  if (String(form.get("intent") || "") === "reveal-secret") {
    if (!isSameOrigin(request)) return { error: "Invalid request origin." };
    const session = await getStaffSession(env, request);
    if (!session) return { error: "Administrator permission required to reveal this PPPoE secret." };
    // Administrators keep their access. Any other role needs the reveal grant plus
    // edit access, and only inside its own branch/POP scope.
    if (!(session.role === "admin" || session.role === "super_admin")) {
      if (!hasPermission(session, "customers.pppoe_secret.reveal") || !hasPermission(session, "customers.update")) return { error: "You do not have permission to show this PPPoE password." };
      if (!await headquarters(db, session) && !await db.prepare(`SELECT c.id FROM customers c WHERE c.id=? AND ${STAFF_CUSTOMER_SCOPE_SQL}`).bind(id, session.staffId).first()) throw new Response("Customer not found", { status: 404 });
    }
    const row = await db.prepare("SELECT pppoe_secret_ciphertext FROM customers WHERE id=?").bind(id).first<{pppoe_secret_ciphertext:string|null}>();
    if (!row) throw new Response("Customer not found", { status: 404 });
    if (!row.pppoe_secret_ciphertext) return { error: "No PPPoE Secret is saved for this customer." };
    try {
      const key = env.PPPOE_ENCRYPTION_KEY;
      const revealedSecret = await decryptPppoeSecret(row.pppoe_secret_ciphertext, key);
      await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(session.staffId, "customer.secret.reveal", "customers", "customer", String(id), JSON.stringify({ access: "staff_reveal", role: session.role })).run();
      return { revealedSecret };
    } catch {
      return { error: "Could not decrypt PPPoE Secret. Check encryption key configuration." };
    }
  }
  if (!isSameOrigin(request)) return { error: "Invalid request origin." };
  const editorSession = await getStaffSession(env,request);
  if(!editorSession || !hasPermission(editorSession,"customers.update"))return {error:"Customer edit permission required."};
  if (!await headquarters(db,editorSession)) {
    const scoped = await db.prepare(`SELECT c.id FROM customers c WHERE c.id=? AND ${STAFF_CUSTOMER_SCOPE_SQL}`).bind(id, editorSession.staffId).first();
    if (!scoped) throw new Response("Customer not found", { status: 404 });
  }
  const current = await db.prepare("SELECT * FROM customers WHERE id=?").bind(id).first<any>();
  if (!current) throw new Response("Customer not found", { status: 404 });
  Object.assign(current,await readCustomerReleaseFields(db,id));
  let permanent;try{permanent=await discountInput(env,editorSession,form,current);}catch(e){if(e instanceof Response)throw e;return {error:(e as Error).message};}
  if(permanent&&form.get("discount_previous")!==JSON.stringify(permanentDiscountFields.map(k=>current[k])))return {error:"Permanent discount settings changed. Reload before saving."};
  const previousVat=permanent?.vat?await readVatOverride(db,id):null;
  if(previousVat&&form.get("vat_previous")!==JSON.stringify(previousVat))return {error:"VAT settings changed. Reload before saving."};
  const vatChanged=!!(permanent?.vat&&previousVat&&(permanent.vat.rate!==previousVat.rate||permanent.vat.mode!==previousVat.mode));
  const discountChanged=!!permanent&&(vatChanged||permanentDiscountFields.some(k=>String(permanent!.rule[k])!==String(current[k])));
  const discountGuard=discountCustomerGuard(editorSession);
  if(discountChanged&&!await db.prepare("SELECT c.id FROM customers c WHERE c.id=? AND "+discountGuard.sql).bind(id,...discountGuard.args).first())throw new Response("Customer not found",{status:404});
  // Reuse the Add route's existing, authorized configuration actions. Only
  // these two explicit configuration intents can be delegated; never creation.
  if(form.get("intent")==="entry-layout"||form.get("intent")==="quick-add-location"){
    const headers=new Headers(request.headers);
    headers.delete("content-type");
    headers.delete("content-length");
    const configurationRequest=new Request(request.url,{method:"POST",headers,body:form});
    const response=await addCustomerAction({context,params,request:configurationRequest} as ActionFunctionArgs);
    if(form.get("intent")==="quick-add-location"&&response instanceof Response&&response.status>=300&&response.status<400){
      // The creation form redirects back to itself; on edit, stay on the
      // existing customer and let the fetcher revalidate the location options.
      const destination=response.headers.get("Location");
      if(destination&&new URL(destination,request.url).pathname==="/customers/new")return Response.json({saved:true});
    }
    return response;
  }
  if(form.get("intent")==="extra-values") {
    const config=await readEntryLayout(db);
    await attachEntryValues(db,current);
    const previous=String(current.custom_form_data??"{}");
    if(form.get("previous")!==previous) return {error:"Another user edited these fields. Reload before saving."};
    const next:Record<string,string>=JSON.parse(previous);
    for(const [key,value] of form.entries()) {
      if(!key.startsWith("custom_")) continue;
      const f=config.fields.find(f=>f.id===key && !f.hidden && f.kind!=="standard");
      if(!f || typeof value!=="string") return {error:"Field settings changed. Reload before saving."};
      const text=value.trim(),error=customValueError(f,text);
      if(error) return {error:f.label+" · "+error};
      if(text) next[key]=text; else delete next[key];
    }
    const result=await entryValueTable(db)==="customer_entry_values"?await db.prepare("INSERT INTO customer_entry_values(id,custom_form_data) SELECT ?,? WHERE COALESCE((SELECT custom_form_data FROM customer_entry_values WHERE id=?),? )=? AND (SELECT revision FROM customer_entry_layout WHERE id=1)=? ON CONFLICT(id) DO UPDATE SET custom_form_data=excluded.custom_form_data").bind(id,JSON.stringify(next),id,"{}",previous,config.revision).run():await db.prepare("UPDATE customers SET custom_form_data=?,updated_at=datetime('now') WHERE id=? AND custom_form_data=? AND (SELECT revision FROM customer_entry_layout WHERE id=1)=?").bind(JSON.stringify(next),id,previous,config.revision).run();
    return result.meta.changes?{extraSaved:true}:{error:"The customer or form settings changed. Reload before saving."};
  }
  const parity=form.get("intent")==="entry-parity";
  const parityLayout=parity?await readEntryLayout(db):null;
  if(parityLayout && Number(form.get("entry_revision"))!==parityLayout.revision)return {error:"Form settings changed. Reload before saving."};
  const visible=(key:string)=>!parityLayout || parityLayout.fields.some(f=>f.id===key&&!f.hidden);
  // Hidden or edit-only fields that were not submitted retain their current value.
  const input: Record<string,string> = {};
  for (const key of editable) {
    const hidden=parityLayout?.fields.some(f=>f.id===key&&f.hidden);
    input[key] = String((hidden?current[key]:form.get(key)) ?? (parity?current[key]??"":"")).trim();
  }
  if(parity&&form.has("client_lifecycle")&&!visible("billing_status"))return {field:"billing_status",error:"Client status is hidden in the current form."};
  const unifiedLifecycle=parity&&form.has("client_lifecycle")&&visible("billing_status");
  const previousLifecycle=lifecyclePair(current);
  const rawChoice=unifiedLifecycle?String(form.get("client_lifecycle")||""):"";
  const lifecycleChoice=rawChoice?clientLifecycle(rawChoice):null;
  if(rawChoice&&!lifecycleChoice)return {field:"billing_status",error:"Select a valid client status."};
  if(lifecycleChoice&&displayedLifecycle(previousLifecycle)==="left"&&!["left","active"].includes(lifecycleChoice))
    return {field:"billing_status",error:"Restore the Left client to Active before selecting another status."};
  if(unifiedLifecycle){
    if(lifecycleChoice&&form.get("client_lifecycle_previous")!==lifecycleSnapshot(previousLifecycle))return {field:"billing_status",error:"Client status changed. Reload before saving."};
    Object.assign(input,lifecycleChoice?lifecycleTransition(lifecycleChoice,previousLifecycle):previousLifecycle);
  }
  // BEGIN owner-freeze: customer-zone-submission
  const locationSubmitted=(key:"zone"|"sub_zone"|"box_id")=>visible(key)&&form.has(key);
  if(!locationSubmitted("box_id"))input.box_id=String(current.box_id??"");
  // END owner-freeze: customer-zone-submission
  const basePolicy=await networkPolicy(db,{form,packageId:Number(input.package_id)});
  const policy=basePolicy?configuredProtocols(basePolicy,(await db.prepare(choicesSql).all<{category:string;name:string;code:string;status:string}>()).results):null;
  const routerField = policy?null:form.get("mikrotik_router_id");
  let nextRouterId:number|null=current.mikrotik_router_id==null?null:Number(current.mikrotik_router_id);
  if(routerField!==null){
    if(!hasPermission(editorSession,"network.mikrotik.manage"))return {error:"MikroTik management permission is required to change a client's Router mapping."};
    const raw=String(routerField).trim();
    if(raw){
      const idValue=Number(raw);
      if(!Number.isSafeInteger(idValue)||idValue<=0)return {error:"Invalid MikroTik Router ID."};
      const admin=editorSession.role==="admin"||editorSession.role==="super_admin";
      const valid=await db.prepare(`SELECT id FROM erp_mikrotik_routers r WHERE r.id=? AND r.is_active=1
        AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id)))`)
        .bind(idValue,admin?1:0,editorSession.staffId).first();
      if(!valid)return {error:"Selected MikroTik Router is inactive or outside your Branch/POP scope."};
      nextRouterId=idValue;
    }else nextRouterId=null;
  }

  let binding:AppliedNetwork|undefined;
  if(policy){
    Object.assign(current,await readNetworkProfile(db,id));
    const unchanged=["username","client_code","status","billing_status","connection_date","expire_date","client_profile","client_type","connection_type"].every(key=>input[key]===String(current[key]??"").trim())&&!String(form.get("pppoe_secret")??"").trim();
    try{binding=resolveExistingPackageNetwork(policy,await networkInventory(db,editorSession),Number(input.package_id),networkFormInput(form),{packageId:current.package_id,unchanged,network:current});}catch(e){return {error:(e as Error).message};}
    nextRouterId=binding.mikrotik_router_id;
    for(const key of ["protocol_type","mikrotik_profile","server_name"] as const)input[key]=binding[key]??"";
  }
  if(!form.has("billing_start_month")) input.billing_start_month=String(current.billing_start_month ?? "");
  const staffPicker=await staffPickerOptions(db,editorSession);
  const identityEdits:Partial<Record<StaffAssignmentField,StaffAssignment>>={};
  const preserved=new Set<StaffAssignmentField>();
  for(const field of staffAssignmentFields){
    const names=form.getAll(field).map(value=>String(value).trim()).filter(Boolean);
    const ids=form.getAll(field+"_staff_id").map(String);
    const mode=form.get(field+"_mode");
    const oldNames=selectedStaffNames(current[field]);
    const same=JSON.stringify(oldNames.slice().sort())===JSON.stringify([...new Set(names)].sort());
    if(parity&&!visible(field)||staffPicker.schema==="ready"&&mode==="preserve"||mode===null&&same){
      preserved.add(field);input[field]=String(current[field]??"");continue;
    }
    if(staffPicker.schema==="ready"){
      if(mode!=="replace"||form.get(field+"_previous")!==await assignmentSnapshot(current[field],current[field+"_staff_ids"]))return {error:"Employee assignment changed. Reload before saving."};
      try{const assignment=resolveStaffAssignment(names,ids,staffPicker.identities??[],true);
        identityEdits[field]=assignment;input[field]=assignment.names;
      }catch(e){return {error:(e as Error).message};}
    }else{
      if(staffPicker.schema==="partial"||ids.length||mode!==null)return {error:"Employee identity settings changed. Reload before saving."};
      const unique=[...new Set(names)];
      if(unique.length>10||unique.join("; ").length>150)return {error:"Select no more than 10 staff members for each assignment."};
      if(unique.some(name=>!staffPicker.names.includes(name)))return {error:"Select only active authorized employees."};
      input[field]=unique.join("; ");
    }
  }
  const assignedNames=selectedStaffNames(input.assigned_to);
  if (input.connected_by.length > 150 || input.assigned_to.length > 150) return { error: "The combined employee assignments are too long. Select fewer staff members." };
  if (form.get("same_as_present") === "1" && visible("permanent_address")) input.permanent_address = input.present_address;
  const rawLatitude = visible("location")?String(form.get("latitude") ?? "").trim():"";
  const rawLongitude = visible("location")?String(form.get("longitude") ?? "").trim():"";
  const latitude = rawLatitude ? Number(rawLatitude) : (current.latitude ?? null);
  const longitude = rawLongitude ? Number(rawLongitude) : (current.longitude ?? null);
  if ((rawLatitude && !rawLongitude) || (!rawLatitude && rawLongitude)) return { error: "Enter both map coordinates, or leave both unchanged." };
  if (latitude !== null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)) return { error: "Latitude must be between -90 and 90." };
  if (longitude !== null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180)) return { error: "Longitude must be between -180 and 180." };
  if (!parity && (!input.name || !input.phone || !input.client_code || !input.username || !input.package_id || !input.client_profile || !input.client_type || !input.billing_status || !input.connection_date || !input.expire_date || !input.assigned_to)) return { error: "সব * চিহ্নিত ঘর পূরণ করুন। Customer Name, Phone, Customer Code, Username/IP, Package, Profile, Client Type, Billing Status, Joining Date, Expire Date এবং Assign To আবশ্যক।" };
  if (input.client_code.length > 60 || input.username.length > 100) return { error: "Customer Code or PPPoE Username is too long." };
  if (!parity && !assignedNames.length) return { error: "Select at least one active employee for Assign To." };
  if(parityLayout){
    const conditions=Object.fromEntries(conditionSources.map(key=>[key,input[key]||""]));
    for(const spec of parityLayout.fields){
      if(spec.hidden||(binding&&replacedNetworkFields.includes(spec.id))||!entryRequired(spec,conditions))continue;
      if(spec.kind!=="standard"){
        if(!String(form.get(spec.id)||"").trim())return {error:spec.label+" is required."};
      }else if((editable as readonly string[]).includes(spec.id)&&!input[spec.id]){
        // Historical incomplete records may be saved without fabricating new data;
        // a previously populated required field cannot be deliberately cleared.
        if(current[spec.id]||["name","package_id","client_code"].includes(spec.id))return {error:spec.label+" is required."};
      }
    }
  }
  for (const key of ["connection_date","expire_date","date_of_birth","purchase_date"]) if (input[key] && !/^\d{4}-\d{2}-\d{2}$/.test(input[key])) return { error: "Invalid " + key.replaceAll("_"," ") + "." };
  if (input.billing_start_month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.billing_start_month)) return { error: "Invalid billing start month." };
  if (input.billing_day && (!/^\d{1,2}$/.test(input.billing_day) || Number(input.billing_day) < 1 || Number(input.billing_day) > 31)) return { error: "Billing day must be between 1 and 31." };
  if (input.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) return { error: "Invalid email address." };
  if (!["active","inactive","left","blocked"].includes(input.status) && (!parity||input.status!==String(current.status??""))) return { error: "Invalid customer status." };
  const invalidOption=await invalidConfiguration(db,input,current);
  if(invalidOption)return {error:"Select an active configured option for "+invalidOption.replaceAll("_"," ")+"."};

  const duplicateCode = await db.prepare("SELECT id FROM customers WHERE lower(client_code)=lower(?) AND id<>? LIMIT 1").bind(input.client_code,id).first();
  if (input.client_code && duplicateCode) return { error: "Customer Code already exists." };
  const duplicatePppoe = input.username ? await db.prepare("SELECT id FROM customers WHERE lower(trim(username))=lower(trim(?)) AND id<>? LIMIT 1").bind(input.username,id).first() : null;
  if (duplicatePppoe) return { error: "PPPoE Username already exists." };
  const codeMatchesPppoe = await db.prepare("SELECT id FROM customers WHERE lower(trim(username))=lower(trim(?)) AND id<>? LIMIT 1").bind(input.client_code,id).first();
  if (codeMatchesPppoe) return { error: "This Customer Code is already used as another customer's PPPoE Username." };
  const pppoeMatchesCode = input.username ? await db.prepare("SELECT id FROM customers WHERE lower(trim(client_code))=lower(trim(?)) AND id<>? LIMIT 1").bind(input.username,id).first() : null;
  if (pppoeMatchesCode) return { error: "This PPPoE Username is already used as another customer's Customer Code." };

  const nidNumber = visible("nid_number")?String(form.get("nid_number") ?? "").trim():"";
  if (nidNumber.length > 40) return { error: "NID number must be 40 characters or fewer." };
  let encryptedNid: string | null = null;
  if (nidNumber) {
    try { encryptedNid = await encryptNid(nidNumber, env.NID_ENCRYPTION_KEY); }
    catch (error) { return { error: error instanceof Error ? error.message : "Could not encrypt NID." }; }
  }

  const secret = visible("pppoe_secret")?String(form.get("pppoe_secret") ?? "").trim():"";
  if (secret.length > 256) return { error: "PPPoE Secret must be 256 characters or fewer." };
  let encryptedSecret: string | null = null;
  if (secret) {
    const key = (context.cloudflare.env as Env & { PPPOE_ENCRYPTION_KEY?: string }).PPPOE_ENCRYPTION_KEY;
    try {
      const sameExistingSecret = current.pppoe_secret_ciphertext
        ? (await decryptPppoeSecret(current.pppoe_secret_ciphertext,key))===secret : false;
      if(!sameExistingSecret)encryptedSecret = await encryptPppoeSecret(secret,key);
    }
    catch (error) { return { error: error instanceof Error ? error.message : "Could not validate or encrypt PPPoE Secret." }; }
  }

  const packageId = input.package_id ? Number(input.package_id) : null;
  if (packageId !== null && (!Number.isSafeInteger(packageId) || packageId <= 0)) return { error: "Invalid package." };
  if(permanent?.vat&&permanent.rule.vat_enabled&&(current.vat_enabled!==1||vatChanged||Number(current.package_id)!==packageId)&&!await hasVatRate(db,packageId,permanent.vat))return {error:"Configure a VAT rate before applying VAT."};
  if(routerField!==null||binding){
    const mappedDevices=await db.prepare("SELECT DISTINCT router_id FROM customer_network_devices WHERE customer_id=? AND router_id IS NOT NULL AND status!='retired' LIMIT 2")
      .bind(id).all<{router_id:number}>();
    if((mappedDevices.results||[]).length>1)return {error:"This client has conflicting device router mappings. Resolve them before changing its MikroTik Router."};
    const packageRouter=packageId ? await db.prepare("SELECT mikrotik_router_id FROM packages WHERE id=?").bind(packageId).first<{mikrotik_router_id:number|null}>() : null;
    const effectiveRouter=nextRouterId||packageRouter?.mikrotik_router_id||null;
    const deviceRouter=mappedDevices.results?.[0]?.router_id||null;
    if(deviceRouter&&effectiveRouter&&Number(deviceRouter)!==Number(effectiveRouter))
      return {error:"Selected router conflicts with this client's connected-device router. Fix the device mapping first; no router command was sent."};
  }
  const submittedMonthlyBill = String((parity&&!visible("monthly_bill_override")?current.monthly_bill:form.get("monthly_bill")) ?? (parity?current.monthly_bill??0:"")).trim();
  const manualMonthlyBill = submittedMonthlyBill !== "" ? Number(submittedMonthlyBill) : Number.NaN;
  if (!Number.isFinite(manualMonthlyBill) || manualMonthlyBill < 0 || manualMonthlyBill > 10000000) return { error: "Monthly Bill must be a valid amount between 0 and 10,000,000." };
  let monthlyBill = Number(current.monthly_bill || 0);
  if (packageId !== null) {
    const pkg = await customerPackageQuote(db,packageId,nextRouterId);
    if (!pkg) return { error: "Selected package is unavailable." };
    const packageChanged = Number(current.package_id || 0) !== packageId;
    monthlyBill = packageChanged && manualMonthlyBill === Number(current.monthly_bill || 0) ? Number(pkg.price || 0) : manualMonthlyBill;
  } else {
    monthlyBill = manualMonthlyBill;
  }
  const priceOverride=form.get("price_override")==="1";
  if(input.status!=="left"&&(monthlyBill!==Number(current.monthly_bill||0)||Number(current.package_id||0)!==Number(packageId||0)||Number(current.mikrotik_router_id||0)!==Number(nextRouterId||0)||discountChanged)){
    const locked=await priceLockError(db,editorSession,{packageId,routerId:nextRouterId,amount:netMonthlyBill(monthlyBill,permanent?.rule??current)},priceOverride);
    if(locked)return {error:locked,priceLock:editorSession.role==="super_admin"};
  }

// BEGIN owner-freeze: customer-zone-validation
  const boxId = input.box_id ? Number(input.box_id) : null;
  if (boxId !== null && (!Number.isSafeInteger(boxId) || boxId <= 0)) return { error: "Invalid Box." };
  let validBox:{id:number;zone_id:number;sub_zone_id:number}|null=null;
  if (boxId !== null) {
    validBox = await db.prepare("SELECT b.id,sz.id AS sub_zone_id,z.id AS zone_id FROM config_options b JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' AND sz.status='active' JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' AND z.status='active' WHERE b.id=? AND b.category='box' AND b.status='active'").bind(boxId).first();
    if (!validBox) return { error: "Selected Box is unavailable." };
  }
  const previousLocation=locationSubmitted("zone")||locationSubmitted("sub_zone")||locationSubmitted("box_id")?await readCustomerLocation(db,id,current.box_id):null;
  let nextLocation:CustomerLocationSelection|null=null;
  if(previousLocation){
    const suppliedId=(key:"zone"|"sub_zone",previous:number|null)=>{
      if(!locationSubmitted(key))return previous;
      const raw=String(form.get(key)??"").trim();return raw===""?null:locationOptionId(raw)??NaN;
    };
    const zoneId=suppliedId("zone",previousLocation.zone_id),subZoneId=suppliedId("sub_zone",previousLocation.sub_zone_id);
    if(zoneId!==null&&!Number.isSafeInteger(zoneId))return {error:"Invalid Zone."};
    if(subZoneId!==null&&!Number.isSafeInteger(subZoneId))return {error:"Invalid Sub Zone."};
    if(validBox){
      if((locationSubmitted("zone")&&zoneId!==validBox.zone_id)||(locationSubmitted("sub_zone")&&subZoneId!==validBox.sub_zone_id))return {error:"Selected Box does not belong to the selected Zone and Sub Zone."};
      nextLocation={zone_id:validBox.zone_id,sub_zone_id:validBox.sub_zone_id,box_id:boxId};
    }else{
      if(zoneId!==null&&!await db.prepare("SELECT id FROM config_options WHERE id=? AND category='zone' AND status='active'").bind(zoneId).first())return {error:"Selected Zone is unavailable."};
      if(subZoneId!==null&&(!zoneId||!await db.prepare("SELECT id FROM config_options WHERE id=? AND category='sub-zone' AND status='active' AND parent_id=?").bind(subZoneId,zoneId).first()))return {error:"Selected Sub Zone does not belong to the selected Zone."};
      nextLocation={zone_id:zoneId,sub_zone_id:subZoneId,box_id:null};
    }
    if(parityLayout){
      const conditions=Object.fromEntries(conditionSources.map(key=>[key,input[key]||""]));
      for(const [key,column] of [["zone","zone_id"],["sub_zone","sub_zone_id"]] as const){
        const spec=parityLayout.fields.find(field=>field.id===key);
        if(locationSubmitted(key)&&spec&&entryRequired(spec,conditions)&&previousLocation[column]&&!nextLocation[column])return {error:spec.label+" is required."};
      }
    }
  }
  const locationChanged=Boolean(previousLocation&&nextLocation&&(["zone_id","sub_zone_id","box_id"] as const).some(key=>previousLocation[key]!==nextLocation![key]));

// END owner-freeze: customer-zone-validation
  let nameBnUpdate: string | undefined;
  if (parityLayout && form.has("name_bn")) {
    const spec = parityLayout.fields.find(field => field.id === "name_bn");
    if (!spec || spec.hidden) {
      if (form.get("name_bn")) return {field:"name_bn",error:"The Bangla name field is hidden. Reload before saving."};
    } else {
      let nameBn: string;
      try { nameBn = normalizeCustomerBanglaName(form.get("name_bn")); }
      catch(error) { return {field:"name_bn",error:(error as Error).message}; }
      if (!nameBn && entryRequired(spec,Object.fromEntries(conditionSources.map(key=>[key,input[key]||""])))) {
        return {field:"name_bn",error:"Bangla name is required."};
      }
      if (nameBn !== await readCustomerBanglaName(db,id)) nameBnUpdate = nameBn;
    }
  }
  let trace;
  if(parityLayout){try{trace=await traceWrite(env,parityLayout,form,id)}catch(error){return {error:(error as Error).message}}}
  const customPatch:Record<string,string|null>={};
  let customTable:"customers"|"customer_entry_values"|null=null;
  if(parityLayout){
    await attachEntryValues(db,current);
    const previous:Record<string,string>=JSON.parse(current.custom_form_data||"{}");
    for(const [key,value] of form.entries()){
      if(!key.startsWith("custom_"))continue;
      const spec=parityLayout.fields.find(f=>f.id===key&&!f.hidden&&f.kind!=="standard");
      if(!spec||typeof value!=="string")return {error:"Custom field settings changed. Reload before saving."};
      const trimmed=value.trim(),error=customValueError(spec,trimmed);
      if(error)return {error:spec.label+" · "+error};
      if(trimmed!==(previous[key]||""))customPatch[key]=trimmed||null;
    }
    if(Object.keys(customPatch).length){
      customTable=await entryValueTable(db);
    }
  }

  if(parityLayout){
    const protectedFields:Record<string,string>={customer_photo:"customer_photo",registration_form_photo:"registration_form_photo",nid_photo:"nid_photo",nid_back_photo:"nid_back_photo",kyc_document_image:"ekyc"};
    for(const [name,key] of Object.entries(protectedFields)){
      const value=form.get(name);
      if(!visible(key)&&value instanceof File&&value.size>0)return {error:"A hidden document field cannot be updated."};
    }
  }
  let studioWrites:D1PreparedStatement[]=[];
  let publishedChanges:Awaited<ReturnType<typeof captureCustomerEditFields>>=[];
  if(parity){
    try{studioWrites=await studioWritesFor(env,"customer",editorSession.staffId,form,{sql:"SELECT ?",args:[id]},id);publishedChanges=await captureCustomerEditFields(db,id,form);}
    catch(error){return {error:error instanceof Error?error.message:"Published fields could not be validated."};}
  }
  const bucket = env.CUSTOMER_DOCUMENTS;
  const kycFile=form.get("kyc_document_image");
  const hasKycImage=kycFile instanceof File&&kycFile.size>0;
  const kycKind=String(form.get("kyc_document_type")||"");
  let kycNumberCiphertext:string|null=null;
  let newKycObjectKey:string|null=null;
  const standardKycTypes=new Set(["nid_smart","nid_old","birth_certificate","passport","driving_license"]);
  const extendedKycTypes=new Set(["student_id","trade_license","tin_certificate"]);
  const usesExtendedKycTable=extendedKycTypes.has(kycKind);
  const kycTable=usesExtendedKycTable?"customer_kyc_extended_documents":"customer_kyc_documents";
  const allowedKycTypes=new Set([...standardKycTypes,...extendedKycTypes]);
  if(hasKycImage){
    if(!allowedKycTypes.has(kycKind))return {error:"Select a valid KYC document type."};
    if(!bucket)return {error:"Private KYC document storage is not configured."};
    if(kycFile.type!=="image/webp"||kycFile.size>102400)return {error:"KYC document must be a compressed WebP no larger than 100 KB."};
    try{await db.prepare(`SELECT id FROM ${kycTable} LIMIT 0`).all();}
    catch{return {error:"KYC storage is not installed; existing customer information is unchanged."};}
    const rawKycNumber=kycKind.startsWith("nid_")?nidNumber:String(form.get("kyc_document_number")||"").trim();
    if(rawKycNumber.length>40)return {error:"Document number must be 40 characters or fewer."};
    if(rawKycNumber){
      try{kycNumberCiphertext=await encryptNid(rawKycNumber,env.NID_ENCRYPTION_KEY);}
      catch{return {error:"Could not encrypt the KYC document number; no customer changes were saved."};}
    }
  }
  const documentUploads = [
    { field: "customer_photo", column: "customer_photo_key", kind: "photo" },
    { field: "nid_photo", column: "nid_photo_key", kind: "nid" },
    { field: "registration_form_photo", column: "registration_form_photo_key", kind: "registration" }
  ];
  const nidBackFile = form.get("nid_back_photo");
  const hasNidBackImage = nidBackFile instanceof File && nidBackFile.size > 0;
  let newNidBackObjectKey: string | null = null;
  let previousNidBack: Awaited<ReturnType<typeof getLatestNidBackDocument>> = null;
  // Validate every selected image before uploading the first one. An invalid
  // back must not leave a newly uploaded front or change existing documents.
  try {
    await validateCustomerImageUploads([...documentUploads.map(item => form.get(item.field)), nidBackFile]);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Invalid customer image." };
  }
  const hasGeneralImages = documentUploads.some(item => { const file = form.get(item.field); return file instanceof File && file.size > 0; });
  if ((hasGeneralImages || hasNidBackImage) && !bucket) return { error: "Customer document storage is not configured. Please contact the system administrator." };
  try {
    if (hasNidBackImage) previousNidBack = await getLatestNidBackDocument(db, id);
    else if (documentUploads.some(item => { const file = form.get(item.field); return file instanceof File && file.size > 0 && current[item.column]; })) {
      await db.prepare("SELECT id FROM customer_document_history LIMIT 0").all();
    }
  } catch {
    return { error: "Document history storage is unavailable; no customer changes were saved." };
  }
  const newDocumentKeys: string[] = [];
  const documentChanges: Record<string,string> = {};
  for (const item of documentUploads) {
    const file = form.get(item.field);
    if (!(file instanceof File) || file.size === 0) continue;
    const key = `customers/${id}/${crypto.randomUUID()}-${item.kind}`;
    try {
      await bucket!.put(key, file.stream(), { httpMetadata: { contentType: file.type, cacheControl: "private, no-store" } });
      newDocumentKeys.push(key);
      documentChanges[item.column] = key;
    } catch {
      await Promise.all(newDocumentKeys.map(k => bucket!.delete(k).catch(() => undefined)));
      return { error: "Could not upload customer document. Please try again." };
    }
  }

  if (hasNidBackImage && nidBackFile instanceof File) {
    const key = `customers/${id}/${crypto.randomUUID()}-nid-back`;
    try {
      await bucket!.put(key, nidBackFile.stream(), { httpMetadata: { contentType: nidBackFile.type, cacheControl: "private, no-store" } });
      newNidBackObjectKey = key;
      newDocumentKeys.push(key);
    } catch {
      await Promise.all(newDocumentKeys.map(k => bucket!.delete(k).catch(() => undefined)));
      return { error: "Could not upload NID back. Existing customer documents remain unchanged." };
    }
  }

  if(hasKycImage){
    const key=`customers/kyc/${crypto.randomUUID()}-${kycKind}.webp`;
    try{
      await bucket!.put(key,kycFile.stream(),{httpMetadata:{contentType:"image/webp",cacheControl:"private, no-store"}});
      newKycObjectKey=key;
      newDocumentKeys.push(key);
    }catch{
      await Promise.all(newDocumentKeys.map(k=>bucket!.delete(k).catch(()=>undefined)));
      return {error:"Could not save private KYC image. Existing customer documents remain unchanged."};
    }
  }
  const changes: Record<string,{from:unknown,to:unknown}> = {};
  // BEGIN owner-freeze: customer-zone-change
  if(locationChanged)changes.location={from:previousLocation,to:nextLocation};
  // END owner-freeze: customer-zone-change
  if(binding)for(const key of ["pppoe_server","ip_pool"] as const){
    const previous=current[key]??null;
    if(previous!==binding[key])changes[key]={from:previous,to:binding[key]};
  }
  if(trace)changes.fiber_trace={from:"previous",to:"updated"};
  if(customTable)changes.custom_form_data={from:"[existing custom values]",to:"[updated custom values]"};
  if(nameBnUpdate!==undefined)changes.name_bn={from:"[previous value]",to:nameBnUpdate?"[updated value]":null};
  if(publishedChanges.length)changes.published_fields={from:"[existing custom values]",to:"[updated custom values]"};
  const profileValue = (key: (typeof editable)[number]) => {
    // Import stores an unknown phone as empty text in the NOT NULL customers.phone column.
    if (key === "phone") return input.phone;
    if (key === "package_id" || key === "box_id" || key === "billing_day") return input[key] ? Number(input[key]) : null;
    return input[key] || null;
  };
  for (const key of editable) {
    const next = profileValue(key);
    const old = current[key] ?? null;
    if (String(old ?? "") !== String(next ?? "")) changes[key] = { from: old, to: next };
  }
  if (String(current.monthly_bill ?? 0) !== String(monthlyBill)) changes.monthly_bill = { from: Number(current.monthly_bill || 0), to: monthlyBill };
  if(priceOverride&&changes.monthly_bill)changes.price_lock_override={from:false,to:true};
  if(Number(current.mikrotik_router_id||0)!==Number(nextRouterId||0))
    changes.mikrotik_router_id={from:current.mikrotik_router_id??null,to:nextRouterId};
  if (String(current.latitude ?? "") !== String(latitude ?? "")) changes.latitude = { from: current.latitude ?? null, to: latitude };
  if (String(current.longitude ?? "") !== String(longitude ?? "")) changes.longitude = { from: current.longitude ?? null, to: longitude };
  if (encryptedNid) changes.nid_number = { from: current.nid_number_ciphertext ? "[encrypted value]" : null, to: "[updated encrypted value]" };
  for (const column of Object.keys(documentChanges)) changes[column] = { from: current[column] ? "[existing file]" : null, to: "[new file uploaded]" };
  if (newNidBackObjectKey) changes.nid_back_photo = { from: previousNidBack ? "[previous private image retained]" : null, to: "[new private back image uploaded]" };
  if(hasKycImage)changes.kyc_document={from:null,to:"[new private document added]"};
  const nextVip = parity&&!visible("is_vip")?Number(current.is_vip||0):(form.get("is_vip") === "1" ? 1 : 0);
  if (Number(current.is_vip || 0) !== nextVip) changes.is_vip = { from: Number(current.is_vip || 0), to: nextVip };
  for(const field of staffAssignmentFields){const assignment=identityEdits[field];if(assignment&&assignmentIds(assignment)!==current[field+"_staff_ids"])changes[field+"_staff_identity"]={from:"[previous assignment]",to:assignment.members.map(member=>member.id)};}
  if (!discountChanged && Object.keys(changes).length === 0 && !encryptedSecret && !encryptedNid && !hasKycImage) return redirect(`/customers/${id}`);

  const profileColumns = editable.filter((key) => !["package_id","box_id"].includes(key)&&!preserved.has(key as StaffAssignmentField)&&!(unifiedLifecycle&&!lifecycleChoice&&["status","billing_status"].includes(key)));
  const guardedStatus=unifiedLifecycle&&!!lifecycleChoice;
  const wasActive=String(current.status??"").toLowerCase()==="active"&&String(current.billing_status??"").toLowerCase()==="active";
  const staysActive=String(input.status??"").toLowerCase()==="active"&&String(input.billing_status??"").toLowerCase()==="active";
  const extendsExpiry=!!input.expire_date&&input.expire_date>String(current.expire_date??"");
  const debitReady=wasActive&&staysActive&&extendsExpiry&&!!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='wallet_service_debit_request'").first();
  const guardedRenewal=debitReady;
  const profileValues = profileColumns.flatMap(key=>guardedStatus&&key==="status"
    ?[current.status??null,current.billing_status??null,profileValue(key)]:guardedRenewal&&key==="expire_date"
     ?[current.expire_date??null,profileValue(key)]:[profileValue(key)]);
  const assignments = profileColumns.map(key=>guardedStatus&&key==="status"
    ?"status=CASE WHEN status IS ? AND billing_status IS ? THEN ? ELSE json('client lifecycle changed') END":
    guardedRenewal&&key==="expire_date"?"expire_date=CASE WHEN NOT EXISTS(SELECT 1 FROM wallet_service_debit_policy WHERE enabled=1) OR expire_date IS ? THEN ? ELSE json('client expiry changed') END":`${key}=?`).join(",");
  const identityColumns:string[]=[],identityArgs:(string|number|null)[]=[];
  for(const field of staffAssignmentFields){
    const assignment=identityEdits[field];if(!assignment)continue;
    const column=field+"_staff_ids",guard=staffAssignmentGuard(editorSession,assignment);
    identityColumns.push(`${column}=CASE WHEN (SELECT ${field} FROM customers WHERE id=customer_release_fields.customer_id) IS ? AND ${column} IS ? AND EXISTS(SELECT 1 FROM customers c WHERE c.id=customer_release_fields.customer_id AND ((?=1 AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?)) OR ${STAFF_CUSTOMER_SCOPE_SQL})) AND ${guard.sql} THEN ? ELSE json('invalid staff assignment') END`);
    identityArgs.push(current[field]??null,current[column]??null,["admin","super_admin"].includes(editorSession.role)?1:0,editorSession.staffId,editorSession.staffId,...guard.args,assignmentIds(assignment));
  }
  let leftStaffId:number|null=null;
  if(current.status!=="left"&&input.status==="left"){
    const options=await customerConnectorOptions(db,editorSession);
    const firstId=identityEdits.assigned_to?identityEdits.assigned_to.members[0]?.id:parseCustomerStaffIds(current.assigned_to_staff_ids)?.[0];
    leftStaffId=firstId!==undefined?(options.find(option=>option.id===firstId)?.id??null):(options.find(option=>option.name===assignedNames[0]&&!option.ambiguous)?.id??null);
  }

  if(vatChanged)changes.vat_policy={from:previousVat,to:permanent!.vat};
  if(discountChanged)changes.permanent_discount={from:{type:current.discount_type,value:current.discount_value,vat_enabled:current.vat_enabled},to:{type:permanent!.rule.discount_type,value:permanent!.rule.discount_value,vat_enabled:permanent!.rule.vat_enabled}};
  const discountColumns=discountChanged?`discount_type=CASE WHEN EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)
    AND EXISTS(SELECT 1 FROM customers c WHERE c.id=customer_release_fields.customer_id AND ${discountGuard.sql})
    AND discount_type=? AND discount_value=? AND discount_note=? AND vat_enabled=? ${previousVat?"AND vat_rate_override IS ? AND vat_mode_override IS ?":""} THEN ? ELSE NULL END,
    discount_value=?,discount_note=?,vat_enabled=?${previousVat?",vat_rate_override=?,vat_mode_override=?":""}`:"";
  const discountUpdates=discountChanged?[permanent!.tenant,...discountGuard.args,...permanentDiscountFields.map(k=>current[k]),...(previousVat?[previousVat.rate,previousVat.mode]:[]),...permanentDiscountFields.map(k=>permanent!.rule[k]),...(previousVat&&permanent!.vat?[permanent!.vat.rate,permanent!.vat.mode]:[])]:[];
  const extensionUpdates=[...identityColumns,...(discountChanged?[discountColumns]:[])];
  const extensionWrites=extensionUpdates.length?[
    db.prepare(`INSERT INTO customer_release_fields(customer_id,tenant_id) VALUES(?,${releaseTenantSql}) ON CONFLICT(customer_id) DO UPDATE SET tenant_id=excluded.tenant_id`).bind(id),
    db.prepare(`UPDATE customer_release_fields SET ${extensionUpdates.join(",")} WHERE customer_id=? AND tenant_id=${releaseTenantSql}`).bind(...identityArgs,...discountUpdates,id),
  ]:[];
  try {
    await db.batch([
    ...extensionWrites,
    db.prepare(`UPDATE customers SET ${assignments},package_id=?,mikrotik_router_id=?,monthly_bill=?,box_id=?,latitude=?,longitude=?,nid_number=CASE WHEN ? IS NOT NULL THEN NULL ELSE nid_number END,nid_number_ciphertext=COALESCE(?,nid_number_ciphertext),pppoe_secret_ciphertext=COALESCE(?,pppoe_secret_ciphertext),customer_photo_key=COALESCE(?,customer_photo_key),nid_photo_key=COALESCE(?,nid_photo_key),registration_form_photo_key=COALESCE(?,registration_form_photo_key),is_vip=?,updated_at=datetime('now') WHERE id=?`)
      .bind(...profileValues,packageId,nextRouterId,monthlyBill,boxId,latitude,longitude,encryptedNid,encryptedNid,encryptedSecret,documentChanges.customer_photo_key ?? null,documentChanges.nid_photo_key ?? null,documentChanges.registration_form_photo_key ?? null,nextVip,id),
    // D1 commits the explicit staff renewal and wallet charge together.
    ...(guardedRenewal?[db.prepare(`INSERT INTO wallet_service_debit_request(customer_id,previous_expiry,actor_id)
      SELECT ?,coalesce(nullif(?,''),date('now','+6 hours')),? WHERE changes()=1`).bind(id,current.expire_date??null,editorSession.staffId)]:[]),
    ...(binding&&(changes.pppoe_server||changes.ip_pool)?[db.prepare(`INSERT INTO customer_network_profiles(customer_id,pppoe_server,ip_pool)
      VALUES(?,?,?) ON CONFLICT(customer_id) DO UPDATE SET pppoe_server=excluded.pppoe_server,
      ip_pool=excluded.ip_pool,updated_at=CURRENT_TIMESTAMP`).bind(String(id),binding.pppoe_server,binding.ip_pool)]:[]),
    ...(trace?[trace]:[]),
    ...(customTable==="customer_entry_values"?[db.prepare("INSERT INTO customer_entry_values(id,custom_form_data) VALUES(?,json_patch('{}',?)) ON CONFLICT(id) DO UPDATE SET custom_form_data=json_patch(COALESCE(customer_entry_values.custom_form_data,'{}'),?)").bind(id,JSON.stringify(customPatch),JSON.stringify(customPatch))]:customTable==="customers"?[db.prepare("UPDATE customers SET custom_form_data=json_patch(COALESCE(custom_form_data,'{}'),?) WHERE id=?").bind(JSON.stringify(customPatch),id)]:[]),
    ...(nameBnUpdate!==undefined?[writeCustomerBanglaName(db,id,nameBnUpdate)]:[]),
    ...fieldWrites(db,"customer",editorSession.staffId,publishedChanges,id),
    ...studioWrites,
    db.prepare("INSERT INTO customer_audit_logs (customer_id,action,changes_json) VALUES (?,'profile_updated',?)")
      .bind(id,JSON.stringify(changes)),
// BEGIN owner-freeze: customer-zone-commit
    ...(locationChanged?[db.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) VALUES(?,'location_updated',?)")
      .bind(id,JSON.stringify({...nextLocation,actor_staff_id:editorSession.staffId}))]:[]),
// END owner-freeze: customer-zone-commit
    ...(current.status !== "left" && input.status === "left" ? [db.prepare("INSERT INTO customer_left_history(customer_id,left_at,assigned_staff_id) SELECT ?,datetime('now'),? WHERE NOT EXISTS(SELECT 1 FROM customer_left_history h WHERE h.customer_id=? AND h.recovery_status='nonrecovered')").bind(id,leftStaffId,id)] : []),
    ...(current.status === "left" && input.status === "active" ? [db.prepare("UPDATE customer_left_history SET recovery_status='recovered',recovered_at=datetime('now'),recovered_by_staff_id=?,updated_at=datetime('now') WHERE customer_id=? AND recovery_status='nonrecovered'").bind(editorSession?.staffId ?? null,id)] : []),
    ...(encryptedSecret ? [db.prepare("INSERT INTO customer_secret_audit_logs (customer_id,action) VALUES (?,?)").bind(id,current.pppoe_secret_ciphertext ? "secret_changed" : "secret_set")] : []),
    ...(encryptedNid ? [db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind((await getStaffSession(env, request))?.staffId ?? null,"customer.nid.updated","customers","customer",String(id),JSON.stringify({updated:true}))] : []),
    // Preserve previous R2 files and their private references before switching current document.
    ...documentUploads.filter(item=>documentChanges[item.column]&&current[item.column]).map(item=>
      db.prepare("INSERT OR IGNORE INTO customer_document_history(customer_id,document_kind,object_key,replaced_by_staff_id) VALUES(?,?,?,?)")
       .bind(id,item.kind,String(current[item.column]),editorSession?.staffId??null)),
    ...(newNidBackObjectKey ? [
      nidBackHistoryStatement(db, id, newNidBackObjectKey, editorSession.staffId),
      db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(editorSession.staffId, "customer.nid.back.updated", "customers", "customer", String(id), JSON.stringify({ previous_retained: Boolean(previousNidBack), object_retained: true }))
    ] : []),
    ...(hasKycImage&&newKycObjectKey?[ 
      usesExtendedKycTable
        ? db.prepare("INSERT INTO customer_kyc_extended_documents(customer_id,document_type,object_key,content_type,size_bytes,document_number_ciphertext,reviewed_by_staff_id) VALUES(?,?,?,'image/webp',?,?,?)")
            .bind(id,kycKind,newKycObjectKey,kycFile.size,kycNumberCiphertext,editorSession.staffId)
        : db.prepare("INSERT INTO customer_kyc_documents(customer_id,document_type,object_key,content_type,size_bytes,document_number_ciphertext,reviewed_by_staff_id) VALUES(?,?,?,'image/webp',?,?,?)")
            .bind(id,kycKind,newKycObjectKey,kycFile.size,kycNumberCiphertext,editorSession.staffId),
      db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(editorSession.staffId,"customer.kyc.document.added","customers","customer",String(id),JSON.stringify({document_type:kycKind,size_bytes:kycFile.size,document_number_encrypted:Boolean(kycNumberCiphertext),object_retained:true}))
    ]:[])
    ]);
  } catch(error) {
    if(String(error).includes("wallet credit limit")||String(error).includes("wallet credit expired"))return {error:"Wallet balance or available credit is insufficient. Recharge the wallet before renewing."};
    if(String(error).includes("wallet service tariff or expiry"))return {error:"Review the package buy tariff, service expiry and wallet assignment before saving."};
    // A network error may arrive after D1 committed. Keep all new private
    // objects until the result is known; never delete a potentially saved NID.
    return { error: "Customer changes could not be confirmed. Reload the saved profile before retrying; existing documents have been kept." };
  }
  await committedSummaryChange(env,"CLIENT_UPDATED");
  // A saved PPPoE profile/package/username change must reach the actual RouterOS
  // secret. Previously the edit only updated D1 and never queued Router Agent sync.
  if (changes.mikrotik_profile || changes.package_id || changes.username ||
      changes.protocol_type || changes.mikrotik_router_id || encryptedSecret) {
    const mapped = await db.prepare(`SELECT
      COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AS router_id,
      c.protocol_type,r.connection_mode
      FROM customers c LEFT JOIN packages p ON p.id=c.package_id
      LEFT JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
      WHERE c.id=? AND c.archived_at IS NULL AND r.is_active=1`).bind(id).first<{
        router_id:number|null;protocol_type:string|null;connection_mode:string|null
      }>();
    if (mapped?.connection_mode === "router_agent" &&
        String(mapped.protocol_type || "").toLowerCase() === "pppoe" &&
        Number.isSafeInteger(Number(mapped.router_id)) && Number(mapped.router_id)>0) {
      try {
        await db.prepare("INSERT OR IGNORE INTO mikrotik_agent_commands(router_id,customer_id,operation,force_password,status) VALUES(?,?,'sync',?,'pending')")
          .bind(mapped.router_id,id,encryptedSecret?1:0).run();
        if (encryptedSecret) {
          await db.prepare("UPDATE mikrotik_agent_commands SET force_password=1 WHERE router_id=? AND customer_id=? AND status IN ('pending','claimed')")
            .bind(mapped.router_id,id).run();
        }
      } catch (error) {
        console.error("Client saved but MikroTik profile sync enqueue failed", {
          customerId:id, routerId:mapped.router_id, message:error instanceof Error?error.message:String(error)
        });
        return {error:"Client changes were saved, but PPPoE profile sync could not be queued. Check the Router Agent and retry."};
      }
    }
  }
  // Never delete prior customer / KYC documents. Old objects stay privately in R2,
  // with an append-only record in customer_document_history for auditable recovery.
  context.cloudflare.ctx?.waitUntil(import("../lib/onboarding-sync.server").then(({afterClientSave})=>afterClientSave(env,editorSession,request,id)).catch(()=>{}));
  return redirect(`/customers/${id}?tab=logs`);
}

const field: React.CSSProperties = { display:"grid",gap:6,fontSize:12,color:"#475569" };
const control: React.CSSProperties = { width:"100%",minWidth:0,boxSizing:"border-box",padding:"11px 13px",border:"1px solid #d8dce1",borderRadius:7,background:"#fff",fontSize:12,color:"#17233b",minHeight:38,outlineColor:"#2563eb" };
function CustomerMapPicker({label,initialLatitude,initialLongitude}:{label:string;initialLatitude:unknown;initialLongitude:unknown}) {
  const { t } = useUiLanguage();
  const mapElement = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const markerRef = useRef<any>(null);
  const gpsMarkerRef = useRef<any>(null);
  const [latitude, setLatitude] = useState(String(initialLatitude??""));
  const [longitude, setLongitude] = useState(String(initialLongitude??""));
  const [status, setStatus] = useState("সেভ করা গ্রাহকের অবস্থান দেখানো হচ্ছে; পরিবর্তনের জন্য ম্যাপে ট্যাপ করুন।");
  const [gpsPromptOpen, setGpsPromptOpen] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const w = window as any;
    const loadMap = async () => {
      if (!document.getElementById("leaflet-css")) {
        const link = document.createElement("link"); link.id = "leaflet-css"; link.rel = "stylesheet";
        link.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"; document.head.appendChild(link);
      }
      const ensureScript = () => new Promise<void>((resolve, reject) => {
        if (w.L) return resolve();
        const existing = document.getElementById("leaflet-js") as HTMLScriptElement | null;
        if (existing) { existing.addEventListener("load", () => resolve(), { once:true }); existing.addEventListener("error", () => reject(), { once:true }); return; }
        const script = document.createElement("script"); script.id = "leaflet-js"; script.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
        script.onload = () => resolve(); script.onerror = () => reject(); document.body.appendChild(script);
      });
      try {
        await ensureScript();
        if (cancelled || !mapElement.current || mapRef.current) return;
        const map = w.L.map(mapElement.current).setView([23.8103, 90.4125], 12);
        mapRef.current = map;
        w.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom:19, attribution:"&copy; OpenStreetMap contributors" }).addTo(map);
        const placePin = (lat:number, lng:number) => {
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
          if (!markerRef.current) markerRef.current = w.L.marker([lat,lng], {draggable:true}).addTo(map);
          else markerRef.current.setLatLng([lat,lng]);
          markerRef.current.off("dragend");
          markerRef.current.on("dragend", () => { const p=markerRef.current.getLatLng(); setLatitude(p.lat.toFixed(6)); setLongitude(p.lng.toFixed(6)); setStatus("অবস্থান নির্বাচন করা হয়েছে"); });
          setLatitude(lat.toFixed(6)); setLongitude(lng.toFixed(6)); setStatus("অবস্থান নির্বাচন করা হয়েছে");
        };
        map.on("click", (e:any) => placePin(e.latlng.lat,e.latlng.lng));
        (map as any).__placePin = placePin;
        if(initialLatitude!==null&&initialLatitude!==undefined&&initialLatitude!==""&&initialLongitude!==null&&initialLongitude!==undefined&&initialLongitude!==""){
          const lat=Number(initialLatitude),lng=Number(initialLongitude);
          if(Number.isFinite(lat)&&Number.isFinite(lng)&&Math.abs(lat)<=90&&Math.abs(lng)<=180){
            map.setView([lat,lng],16);
            markerRef.current=w.L.marker([lat,lng],{draggable:true}).addTo(map);
            markerRef.current.on("dragend",()=>{const p=markerRef.current.getLatLng();placePin(p.lat,p.lng);});
          }
        }
        setTimeout(() => map.invalidateSize(), 100);

      } catch { if (!cancelled) setStatus("ম্যাপ লোড হয়নি। ইন্টারনেট সংযোগ পরীক্ষা করুন।"); }
    };
    loadMap();
    return () => { cancelled = true; if (mapRef.current) { mapRef.current.remove(); mapRef.current = null; markerRef.current = null; } };
  }, []);
  const requestGps = () => {
    if (!window.isSecureContext) {
      setStatus("GPS ব্যবহারের জন্য HTTPS প্রয়োজন। নিরাপদ https:// ঠিকানা দিয়ে পেজটি খুলুন।");
      return;
    }
    if (!navigator.geolocation) {
      setStatus("এই ব্রাউজারে Location/GPS সুবিধা নেই। Chrome-এর Location permission ও ফোনের Location চালু করুন।");
      return;
    }
    setStatus("ব্রাউজারের Location permission চাইছি… Allow চাপুন।");
    navigator.geolocation.getCurrentPosition(pos => {
      const lat=pos.coords.latitude, lng=pos.coords.longitude;
      const map=mapRef.current;
      if (map) {
        map.setView([lat,lng],18);
        map.invalidateSize();
        const w = window as any;
        if (!gpsMarkerRef.current) {
          gpsMarkerRef.current = w.L.circleMarker([lat,lng], {radius:9,color:"#ffffff",weight:3,fillColor:"#941b81",fillOpacity:1}).addTo(map);
          gpsMarkerRef.current.bindTooltip("আপনার বর্তমান অবস্থান");
        } else gpsMarkerRef.current.setLatLng([lat,lng]);
        if ((map as any).__placePin) (map as any).__placePin(lat,lng);
        setStatus("GPS অবস্থান পাওয়া গেছে; গ্রাহকের Pin স্বয়ংক্রিয়ভাবে বসানো হয়েছে।");
      } else setStatus("GPS পাওয়া গেছে, কিন্তু ম্যাপ প্রস্তুত নয়। কয়েক সেকেন্ড পর আবার চেষ্টা করুন।");
    }, error => {
      if (error.code === 1) {
        setStatus("অনুমতি দেওয়া হয়নি। Chrome-এ এই সাইটের address bar-এর সাইট তথ্য → Permissions → Location → Allow করুন। Android Settings → Apps → Chrome → Permissions → Location-ও Allow দিন; এরপর পেজ Reload করে GPS চাপুন।");
      } else if (error.code === 2) {
        setStatus("ফোনের অবস্থান পাওয়া যাচ্ছে না। ফোনের Location চালু করুন, Precise location নির্বাচন করুন এবং বাইরে/জানালার কাছে গিয়ে আবার চেষ্টা করুন। চাইলে ম্যাপে হাতে Pin বসাতে পারবেন।");
      } else if (error.code === 3) {
        setStatus("GPS পেতে ৩০ সেকেন্ডেও সাড়া মেলেনি। ফোনের Location ও Precise location চালু রেখে আবার চেষ্টা করুন; অথবা ম্যাপে হাতে Pin বসান।");
      } else {
        setStatus("অবস্থান পাওয়া যায়নি। Chrome-এর Site settings এবং Android-এর App location permission পরীক্ষা করে আবার চেষ্টা করুন।");
      }
    }, {enableHighAccuracy:true,timeout:20000,maximumAge:0});
  };
  function syncCoordinates() {
    if(!latitude || !longitude) return;
    const lat=Number(latitude),lng=Number(longitude);
    if(Number.isFinite(lat) && Math.abs(lat)<=90 && Number.isFinite(lng) && Math.abs(lng)<=180) {
      mapRef.current?.setView([lat,lng],17);
      mapRef.current?.__placePin?.(lat,lng);
    }
  }
  const useMyLocation = () => setGpsPromptOpen(true);
  return <div className="full client-location-map" style={{gridColumn:"1/-1",display:"grid",gap:8}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap"}}>
      <strong style={{fontSize:12,color:"#334155"}}>{label}</strong>
      <button type="button" onClick={useMyLocation} aria-label="Use GPS location" title="Use GPS location" style={{border:"1px solid #2563eb",borderRadius:10,width:40,height:40,display:"grid",placeItems:"center",padding:0,background:"#eff6ff",color:"#1d4ed8",fontSize:22,cursor:"pointer"}}>📍</button>
    </div>
    <div ref={mapElement} className="client-map-surface" style={{height:200,width:"100%",borderRadius:12,border:"1px solid #cbd5e1",zIndex:0,background:"#e2e8f0"}} />
    {gpsPromptOpen && <div role="presentation" onClick={() => setGpsPromptOpen(false)} style={{position:"fixed",inset:0,zIndex:2000,background:"rgba(15,23,42,.62)",display:"flex",alignItems:"center",justifyContent:"center",padding:18}}>
      <section role="dialog" aria-modal="true" aria-labelledby="gps-permission-title" onClick={e => e.stopPropagation()} style={{width:"100%",maxWidth:420,background:"#fff",borderRadius:16,padding:20,boxShadow:"0 20px 60px rgba(0,0,0,.25)",color:"#243448"}}>
        <div style={{fontSize:28,textAlign:"center",marginBottom:8}}><svg aria-hidden="true" viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></svg></div>
        <h3 id="gps-permission-title" style={{fontSize:21,fontWeight:800,textAlign:"center",margin:"0 0 12px"}}>{t("Allow access to your current location")}</h3>
        <p style={{fontSize:15,fontWeight:600,lineHeight:1.75,color:"#334155",margin:"0 0 14px"}}>{t("To show your current location on the map, your browser needs permission. The browser will ask you to allow or block access.")}</p>
        <div style={{background:"#f1f5f9",borderRadius:10,padding:16,fontSize:15,fontWeight:700,lineHeight:1.9,color:"#1e293b",marginBottom:18}}>
          <div>{t("The website must use HTTPS for GPS access.")}</div>
          <div>{t("Turn on Location/GPS on your device.")}</div>
          <div>{t("Allow location access in your browser settings.")}</div>
        </div>
        <div style={{display:"flex",gap:9}}>
          <button type="button" onClick={() => setGpsPromptOpen(false)} style={{flex:1,padding:"14px 10px",border:"1px solid #cbd5e1",borderRadius:9,background:"#fff",color:"#334155",fontSize:14,fontWeight:700,minHeight:50}}>{t("Not now")}</button>
          <button type="button" onClick={() => { setGpsPromptOpen(false); requestGps(); }} style={{flex:1,padding:"14px 10px",border:0,borderRadius:9,background:"#21465e",color:"#fff",fontSize:16,fontWeight:800,minHeight:50,boxShadow:"0 2px 5px rgba(33,70,94,.25)"}}>{t("Allow & Continue")}</button>
        </div>
      </section>
    </div>}
    <div style={{fontSize:14,fontWeight:700,lineHeight:1.6,color:"#334155"}}>{status}{latitude && longitude ? " · "+latitude+", "+longitude : ""}</div>
    <div className="client-map-coordinates">
      <label className="client-form-field"><span className="jos-field-caption">{t("Map Latitude")}</span><input type="number" step="any" min="-90" max="90" name="latitude" value={latitude} required={!!longitude} style={control} onChange={e=>setLatitude(e.target.value)} onBlur={syncCoordinates}/></label>
      <label className="client-form-field"><span className="jos-field-caption">{t("Map Longitude")}</span><input type="number" step="any" min="-180" max="180" name="longitude" value={longitude} required={!!latitude} style={control} onChange={e=>setLongitude(e.target.value)} onBlur={syncCoordinates}/></label>
    </div>
  </div>;
}

function PppoeSecretField(){ return <label style={field}>PPPoE Secret / Password<input name="pppoe_secret" type="text" autoComplete="new-password" maxLength={256} placeholder="Enter new password; leave blank to keep current secret" style={control}/><small style={{color:"#64748b"}}>Password is visible while entering. Leave blank to retain the saved password.</small></label>; }
function Input({label,name,value,type="text",required=false,placeholder="",multiline=false,step,children}:any) {
  return <label className={type==="file"?"client-form-field client-file-field":"client-form-field"}><span className="jos-field-caption"><ClientFieldIcon field={name}/>{required?String(label).replace(/\s*\*$/,""):label}{required&&<em className="client-required" aria-hidden="true"> *</em>}<ClientQuickAddButton field={name}/></span>{children || (multiline
    ? <textarea name={name} defaultValue={value??""} placeholder={placeholder} rows={name==="special_note"?1:3} style={{...control,resize:"vertical",minHeight:name==="special_note"?36:76}}/>
    : <input style={control} name={name} type={type} step={step} min={name==="billing_day"?1:undefined} max={name==="billing_day"?31:undefined} defaultValue={value??""} required={required} placeholder={placeholder}/>)}
    {type==="file" && <small>JPG, PNG, WebP · Max 5 MB</small>}
    <CustomerFieldMessage name={name} value={required}/>
  </label>;
}

export default function EditCustomerPage() {
  const {t}=useUiLanguage();
  const {discountVatRates,discountInitial,vatControls,tools,studio,hasSavedNid,proposedBilling,places,policy,inventory,publishedSections,publishedValues,publishedRevision,entryLayout:layout,canManageLocations,canQuickConfigure,canManageFields,used,customer:c,packages,boxes,zones,subZones,staff,staffIdentities,staffAssignmentState,configOptions,routerOptions,selectedZoneId,selectedSubZoneId,hasPppoeSecret,canViewSensitiveDocuments,canViewKyc,kycDocuments,onboardingConsents,nidBackAvailable,nidBackUnavailable,canToggle,canInternet}=useLoaderData<typeof loader>();
  const result=useActionData<typeof action>();
  const locationFetcher=useFetcher<{saved?:boolean;error?:string}>();
  const [quickTarget,setQuickTarget]=useState("");
  const [quickZoneName,setQuickZoneName]=useState("");
  const [quickSubZoneName,setQuickSubZoneName]=useState("");
  const [quickBoxName,setQuickBoxName]=useState("");
  const [smartKycBusy,setKycBusy]=useState(false);
  const [nidFrontBusy,setNidFrontBusy]=useState(false);
  const [nidBackBusy,setNidBackBusy]=useState(false);
  const kycBusy=smartKycBusy||nidFrontBusy||nidBackBusy;
// BEGIN owner-freeze: customer-zone-draft
  const [locationDraft,setLocationDraft]=useState<{customerId:number;zone:string;subZone:string;box:string}|null>(null);
  const currentLocation=locationDraft?.customerId===Number(c.id)?locationDraft:null;
  const zoneId=currentLocation?.zone??String(selectedZoneId??"");
  const subZoneId=currentLocation?.subZone??String(selectedSubZoneId??"");
  const boxId=currentLocation?.box??String(c.box_id??"");
  useEffect(()=>{setLocationDraft(null)},[c.id]);
  const changeLocation=(zone:string,subZone:string,box:string)=>setLocationDraft({customerId:Number(c.id),zone,subZone,box});
  const filteredSubZones=(subZones as any[]).filter(x=>String(x.parent_id)===zoneId);
  const filteredBoxes=(boxes as any[]).filter(x=>String(x.sub_zone_id)===subZoneId);
// END owner-freeze: customer-zone-draft
  const editForm = useRef<HTMLFormElement>(null);
  // Keep inline location entry accessible even on engines without ::details-content.
  useEffect(() => {
    if (!canManageLocations) return;
    editForm.current?.querySelectorAll<HTMLDetailsElement>(".client-form-stack > details").forEach(detail => {
      detail.open = true;
      const heading = detail.querySelector("summary");
      if (heading) {
        heading.tabIndex = -1;
        heading.onclick = event => event.preventDefault();
      }
    });
  }, [canManageLocations, layout, c.id]);
  const [selectedPackageId,setSelectedPackageId]=useState(String(c.package_id??""));
  const [monthlyBill,setMonthlyBill]=useState(String(c.monthly_bill??0));
  const [protocol,setProtocol]=useState(String(c.protocol_type??""));
  const [presentAddress,setPresentAddress]=useState(String(c.present_address??""));
  const [permanentAddress,setPermanentAddress]=useState(String(c.permanent_address??""));
  const [sameAddress,setSameAddress]=useState(false);
  const [showPppoeSecret,setShowPppoeSecret]=useState(false);
  const [routerSearch,setRouterSearch]=useState("");
  const [conditionValues,setConditionValues]=useState<Record<string,string>>({status:String(c.status??""),billing_status:String(c.billing_status??""),client_type:String(c.client_type??""),connection_type:String(c.connection_type??"")});
  const condition={...conditionValues,protocol_type:protocol};
  const required=(id:string)=>{const spec=layout.fields.find(f=>f.id===id);return !!spec&&entryRequired(spec,condition);};
  const label=(id:string)=>{const text=layout.fields.find(f=>f.id===id)?.label||id;return id==="monthly_bill_override"&&text==="Monthly Bill"?t("Monthly Bill (৳)"):id==="username"&&protocol==="pppoe"&&text==="Username / IP"?"PPPoE Username":t(text);};
  const extraValues:Record<string,string>=JSON.parse(c.custom_form_data||"{}");
  const selectedPackage=(packages as any[]).find(p=>String(p.id)===selectedPackageId);
  const staffNames=(staff as any[]).map(p=>String(p.name));
  const choices=(category:string)=>(configOptions||[]).filter(r=>r.category===category&&r.status==="active").map(r=>({value:r.value,label:r.name}));
  const fieldNode=(id:string,type="text",multiline=false)=> <Input label={label(id)} name={id} value={c[id]} type={type} multiline={multiline} required={required(id)}/>;
  const configuredOptions=(category:string,current:unknown)=>{
    const options=choices(category),saved=String(current??"");
    return <>{saved&&!options.some(o=>o.value===saved)&&<option value={saved} hidden>{t("Keep saved value")}</option>}{options.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}</>;
  };
  const configuredSelect=(id:string,category:string)=><label className="client-form-field"><span className="jos-field-caption"><ClientFieldIcon field={id}/>{label(id)}{required(id)&&<em className="client-required"> *</em>}<ClientQuickAddButton field={id}/></span><select name={id} required={required(id)} id={"edit-"+id} defaultValue={id==="billing_status"&&choices(category).some(o=>o.value===proposedBilling)?String(proposedBilling):String(c[id]??"")} style={control}><option value="">{t("Select")}</option>{configuredOptions(category,c[id])}</select></label>;
  const select=(id:string,values:string[],placeholder=t("Select"))=><label className="client-form-field"><span className="jos-field-caption"><ClientFieldIcon field={id}/>{label(id)}{required(id)&&<em className="client-required"> *</em>}</span><select name={id} required={required(id)} defaultValue={String(c[id]??"")} style={control}><option value="">{placeholder}</option>{values.map(v=><option key={v} value={v}>{t(v)}</option>)}</select></label>;
  const inputs:Record<string,React.ReactNode>={
    name:fieldNode("name"),
    name_bn:<Input label={label("name_bn")} name="name_bn" value={c.name_bn} required={required("name_bn")}/>,
    father_name:fieldNode("father_name"),
    mother_name:fieldNode("mother_name"),
    gender:select("gender",["male","female","other"]),
    date_of_birth:<CustomerAgeField initialValue={c.date_of_birth} label={label("date_of_birth")} required={required("date_of_birth")}/>,
    occupation:fieldNode("occupation"),
    nid_number:<Input label={label("nid_number")} name="nid_number" placeholder={t("Leave blank to keep existing NID")}/>,
    registration_form_no:fieldNode("registration_form_no"),
    special_note:<div className="client-note">{fieldNode("special_note","text",true)}</div>,
    customer_photo:<div className="client-form-stack"><Input label={label("customer_photo")} name="customer_photo" type="file"/>{c.customer_photo_key&&<a href={`/api/customer-documents/${c.id}/photo`} target="_blank" rel="noreferrer">{t("View current customer photo")}</a>}</div>,
    registration_form_photo:<div className="client-form-stack"><Input label={label("registration_form_photo")} name="registration_form_photo" type="file"/>{c.registration_form_photo_key&&canViewSensitiveDocuments&&<a href={`/api/customer-documents/${c.id}/registration`} target="_blank" rel="noreferrer">{t("View current registration form")}</a>}</div>,
    nid_photo:<CustomerNidDocuments label={label("nid_photo")} compact side="front" customerId={c.id} hasFront={Boolean(c.nid_photo_key)} canView={canViewSensitiveDocuments} onScanBusyChange={setNidFrontBusy} lockedAutoFillFields={[...(hasSavedNid?["nid_number"]:[]),...(c.name_bn?["name_bn"]:[])]}/>,
    nid_back_photo:<CustomerNidDocuments label={label("nid_back_photo")} compact side="back" customerId={c.id} hasBack={nidBackAvailable} canView={canViewSensitiveDocuments} backUnavailable={nidBackUnavailable} onScanBusyChange={setNidBackBusy}/>,
    mobile_number:fieldNode("mobile_number","tel"),
    phone:fieldNode("phone","tel"),
    email:<div className="client-span-two">{fieldNode("email","email")}</div>,
    district:configuredSelect("district","district"),
    upazila:configuredSelect("upazila","upazila"),
    road_number:fieldNode("road_number"),
    house_number:fieldNode("house_number"),
    present_address:<div className="client-span-two"><label className="client-form-field"><span className="jos-field-caption"><ClientFieldIcon field="present_address"/>{label("present_address")}{required("present_address")&&<em className="client-required" aria-hidden="true">*</em>}</span><textarea name="present_address" rows={3} style={control} value={presentAddress} onChange={e=>setPresentAddress(e.target.value)}/></label></div>,
    permanent_address:<div className="client-span-two client-form-stack"><label className="client-form-field"><span className="jos-field-caption"><ClientFieldIcon field="permanent_address"/>{label("permanent_address")}{required("permanent_address")&&<em className="client-required" aria-hidden="true">*</em>}</span><textarea name="permanent_address" rows={3} style={control} readOnly={sameAddress} value={sameAddress?presentAddress:permanentAddress} onChange={e=>setPermanentAddress(e.target.value)}/></label><label><input type="checkbox" name="same_as_present" value="1" checked={sameAddress} onChange={e=>setSameAddress(e.target.checked)}/> {t("Same as Present Address (copy it when saved)")}</label></div>,
    facebook_url:fieldNode("facebook_url"),
    linkedin_url:fieldNode("linkedin_url"),
    twitter_url:fieldNode("twitter_url"),
    location:<CustomerMapPicker label={label("location")} initialLatitude={c.latitude} initialLongitude={c.longitude}/>,
    package_server:<div className="client-form-stack"><label className="client-form-field"><span className="jos-field-caption"><ClientFieldIcon field="package_server"/>{label("package_server")}{required("package_server")&&<em className="client-required" aria-hidden="true">*</em>}</span><input readOnly style={control} value={selectedPackage?.server_name||c.server_name||""}/></label><ClientParentPlace places={places} routerId={selectedPackage?.router_id??c.mikrotik_router_id}/></div>,
    protocol_type:<label className="client-form-field"><span className="jos-field-caption"><ClientFieldIcon field="protocol_type"/>{label("protocol_type")}{required("protocol_type")&&<em className="client-required" aria-hidden="true">*</em>}</span><select name="protocol_type" value={protocol} onChange={e=>setProtocol(e.currentTarget.value)} style={control}><option value="">{t("Select Protocol")}</option>{configuredOptions("protocol-type",c.protocol_type)}</select></label>,
// BEGIN owner-freeze: customer-zone-fields
    zone:<div className="client-form-stack">
          <Input required={required("zone")} label={label("zone")} name="zone"><select required={required("zone")} name="zone" value={zoneId} onChange={e=>changeLocation(e.target.value,"","")} style={control}><option value="">{t("Select Zone")}</option>{zones.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></Input>
          {canManageLocations && <details><summary style={{fontSize:11,color:"#21465e",fontWeight:700,cursor:"pointer"}}>＋ Add Zone</summary><div style={{display:"flex",gap:5,marginTop:6}}><input value={quickZoneName} onChange={e=>{setQuickZoneName(e.target.value);setQuickTarget("");}} maxLength={120} placeholder="New Zone name" style={{...control,minHeight:34,padding:7}}/><button type="button" disabled={locationFetcher.state!=="idle"} onClick={()=>{setQuickTarget("zone");if(quickZoneName.trim())locationFetcher.submit({intent:"quick-add-location",category:"zone",location_name:quickZoneName.trim()},{method:"post"});}} style={{background:"#21465e",color:"#fff",border:0,borderRadius:8,padding:"0 10px"}}>Add</button></div>{quickTarget==="zone" && locationFetcher.state==="idle" && locationFetcher.data?.error && <small className="client-field-error" role="alert">{locationFetcher.data.error}</small>}</details>}
        </div>,
    sub_zone:<div className="client-form-stack">
          <Input required={required("sub_zone")} label={label("sub_zone")} name="sub_zone"><select required={required("sub_zone")} name="sub_zone" value={subZoneId} onChange={e=>changeLocation(zoneId,e.target.value,"")} disabled={!zoneId} style={control}><option value="">{t("Select Sub Zone")}</option>{filteredSubZones.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></Input>{!zoneId&&<input type="hidden" name="sub_zone" value={subZoneId}/>}
          {canManageLocations && <details><summary style={{fontSize:11,color:zoneId?"#21465e":"#94a3b8",fontWeight:700,cursor:zoneId?"pointer":"not-allowed"}}>＋ Add Sub Zone</summary><div style={{display:"flex",gap:5,marginTop:6}}><input value={quickSubZoneName} onChange={e=>{setQuickSubZoneName(e.target.value);setQuickTarget("");}} disabled={!zoneId} maxLength={120} placeholder="New Sub Zone" style={{...control,minHeight:34,padding:7}}/><button type="button" disabled={!zoneId||locationFetcher.state!=="idle"} onClick={()=>{setQuickTarget("sub-zone");if(quickSubZoneName.trim())locationFetcher.submit({intent:"quick-add-location",category:"sub-zone",parent_id:zoneId,location_name:quickSubZoneName.trim()},{method:"post"});}} style={{background:"#21465e",color:"#fff",border:0,borderRadius:8,padding:"0 10px",opacity:zoneId?1:.5}}>Add</button></div>{quickTarget==="sub-zone" && locationFetcher.state==="idle" && locationFetcher.data?.error && <small className="client-field-error" role="alert">{locationFetcher.data.error}</small>}</details>}
        </div>,
    box_id:<div className="client-form-stack">
          <Input required={required("box_id")} label={label("box_id")} name="box_id"><select required={required("box_id")} name="box_id" value={boxId} onChange={e=>changeLocation(zoneId,subZoneId,e.target.value)} disabled={!subZoneId} style={control}><option value="">{t("Select Box")}</option>{filteredBoxes.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}{boxId&&!filteredBoxes.some((x:any)=>String(x.id)===boxId)&&<option value={boxId}>{boxId}</option>}</select></Input>{!subZoneId&&<input type="hidden" name="box_id" value={boxId}/>}
          {canManageLocations && <details><summary style={{fontSize:11,color:subZoneId?"#21465e":"#94a3b8",fontWeight:700,cursor:subZoneId?"pointer":"not-allowed"}}>＋ Add Box</summary><div style={{display:"flex",gap:5,marginTop:6}}><input value={quickBoxName} onChange={e=>{setQuickBoxName(e.target.value);setQuickTarget("");}} disabled={!subZoneId} maxLength={120} placeholder="New Box name" style={{...control,minHeight:34,padding:7}}/><button type="button" disabled={!subZoneId||locationFetcher.state!=="idle"} onClick={()=>{setQuickTarget("box");if(quickBoxName.trim())locationFetcher.submit({intent:"quick-add-location",category:"box",parent_id:subZoneId,location_name:quickBoxName.trim()},{method:"post"});}} style={{background:"#21465e",color:"#fff",border:0,borderRadius:8,padding:"0 10px",opacity:subZoneId?1:.5}}>Add</button></div>{quickTarget==="box" && locationFetcher.state==="idle" && locationFetcher.data?.error && <small className="client-field-error" role="alert">{locationFetcher.data.error}</small>}</details>}
        </div>,
// END owner-freeze: customer-zone-fields
    connection_type:configuredSelect("connection_type","connection-type"),
    cable_requirement_m:fieldNode("cable_requirement_m","number"),
    fiber_code:fieldNode("fiber_code"),
    core_number:fieldNode("core_number"),
    core_color:<CoreColor label={label("core_color")} required={required("core_color")} value={c.core_color}/>,
    device_type:fieldNode("device_type"),
    device_serial:<div className="client-form-stack client-mac-field">{fieldNode("device_serial")}<CustomerMacScanner targetName="device_serial" compactLabel={t("Scan")}/></div>,
    vendor:fieldNode("vendor"),
    purchase_date:fieldNode("purchase_date","date"),
    client_code:fieldNode("client_code"),
    package_id:<div className="workflow-wide"><label className="client-form-field"><span className="jos-field-caption"><ClientFieldIcon field="package_id"/>{label("package_id")}<em className="client-required"> *</em><ClientQuickAddButton field="package_id"/></span><select name="package_id" value={selectedPackageId} required onChange={e=>{setSelectedPackageId(e.currentTarget.value);const next=(packages as any[]).find(p=>String(p.id)===e.currentTarget.value);if(next)setMonthlyBill(String(next.price));}} style={control}><option value="">{t("Select Package")}</option>{(packages as any[]).map(p=><option key={p.id} value={p.id}>{p.name} · {p.speed_mbps} Mbps · ৳{p.price}</option>)}{selectedPackageId&&!selectedPackage&&<option value={selectedPackageId}>{selectedPackageId}</option>}</select></label><Chips items={(packages as {id:number;name:string}[]).map(p=>({value:String(p.id),label:p.name}))} active={selectedPackageId} onPick={v=>{setSelectedPackageId(v);const next=packages.find(p=>String(p.id)===v);if(next)setMonthlyBill(String(next.price));}}/></div>,
    monthly_bill_override:<div className="client-form-field"><label className="jos-field-caption" htmlFor="edit-client-monthly-bill"><ClientFieldIcon field="monthly_bill"/>{label("monthly_bill_override")} <em className="client-required">*</em></label><input id="edit-client-monthly-bill" name="monthly_bill" type="number" inputMode="decimal" min="0" max="10000000" step="0.01" value={monthlyBill} required onChange={e=>setMonthlyBill(e.target.value)} style={control}/>{selectedPackage&&Number(monthlyBill)!==Number(selectedPackage.price)&&<button type="button" className="client-reset-price" onClick={()=>setMonthlyBill(String(selectedPackage.price))}>{t("Use package rate")} · ৳{selectedPackage.price}</button>}</div>,
    mikrotik_profile:fieldNode("mikrotik_profile"),
    client_type:configuredSelect("client_type","client-type"),
    billing_status:<ClientLifecycleStatus key={c.id} items={choices("billing-status")} initial={{status:String(c.status??""),billing_status:String(c.billing_status??"")}} required={required("billing_status")} invoice={tools?.invoice??null} suggestActivation={proposedBilling==="active"} onPick={pair=>setConditionValues(old=>({...old,...pair}))}/>,
    username:fieldNode("username"),
    pppoe_secret:<div className="client-form-field"><label className="jos-field-caption" htmlFor="edit-client-password"><ClientFieldIcon field="pppoe_secret"/>{label("pppoe_secret")}{required("pppoe_secret")&&!hasPppoeSecret&&<em className="client-required" aria-hidden="true">*</em>}</label><div className="client-password"><input id="edit-client-password" name="pppoe_secret" required={required("pppoe_secret")&&!hasPppoeSecret} type={showPppoeSecret?"text":"password"} autoComplete="new-password" maxLength={256} placeholder={t(hasPppoeSecret?"Leave blank to keep existing PPPoE password":"Enter PPPoE password")} style={control}/><button type="button" aria-controls="edit-client-password" aria-pressed={showPppoeSecret} onClick={()=>setShowPppoeSecret(v=>!v)}>{t(showPppoeSecret?"Hide":"Show")}</button></div></div>,
    connection_date:fieldNode("connection_date","date"),
    billing_start_month:fieldNode("billing_start_month","month"),
    expire_date:fieldNode("expire_date","date"),
    billing_day:<Cycle tools={tools} required={required("billing_day")} key={c.id} rate={monthlyBill} joining={String(c.connection_date??"")} initial={String(c.billing_day??"")} status={conditionValues.status} billingStatus={conditionValues.billing_status} clientType={conditionValues.client_type} billingMonth={String(c.billing_start_month??"")} savedBillingStatus={String(c.billing_status??"")} savedClientType={String(c.client_type??"")}/>,
    reference_by:fieldNode("reference_by"),
    connected_by:<EmployeeChoice key={c.id} required={required("connected_by")} name="connected_by" label={label("connected_by")} staff={staffIdentities??[...new Set([...staffNames,...selectedStaffNames(c.connected_by)])]} identity={staffAssignmentState?.connected_by} initial={selectedStaffNames(c.connected_by)} selectLabel={t("Select")}/>,
    assigned_to:<EmployeeChoice key={c.id} required={required("assigned_to")} name="assigned_to" label={label("assigned_to")} staff={staffIdentities??[...new Set([...staffNames,...selectedStaffNames(c.assigned_to)])]} identity={staffAssignmentState?.assigned_to} initial={selectedStaffNames(c.assigned_to)} selectLabel={t("Select")}/>,
    affiliate_id:fieldNode("affiliate_id"),
    is_vip:<label className="client-flag"><span><input name="is_vip" type="checkbox" value="1" defaultChecked={!!c.is_vip}/> {label("is_vip")}</span></label>,
    greeting:null,
    ekyc:<div className="client-identity-check"><CustomerKycOcr heading={label("ekyc")} compact onBusyChange={setKycBusy} allowUpdatingExisting/><div className="client-consent-details"><strong>{t("Signed consent and onboarding")}</strong>{canViewKyc?<div style={{display:"grid",gap:8,border:"1px solid #dbe3eb",borderRadius:9,padding:12}}>
          <strong>{t("Saved KYC Scan History · আগের স্ক্যান")}</strong>
          {kycDocuments.length===0?<small>{t("No saved KYC scans. New scans are appended; earlier scans are retained.")}</small>:kycDocuments.map(doc=><div key={`${doc.source}-${doc.id}`} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap",borderTop:"1px solid #e2e8f0",paddingTop:8}}>
            <span>{doc.document_type.replaceAll("_"," ")} · {doc.created_at} · {Math.max(1,Math.round(doc.size_bytes/1024))} KB</span>
            <a href={doc.source==="extended"?`/api/customer-kyc-extra-documents/${doc.id}`:`/api/customer-kyc-documents/${doc.id}`} target="_blank" rel="noopener noreferrer" style={{color:"#941b81",fontSize:12}}>{t("View protected scan")}</a>
          </div>)}
        </div>:<small>{t("Saved scan history is protected by customers.nid.view permission.")}</small>}
        {canViewKyc&&onboardingConsents.length>0?<div style={{display:"grid",gap:8,border:"1px solid #dbe3eb",borderRadius:9,padding:12}}>
          <strong>{t("Signed Onboarding Consent History")}</strong>
          {onboardingConsents.map(record=><div key={record.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap",borderTop:"1px solid #e2e8f0",paddingTop:8}}>
            <span>{record.onboarding_type==="corporate_sme"?t("Corporate / SME"):t("Home")} · {record.accepted_at} · OTP: {record.otp_status} · {record.consent_version}</span>
            <a href={"/api/customer-onboarding-consents/"+record.id+"/signature"} target="_blank" rel="noopener noreferrer" style={{color:"#941b81",fontSize:12}}>{t("View protected signature")}</a>
          </div>)}
        </div>:null}</div></div>
  };
  function renderFields(section:EntrySection){
    const fields=layout.fields.filter(f=>f.section===section&&!f.hidden).filter(f=>f.id!=="greeting").filter(f=>!policy||!replacedNetworkFields.includes(f.id));
    const render=(f:EntryField)=><React.Fragment key={f.id}>{f.kind==="standard"?inputs[f.id]:<Input name={f.id} label={f.label} value={extraValues[f.id]} required={required(f.id)} multiline={f.kind==="textarea"} type={f.kind==="textarea"?"text":f.kind}/>}</React.Fragment>;
    // Tenant-defined sections use exactly the published order, without the standard row groups.
    const standard=["identity","contact","network","service"].includes(section);
    const rows=standard
      ? renderClientRows(referenceServiceConnectionFields(referenceServiceNote(fields,layout.fields,section),
          layout.fields.filter(f=>!policy||!replacedNetworkFields.includes(f.id)),section),section,render,t("Address"))
      : fields.map(render);
    if(tools?.trace&&fields.some(f=>f.id==="fiber_code"))
      rows.push(<FiberTrace key={"trace-"+c.id} value={tools.trace} sources={tools.sources} splitters={tools.splitters}/>);
    return rows;
  }
  return <main className="new-customer-page">
    <header className="client-form-intro"><div><Link to="/customers">{t("Customers")}</Link><h1>{t("Edit Customer")}</h1></div><div className="client-entry-header-actions">{canManageFields&&<CustomerEntrySettings layout={layout} used={used}/>}<span className="client-form-key"><em className="client-required" aria-hidden="true">*</em> {t("Required fields")}</span></div></header>
    <ClientQuickAddProvider allowed={!!canQuickConfigure} zoneId={zoneId} subZoneId={subZoneId}><CustomerFieldIssues issue={null}>
    <Form ref={editForm} className="customer-edit-form" method="post" encType="multipart/form-data" onSubmit={e=>{if(kycBusy)e.preventDefault();}} onChange={e=>{const el=e.target;if(el instanceof HTMLSelectElement&&conditionSources.includes(el.name))setConditionValues(v=>({...v,[el.name]:el.value}));}} style={{background:"transparent",borderRadius:10,padding:0}}>
      {result&&"error" in result&&result.error&&<div role="alert" style={{background:"#fee2e2",color:"#991b1b",padding:12,borderRadius:9,marginBottom:12,fontSize:13}}>{result.error}{"priceLock" in result&&result.priceLock&&<PriceLockOverride/>}</div>}
      <input type="hidden" name="intent" value="entry-parity"/>
      <input type="hidden" name="entry_revision" value={layout.revision}/>
      <input type="hidden" name="published_revision" value={publishedRevision}/>
      {!layout.sections.some(part=>part.id==="service")&&policy&&inventory&&<ClientNetworkFields places={places} key={selectedPackageId} policy={policy} inventory={inventory} current={String(c.package_id)===selectedPackageId?c:undefined} packageId={selectedPackageId} onProtocol={setProtocol}/>}
      <input type="hidden" name="client_profile" value={c.client_profile??""}/>
      <input type="hidden" name="server_name" value={c.server_name??""}/>
      <ClientGroupedSections sections={layout.sections} extra={<>
      {discountInitial&&discountVatRates!==null&&<><input type="hidden" name="discount_previous" value={JSON.stringify(permanentDiscountFields.map(k=>discountInitial[k]))}/><PermanentDiscountFields t={t} initial={discountInitial as any} amount={Number(monthlyBill)} vatRate={discountVatRates[Number(selectedPackageId)]??0} vatControls={vatControls} packageId={Number(selectedPackageId)}/></>}
      <PublishedFields sections={publishedSections} values={publishedValues}/>{studio&&<DynamicCustomFields key={String(c.id)+"."+studio.version} view={studio}/>}
      <div className="client-consent-details client-existing-controls"><strong>{t("Existing client controls")}</strong><div className="registration-grid" data-form-part="existing-controls">
        <Link to={"/customers/"+c.id}>{t("Back to Profile")}</Link>
        <Input label={t("Address (legacy)")} name="address" value={c.address} multiline/>
        {!policy&&canInternet&&<label style={field}>{t("MikroTik Router for PPPoE ON/OFF")}
          <UnifiedSearchBar aria-label={t("Search routers")} value={routerSearch} onQuery={value => setRouterSearch(value)} placeholder={t("Search routers")} /><select name="mikrotik_router_id" defaultValue={c.mikrotik_router_id??""} style={control}>
            <option value="">{t("Use Package Router (if assigned)")}</option>
            {(routerOptions as any[]).map((router:any)=><option key={router.id} value={router.id}>{router.name} · {router.connection_mode==="router_agent"?t("HTTPS Router Agent"):t("Other mode")}</option>)}
          </select>
          <small style={{color:"#64748b"}}>{t("Choose JOS-R5 only for clients actually connected to that router. Other client records are not modified.")}</small>
        </label>}
      </div></div></>}>
        {layout.sections.map(({id:section})=><div key={section} data-form-part={section}
          className={"registration-grid"+(section==="contact"&&isReferenceContactLayout(layout.fields)?" client-reference-contact":"")}>
          {section==="service"&&policy&&inventory&&<ClientNetworkFields places={places} key={selectedPackageId} policy={policy} inventory={inventory} current={String(c.package_id)===selectedPackageId?c:undefined} packageId={selectedPackageId} onProtocol={setProtocol}/>}{renderFields(section)}
        </div>)}
      </ClientGroupedSections>
      <div className="new-customer-action-bar" style={{display:"flex",justifyContent:"flex-end",alignItems:"center",gap:12,flexWrap:"wrap",padding:"14px 16px",background:"#fff",border:"1px solid #dce4f0",borderRadius:10,boxShadow:"0 1px 3px rgba(15,35,55,.06)",position:"sticky",bottom:8,zIndex:20}}><div style={{display:"flex",gap:10,alignItems:"center"}}>
        <Link to="/customers" style={{padding:"10px 20px",border:"1px solid #cbd5e1",borderRadius:7,color:"#334155",fontSize:13,fontWeight:700}}>Go to Client List</Link>
        <button type="submit" disabled={kycBusy} style={{padding:"11px 24px",border:0,borderRadius:7,background:"#0759ed",color:"#fff",fontWeight:700,fontSize:13,opacity:kycBusy?.5:1}}>{kycBusy?"Processing KYC…":"Save & Exit"}</button>
      </div></div>
    </Form>
    </CustomerFieldIssues></ClientQuickAddProvider>
    <ClientBypassControl key={Number(c.id)} customerId={Number(c.id)}/>
    <details className="client-consent-details"><summary>{t("Connection status")}</summary><CustomerStatusToggle id={Number(c.id)} status={c.status} allowed={canToggle}/>{canInternet?<><CustomerConnectionControl customerId={Number(c.id)} observedStatus={c.connection_status}/><ConnectionDuration status={c.connection_status} since={c.connection_status==="online"?c.connection_history?.currentSessionStartedAt:c.offline_since} history={c.connection_history} neverLabel={t("Never connected")}/></>:null}</details>
  </main>;
}
