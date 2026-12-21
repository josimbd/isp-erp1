import {Form} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import type {InventoryWorkspaceSettings} from "../lib/inventory-workspace-settings.server";

const featureLabels={
 inventory:"Inventory & POS",pos:"Fast POS",walkIn:"Walk-in sales",
 vendorLinks:"Vendor-linked purchases",serialTracking:"Serial / MAC tracking",requireSerial:"Require serial for applicable equipment",
 requireMac:"Require MAC for applicable equipment",ispOnly:"ISP-only inventory",industryCatalog:"Industry Catalog",cameraScan:"Camera scan",photoAutofill:"Photo autofill",stockTransfer:"Stock transfers",subscriberDeviceLink:"Client device assignment",
} as const;

export function InventoryWorkspaceSettingsPanel({settings,action,exclusionOptions}:{settings:InventoryWorkspaceSettings;action:string;exclusionOptions?:{branches:{id:number;name:string}[];items:{id:number;name:string}[]}}){
 const {t}=useUiLanguage();
 const {flags,rules,revision,categories,units}=settings;
 const check=(name:string,label:string,value=false)=><label><input type="checkbox" name={name} value="1" defaultChecked={value}/> {t(label)}</label>;
 const edit=(kind:"category"|"unit",item?:{id:string;name:string;active:boolean;isp?:boolean;serialized?:boolean})=>
  <Form method="post" key={item?.id??"new"} action={action} className="expired-grid">
   <input type="hidden" name="revision" value={revision}/><input type="hidden" name="id" value={item?.id??""}/>
   <label>{t(kind==="category"?"Category":"Unit")}<input name="name" maxLength={kind==="category"?140:80} defaultValue={item?.name} required/></label>
   {check("active","Enabled",item?.active??true)}
   {kind==="category"&&<>{check("isp","ISP / network category",item?.isp)}{check("serialized","Serial / MAC applies",item?.serialized)}</>}
   <button name="intent" value={kind==="category"?"inventory-category-save":"inventory-unit-save"}>{t(item?"Save":"Add")}</button>
  </Form>;
 return <section key={revision} className="support-workspace" data-section-key="inventory-workspace-settings">
  <h2>{t("Inventory Settings")}</h2>
  <Form method="post" action={action} className="expired-grid">
   <input type="hidden" name="revision" value={revision}/>
   <fieldset><legend>{t("Features")}</legend>{Object.keys(featureLabels).map(key=>{
    const k=key as keyof typeof featureLabels;return <div key={k}>{check(k,featureLabels[k],flags[k])}</div>;
   })}</fieldset>
   <fieldset><legend>{t("Inventory rules")}</legend>
    <label>{t("Default warranty months")}<input type="number" name="warrantyMonths" min="0" max="120" defaultValue={rules.warrantyMonths} required/></label>
    <label>{t("Low-stock threshold")}<input type="number" name="lowStockThreshold" min="0" max="1000000" defaultValue={rules.lowStockThreshold} required/></label>
    <label>{t("POS receipt footer")}<textarea name="receiptFooter" maxLength={500} defaultValue={rules.receiptFooter}/></label>
    <p>{t("Duplicate serial prevention and negative stock protection are always enforced.")}</p>
   </fieldset>
   <button name="intent" value="inventory-settings-save">{t("Save inventory settings")}</button>
  </Form>
  {exclusionOptions&&<Form method="post" action={action} className="expired-grid">
   <input type="hidden" name="revision" value={revision}/>
   <p>{t("Hide selected inventory records from this workspace without deleting any history.")}</p>
   <fieldset><legend>{t("Hidden branches")}</legend>{exclusionOptions.branches.map(row=><label key={row.id}>
    <input type="checkbox" name="hiddenBranchId" value={row.id} defaultChecked={settings.hiddenBranchIds.includes(row.id)}/> {row.name}
   </label>)}</fieldset>
   <fieldset><legend>{t("Hidden products")}</legend>{exclusionOptions.items.map(row=><label key={row.id}>
    <input type="checkbox" name="hiddenItemId" value={row.id} defaultChecked={settings.hiddenItemIds.includes(row.id)}/> {row.name}
   </label>)}</fieldset>
   <button name="intent" value="inventory-exclusions-save">{t("Save workspace exclusions")}</button>
  </Form>}
  <h3>{t("Categories")}</h3>
  {categories.map(category=>edit("category",category))}{edit("category")}
  <h3>{t("Units")}</h3>
  {units.map(unit=>edit("unit",unit))}{edit("unit")}
 </section>;
}
