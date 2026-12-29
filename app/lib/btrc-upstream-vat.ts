import {parseBandwidthMoney,parseBandwidthVat} from "./bandwidth-money";

export type VatMode="disabled"|"included"|"excluded";
export type VatBasis="recorded"|"excluding"|"including";
export const upstreamVatView="btrc.upstream.vat.view";
export const upstreamVatManage="btrc.upstream.vat.manage";
export const disVatView="btrc.dis.vat.view";
const maxMinor=100_000_000_000;
const round=(n:bigint,d:bigint)=>(n+d/2n)/d;
function minor(value:string|number){
 const n=parseBandwidthMoney(String(value));
 if(n>maxMinor)throw RangeError("Invalid amount");
 return n;
}
export function upstreamAutoPrice(bandwidth:string|number,unit:string|number){
 const raw=round(BigInt(minor(bandwidth))*BigInt(minor(unit)),100n);
 if(raw>BigInt(maxMinor))throw RangeError("Invalid purchase price");
 return Number(raw)/100;
}
function split(raw:number,mode:VatMode,bps:number){
 const price=BigInt(raw),rate=BigInt(bps);
 const base=mode==="included"?round(price*10000n,10000n+rate):price;
 const total=mode==="excluded"?price+round(price*rate,10000n):price;
 return {base:Number(base),total:Number(total)};
}
export function upstreamVatSnapshot(input:{bandwidth:string|number;unit:string|number;price:string|number;selection:string;mode:string;rate:string;actor:number;at:string}){
 if(!["disabled","included","excluded"].includes(input.mode)||!["auto","manual"].includes(input.selection)||
  !Number.isSafeInteger(input.actor)||input.actor<=0||typeof input.at!=="string"||!Number.isFinite(Date.parse(input.at))||new Date(input.at).toISOString()!==input.at)throw RangeError("Invalid VAT evidence");
 const mode=input.mode as VatMode,bps=parseBandwidthVat(input.rate);
 if(mode==="disabled"&&bps!==0)throw RangeError("Tax-free purchase requires zero VAT");
 const quantityCenti=minor(input.bandwidth),rawUnitMinor=minor(input.unit);
 const rawPriceMinor=input.selection==="auto"?Number(round(BigInt(quantityCenti)*BigInt(rawUnitMinor),100n)):minor(input.price);
 if(!Number.isSafeInteger(rawPriceMinor)||rawPriceMinor>maxMinor)throw RangeError("Invalid purchase price");
 const unit=split(rawUnitMinor,mode,bps),purchase=split(rawPriceMinor,mode,bps);
 return {version:1,mode,rateBps:bps,selection:input.selection,quantityCenti,rawUnitMinor,rawPriceMinor,
  unitBaseMinor:unit.base,unitTotalMinor:unit.total,baseMinor:purchase.base,totalMinor:purchase.total,actor:input.actor,at:input.at};
}
export type UpstreamVat=ReturnType<typeof upstreamVatSnapshot>;
export function readUpstreamVat(row:{vat_snapshot_json?:string|null;bandwidth_allocation:number;unit_price:number;buying_price:number;created_by?:number|null}):UpstreamVat|null{
 if(!row.vat_snapshot_json)return null;
 try{
  const stored=JSON.parse(row.vat_snapshot_json) as UpstreamVat;
  if(stored.version!==1||!Number.isInteger(stored.rateBps)||stored.actor!==row.created_by)return null;
  const expected=upstreamVatSnapshot({bandwidth:row.bandwidth_allocation,unit:row.unit_price,price:row.buying_price,
   selection:stored.selection,mode:stored.mode,rate:String(stored.rateBps/100),actor:stored.actor,at:stored.at});
  if(expected.rawPriceMinor!==minor(row.buying_price)||Object.keys(stored).length!==Object.keys(expected).length||
    Object.entries(expected).some(([key,value])=>stored[key as keyof UpstreamVat]!==value))return null;
  return expected;
 }catch{return null;}
}
export async function upstreamVatReady(db:D1Database){
 const [column,guards]=await Promise.all([
  db.prepare("SELECT name FROM pragma_table_info('btrc_upstream_records') WHERE name='vat_snapshot_json'").first(),
  db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='trigger' AND name IN ('btrc_upstream_vat_insert_guard','btrc_upstream_vat_immutable')").first<{n:number}>()
 ]);
 return {column:!!column,ready:!!column&&guards?.n===2};
}
