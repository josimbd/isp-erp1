export async function readSmsReportBalances(db:D1Database,gaps:string[]){
  let balanceRows:Array<{key:string;value:string;updated_at:string}>=[];
  try{({results:balanceRows}=await db.prepare("SELECT key,value,updated_at FROM settings WHERE key LIKE 'sms_balance:owner_standalone:%'").all<{key:string;value:string;updated_at:string}>());}catch{gaps.push("balances");}
  const balances:Record<string,{amount:number;unit:string;updatedAt:string;source:string}>={};
  for(const row of balanceRows){
    const provider=row.key.slice("sms_balance:owner_standalone:".length);
    if(!/^[a-z][a-z0-9_-]{0,63}$/.test(provider)||provider==="constructor")continue;
    try{const value=JSON.parse(row.value);if(typeof value.amount==="number"&&Number.isFinite(value.amount)&&value.amount>=0&&["sms","BDT"].includes(value.unit))balances[provider]={amount:value.amount,unit:value.unit,updatedAt:row.updated_at,source:value.source==='live'?'live':'manual'};}catch{/* Invalid manual balance is unavailable. */}
  }
 return balances;
}
