export type SerialEntry={serial:string;mac:string|null};
export const serialListLimit=200;
const hex=/^(?:[0-9A-F]{12}|(?:[0-9A-F]{2}[:-]){5}[0-9A-F]{2})$/i;
export const formatMac=(value:string)=>value.replace(/[:-]/g,"").toUpperCase().match(/../g)!.join(":");

/** One device per line: "SERIAL" or "SERIAL, MAC". Spreadsheet columns paste as tabs. */
export function parseSerialList(text:string):{units:SerialEntry[];error:string|null}{
 const units:SerialEntry[]=[],serials=new Set<string>(),macs=new Set<string>();
 const rows=text.split(/\r?\n/).map(row=>row.trim()).filter(Boolean);
 if(rows.length>serialListLimit)return {units:[],error:"Add up to 200 devices at a time."};
 for(const [index,row] of rows.entries()){
  const [serial,rawMac="",...rest]=row.split(/[\t,;]/.test(row)?/[\t,;]+/:/\s+/).map(v=>v.trim()).filter(Boolean),line=" (line "+(index+1)+")";
  if(rest.length||!serial||serial.length>100||/[\p{Cc}\p{Cf}]/u.test(serial))return {units:[],error:"Use one serial and an optional MAC on each line."+line};
  if(rawMac&&!hex.test(rawMac))return {units:[],error:"Check the MAC address."+line};
  const mac=rawMac?formatMac(rawMac):null,key=serial.toLowerCase();
  if(serials.has(key)||mac&&macs.has(mac))return {units:[],error:"The same serial or MAC is entered twice."+line};
  serials.add(key);if(mac)macs.add(mac);
  units.push({serial,mac});
 }
 return {units,error:null};
}
