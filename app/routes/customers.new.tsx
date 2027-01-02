import {packagePrefixes} from "../lib/pop-username.server";
import {clientVatContext,hasVatRate} from "../lib/billing-vat.server";
import {discountInput,discountRates} from "../lib/permanent-discount.server";
import {PermanentDiscountFields} from "../components/PermanentDiscountFields";
import { ClientQuickAddProvider, ClientQuickAddButton } from "../components/ClientQuickAdd";
import { ClientFieldIcon, ClientGroupedSections, isReferenceContactLayout, referenceServiceNote, referenceServiceConnectionFields, renderClientRows } from "../components/ClientFormPresentation";
import {entryPresets,fixedPassword} from "../lib/onboarding-settings.server";
import {presetSuggestion,presetLifecycle} from "../lib/client-workflow";
import {PackagePicker} from "../components/PackagePicker";
import {entryTools,traceWrite} from "../lib/onboarding-data.server";
import {clientLifecycle,lifecycleTransition} from "../lib/client-lifecycle";
import {FiberTrace,CoreColor,Cycle,ClientLifecycleStatus,Chips,useEntryDefaults} from "../components/ClientWorkflow";
import {customerCreationReceipt,customerFormSignature} from "../../src/core/idempotency";
import {committedSummaryChange,unrestrictedDashboardScope} from "../../src/core/cacheLayer";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
import {studioWritesFor, studioFieldsFor} from "../lib/ui-fields.server";
import {DynamicCustomFields} from "../components/DynamicCustomFields";
import { EmployeeChoice } from "../components/EmployeeChoice";
import {configuredProtocols,choicesSql,configurationChoices,invalidConfiguration} from "../lib/configuration-options";
import {networkPolicy,networkInventory} from "../lib/package-network.server";
import {networkFormInput,resolvePackageNetwork,replacedNetworkFields,type AppliedNetwork} from "../lib/package-network";
import {ClientNetworkFields} from "../components/ClientNetworkFields";
import {ClientParentPlace} from "../components/ClientParentPlace";
import {entryValueTable} from "../lib/customer-entry-storage";
import {normalizeCustomerBanglaName} from "../lib/customer-bangla-name.server";
import {CustomerEntrySettings} from "../components/CustomerEntrySettings";
import {entryRequired,customValueError,conditionSources,displayOnly,type EntryField,type EntrySection} from "../lib/customer-entry";
import {readEntryLayout,saveEntryLayout} from "../lib/customer-entry.server";
import {PublishedFields} from "../components/PublishedFields";
import {captureFields,fieldInput,fieldWrites,formSections} from "../lib/ui-fields.server";
import {staffPickerOptions,resolveStaffAssignment,staffAssignmentFields,type StaffAssignment,type StaffAssignmentField,customerPackages,routerPlaces,type RouterPlaces} from "../lib/customer-onboarding-options.server";
import { CustomerFieldError } from "../lib/customer-field-error";
import { clientLimit, clientLimitFailure } from "../lib/commercial-license-scope.server";
import { CustomerFieldIssues, CustomerFieldMessage } from "../components/CustomerFieldIssues";
import { useUiLanguage } from "../lib/use-ui-language";
import {netMonthlyBill,priceLockError} from "../lib/price-lock.server";
import {PriceLockOverride} from "../components/PriceLockOverride";
import { Form, Link, redirect, useLoaderData, useActionData, useFetcher, useNavigation, useLocation } from "react-router";
import { LoadingSubmitButton, useSubmissionGuard } from "../components/LoadingSubmitButton";
import { matchesSubmission } from "../lib/ui-loading";
import React, { useEffect, useRef, useState } from "react";
import CustomerKycOcr from "../components/CustomerKycOcr";
import CustomerAgeField from "../components/CustomerAgeField";
import CustomerNidDocuments from "../components/CustomerNidDocuments";
import CustomerOnboardingExtras from "../components/CustomerOnboardingExtras";
import CustomerMacScanner from "../components/CustomerMacScanner";
import { encryptNid } from "../lib/nid-encryption.server";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { createCustomer } from "../lib/db";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { nidBackHistoryStatement, validateCustomerImageUploads } from "../lib/customer-documents.server";
import { getCustomerOtpSecret, normalizeBangladeshMobile, releaseReservedCustomerOtp, reserveVerifiedCustomerOtp } from "../lib/customer-onboarding-otp.server";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const session=await getStaffSession(env as AuthEnv,request);
  if(!session || !hasPermission(session,"customers.create")) throw new Response("Customer create permission required",{status:session?403:401});
  const [pkg,staffPicker,zoneRows,subZoneRows,boxRows,configRows] = await Promise.all([
    customerPackages(env.DB,session),staffPickerOptions(env.DB,session),
    env.DB.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name").all(),
    env.DB.prepare("SELECT id,name,parent_id FROM config_options WHERE category='sub-zone' AND status='active' ORDER BY name").all(),
    env.DB.prepare("SELECT id,name,parent_id FROM config_options WHERE category='box' AND status='active' ORDER BY name").all(),
    env.DB.prepare(choicesSql).all<{category:string;name:string;code:string|null;status:string}>()
  ]);
  const canManageLocations = !!session && (session.role === "admin" || session.role === "super_admin");
  const joiningDate=new Date(Date.now()+6*60*60*1000).toISOString().slice(0,10);
  const billingMonth=joiningDate.slice(0,7);
  const suggestedCode=`JBD-${crypto.randomUUID().slice(0,8).toUpperCase()}`;
  const suggestedUsername=suggestedCode.toLowerCase().replace("jbd-","pppoe-");
  const canManageFields=canManageLocations || hasPermission(session,"customers.form.manage");
  const layout=await readEntryLayout(env.DB);
  const used=canManageFields ? (await env.DB.prepare("SELECT DISTINCT v.key FROM "+await entryValueTable(env.DB)+" c,json_each(c.custom_form_data) v WHERE c.custom_form_data <> '{}'").all<{key:string}>()).results.map(r=>r.key) : [];
  const policy=configuredProtocols(await networkPolicy(env.DB),configRows.results);
  const presets=await entryPresets(env);
  const packageIds=pkg.results.map(p=>Number(p.id));
  // Only the order of already-visible packages is exposed, never client counts.
  const popular=packageIds.length?await env.DB.prepare(`SELECT package_id FROM customers WHERE archived_at IS NULL AND package_id IN (${packageIds.map(()=>"?").join(",")}) GROUP BY package_id ORDER BY count(*) DESC,package_id LIMIT 6`)
    .bind(...packageIds).all<{package_id:number}>().then(r=>r.results.map(row=>Number(row.package_id))).catch(()=>[] as number[]):[];
  const selfStaff=presets&&(presets.enabled.connectedBy||presets.enabled.assignedTo)?await env.DB.prepare("SELECT id,trim(name) AS name FROM staff WHERE id=? AND is_active=1").bind(session.staffId).first<{id:number;name:string}>()
    .then(row=>row&&(staffPicker.identities?staffPicker.identities.some(item=>item.id===row.id):staffPicker.names.includes(row.name))?row:null).catch(()=>null):null;
  const discountVatRates=await discountRates(env as AuthEnv,session,pkg.results.map(p=>Number(p.id)));
  return { discountVatRates,vatControls:discountVatRates!==null?await clientVatContext(env as AuthEnv,session,pkg.results.map(p=>Number(p.id))):undefined,tools:await entryTools(env,session,layout),presets,popular,selfStaff,canEditPresets:hasPermission(session,"settings.billing_grace.manage")&&hasPermission(session,"customers.form.manage"),requestId:crypto.randomUUID(),popPrefixes:await packagePrefixes(env.DB) as Record<string,string>,studio:await studioFieldsFor(env,"customer"),places:await routerPlaces(env.DB,session).catch(()=>({} as RouterPlaces)),policy,inventory:policy?await networkInventory(env.DB,session):null,publishedSections:await formSections(env.DB,"customer"),layout,used,canManageFields,billingMonth,joiningDate,suggestedCode,suggestedUsername,canEditMonthlyBill:hasPermission(session,"customers.update"),staff:staffPicker.names,staffIdentities:staffPicker.identities, packages:pkg.results, zones:zoneRows.results, subZones:subZoneRows.results, boxes:boxRows.results, configOptions:configRows.results, canManageLocations, canQuickConfigure:canManageLocations&&hasPermission(session,"roles.manage") };
}

export async function action({ context, request }: ActionFunctionArgs) {
  const form = await request.formData();
  const intent = String(form.get("intent") || "create");
  const locationEnv = context.cloudflare.env as Env;
  if(intent==="entry-layout") {
    if(!isSameOrigin(request)) return {error:"Invalid request origin."};
    const actor=await getStaffSession(locationEnv as AuthEnv,request);
    if(!actor || !hasPermission(actor,"customers.create") || !(["admin","super_admin"].includes(actor.role)||hasPermission(actor,"customers.form.manage"))) return {error:"Form management permission required."};
    const result=await saveEntryLayout(locationEnv.DB,String(form.get("layout")||""));
    return Response.json(result,{status:"status" in result&&result.status===409?409:200});
  }
  if (intent === "quick-add-location") {
    if (!isSameOrigin(request)) return Response.json({error:"Invalid request origin."},{status:403});
    const session = await getStaffSession(locationEnv as AuthEnv, request);
    if (!session || (session.role !== "admin" && session.role !== "super_admin")) {
      return Response.json({error:"Only Admin or Super Admin can create locations."},{status:403});
    }
    const category = String(form.get("category") || "");
    const name = String(form.get("location_name") || "").trim().slice(0,120);
    const rawParent = String(form.get("parent_id") || "");
    const parentId = rawParent ? Number(rawParent) : null;
    if (!["zone","sub-zone","box"].includes(category) || !name) {
      return Response.json({error:"Choose a valid location type and enter its name."},{status:400});
    }
    if (category === "zone" && parentId !== null) return Response.json({error:"Zone cannot have a parent."},{status:400});
    if (category !== "zone") {
      const parentCategory = category === "sub-zone" ? "zone" : "sub-zone";
      if (!parentId || !Number.isSafeInteger(parentId) || parentId < 1) return Response.json({error:"Select the parent location first."},{status:400});
      const parent = await locationEnv.DB.prepare("SELECT id FROM config_options WHERE id=? AND category=? AND status='active'").bind(parentId,parentCategory).first();
      if (!parent) return Response.json({error:"Selected parent is invalid or inactive."},{status:400});
    }
    const duplicate = await locationEnv.DB.prepare(
      "SELECT id FROM config_options WHERE category=? AND lower(trim(name))=lower(trim(?)) AND COALESCE(parent_id,0)=COALESCE(?,0) LIMIT 1"
    ).bind(category,name,parentId).first();
    if (duplicate) return Response.json({error:"This location already exists under the selected parent."},{status:409});
    let createdZoneId = 0;
    try {
      if (category === "zone") {
        const duplicateZone = await locationEnv.DB.prepare("SELECT id FROM zones WHERE lower(trim(name))=lower(trim(?)) LIMIT 1").bind(name).first();
        if (duplicateZone) return Response.json({error:"This Zone already exists."},{status:409});
        const zone = await locationEnv.DB.prepare("INSERT INTO zones(name,status) VALUES(?,'active')").bind(name).run();
        createdZoneId = Number(zone.meta?.last_row_id || 0);
        if (!Number.isSafeInteger(createdZoneId) || createdZoneId < 1) throw new Error("Zone ID was not returned.");
        await locationEnv.DB.batch([
          locationEnv.DB.prepare("INSERT INTO config_options(category,name,status,parent_id,operational_id) VALUES('zone',?,'active',NULL,?)").bind(name,createdZoneId),
          locationEnv.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,after_json) VALUES(?,'location_created','configuration','zone',?)").bind(session.staffId,JSON.stringify({name}))
        ]);
      } else {
        await locationEnv.DB.batch([
          locationEnv.DB.prepare("INSERT INTO config_options(category,name,status,parent_id) VALUES(?,?,'active',?)").bind(category,name,parentId),
          locationEnv.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,after_json) VALUES(?,'location_created','configuration',?,?)").bind(session.staffId,category,JSON.stringify({name,parentId}))
        ]);
      }
      return redirect(new URL("/customers/new",request.url).toString());
    } catch {
      if (createdZoneId) {
        try { await locationEnv.DB.prepare("DELETE FROM zones WHERE id=? AND NOT EXISTS (SELECT 1 FROM config_options WHERE operational_id=?)").bind(createdZoneId,createdZoneId).run(); } catch {}
      }
      return Response.json({error:"Could not add location. Check whether the name already exists."},{status:409});
    }
  }
  const input = Object.fromEntries(form.entries()) as Record<string, unknown>;
  // Only this action may assign private object references after a validated
  // upload. A submitted text field must not point a client at somebody else's image.
  for (const key of ["customer_photo_key", "nid_photo_key", "registration_form_photo_key"]) delete input[key];
  const env = context.cloudflare.env as Env & { PPPOE_ENCRYPTION_KEY?: string; NID_ENCRYPTION_KEY?: string; CUSTOMER_OTP_SECRET?: string; CUSTOMER_DOCUMENTS?: R2Bucket };
  if (!isSameOrigin(request)) return { error: "Invalid request origin." };
  const session = await getStaffSession(env as AuthEnv, request);
  if (!session || !hasPermission(session, "customers.create")) return { error: "Customer create permission required." };
  let permanent;try{permanent=await discountInput(env as AuthEnv,session,form);}catch(e){if(e instanceof Response)throw e;return {error:(e as Error).message};}
  const layout=await readEntryLayout(env.DB);
  if(form.has("entry_revision") && Number(form.get("entry_revision"))!==layout.revision) return {error:"The form settings changed. Review the updated fields and save again."};
  let extensionValues,studioWrites;try{studioWrites=await studioWritesFor(env,"customer",session.staffId,form,{sql:"SELECT last_insert_rowid() WHERE changes()=1",args:[]});extensionValues=await captureFields(env.DB,"customer",fieldInput(form));}catch(e){return {error:(e as Error).message};}
  const basePolicy=await networkPolicy(env.DB,{form,packageId:Number(input.package_id)});
  const policy=basePolicy?configuredProtocols(basePolicy,(await env.DB.prepare(choicesSql).all<{category:string;name:string;code:string;status:string}>()).results):null;let binding:AppliedNetwork|undefined;
  if(policy){try{binding=resolvePackageNetwork(policy,await networkInventory(env.DB,session),Number(input.package_id),networkFormInput(form));}catch(e){return {error:(e as Error).message};}}
  const rules=new Map(layout.fields.map(f=>[f.id,f]));
  const hasLifecycle=form.has("client_lifecycle");
  if(hasLifecycle&&(!rules.has("billing_status")||rules.get("billing_status")?.hidden))return {field:"billing_status",error:"Client status is hidden in the current form."};
  const lifecycleChoice=hasLifecycle?clientLifecycle(form.get("client_lifecycle")):(!form.has("billing_status")?"pending":null);
  if(hasLifecycle&&!lifecycleChoice)return {field:"billing_status",error:"Select a valid client status."};
  const lifecycle=lifecycleChoice?lifecycleTransition(lifecycleChoice):null;
  if(lifecycle?.status==="left"){
    if(!form.get("request_id"))return {field:"billing_status",error:"Reload the form before creating a Left client."};
    try{await env.DB.prepare("SELECT id FROM customer_left_history LIMIT 0").all();}
    catch{return {field:"billing_status",error:"Left client history is unavailable. No customer was created."};}
  }
  const conditions=Object.fromEntries(conditionSources.map(k=>[k,String(form.get(k)||"")]));
  if(lifecycle)conditions.billing_status=lifecycle.billing_status;
  if(binding)conditions.protocol_type=binding.protocol_type;
  const needed=(id:string)=>entryRequired(rules.get(id)!,conditions);
  const customValues:Record<string,string>={};
  let trace;
  try{trace=await traceWrite(env,layout,form)}catch(error){return {error:(error as Error).message}}
  if(form.get("use_fixed")==="yes"&&!input.pppoe_secret&&!rules.get("pppoe_secret")?.hidden&&(binding?.protocol_type??input.protocol_type)==="pppoe"){
    try{input.pppoe_secret=await fixedPassword(env,form)}catch{return {field:"pppoe_secret",error:"Review the current PPPoE default or enter a password."}}
  }
  if(rules.get("ekyc")?.hidden && (form.get("onboarding_ekyc")==="1" || (form.get("kyc_document_image") as File|null)?.size)) return {error:"Smart KYC is hidden in the current form."};
  if(rules.get("location")?.hidden && (form.get("latitude") || form.get("longitude"))) return {error:"Location is hidden in the current form."};
  for(const field of layout.fields) {
    if(binding&&replacedNetworkFields.includes(field.id))continue;
    if(field.hidden) {
      if(form.get(field.id)) return {error:"A submitted field is hidden. Review the updated form."};
      delete input[field.id];continue;
    }
    if(displayOnly.has(field.id)||["package_server","mikrotik_profile","username","pppoe_secret"].includes(field.id)) continue;
    const item=form.get(field.id);
    const value=typeof item==="string"?item.trim():item instanceof File && item.size>0?item.name:"";
    if(needed(field.id) && !value) return {field:field.id,error:"This field is required."};
    if(field.kind!=="standard" && value) {
      const error=customValueError(field,value);
      if(error || typeof item!=="string") return {field:field.id,error:error||"Invalid custom value."};
      customValues[field.id]=value;
    }
  }
  for(const key of form.keys()) if(key.startsWith("custom_") && !rules.has(key)) return {error:"A custom field was removed. Review the updated form."};
  let nameBn: string;
  try { nameBn = rules.get("name_bn")?.hidden ? "" : normalizeCustomerBanglaName(form.get("name_bn")); }
  catch(error) { return {field:"name_bn",error:(error as Error).message}; }
  if(binding)Object.assign(input,binding);
  if(lifecycle)input.billing_status=lifecycle.billing_status;
  const invalidOption=await invalidConfiguration(env.DB,input);
  if(invalidOption)return {field:invalidOption,error:"Select an active configured option."};
  const zoneId=Number(input.zone);
  const zone=zoneId?await env.DB.prepare("SELECT id FROM config_options WHERE id=? AND category='zone' AND status='active'").bind(Number.isSafeInteger(zoneId)?zoneId:0).first<{id:number}>():null;
  if (input.zone && !zone) return {field:"zone",error:"Select an active zone."};
  if (input.sub_zone || input.box_id) {
    const sub=await env.DB.prepare("SELECT id FROM config_options WHERE id=? AND parent_id=? AND category='sub-zone' AND status='active'").bind(Number(input.sub_zone)||0,zone?.id||0).first<{id:number}>();
    if (!sub) return {field:"sub_zone",error:"Select a sub zone belonging to this zone."};
    if (input.box_id && !await env.DB.prepare("SELECT id FROM config_options WHERE id=? AND parent_id=? AND category='box' AND status='active'").bind(Number(input.box_id)||0,sub.id).first()) return {field:"box_id",error:"Select a box belonging to this sub zone."};
  }
  const mobile = String(form.get("mobile_number") || "").trim();
  if (mobile && !String(input.phone || "").trim()) input.phone=mobile;
  if(form.get("same_as_present")==="1") input.permanent_address=input.present_address;
  const staffPicker=await staffPickerOptions(env.DB,session);
  const identityAssignments:Partial<Record<StaffAssignmentField,StaffAssignment>>={};
  for(const field of staffAssignmentFields){
    const names=form.getAll(field).map(String).map(value=>value.trim()).filter(Boolean);
    const ids=form.getAll(field+"_staff_id").map(String);
    const mode=form.get(field+"_mode");
    if(staffPicker.schema!=="ready"&&(ids.length||mode!==null||staffPicker.schema==="partial"&&names.length))
      return {field,error:"Employee identity settings changed. Reload before saving."};
    if(staffPicker.schema==="ready"){
      if(mode!==null&&mode!=="replace")return {field,error:"Select employees from the current list."};
      if(names.length||ids.length||mode!==null){
        try{const assignment=resolveStaffAssignment(names,ids,staffPicker.identities??[],mode==="replace");
          input[field]=assignment.names;identityAssignments[field]=assignment;
        }catch(e){return {field,error:(e as Error).message};}
      }
    }else{
      const unique=[...new Set(names)],combined=unique.join("; ");
      if(unique.length>10||combined.length>150)return {field,error:"Select fewer employees (up to 10 per field)."};
      if(unique.some(name=>!staffPicker.names.includes(name)))return {field,error:"Select an active employee from the list."};
      if(names.length)input[field]=combined;
    }
  }
  let monthlyBillOverride:number|undefined;
  let priceOverride:number|null=null;
  let packageListPrice:number|undefined;
  {
    const packages=await customerPackages(env.DB,session);
    const selectedPackage=packages.results.find(pkg=>pkg.id===Number(input.package_id));
    if(!selectedPackage) return {field:"package_id",error:"Select an available package for your branch."};
    if(permanent?.vat&&permanent.rule.vat_enabled&&!await hasVatRate(env.DB,selectedPackage.id,permanent.vat))return {error:"Configure a VAT rate before applying VAT."};
    if(form.has("monthly_bill_override")) {
      if(!hasPermission(session,"customers.update")) return {field:"monthly_bill_override",error:"Customer edit permission is required to change the package rate."};
      const raw=form.get("monthly_bill_override");
      if(typeof raw!=="string" || !/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(raw.trim()) || Number(raw)>10000000) {
        return {field:"monthly_bill_override",error:"Enter a monthly bill from 0 to 10,000,000 with up to two decimal places."};
      }
      monthlyBillOverride=Number(raw);
      packageListPrice=selectedPackage.price;
    }
    const sellPrice=netMonthlyBill(monthlyBillOverride??Number(selectedPackage.price||0),permanent?.rule);
    const locked=await priceLockError(env.DB,session,{packageId:selectedPackage.id,routerId:binding?.mikrotik_router_id,amount:sellPrice},form.get("price_override")==="1");
    if(locked)return {error:locked,priceLock:session.role==="super_admin"};
    if(form.get("price_override")==="1")priceOverride=sellPrice;
    if(!binding)input.server_name=selectedPackage.server_name || "";
    if(!binding)input.mikrotik_profile=selectedPackage.profile_name || input.mikrotik_profile;
    if(needed("package_server") && !input.server_name) return {field:"package_id",error:"Choose a package linked to a server for PPPoE."};
    if(needed("mikrotik_profile") && !String(input.mikrotik_profile || "").trim()) return {field:"mikrotik_profile",error:"Enter the PPPoE profile."};
  }
  for(const id of ["username","pppoe_secret"]) if(needed(id) && !String(input[id]||"").trim()) return {field:id,error:"This field is required."};
  const bucket = env.CUSTOMER_DOCUMENTS;
  const uploaded: string[] = [];
  let customerCreated = false;
  let customerCreateAttempted = false;
  const paperlessEkyc = String(form.get("onboarding_ekyc") || "") === "1";
  const onboardingType = String(form.get("onboarding_type") || "");
  let consentText = "";
  let termsVersion = "";
  let otpReservation: { challengeId: string; phoneHash: string } | null = null;
  let signatureBytes: Uint8Array | null = null;
  const nidBackFile = form.get("nid_back_photo");
  const hasNidBackImage = nidBackFile instanceof File && nidBackFile.size > 0;
  let nidBackObjectKey: string | null = null;
  const files = [{ file: form.get("customer_photo"), kind: "photo", field: "customer_photo_key" }, { file: form.get("nid_photo"), kind: "nid", field: "nid_photo_key" }, { file: form.get("registration_form_photo"), kind: "registration", field: "registration_form_photo_key" }];
  for (const [field,file] of [...files.map(item=>[item.field.replace(/_key$/,""),item.file] as const),["nid_back_photo",nidBackFile] as const]) {
    try { await validateCustomerImageUploads([file]); }
    catch(error) { return {field,error:error instanceof Error?error.message:"Invalid customer image."}; }
  }
  if ((hasNidBackImage || files.some(item => item.file instanceof File && item.file.size > 0)) && !bucket) {
    return { error: "Customer document storage is not configured. Please contact the system administrator." };
  }
  if (hasNidBackImage) {
    try { await env.DB.prepare("SELECT id FROM customer_document_history LIMIT 0").all(); }
    catch { return { error: "NID back history storage is unavailable; the customer was not created." }; }
  }
  if (paperlessEkyc) {
    if (onboardingType !== "home" && onboardingType !== "corporate_sme") return { field:"onboarding_type", error:"Choose Home User or Corporate / SME." };
    if (String(form.get("onboarding_consent") || "") !== "1") return { field:"onboarding_consent", error:"Customer consent is required for paperless e-KYC." };
    try {
      const terms = await env.DB.prepare("SELECT version,body FROM customer_service_terms WHERE active=1 LIMIT 1")
        .first<{version:string;body:string}>();
      if (!terms) return { error: "Publish approved JupiterBD service terms before saving signed e-KYC." };
      termsVersion = terms.version;
      if (String(form.get("onboarding_terms_version") || "") !== termsVersion) return { field:"onboarding_terms_version", error:"Service terms changed or were not loaded. Review the current version and try again." };
      consentText = "The customer confirms that the supplied information is accurate, has reviewed and agrees to JupiterBD service terms version " +
        termsVersion + ":\n\n" + terms.body + "\n\nThe customer consents to processing the details for ISP onboarding.";
    } catch {
      return { error: "The add-only service terms migration is not installed; the customer was not created." };
    }
    const signatureData = String(form.get("onboarding_signature") || "");
    if (signatureData.length > 140000) return { field:"onboarding_signature", error:"Signature image must be no larger than 100 KB." };
    const encodedSignature = signatureData.match(/^data:image\/webp;base64,([A-Za-z0-9+/=]+)$/);
    if (!encodedSignature) return { field:"onboarding_signature", error:"Capture the customer's signature before saving paperless e-KYC." };
    try {
      const binary = atob(encodedSignature[1]);
      if (!binary.length || binary.length > 102400) return { field:"onboarding_signature", error:"Signature must be a WebP image no larger than 100 KB." };
      signatureBytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    } catch {
      return { field:"onboarding_signature", error:"The signature image could not be read. Please sign again." };
    }
    if (!bucket) return { error: "Private signature storage is unavailable; the customer was not created." };
    try { await env.DB.prepare("SELECT id FROM customer_onboarding_consents LIMIT 0").all(); }
    catch { return { error: "The e-KYC consent migration is not installed; the customer was not created." }; }
  }
  const docTypes = new Set(["nid_smart","nid_old","birth_certificate","passport","driving_license"]);
  const extendedDocTypes = new Set(["student_id","trade_license","tin_certificate"]);
  const kycFile=form.get("kyc_document_image");
  const kycKind=String(form.get("kyc_document_type")||"");
  const hasKycImage=kycFile instanceof File&&kycFile.size>0;
  const usesExtendedKycTable=extendedDocTypes.has(kycKind);
  const kycTable=usesExtendedKycTable?"customer_kyc_extended_documents":"customer_kyc_documents";
  // Verify the right additive table before creating a customer or uploading files.
  if(hasKycImage){
    if(!docTypes.has(kycKind)&&!usesExtendedKycTable)return { field:"kyc_document_type", error:"Please select a valid KYC document type."};
    if(!bucket)return {error:"Private KYC document storage is unavailable."};
    if(kycFile.size>102400||kycFile.type!=="image/webp")return { field:"kyc_document_image", error:"KYC document must be a WebP image no larger than 100 KB."};
    try{await env.DB.prepare(`SELECT id FROM ${kycTable} LIMIT 0`).all();}
    catch{return {error:"KYC storage migration is not installed yet; existing client data remains unchanged."};}
  }
  let receipt:Awaited<ReturnType<typeof customerCreationReceipt>>|undefined;
  try {
    const key=form.get("request_id");
    if(key!==null){
      if(typeof key!=="string")return {error:"Invalid customer submission key."};
      receipt=await customerCreationReceipt(env as AuthEnv,session.staffId,key,await customerFormSignature(form));
      const prior=await receipt.replay();
      if(prior){
        const head=await unrestrictedDashboardScope(env.DB,session);
        const allowed=await env.DB.prepare("SELECT c.id FROM customers c WHERE c.id=? AND c.archived_at IS NULL AND "+(head?"1=1":STAFF_CUSTOMER_SCOPE_SQL))
          .bind(prior.customerId,...(head?[]:[session.staffId])).first();
        if(!allowed)return {error:"Customer submission is no longer available in your scope."};
        if(prior.completed)return redirect("/customers");
        return {error:"The customer was already created. Check Client List and follow-up documents or router status. Do not submit again."};
      }
    }
    const commercialBlock=(env as typeof env&{JOSLINK_COMMERCIAL_PROVISIONING?:string}).JOSLINK_COMMERCIAL_PROVISIONING==="true"?await import("../lib/joslink-commercial-provisioning.server").then(m=>m.requireJoslinkProvisioning(env,request)):null;if(commercialBlock)throw commercialBlock;
    const clients=await clientLimit(env as AuthEnv);if(clients.full)return {error:clients.full};
    // The authenticated create permission and complete file selection were checked above.
    if (paperlessEkyc) {
      const secret = getCustomerOtpSecret(env);
      const phone = normalizeBangladeshMobile(mobile || String(input.phone || ""));
      if (!secret) throw new Error("OTP signing is not configured.");
      if (!phone) throw new CustomerFieldError(mobile?"mobile_number":"phone","Enter a valid Bangladesh mobile number for OTP verification.");
      otpReservation = await reserveVerifiedCustomerOtp(
        env.DB,
        String(form.get("onboarding_otp_challenge_id") || ""),
        phone,
        session.staffId,
        secret
      );
      if (!otpReservation) throw new CustomerFieldError("onboarding_otp_challenge_id","Verify a fresh SMS OTP for this exact phone number before saving signed e-KYC.");
    }
    for (const item of files) {
      if (!(item.file instanceof File) || item.file.size === 0) continue;
      const key = "customers/pending/" + crypto.randomUUID() + "-" + item.kind;
      await bucket!.put(key, item.file.stream(), { httpMetadata: { contentType: item.file.type, cacheControl: "private, no-store" } });
      uploaded.push(key); input[item.field] = key;
    }
    if (hasNidBackImage && nidBackFile instanceof File) {
      nidBackObjectKey = "customers/pending/" + crypto.randomUUID() + "-nid-back";
      await bucket!.put(nidBackObjectKey, nidBackFile.stream(), { httpMetadata: { contentType: nidBackFile.type, cacheControl: "private, no-store" } });
      uploaded.push(nidBackObjectKey);
    }
    let kycObjectKey:string|null=null;
    let kycNumberCiphertext:string|null=null;
    if(hasKycImage&&kycFile instanceof File){
      const rawNumber=kycKind.startsWith("nid_")?String(form.get("nid_number")||""):String(form.get("kyc_document_number")||"");
      if(rawNumber.trim()){
        if(rawNumber.trim().length>40)throw new CustomerFieldError(kycKind.startsWith("nid_")?"nid_number":"kyc_document_number","Document number must be 40 characters or fewer.");
        kycNumberCiphertext=await encryptNid(rawNumber,env.NID_ENCRYPTION_KEY);
      }
      kycObjectKey="customers/kyc/"+crypto.randomUUID()+"-"+kycKind+".webp";
      await bucket!.put(kycObjectKey,kycFile.stream(),{
       httpMetadata:{contentType:"image/webp",cacheControl:"private, no-store"}
      });
      uploaded.push(kycObjectKey);
    }
    let onboardingSignatureKey: string | null = null;
    if (paperlessEkyc && signatureBytes) {
      onboardingSignatureKey = "customers/consent/pending/" + crypto.randomUUID() + ".webp";
      await bucket!.put(onboardingSignatureKey, signatureBytes, {
        httpMetadata: { contentType: "image/webp", cacheControl: "private, no-store" }
      });
      uploaded.push(onboardingSignatureKey);
    }
    customerCreateAttempted = true;
    const created = await createCustomer(env.DB, input, env.PPPOE_ENCRYPTION_KEY, env.NID_ENCRYPTION_KEY, monthlyBillOverride,customValues,layout.revision,fieldWrites(env.DB,"customer",session.staffId,extensionValues),binding,nameBn,[...(trace?[trace]:[]),...studioWrites,...clients.guard],receipt?.stamp(),permanent??undefined,Object.keys(identityAssignments).length?{actor:session,fields:identityAssignments}:undefined,lifecycle?.status,lifecycle?.status==="left"?receipt!.leftHistory():undefined);
    const customerId = Number(created.meta?.last_row_id || 0);
    if (!Number.isSafeInteger(customerId) || customerId < 1) throw new Error("The customer save did not return a valid customer ID.");
    customerCreated = true;
    await committedSummaryChange(env as AuthEnv,"CLIENT_CREATED");
    if (customerId > 0 && nidBackObjectKey) {
      // Append a private back version; the existing front pointer and OCR records stay independent.
      await nidBackHistoryStatement(env.DB, customerId, nidBackObjectKey, session.staffId).run();
    }
    if(customerId>0&&kycObjectKey&&hasKycImage&&kycFile instanceof File){
      // Append-only KYC image record; no previous document or object is changed.
      if(usesExtendedKycTable){
        await env.DB.prepare("INSERT INTO customer_kyc_extended_documents(customer_id,document_type,object_key,content_type,size_bytes,document_number_ciphertext,reviewed_by_staff_id) VALUES(?,?,?,?,?,?,?)")
         .bind(customerId,kycKind,kycObjectKey,"image/webp",kycFile.size,kycNumberCiphertext,session.staffId).run();
      }else{
        await env.DB.prepare("INSERT INTO customer_kyc_documents(customer_id,document_type,object_key,content_type,size_bytes,document_number_ciphertext,reviewed_by_staff_id) VALUES(?,?,?,?,?,?,?)")
         .bind(customerId,kycKind,kycObjectKey,"image/webp",kycFile.size,kycNumberCiphertext,session.staffId).run();
      }
    }
    if (customerId > 0 && paperlessEkyc && onboardingSignatureKey && signatureBytes && otpReservation) {
      const consent = await env.DB.prepare("INSERT INTO customer_onboarding_consents(customer_id,onboarding_type,consent_version,consent_text,signature_object_key,signature_content_type,signature_size_bytes,otp_status,created_by_staff_id) VALUES(?,?,?,?,?,?,?,?,?)")
        .bind(customerId, onboardingType, termsVersion, consentText, onboardingSignatureKey, "image/webp", signatureBytes.length, "not_configured", session.staffId).run();
      const consentId = Number(consent.meta?.last_row_id || 0);
      if (!consentId) throw new Error("The customer was created, but the signed consent record could not be saved.");
      const verification = await env.DB.batch([
        env.DB.prepare("UPDATE customer_onboarding_otp_challenges SET status='consumed',consumed_at=datetime('now') WHERE challenge_id=? AND phone_hash=? AND status='reserved'")
          .bind(otpReservation.challengeId, otpReservation.phoneHash),
        env.DB.prepare("INSERT INTO customer_onboarding_phone_verifications(consent_id,customer_id,challenge_id,phone_hash,verified_at) " +
          "SELECT ?,?,challenge_id,phone_hash,verified_at FROM customer_onboarding_otp_challenges WHERE challenge_id=? AND status='consumed'")
          .bind(consentId, customerId, otpReservation.challengeId)
      ]);
      if (Number(verification[0]?.meta?.changes || 0) !== 1 || Number(verification[1]?.meta?.changes || 0) !== 1) {
        throw new Error("The customer was created, but OTP verification could not be attached to the consent record.");
      }
      otpReservation = null;
    }
    if (customerId > 0) {
      await env.DB.prepare("INSERT INTO customer_audit_logs (customer_id,action,changes_json) VALUES (?, 'customer_created', ?)")
        .bind(customerId, JSON.stringify({ created_by_staff_id: session.staffId, created_by_role: session.role, ...(priceOverride===null?{}:{price_lock_override:priceOverride}), ...(permanent?{permanent_discount:{type:permanent.rule.discount_type,value:permanent.rule.discount_value,vat_enabled:permanent.rule.vat_enabled},...(permanent.vat?{vat_policy:permanent.vat}:{})}:{}), ...(monthlyBillOverride!==undefined?{package_price:packageListPrice,monthly_bill:monthlyBillOverride}:{}), zone_id: zone?.id??null, sub_zone_id: Number(input.sub_zone)||null, nid_front_uploaded: Boolean(input.nid_photo_key), nid_back_uploaded: Boolean(nidBackObjectKey) })).run();
    }
    // Newly created PPPoE customers need a RouterOS provisioning command.
    // Use the saved API/REST/Agent order and preserve existing Agent delivery.
    if (customerId > 0 && String(input.protocol_type||"").trim().toLowerCase()==="pppoe") {
      try {
        const {provisionCreatedPppoeCustomer}=await import("../lib/mikrotik-direct-operations.server");
        const outcome=await provisionCreatedPppoeCustomer(env,customerId,session,async(routerId,packageId)=>{
          const current=await getStaffSession(env as AuthEnv,request);
          if(!current||current.staffId!==session.staffId||!hasPermission(current,"customers.create"))throw Error("Customer create permission changed.");
          const inventory=await networkInventory(env.DB,current);
          if(!inventory.routers.some(router=>router.id===routerId)||!inventory.packages.some(plan=>plan.id===packageId))
            throw Error("Customer router or package is no longer available to this staff member.");
        });
        if(outcome==="failed"){
          return {error:"Customer saved. Router provisioning is unconfirmed. Review the saved customer and router status before retrying."};
        }
      } catch (error) {
        console.error("New PPPoE customer created but router sync enqueue failed", {
          customerId,message:error instanceof Error?error.message:String(error)
        });
        return {error:"Customer created but MikroTik provisioning could not be queued. Do not create a duplicate customer; retry sync from the saved profile."};
      }
    }
    if(receipt)await receipt.complete(customerId);
    context.cloudflare.ctx?.waitUntil(import("../lib/onboarding-sync.server").then(({afterClientSave})=>afterClientSave(env,session,request,customerId)).catch(()=>{}));
    return redirect("/customers");
  } catch (error) {
    if(error instanceof Response&&error.status===402&&error.headers.get("X-JOSLink-Activation")==="required")throw error;
    // A failed response can follow a committed customer insert. Only clean up
    // before an insert was attempted, so a saved front image is never deleted.
    const overLimit=clientLimitFailure(env as AuthEnv,error);
    const knownFieldFailure=(error instanceof CustomerFieldError || !!overLimit) && !customerCreated;
    if ((!customerCreateAttempted || knownFieldFailure) && otpReservation) await releaseReservedCustomerOtp(env.DB, otpReservation.challengeId).catch(() => undefined);
    if (bucket && (!customerCreateAttempted || knownFieldFailure)) await Promise.all(uploaded.map(key => bucket.delete(key).catch(() => undefined)));
    if (error instanceof CustomerFieldError && knownFieldFailure) return error.field ? {field:error.field,error:error.message} : {error:error.message};
    if (overLimit && knownFieldFailure) return {error:overLimit};
    const message = error instanceof Response ? "Customer submission could not be verified. Open Client List before retrying." : error instanceof Error ? error.message : "Customer could not be created";
    return { error: customerCreated ? "The customer was created, but a follow-up record failed. Do not submit again; open the saved customer from Client List and contact an administrator." : customerCreateAttempted ? message + " Check Client List before retrying; the save result could not be confirmed and uploaded documents have been kept." : message };
  }
}

const inputStyle: React.CSSProperties = { width:"100%",minWidth:0,boxSizing:"border-box",padding:"11px 13px",border:"1px solid #d8dce1",borderRadius:7,background:"#fff",fontSize:12,color:"#17233b",minHeight:38,outlineColor:"#2563eb" };

function Field({label,name,type="text",required=false,placeholder="",multiline=false,defaultValue,children}:any) {
  return <label className={type==="file"?"client-form-field client-file-field":"client-form-field"}><span className="jos-field-caption"><ClientFieldIcon field={name}/>{label}{required&&<em className="client-required" aria-hidden="true"> *</em>}<ClientQuickAddButton field={name}/></span>
    {children || (multiline ? <textarea name={name} required={required} placeholder={placeholder} rows={name==="special_note"?1:3} style={{...inputStyle,resize:"vertical",minHeight:name==="special_note"?36:76}}/> : <input name={name} type={type} step={type==="number"?"any":undefined} defaultValue={defaultValue} accept={type==="file"?"image/jpeg,image/png,image/webp":undefined} required={required} min={name==="billing_day"?1:undefined} max={name==="billing_day"?31:undefined} placeholder={placeholder} style={inputStyle}/>)}
    {type==="file" && <small>JPG, PNG, WebP · Max 5 MB</small>}
    <CustomerFieldMessage name={name} value={required}/>
  </label>;
}
function MonthlyBillField({price,editable,label,onAmount}:{label:string;price:number|null;editable:boolean;onAmount:(value:string|null)=>void}) {
  const {t}=useUiLanguage();
  const [amount,setAmount]=useState<string|null>(null);
  const auto=price===null?"":Number(price).toFixed(2);
  return <div className="client-form-field">
    <label className="jos-field-caption" htmlFor="new-client-monthly-bill"><ClientFieldIcon field="monthly_bill"/>{label} <em className="client-required" aria-hidden="true">*</em></label>
    <input id="new-client-monthly-bill" type="number" inputMode="decimal" min="0" max="10000000" step="0.01"
      name={amount===null?undefined:"monthly_bill_override"} data-validation-field="monthly_bill_override"
      required={editable && price!==null} readOnly={!editable || price===null} value={amount??auto} placeholder={t("Select Package")}
      onChange={event=>{setAmount(event.currentTarget.value);onAmount(event.currentTarget.value);}} style={inputStyle}/>
    {amount!==null && <button type="button" className="client-reset-price" onClick={()=>{setAmount(null);onAmount(null);}}>{t("Use package rate")} · ৳{auto}</button>}
    <CustomerFieldMessage name="monthly_bill_override" value={amount===null}/>
  </div>;
}


function CustomerMapPicker({label}:{label:string}) {
  const { t } = useUiLanguage();
  const mapElement = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const markerRef = useRef<any>(null);
  const gpsMarkerRef = useRef<any>(null);
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const [status, setStatus] = useState("Save করলে GPS থেকে গ্রাহকের Pin স্বয়ংক্রিয়ভাবে বসবে; প্রয়োজনে ম্যাপে ট্যাপ করুন");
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
  // On Save, automatically capture this device's GPS unless a customer pin already exists.
  useEffect(() => {
    const form = mapElement.current?.closest("form");
    if (!form) return;
    const onSubmit = (event: Event) => {
      const latInput = form.querySelector<HTMLInputElement>('input[name="latitude"]');
      const lngInput = form.querySelector<HTMLInputElement>('input[name="longitude"]');
      if (latInput?.value && lngInput?.value) return;
      event.preventDefault();
      if (!window.isSecureContext || !navigator.geolocation) {
        setStatus("স্বয়ংক্রিয় GPS-এর জন্য HTTPS, ফোনের Location এবং Browser permission প্রয়োজন। ম্যাপে একবার গ্রাহকের অবস্থানে Pin বসিয়ে আবার Save করুন।");
        return;
      }
      setStatus("Save করার আগে GPS অবস্থান নেওয়া হচ্ছে… Browser permission চাইলে Allow দিন।");
      navigator.geolocation.getCurrentPosition(pos => {
        const lat = pos.coords.latitude, lng = pos.coords.longitude;
        if (latInput) latInput.value = lat.toFixed(6);
        if (lngInput) lngInput.value = lng.toFixed(6);
        setLatitude(lat.toFixed(6)); setLongitude(lng.toFixed(6));
        const map = mapRef.current;
        if (map) { map.setView([lat,lng],18); (map as any).__placePin?.(lat,lng); }
        setStatus("GPS অবস্থান পাওয়া গেছে এবং Customer Save-এর সঙ্গে সংরক্ষণ করা হচ্ছে।");
        form.requestSubmit();
      }, error => {
        const message = error.code === 1 ? "Location permission দেওয়া হয়নি। Browser ও Android Settings-এ Location Allow করুন।" : error.code === 3 ? "GPS পেতে সময় শেষ হয়েছে। Location চালু রেখে আবার Save করুন।" : "ফোনের GPS অবস্থান পাওয়া যায়নি। Location চালু করে আবার চেষ্টা করুন।";
        setStatus(message + " বিকল্পভাবে ম্যাপে গ্রাহকের জায়গায় একবার Pin বসিয়ে Save করতে পারবেন।");
      }, { enableHighAccuracy:true, timeout:25000, maximumAge:0 });
    };
    form.addEventListener("submit", onSubmit);
    return () => form.removeEventListener("submit", onSubmit);
  }, []);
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
      <Field name="latitude" required={!!longitude} label={t("Map Latitude")}><input type="number" step="any" min="-90" max="90" name="latitude" value={latitude} required={!!longitude} style={inputStyle} onChange={e=>setLatitude(e.target.value)} onBlur={syncCoordinates}/></Field>
      <Field name="longitude" required={!!latitude} label={t("Map Longitude")}><input type="number" step="any" min="-180" max="180" name="longitude" value={longitude} required={!!latitude} style={inputStyle} onChange={e=>setLongitude(e.target.value)} onBlur={syncCoordinates}/></Field>
    </div>
  </div>;
}

export default function NewCustomerPage() {
  const { t, language:uiLanguage } = useUiLanguage();
  const navigation=useNavigation(), location=useLocation(), guardSubmit=useSubmissionGuard();
  const submitting=matchesSubmission(navigation,location.pathname);
  const { discountVatRates,vatControls,tools,presets,popular,selfStaff,canEditPresets,requestId,popPrefixes,studio,places,policy,inventory,publishedSections,layout,used,canManageFields,billingMonth,joiningDate,suggestedCode,suggestedUsername,canEditMonthlyBill,staff,staffIdentities,packages,zones,subZones,boxes,configOptions,canManageLocations,canQuickConfigure } = useLoaderData<typeof loader>();
  const auto=useEntryDefaults(presets,suggestedCode,suggestedUsername);
  const createRequestId=useRef(requestId);
  const choices=(category:string)=>configurationChoices(configOptions||[],category);
  const result = useActionData<typeof action>();
  const locationFetcher = useFetcher();
  const [quickTarget,setQuickTarget]=useState("");
  const [quickZoneName,setQuickZoneName] = useState("");
  const [quickSubZoneName,setQuickSubZoneName] = useState("");
  const [quickBoxName,setQuickBoxName] = useState("");
  const defaultZone=presets?.enabled.zone?zones.find(z=>String(z.id)===presets.zone):null;
  const initialZone=presets?(defaultZone&&!presets.clean?String(defaultZone.id):""):zones.length===1?String(zones[0].id):"";
  const initialSubZones=subZones.filter(item=>String(item.parent_id)===initialZone);
  const [zoneId,setZoneId] = useState(initialZone);
  const [subZoneId,setSubZoneId] = useState(initialSubZones.length===1?String(initialSubZones[0].id):"");
  const [sameAddress,setSameAddress] = useState(false);
  const [presentAddress,setPresentAddress]=useState("");
  const [permanentAddress,setPermanentAddress]=useState("");
  const [protocol,setProtocol]=useState(choices("protocol-type").length===1?choices("protocol-type")[0].value:"");
  const [showPppoeSecret,setShowPppoeSecret] = useState(false);
  const [selectedPackageId,setSelectedPackageId] = useState(presets?(presets.enabled.package&&!presets.clean&&packages.some(p=>String(p.id)===presets.package)?presets.package:""):packages.length===1?String(packages[0].id):"");
  const [smartKycBusy,setKycBusy] = useState(false);
  const [nidFrontBusy,setNidFrontBusy] = useState(false);
  const [nidBackBusy,setNidBackBusy] = useState(false);
  const kycBusy=smartKycBusy||nidFrontBusy||nidBackBusy;
  const filteredSubZones = subZones.filter((item:any)=>String(item.parent_id)===zoneId);
  const filteredBoxes = boxes.filter((item:any)=>String(item.parent_id)===subZoneId);
  const packageControl=useRef<HTMLSelectElement>(null);
  const [discountBase,setDiscountBase]=useState<{packageId:string;value:string|null}>({packageId:"",value:null});
  const selectedPackage = packages.find((item:any)=>String(item.id)===selectedPackageId);
  const presetStart=presetLifecycle(presets);
  const startLifecycle=presetStart&&choices("billing-status").some(item=>item.value===lifecycleTransition(presetStart).billing_status)?presetStart:null;
  const startPair=startLifecycle?lifecycleTransition(startLifecycle):{status:"inactive",billing_status:"pending"};
  const billingDefault=startPair.billing_status;
  const extended={
    district:presetSuggestion(presets,"district","",choices("district")),
    upazila:presetSuggestion(presets,"upazila","",choices("upazila")),
    client_type:presetSuggestion(presets,"clientType",choices("client-type").length===1?choices("client-type")[0].value:"",choices("client-type")),
    connection_type:presetSuggestion(presets,"connectionType",choices("connection-type").length===1?choices("connection-type")[0].value:"",choices("connection-type")),
    connection_date:presetSuggestion(presets,"activationDate",joiningDate),
    billing_start_month:presetSuggestion(presets,"billingMonth",billingMonth),
  };
  type ExtendedKey=keyof typeof extended;
  const [extendedValues,setExtendedValues]=useState<Record<ExtendedKey,string>>(()=>Object.fromEntries(Object.entries(extended).map(([key,preset])=>[key,preset.initial])) as Record<ExtendedKey,string>);
  const [conditionValues,setConditionValues]=useState<Record<string,string>>({status:startPair.status,billing_status:billingDefault,client_type:extended.client_type.initial,connection_type:extended.connection_type.initial});
  const changeExtended=(key:ExtendedKey,value:string)=>{
    setExtendedValues(old=>({...old,[key]:value}));
    if(conditionSources.includes(key))setConditionValues(old=>({...old,[key]:value}));
  };
  const extendedHint=(key:ExtendedKey)=>extended[key].suggestion?<Chips items={[extended[key].suggestion!]} active={extendedValues[key]} onPick={value=>changeExtended(key,value)}/>:null;
  const conditions={...conditionValues,protocol_type:protocol};
  const required=(id:string)=>{const spec=layout.fields.find(f=>f.id===id);return !!spec && entryRequired(spec,conditions);};
  const serverRequired=!policy&&required("package_server");
  const missingServerMessage=t("Choose a package linked to a server for PPPoE.");
  useEffect(()=>{
    const control=packageControl.current;
    if (!control) return;
    const message=serverRequired && selectedPackage && !selectedPackage.server_name ? missingServerMessage : "";
    const previouslyInvalid=control.validity.customError;
    control.setCustomValidity(message);
    if(previouslyInvalid && !message) control.dispatchEvent(new Event("input",{bubbles:true}));
  },[serverRequired,selectedPackage,missingServerMessage]);
  const [selfPicked,setSelfPicked]=useState<Record<"connectedBy"|"assignedTo",boolean>>(()=>({connectedBy:!!selfStaff&&!!presets?.enabled.connectedBy&&!presets.clean,assignedTo:!!selfStaff&&!!presets?.enabled.assignedTo&&!presets.clean}));
  function staffField(name:"connected_by"|"assigned_to",preset:"connectedBy"|"assignedTo") {
    const mine=selfPicked[preset]?selfStaff:null;
    return <div className="client-form-stack">
      <EmployeeChoice key={name+(mine?"-self":"")} required={required(name)} label={fieldLabel(name)} name={name} staff={staffIdentities??staff}
        identity={staffIdentities?(mine?{initialIds:[mine.id]}:{}):undefined} initial={!staffIdentities&&mine?[mine.name]:[]} selectLabel={t("Select")}/>
      {presets?.clean&&presets.enabled[preset]&&selfStaff&&!selfPicked[preset]&&<Chips items={[{value:"self",label:selfStaff.name}]} active="" onPick={()=>setSelfPicked(old=>({...old,[preset]:true}))}/>}
    </div>;
  }
  function fieldLabel(id:string) {
    const label=layout.fields.find(f=>f.id===id)?.label || id;
    if(id==="monthly_bill_override" && label==="Monthly Bill") return t("Monthly Bill (৳)");
    if(id==="username" && protocol==="pppoe" && label==="Username / IP") return "PPPoE Username";
    return t(label);
  }
  const inputs:Record<string,React.ReactNode>={
    name:<Field required={required("name")} label={fieldLabel("name")} name="name" placeholder="Full name as on ID"/>,
    name_bn:<Field required={required("name_bn")} label={fieldLabel("name_bn")} name="name_bn"/>,
    father_name:<Field required={required("father_name")} label={fieldLabel("father_name")} name="father_name"/>,
    mother_name:<Field required={required("mother_name")} label={fieldLabel("mother_name")} name="mother_name"/>,
    gender:<Field required={required("gender")} label={fieldLabel("gender")} name="gender"><select required={required("gender")} name="gender" style={inputStyle}><option value="">{t("Select")}</option><option value="male">{t("Male")}</option><option value="female">{t("Female")}</option><option value="other">Other</option></select></Field>,
    date_of_birth:<CustomerAgeField label={fieldLabel("date_of_birth")} required={required("date_of_birth")}/>,
    occupation:<Field required={required("occupation")} label={fieldLabel("occupation")} name="occupation"/>,
    nid_number:<Field required={required("nid_number")} label={fieldLabel("nid_number")} name="nid_number"/>,
    registration_form_no:<Field required={required("registration_form_no")} label={fieldLabel("registration_form_no")} name="registration_form_no"/>,
    special_note:<div className="client-note"><Field required={required("special_note")} label={fieldLabel("special_note")} name="special_note" multiline/></div>,
    customer_photo:<Field required={required("customer_photo")} label={fieldLabel("customer_photo")} name="customer_photo" type="file"/>,
    registration_form_photo:<Field required={required("registration_form_photo")} label={fieldLabel("registration_form_photo")} name="registration_form_photo" type="file"/>,
    nid_photo:<CustomerNidDocuments label={fieldLabel("nid_photo")} compact side="front" required={required("nid_photo")} onScanBusyChange={setNidFrontBusy}/>,
    nid_back_photo:<CustomerNidDocuments label={fieldLabel("nid_back_photo")} compact side="back" required={required("nid_back_photo")} onScanBusyChange={setNidBackBusy}/>,
    mobile_number:<Field required={required("mobile_number")} label={fieldLabel("mobile_number")} name="mobile_number" type="tel"/>,
    phone:<Field required={required("phone")} label={fieldLabel("phone")} name="phone" type="tel"/>,
    email:<div><Field name="email" label={fieldLabel("email")} required={required("email")}><input type="email" {...auto.email} required={required("email")} style={inputStyle}/></Field>{auto.emailHint}</div>,
    district:<div className="client-form-stack"><Field required={required("district")} label={fieldLabel("district")} name="district"><select value={extendedValues.district} onChange={e=>changeExtended("district",e.currentTarget.value)} name="district" required={required("district")} style={inputStyle}><option value="">{t("Select")}</option>{choices("district").map(x=><option key={x.value} value={x.value}>{x.label}</option>)}</select></Field>{extendedHint("district")}</div>,
    upazila:<div className="client-form-stack"><Field required={required("upazila")} label={fieldLabel("upazila")} name="upazila"><select value={extendedValues.upazila} onChange={e=>changeExtended("upazila",e.currentTarget.value)} name="upazila" required={required("upazila")} style={inputStyle}><option value="">{t("Select")}</option>{choices("upazila").map(x=><option key={x.value} value={x.value}>{x.label}</option>)}</select></Field>{extendedHint("upazila")}</div>,
    road_number:<Field required={required("road_number")} label={fieldLabel("road_number")} name="road_number"/>,
    house_number:<Field required={required("house_number")} label={fieldLabel("house_number")} name="house_number"/>,
    present_address:<div className="client-span-two"><Field required={required("present_address")} label={fieldLabel("present_address")} name="present_address"><textarea required={required("present_address")} name="present_address" rows={3} style={inputStyle} value={presentAddress} onChange={e=>setPresentAddress(e.target.value)}/></Field></div>,
    permanent_address:<div className="client-span-two client-form-stack"><Field required={required("permanent_address")} label={fieldLabel("permanent_address")} name="permanent_address"><textarea required={required("permanent_address")} name="permanent_address" rows={3} style={inputStyle} readOnly={sameAddress} value={sameAddress?presentAddress:permanentAddress} onChange={e=>setPermanentAddress(e.target.value)}/></Field>
          <label><input type="checkbox" name="same_as_present" value="1" checked={sameAddress} onChange={e=>setSameAddress(e.target.checked)}/> {t("Same as Present Address (copy it when saved)")}</label></div>,
    facebook_url:<Field required={required("facebook_url")} label={fieldLabel("facebook_url")} name="facebook_url"/>,
    linkedin_url:<Field required={required("linkedin_url")} label={fieldLabel("linkedin_url")} name="linkedin_url"/>,
    twitter_url:<Field required={required("twitter_url")} label={fieldLabel("twitter_url")} name="twitter_url"/>,
    location:<CustomerMapPicker label={fieldLabel("location")}/>,
    package_server:<div className="client-form-stack"><Field required={required("package_server")} label={fieldLabel("package_server")} name="package_server">
          <input readOnly aria-label={t("Server")} style={inputStyle} value={selectedPackage?.server_name || ""} placeholder={selectedPackage?t("No linked server"):t("Select Package")}/>
        </Field><ClientParentPlace places={places} routerId={selectedPackage?.router_id}/></div>,
    protocol_type:<Field required={required("protocol_type")} label={fieldLabel("protocol_type")} name="protocol_type"><select required={required("protocol_type")} name="protocol_type" value={protocol} onChange={e=>setProtocol(e.currentTarget.value)} style={inputStyle}><option value="">{t("Select Protocol")}</option>{choices("protocol-type").map(x=><option key={x.value} value={x.value}>{x.label}</option>)}</select></Field>,
    zone:<div className="client-form-stack">{presets?.clean&&defaultZone&&<div className="workflow-chips"><button type="button" onClick={()=>{setZoneId(String(defaultZone.id));setSubZoneId("")}}>{String(defaultZone.name)}</button></div>}
          <Field required={required("zone")} label={fieldLabel("zone")} name="zone"><select required={required("zone")} name="zone" value={zoneId} onChange={e=>{const next=e.target.value,children=subZones.filter(item=>String(item.parent_id)===next);setZoneId(next);setSubZoneId(children.length===1?String(children[0].id):"");}} style={inputStyle}><option value="">{t("Select Zone")}</option>{zones.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
          {canManageLocations && <div className="client-location-add"><strong style={{fontSize:11,color:"#21465e",fontWeight:700,cursor:"default"}}>＋ Add Zone</strong><div style={{display:"flex",gap:5,marginTop:6}}><input value={quickZoneName} onChange={e=>{setQuickZoneName(e.target.value);setQuickTarget("");}} maxLength={120} placeholder="New Zone name" style={{...inputStyle,minHeight:34,padding:7}}/><button type="button" disabled={locationFetcher.state!=="idle"} onClick={()=>{setQuickTarget("zone");if(quickZoneName.trim())locationFetcher.submit({intent:"quick-add-location",category:"zone",location_name:quickZoneName.trim()},{method:"post"});}} style={{background:"#21465e",color:"#fff",border:0,borderRadius:8,padding:"0 10px"}}>Add</button></div>{quickTarget==="zone" && locationFetcher.state==="idle" && locationFetcher.data?.error && <small className="client-field-error" role="alert">{locationFetcher.data.error}</small>}</div>}
        </div>,
    sub_zone:<div className="client-form-stack">
          <Field required={required("sub_zone")} label={fieldLabel("sub_zone")} name="sub_zone"><select required={required("sub_zone")} name="sub_zone" value={subZoneId} onChange={e=>setSubZoneId(e.target.value)} disabled={!zoneId} style={inputStyle}><option value="">{t("Select Sub Zone")}</option>{filteredSubZones.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
          {canManageLocations && <div className="client-location-add"><strong style={{fontSize:11,color:zoneId?"#21465e":"#94a3b8",fontWeight:700,cursor:zoneId?"pointer":"not-allowed"}}>＋ Add Sub Zone</strong><div style={{display:"flex",gap:5,marginTop:6}}><input value={quickSubZoneName} onChange={e=>{setQuickSubZoneName(e.target.value);setQuickTarget("");}} disabled={!zoneId} maxLength={120} placeholder="New Sub Zone" style={{...inputStyle,minHeight:34,padding:7}}/><button type="button" disabled={!zoneId||locationFetcher.state!=="idle"} onClick={()=>{setQuickTarget("sub-zone");if(quickSubZoneName.trim())locationFetcher.submit({intent:"quick-add-location",category:"sub-zone",parent_id:zoneId,location_name:quickSubZoneName.trim()},{method:"post"});}} style={{background:"#21465e",color:"#fff",border:0,borderRadius:8,padding:"0 10px",opacity:zoneId?1:.5}}>Add</button></div>{quickTarget==="sub-zone" && locationFetcher.state==="idle" && locationFetcher.data?.error && <small className="client-field-error" role="alert">{locationFetcher.data.error}</small>}</div>}
        </div>,
    box_id:<div className="client-form-stack">
          <Field required={required("box_id")} label={fieldLabel("box_id")} name="box_id"><select key={subZoneId} required={required("box_id")} name="box_id" disabled={!subZoneId} defaultValue={filteredBoxes.length===1?String(filteredBoxes[0].id):""} style={inputStyle}><option value="">{t("Select Box")}</option>{filteredBoxes.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
          {canManageLocations && <div className="client-location-add"><strong style={{fontSize:11,color:subZoneId?"#21465e":"#94a3b8",fontWeight:700,cursor:subZoneId?"pointer":"not-allowed"}}>＋ Add Box</strong><div style={{display:"flex",gap:5,marginTop:6}}><input value={quickBoxName} onChange={e=>{setQuickBoxName(e.target.value);setQuickTarget("");}} disabled={!subZoneId} maxLength={120} placeholder="New Box name" style={{...inputStyle,minHeight:34,padding:7}}/><button type="button" disabled={!subZoneId||locationFetcher.state!=="idle"} onClick={()=>{setQuickTarget("box");if(quickBoxName.trim())locationFetcher.submit({intent:"quick-add-location",category:"box",parent_id:subZoneId,location_name:quickBoxName.trim()},{method:"post"});}} style={{background:"#21465e",color:"#fff",border:0,borderRadius:8,padding:"0 10px",opacity:subZoneId?1:.5}}>Add</button></div>{quickTarget==="box" && locationFetcher.state==="idle" && locationFetcher.data?.error && <small className="client-field-error" role="alert">{locationFetcher.data.error}</small>}</div>}
        </div>,
    connection_type:<div className="client-form-stack"><Field required={required("connection_type")} label={fieldLabel("connection_type")} name="connection_type"><select value={extendedValues.connection_type} onChange={e=>changeExtended("connection_type",e.currentTarget.value)} required={required("connection_type")} name="connection_type"  style={inputStyle}><option value="">Select</option>{choices("connection-type").map(x=><option key={x.value} value={x.value}>{x.label}</option>)}</select></Field>{extendedHint("connection_type")}</div>,
    cable_requirement_m:<Field required={required("cable_requirement_m")} label={fieldLabel("cable_requirement_m")} name="cable_requirement_m" type="number"/>,
    fiber_code:<Field required={required("fiber_code")} label={fieldLabel("fiber_code")} name="fiber_code" placeholder="Cable or route reference"/>,
    core_number:<Field required={required("core_number")} label={fieldLabel("core_number")} name="core_number"/>,
    core_color:<CoreColor label={fieldLabel("core_color")} required={required("core_color")} />,
    device_type:<Field required={required("device_type")} label={fieldLabel("device_type")} name="device_type"/>,
    device_serial:<div className="client-form-stack client-mac-field"><Field required={required("device_serial")} label={fieldLabel("device_serial")} name="device_serial" placeholder="ONU MAC / serial number"/><CustomerMacScanner targetName="device_serial" compactLabel={t("Scan")}/></div>,
    vendor:<Field required={required("vendor")} label={fieldLabel("vendor")} name="vendor"/>,
    purchase_date:<Field required={required("purchase_date")} label={fieldLabel("purchase_date")} name="purchase_date" type="date"/>,
    client_code:<div><Field name="client_code" label={fieldLabel("client_code")} required={required("client_code")}><input type="text" {...auto.code} required={required("client_code")} style={inputStyle}/></Field>{auto.codeHint}</div>,
    package_id:<div className="workflow-wide"><Field required={required("package_id")} label={fieldLabel("package_id")} name="package_id"><PackagePicker packages={packages as {id:number;name:string;speed_mbps:number;price:number}[]} popular={popular??[]} value={selectedPackageId} required={required("package_id")} onPick={setSelectedPackageId} selectRef={packageControl} style={inputStyle}/></Field></div>,
    monthly_bill_override:<MonthlyBillField label={fieldLabel("monthly_bill_override")} key={selectedPackageId} price={selectedPackage?.price??null} editable={canEditMonthlyBill} onAmount={value=>setDiscountBase({packageId:selectedPackageId,value})}/>,
    mikrotik_profile:<Field required={required("mikrotik_profile")} label={fieldLabel("mikrotik_profile")} name="mikrotik_profile"><input required={required("mikrotik_profile")} key={selectedPackageId} name="mikrotik_profile" style={inputStyle} readOnly={!!selectedPackage?.profile_name} defaultValue={selectedPackage?.profile_name || ""} placeholder={t("Router profile name")}/></Field>,
    client_type:<div className="client-form-stack"><Field required={required("client_type")} label={fieldLabel("client_type")} name="client_type"><select value={extendedValues.client_type} onChange={e=>changeExtended("client_type",e.currentTarget.value)} required={required("client_type")} name="client_type"  style={inputStyle}><option value="">{t("Select Type")}</option>{choices("client-type").map(x=><option key={x.value} value={x.value}>{x.label}</option>)}</select></Field>{extendedHint("client_type")}</div>,
    billing_status:<ClientLifecycleStatus creating start={startLifecycle??undefined} items={choices("billing-status")} initial={{status:"inactive",billing_status:"pending"}} required={required("billing_status")} invoice={tools?.invoice??null} onPick={pair=>setConditionValues(old=>({...old,...pair}))}/>,
    username:<div><Field name="username" label={fieldLabel("username")} required={required("username")}><input type="text" {...auto.login} required={required("username")} style={inputStyle}/></Field>{(popPrefixes as Record<string,string>|undefined)?.[selectedPackageId]&&<small className="client-pop-prefix">{uiLanguage==="bn"?"এই POP-এর প্রিফিক্স "+popPrefixes[selectedPackageId]+" সেভ করার সময় শুরুতে যোগ হবে।":"The POP prefix "+popPrefixes[selectedPackageId]+" is added to the start when you save."}</small>}{auto.userHint}</div>,
    pppoe_secret:<div className="client-form-field"><label className="jos-field-caption" htmlFor="new-client-password"><ClientFieldIcon field="pppoe_secret"/>{fieldLabel("pppoe_secret")}{required("pppoe_secret") && <em className="client-required" aria-hidden="true"> *</em>}</label>
          <div className="client-password"><input id="new-client-password" {...auto.password} name="pppoe_secret" required={required("pppoe_secret")&&!auto.fixed} type={showPppoeSecret?"text":"password"} autoComplete="new-password" maxLength={256} placeholder={auto.fixed?"Default ••••••":t("Enter PPPoE password")} style={inputStyle}/>
          {auto.fixed&&<><input type="hidden" name="use_fixed" value="yes"/><input type="hidden" name="preset_revision" value={presets?.revision}/></>}
          <button type="button" aria-label="Generate a new random password" onClick={auto.generate}>↻</button><button type="button" aria-controls="new-client-password" aria-pressed={showPppoeSecret} onClick={()=>setShowPppoeSecret(v=>!v)} aria-label={showPppoeSecret?"Hide PPPoE Secret":"Show PPPoE Secret"}>{t(showPppoeSecret?"Hide":"Show")}</button></div>{auto.passHint}<CustomerFieldMessage name="pppoe_secret" value={required("pppoe_secret")}/>
        </div>,
    connection_date:<div className="client-form-stack"><Field required={required("connection_date")} label={fieldLabel("connection_date")} name="connection_date"><input name="connection_date" type="date" required={required("connection_date")} value={extendedValues.connection_date} onChange={e=>changeExtended("connection_date",e.currentTarget.value)} style={inputStyle}/></Field>{extendedHint("connection_date")}</div>,
    billing_start_month:<div className="client-form-stack"><Field required={required("billing_start_month")} label={fieldLabel("billing_start_month")} name="billing_start_month"><input name="billing_start_month" type="month" required={required("billing_start_month")} value={extendedValues.billing_start_month} onChange={e=>changeExtended("billing_start_month",e.currentTarget.value)} style={inputStyle}/></Field>{extendedHint("billing_start_month")}</div>,
    expire_date:<Field required={required("expire_date")} label={fieldLabel("expire_date")} name="expire_date" type="date"/>,
    billing_day:<Cycle tools={tools} required={required("billing_day")} rate={String(selectedPackage?.price??"")} joining={extendedValues.connection_date} status={conditionValues.status} billingStatus={conditionValues.billing_status} clientType={conditionValues.client_type} billingMonth={extendedValues.billing_start_month}/>,
    reference_by:<Field required={required("reference_by")} label={fieldLabel("reference_by")} name="reference_by"/>,
    connected_by:staffField("connected_by","connectedBy"),
    assigned_to:staffField("assigned_to","assignedTo"),
    affiliate_id:<Field required={required("affiliate_id")} label={fieldLabel("affiliate_id")} name="affiliate_id"/>,
    is_vip:<label className="client-flag"><span><input required={required("is_vip")} type="checkbox" name="is_vip" value="1"/> {fieldLabel("is_vip")}{required("is_vip") && <em className="client-required"> *</em>}</span></label>,
    greeting:null,
    ekyc:<div className="client-identity-check"><CustomerKycOcr heading={fieldLabel("ekyc")} compact onBusyChange={setKycBusy}/><div className="client-consent-details"><strong>{t("Signed consent and onboarding")}</strong><CustomerOnboardingExtras phoneField="mobile_number" compact/></div></div>
  };
  function renderFields(section:EntrySection) {
    const fields=layout.fields.filter(f=>f.id!=="greeting"&&f.section===section && !f.hidden&&!(policy&&replacedNetworkFields.includes(f.id)));
    const render=(f:EntryField)=><React.Fragment key={f.id}>{f.kind==="standard"?inputs[f.id]:<Field name={f.id} label={f.label} required={required(f.id)} multiline={f.kind==="textarea"} type={f.kind==="textarea"?"text":f.kind}/>}</React.Fragment>;
    // Tenant-defined sections use exactly the published order, without the standard row groups.
    const standard=["identity","contact","network","service"].includes(section);
    const rows=standard
      ? renderClientRows(referenceServiceConnectionFields(referenceServiceNote(fields,layout.fields,section),
          layout.fields.filter(f=>!policy||!replacedNetworkFields.includes(f.id)),section),section,render,t("Address"))
      : fields.map(render);
    if(tools?.trace&&fields.some(f=>f.id==="fiber_code"))
      rows.push(<FiberTrace key={"trace-new"} value={tools.trace} sources={tools.sources} splitters={tools.splitters}/>);
    return rows;
  }
  return <main className="new-customer-page">
    <header className="client-form-intro">
      <div><Link to="/customers">{t("Customers")}</Link><h1>{t("Add New Client")}</h1></div>
      <div className="client-entry-header-actions">{canEditPresets&&<Link className="client-preset-link" to="/settings/billing-grace">{t("Form presets")}</Link>}{canManageFields && <CustomerEntrySettings layout={layout} used={used}/>}<span className="client-form-key"><em className="client-required" aria-hidden="true">*</em> {t("Required fields")}</span></div>
    </header>
    <ClientQuickAddProvider allowed={!!canQuickConfigure} zoneId={zoneId} subZoneId={subZoneId}><CustomerFieldIssues issue={result && "field" in result && typeof result.field==="string"?result as {field:string;error:string}:null}>
    <Form method="post" encType="multipart/form-data" onChange={e=>{
      const el=e.target;
      if(el instanceof HTMLInputElement&&["name","mobile_number"].includes(el.name))auto.change(el.name,el.value);
      if(el instanceof HTMLSelectElement && conditionSources.includes(el.name)) setConditionValues(values=>({...values,[el.name]:el.value}));
    }} onSubmit={e=>{if(kycBusy)e.preventDefault();else guardSubmit(e,submitting);}} style={{background:"transparent",borderRadius:10,padding:0}}>

      {result?.error && !("field" in result)&&<div role="alert" style={{background:"#fee2e2",color:"#991b1b",padding:12,borderRadius:9,marginBottom:12,fontSize:13}}>{result.error}{"priceLock" in result&&result.priceLock&&<PriceLockOverride/>}</div>}
      {!layout.sections.some(part=>part.id==="service")&&policy&&inventory&&<ClientNetworkFields places={places} key={selectedPackageId} policy={policy} inventory={inventory} packageId={selectedPackageId} onProtocol={setProtocol}/>}
      <input type="hidden" name="request_id" value={createRequestId.current}/>
      <input type="hidden" name="entry_revision" value={layout.revision}/>
      <input type="hidden" name="client_profile" value="Home"/>
      <ClientGroupedSections sections={layout.sections} extra={<>{discountVatRates!=null&&<PermanentDiscountFields t={t} amount={Number((discountBase.packageId===selectedPackageId?discountBase.value:null)??selectedPackage?.price??0)} vatRate={discountVatRates[Number(selectedPackageId)]??0} vatControls={vatControls} packageId={Number(selectedPackageId)}/>}<PublishedFields sections={publishedSections}/>{studio&&<DynamicCustomFields view={studio}/>}</>}>
        {layout.sections.map(({id:section})=><div key={section} data-form-part={section}
          className={"registration-grid"+(section==="contact"&&isReferenceContactLayout(layout.fields)?" client-reference-contact":"")}>
          {section==="service"&&policy&&inventory&&<ClientNetworkFields places={places} key={selectedPackageId} policy={policy} inventory={inventory} packageId={selectedPackageId} onProtocol={setProtocol}/>}{renderFields(section)}
        </div>)}
      </ClientGroupedSections>
      <div className="new-customer-action-bar" style={{display:"flex",justifyContent:"flex-end",alignItems:"center",gap:12,flexWrap:"wrap",padding:"14px 16px",background:"#fff",border:"1px solid #dce4f0",borderRadius:10,boxShadow:"0 1px 3px rgba(15,35,55,.06)",position:"sticky",bottom:8,zIndex:20}}><div style={{display:"flex",gap:10,alignItems:"center"}}>
        <Link to="/customers" style={{padding:"10px 20px",border:"1px solid #cbd5e1",borderRadius:7,color:"#334155",fontSize:13,fontWeight:700}}>Go to Client List</Link>
        <LoadingSubmitButton type="submit" pending={submitting} disabled={kycBusy} style={{padding:"11px 24px",border:0,borderRadius:7,background:"#0759ed",color:"#fff",fontWeight:700,fontSize:13,opacity:kycBusy?.5:1}}>{kycBusy?"Processing KYC…":"Save & Exit"}</LoadingSubmitButton>
      </div></div>
    </Form>
    </CustomerFieldIssues></ClientQuickAddProvider>
  </main>;
}


