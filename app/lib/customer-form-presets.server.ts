import {configurationChoices,choicesSql} from "./configuration-options";
import {defaultClientFormPresets,validateClientFormPresets,unavailablePresetFields,type ClientFormPresets,type PresetOptions} from "./customer-form-presets";

const key="customer.entry.presets";
export async function readClientFormPresets(db:D1Database):Promise<ClientFormPresets>{
 const row=await db.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<{value:string}>();
 return row?validateClientFormPresets(JSON.parse(row.value)):{...defaultClientFormPresets};
}
// Installation-owned settings are in the verified installation D1 binding.
// Session and headquarters authorization are enforced by the calling action.
export async function saveClientFormPresets(db:D1Database,actorId:number,raw:string){
 try{
  const value=validateClientFormPresets(JSON.parse(raw));
  const [current,options,zones]=await Promise.all([
   db.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<{value:string}>(),
   db.prepare(choicesSql).all<{category:string;name:string;code:string|null;status:string}>(),
   db.prepare("SELECT id FROM config_options WHERE category='zone' AND status='active'").all<{id:number}>()
  ]);
  const prior=current?validateClientFormPresets(JSON.parse(current.value)):defaultClientFormPresets;
  if(value.revision!==prior.revision)return {error:"Client form presets changed. Reload before saving."};
  const choices=(category:string)=>configurationChoices(options.results,category).map(x=>x.value);
  const available:PresetOptions={district:choices("district"),upazila:choices("upazila"),zone:zones.results.map(x=>String(x.id)),clientType:choices("client-type"),billingStatus:choices("billing-status")};
  const unavailable=unavailablePresetFields(value,available);
  if(unavailable.length)return {error:"Unavailable preset options: "+unavailable.join(", ")+". Reload the active choices."};
  // Preserve the installation defaults if another administrator saved first.
  const saved={...value,revision:value.revision+1},json=JSON.stringify(saved);
  const change=current?db.prepare("UPDATE settings SET value=? WHERE key=? AND value=?").bind(json,key,current.value):
    db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(key,json);
  const audit=db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'customer.form.presets','customers','configuration',?,? WHERE changes()=1").bind(actorId,key,JSON.stringify({revision:saved.revision}));
  const [result]=await db.batch([change,audit]);
  return result.meta?.changes===1?{saved:true,revision:saved.revision}:{error:"Client form presets changed. Reload before saving."};
 }catch(error){return {error:error instanceof Error?error.message:"Could not save client form presets."};}
}

