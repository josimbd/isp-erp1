// Client onboarding defaults. These are suggestions only; the real customer
// action always validates the submitted, editable fields.
export type ClientFormPresets = {
  revision:number; district:string; upazila:string; zone:string; clientType:string;
  billingStatus:string; clientCodePrefix:string; usernamePrefix:string;
  autoUsername:boolean; autoPassword:boolean; activationDate:string; billingMonth:string;
};
export type PresetOptions={
  district:readonly string[];upazila:readonly string[];zone:readonly string[];
  clientType:readonly string[];billingStatus:readonly string[];
};
export const defaultClientFormPresets:ClientFormPresets={
  revision:0,district:"",upazila:"",zone:"",clientType:"",billingStatus:"pending",
  clientCodePrefix:"CLIENT",usernamePrefix:"pppoe",autoUsername:true,autoPassword:false,
  activationDate:"today",billingMonth:"current"
};
function validDate(value:string) {
  if(!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value))return false;
  const date=new Date(value+"T00:00:00Z");
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
}
export function validateClientFormPresets(value:unknown):ClientFormPresets {
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Invalid Client Form Presets.");
  const input=value as Record<string,unknown>;
  function str(key:string,max=120) {
    const raw=input[key];
    if(typeof raw!=="string"||raw!==raw.trim()||raw.length>max||/[\u0000-\u001f\u007f]/.test(raw))throw Error("Invalid preset: "+key);
    return raw;
  }
  if(!Number.isSafeInteger(input.revision)||Number(input.revision)<0||Number(input.revision)>=Number.MAX_SAFE_INTEGER)throw Error("Invalid preset revision.");
  const revision=Number(input.revision);
  const clientCodePrefix=str("clientCodePrefix",24),usernamePrefix=str("usernamePrefix",24);
  if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$/.test(clientCodePrefix)||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$/.test(usernamePrefix))throw Error("Use a short letter/number prefix with hyphen or underscore.");
  if(typeof input.autoUsername!=="boolean"||typeof input.autoPassword!=="boolean")throw Error("Invalid automatic ID or password option.");
  const activationDate=str("activationDate"),billingMonth=str("billingMonth");
  if(activationDate&&activationDate!=="today"&&!validDate(activationDate))throw Error("Choose a valid activation date or Today.");
  if(billingMonth&&billingMonth!=="current"&&!/^\d{4}-(0[1-9]|1[0-2])$/.test(billingMonth))throw Error("Choose a valid billing month or Current month.");
  const zone=str("zone",20);
  if(zone&&(!/^\d+$/.test(zone)||!Number.isSafeInteger(Number(zone))||Number(zone)<1||String(Number(zone))!==zone))throw Error("Invalid Zone.");
  return {revision,district:str("district"),upazila:str("upazila"),zone,clientType:str("clientType"),billingStatus:str("billingStatus",30),
    clientCodePrefix,usernamePrefix,autoUsername:input.autoUsername,autoPassword:input.autoPassword,activationDate,billingMonth};
}
export function unavailablePresetFields(value:ClientFormPresets,options:PresetOptions){
  return (["district","upazila","zone","clientType","billingStatus"] as const).filter(key=>value[key]&&!options[key].includes(value[key]));
}
export function effectiveClientFormPresets(value:ClientFormPresets,options:PresetOptions){
  const result={...value};
  for(const key of unavailablePresetFields(value,options)){
    result[key]=key==="billingStatus"&&options.billingStatus.includes("pending")?"pending":"";
  }
  return result;
}
export function clientPresetSuggestions(value:ClientFormPresets,today:string,randomSuffix:string){
  if(!validDate(today)||!/^[a-fA-F0-9]{12}$/.test(randomSuffix))throw Error("Invalid suggestion input.");
  const suffix=randomSuffix.toUpperCase();
  const suggestedCode=value.clientCodePrefix+"-"+suffix;
  const login=value.usernamePrefix.toLowerCase()+"-u-"+suffix.toLowerCase();
  return {joiningDate:value.activationDate==="today"?today:value.activationDate,
    billingMonth:value.billingMonth==="current"?today.slice(0,7):value.billingMonth,
    suggestedCode,
    // Names are independently editable and never equal the client code (a
    // separate unique identifier in the existing customer save contract).
    suggestedUsername:value.autoUsername?(login===suggestedCode.toLowerCase()?value.usernamePrefix.toLowerCase()+"-login-"+suffix.toLowerCase():login):""};
}
export function createRandomPppoePassword(){
  const bytes=crypto.getRandomValues(new Uint8Array(18));
  return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
}

