export const joslinkActivationEvent="joslink-license-activation-required";
export function isJoslinkActivation(value:unknown):boolean{
 return !!value&&typeof value==="object"&&"activation_path" in value&&value.activation_path==="/joslink-license/activate";
}
export function showJoslinkActivation(status:number,value:unknown){
 if(status===402&&isJoslinkActivation(value)&&typeof window!=="undefined")window.dispatchEvent(new Event(joslinkActivationEvent));
}
