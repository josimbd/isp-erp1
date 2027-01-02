import {hostEnabled,HostError,type HostEnv} from "./joslink-sms-host.server";

/** JOSLink shared channels, host side (the owner's installation).
 *
 * For every client ISP and every payment or message channel the owner picks,
 * in System Hub, whether the ISP runs its own setup or the owner's: one
 * account of the owner's per ISP ("separate") or, for payments only, one
 * shared account that finds the ISP by client code ("single"). Every option
 * starts off and every ISP starts on its own setup.
 *
 * Money collected for an ISP goes to an append-only ledger in paisa with the
 * charge in force at that moment, and leaves it only through a payout batch
 * that the owner approved. Client ISPs are the top-level JOSLink accounts, so
 * this needs JOSLINK_SMS_HOST as well as JOSLINK_SHARED_CHANNELS "on". */
export type SharedEnv=HostEnv&{JOSLINK_SHARED_CHANNELS?:string};
export const PAYMENT_CHANNELS=["bkash_checkout","nagad_checkout","bkash_paybill","nagad_paybill","portal"] as const;
export const MESSAGE_CHANNELS=["sms","email","whatsapp","telegram"] as const;
export const CHANNELS=[...PAYMENT_CHANNELS,...MESSAGE_CHANNELS] as const;
export type Channel=typeof CHANNELS[number];
export type PaymentChannel=typeof PAYMENT_CHANNELS[number];
export type Option="separate"|"single";
export type Mode="own"|Option;
type Isp={account_id:string;label:string;enabled:number};
type Charge={percent_bp:number;fixed_paisa:number;fee_bearer:"isp"|"owner"};

const ACCOUNT_ID=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const REFERENCE=/^[A-Za-z0-9._/-]{4,100}$/;
const MAX_AMOUNT=1_000_000_000;
const now=()=>Date.now();
const isChannel=(v:unknown):v is Channel=>CHANNELS.includes(v as Channel);
export const isPaymentChannel=(v:unknown):v is PaymentChannel=>PAYMENT_CHANNELS.includes(v as PaymentChannel);
const paisa=(v:unknown,max=MAX_AMOUNT)=>Number.isSafeInteger(v)&&(v as number)>0&&(v as number)<=max?v as number:(()=>{throw new HostError("INVALID_AMOUNT");})();

export function sharedEnabled(e:SharedEnv){return e.JOSLINK_SHARED_CHANNELS==="on"&&hostEnabled(e);}
function requireShared(e:SharedEnv){if(!sharedEnabled(e))throw new HostError("SHARED_CHANNELS_OFF",404);}
function channel(v:unknown){if(!isChannel(v))throw new HostError("INVALID_CHANNEL");return v;}
function paymentChannel(v:unknown){if(!isPaymentChannel(v))throw new HostError("INVALID_CHANNEL");return v;}
function option(ch:Channel,v:unknown):Option{
 if(v!=="separate"&&v!=="single")throw new HostError("INVALID_OPTION");
 if(v==="single"&&!isPaymentChannel(ch))throw new HostError("SINGLE_IS_FOR_PAYMENTS");
 return v;
}

/** Only top-level accounts are ISPs; branch and POP accounts never hold a mode. */
async function isp(e:SharedEnv,id:unknown){
 if(typeof id!=="string"||!ACCOUNT_ID.test(id))throw new HostError("INVALID_ACCOUNT");
 const row=await e.DB.prepare("SELECT account_id,label,enabled FROM joslink_sms_accounts WHERE account_id=? AND parent_account_id IS NULL").bind(id).first<Isp>();
 if(!row)throw new HostError("ACCOUNT_NOT_FOUND",404);
 return row;
}
async function optionOn(e:SharedEnv,ch:Channel,opt:Option){
 return !!await e.DB.prepare("SELECT 1 AS ok FROM joslink_channel_options WHERE channel=? AND option=? AND enabled=1").bind(ch,opt).first();
}
/** The setup an ISP uses now. A mode whose owner option was switched off, or
 * an ISP that is turned off, falls back to the ISP's own setup. */
export async function modeFor(e:SharedEnv,accountId:string,ch:Channel):Promise<Mode>{
 requireShared(e);
 const row=await e.DB.prepare("SELECT m.mode FROM joslink_channel_modes m JOIN joslink_sms_accounts a ON a.account_id=m.account_id WHERE m.account_id=? AND m.channel=? AND a.enabled=1 AND a.parent_account_id IS NULL").bind(accountId,channel(ch)).first<{mode:Mode}>();
 if(!row||row.mode==="own")return "own";
 return await optionOn(e,ch,row.mode)?row.mode:"own";
}

/** Charge in paisa: percent in basis points rounded half up, plus the fixed part,
 * never more than the amount collected. */
export function chargeFor(amount:number,c:Pick<Charge,"percent_bp"|"fixed_paisa">){
 const percent=Math.floor((amount*c.percent_bp+5000)/10000);
 return Math.min(amount,percent+c.fixed_paisa);
}
export const payable=async(e:SharedEnv,accountId:string)=>
 (await e.DB.prepare("SELECT COALESCE(SUM(amount_paisa),0) AS n FROM joslink_collection_ledger WHERE account_id=?").bind(accountId).first<{n:number}>())?.n??0;

/** One shared account for many ISPs: a client code is routed only when exactly
 * one ISP on "single" mode has it. None or more than one refuses the payment,
 * so no money is taken for a code that could belong to the wrong ISP. */
export type CodeMatch={account_id:string};
export function routeSingleCode(matches:readonly CodeMatch[]):{ok:true;account_id:string}|{ok:false;reason:"NOT_FOUND"|"AMBIGUOUS"}{
 const ids=[...new Set(matches.map(m=>m.account_id))];
 if(ids.length===1)return {ok:true,account_id:ids[0]};
 return {ok:false,reason:ids.length?"AMBIGUOUS":"NOT_FOUND"};
}

export type Collection={account_id:string;channel:PaymentChannel;provider_reference:string;amount_paisa:number;provider_fee_paisa?:number};
/** Record money the owner's account received for one ISP. Server-side callers
 * only, after the provider verified the payment. Money already received is
 * always recorded, even if the ISP's setup changed since the payment began.
 * A repeat of the same channel and provider transaction changes nothing. */
export async function recordCollection(e:SharedEnv,input:Collection){
 requireShared(e);
 const ch=paymentChannel(input.channel),a=await isp(e,input.account_id);
 if(!REFERENCE.test(input.provider_reference))throw new HostError("INVALID_REFERENCE");
 const amount=paisa(input.amount_paisa),fee=input.provider_fee_paisa===undefined||input.provider_fee_paisa===0?0:paisa(input.provider_fee_paisa);
 const key=ch+":"+input.provider_reference;
 const seen=await e.DB.prepare("SELECT account_id,amount_paisa FROM joslink_collection_ledger WHERE collection_key=? AND kind='collection'").bind(key).first<{account_id:string;amount_paisa:number}>();
 if(seen){
  if(seen.account_id!==a.account_id||seen.amount_paisa!==amount)throw new HostError("COLLECTION_CONFLICT",409);
  return {recorded:false,collection_key:key};
 }
 const c=await e.DB.prepare("SELECT percent_bp,fixed_paisa,fee_bearer FROM joslink_channel_charges WHERE account_id=? AND channel=?").bind(a.account_id,ch).first<Charge>()??{percent_bp:0,fixed_paisa:0,fee_bearer:"isp" as const};
 const charge=chargeFor(amount,c),t=now(),rows=[
  e.DB.prepare("INSERT INTO joslink_collection_ledger(account_id,channel,kind,amount_paisa,collection_key,created_at_ms) VALUES(?,?,'collection',?,?,?)").bind(a.account_id,ch,amount,key,t),
 ];
 if(charge>0)rows.push(e.DB.prepare("INSERT INTO joslink_collection_ledger(account_id,channel,kind,amount_paisa,collection_key,percent_bp,fixed_paisa,created_at_ms) VALUES(?,?,'charge',?,?,?,?,?)").bind(a.account_id,ch,-charge,key,c.percent_bp,c.fixed_paisa,t));
 if(fee>0&&c.fee_bearer==="isp")rows.push(e.DB.prepare("INSERT INTO joslink_collection_ledger(account_id,channel,kind,amount_paisa,collection_key,created_at_ms) VALUES(?,?,'provider_fee',?,?,?)").bind(a.account_id,ch,-fee,key,t));
 await e.DB.batch(rows);
 return {recorded:true,collection_key:key,charge_paisa:charge};
}

/** A refunded or reversed payment: the whole collection goes back and the
 * owner's charge is returned. Once only. */
export async function reverseCollection(e:SharedEnv,collectionKey:string,staffId:number|null){
 requireShared(e);
 const c=await e.DB.prepare("SELECT account_id,channel,amount_paisa FROM joslink_collection_ledger WHERE collection_key=? AND kind='collection'").bind(collectionKey).first<{account_id:string;channel:PaymentChannel;amount_paisa:number}>();
 if(!c)throw new HostError("COLLECTION_NOT_FOUND",404);
 if(await e.DB.prepare("SELECT 1 AS ok FROM joslink_collection_ledger WHERE collection_key=? AND kind='reversal'").bind(collectionKey).first())return {reversed:false};
 const charge=await e.DB.prepare("SELECT amount_paisa FROM joslink_collection_ledger WHERE collection_key=? AND kind='charge'").bind(collectionKey).first<{amount_paisa:number}>(),t=now();
 const rows=[e.DB.prepare("INSERT INTO joslink_collection_ledger(account_id,channel,kind,amount_paisa,collection_key,created_at_ms,actor_staff_id) VALUES(?,?,'reversal',?,?,?,?)").bind(c.account_id,c.channel,-c.amount_paisa,collectionKey,t,staffId)];
 if(charge)rows.push(e.DB.prepare("INSERT INTO joslink_collection_ledger(account_id,channel,kind,amount_paisa,collection_key,created_at_ms,actor_staff_id) VALUES(?,?,'charge_refund',?,?,?,?)").bind(c.account_id,c.channel,-charge.amount_paisa,collectionKey,t,staffId));
 await e.DB.batch(rows);
 return {reversed:true};
}

export async function sharedOverview(e:SharedEnv){
 requireShared(e);
 const [isps,options,modes,charges,payouts,batches,totals]=await Promise.all([
  e.DB.prepare("SELECT account_id,label,enabled FROM joslink_sms_accounts WHERE parent_account_id IS NULL ORDER BY label LIMIT 500").all<Isp>(),
  e.DB.prepare("SELECT channel,option,enabled FROM joslink_channel_options").all<{channel:Channel;option:Option;enabled:number}>(),
  e.DB.prepare("SELECT account_id,channel,mode FROM joslink_channel_modes").all<{account_id:string;channel:Channel;mode:Mode}>(),
  e.DB.prepare("SELECT account_id,channel,percent_bp,fixed_paisa,fee_bearer FROM joslink_channel_charges").all<Charge&{account_id:string;channel:PaymentChannel}>(),
  e.DB.prepare("SELECT account_id,frequency,weekday,method,destination_label FROM joslink_payout_settings").all<{account_id:string;frequency:string;weekday:number|null;method:string;destination_label:string|null}>(),
  e.DB.prepare("SELECT batch_id,account_id,amount_paisa,status,created_at_ms,approved_at_ms,closed_at_ms FROM joslink_payout_batches ORDER BY batch_id DESC LIMIT 100").all(),
  e.DB.prepare("SELECT account_id,COALESCE(SUM(amount_paisa),0) AS payable_paisa,COALESCE(SUM(CASE WHEN kind='collection' THEN amount_paisa END),0) AS collected_paisa,COALESCE(-SUM(CASE WHEN kind IN('charge','charge_refund') THEN amount_paisa END),0) AS charges_paisa FROM joslink_collection_ledger GROUP BY account_id").all<{account_id:string;payable_paisa:number;collected_paisa:number;charges_paisa:number}>(),
 ]);
 const on=new Set(options.results.filter(o=>o.enabled===1).map(o=>o.channel+":"+o.option));
 return {
  channels:CHANNELS.map(ch=>({channel:ch,payment:isPaymentChannel(ch),separate:on.has(ch+":separate"),single:isPaymentChannel(ch)&&on.has(ch+":single")})),
  isps:isps.results.map(a=>{
   const total=totals.results.find(t=>t.account_id===a.account_id);
   return {...a,
    modes:Object.fromEntries(CHANNELS.map(ch=>[ch,modes.results.find(m=>m.account_id===a.account_id&&m.channel===ch)?.mode??"own"])),
    charges:Object.fromEntries(charges.results.filter(c=>c.account_id===a.account_id).map(c=>[c.channel,{percent_bp:c.percent_bp,fixed_paisa:c.fixed_paisa,fee_bearer:c.fee_bearer}])),
    payout:payouts.results.find(p=>p.account_id===a.account_id)??{frequency:"manual",weekday:null,method:"bank",destination_label:null},
    payable_paisa:total?.payable_paisa??0,collected_paisa:total?.collected_paisa??0,charges_paisa:total?.charges_paisa??0};
  }),
  batches:batches.results,
 };
}

/** Owner changes from System Hub. The route checks the Hub PIN and writes the
 * audit log; this enforces the rules on every value. */
export async function sharedChange(e:SharedEnv,input:Record<string,unknown>,staffId:number){
 requireShared(e);
 const t=now();
 switch(input.op){
  case "option":{
   const ch=channel(input.channel),opt=option(ch,input.option);
   if(typeof input.enabled!=="boolean")throw new HostError("INVALID_ENABLED");
   await e.DB.prepare("INSERT INTO joslink_channel_options(channel,option,enabled,updated_at_ms,updated_by) VALUES(?,?,?,?,?) ON CONFLICT(channel,option) DO UPDATE SET enabled=excluded.enabled,updated_at_ms=excluded.updated_at_ms,updated_by=excluded.updated_by").bind(ch,opt,input.enabled?1:0,t,staffId).run();
   return {channel:ch,option:opt,enabled:input.enabled};
  }
  case "mode":{
   const a=await isp(e,input.account_id),ch=channel(input.channel);
   const mode:Mode=input.mode==="own"?"own":option(ch,input.mode);
   if(mode!=="own"&&!await optionOn(e,ch,mode))throw new HostError("OPTION_OFF",409);
   await e.DB.prepare("INSERT INTO joslink_channel_modes(account_id,channel,mode,updated_at_ms,updated_by) VALUES(?,?,?,?,?) ON CONFLICT(account_id,channel) DO UPDATE SET mode=excluded.mode,revision=revision+1,updated_at_ms=excluded.updated_at_ms,updated_by=excluded.updated_by").bind(a.account_id,ch,mode,t,staffId).run();
   return {account_id:a.account_id,channel:ch,mode};
  }
  case "charge":{
   const a=await isp(e,input.account_id),ch=paymentChannel(input.channel);
   const bp=input.percent_bp,fixed=input.fixed_paisa;
   if(!Number.isSafeInteger(bp)||(bp as number)<0||(bp as number)>10000)throw new HostError("INVALID_PERCENT");
   if(!Number.isSafeInteger(fixed)||(fixed as number)<0||(fixed as number)>10000000)throw new HostError("INVALID_FIXED");
   if(input.fee_bearer!=="isp"&&input.fee_bearer!=="owner")throw new HostError("INVALID_FEE_BEARER");
   await e.DB.prepare("INSERT INTO joslink_channel_charges(account_id,channel,percent_bp,fixed_paisa,fee_bearer,updated_at_ms,updated_by) VALUES(?,?,?,?,?,?,?) ON CONFLICT(account_id,channel) DO UPDATE SET percent_bp=excluded.percent_bp,fixed_paisa=excluded.fixed_paisa,fee_bearer=excluded.fee_bearer,updated_at_ms=excluded.updated_at_ms,updated_by=excluded.updated_by").bind(a.account_id,ch,bp,fixed,input.fee_bearer,t,staffId).run();
   return {account_id:a.account_id,channel:ch};
  }
  case "payout-settings":{
   const a=await isp(e,input.account_id);
   const frequency=input.frequency;if(frequency!=="manual"&&frequency!=="daily"&&frequency!=="weekly")throw new HostError("INVALID_FREQUENCY");
   const weekday=frequency==="weekly"?input.weekday:null;
   if(frequency==="weekly"&&(!Number.isInteger(weekday)||(weekday as number)<0||(weekday as number)>6))throw new HostError("INVALID_WEEKDAY");
   if(input.method!=="bank"&&input.method!=="bkash"&&input.method!=="nagad")throw new HostError("INVALID_METHOD");
   // A short name for where the money goes. Account numbers are never stored here.
   const label=typeof input.destination_label==="string"&&input.destination_label.trim()?input.destination_label.trim().slice(0,80):null;
   if(label&&(label.match(/\d/g)?.length??0)>=6)throw new HostError("NO_ACCOUNT_NUMBERS");
   await e.DB.prepare("INSERT INTO joslink_payout_settings(account_id,frequency,weekday,method,destination_label,updated_at_ms,updated_by) VALUES(?,?,?,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET frequency=excluded.frequency,weekday=excluded.weekday,method=excluded.method,destination_label=excluded.destination_label,updated_at_ms=excluded.updated_at_ms,updated_by=excluded.updated_by").bind(a.account_id,frequency,weekday,input.method,label,t,staffId).run();
   return {account_id:a.account_id};
  }
  case "payout-propose":{
   const a=await isp(e,input.account_id),amount=await payable(e,a.account_id);
   if(amount<=0)throw new HostError("NOTHING_TO_PAY",409);
   try{await e.DB.prepare("INSERT INTO joslink_payout_batches(account_id,amount_paisa,created_at_ms,created_by) VALUES(?,?,?,?)").bind(a.account_id,amount,t,staffId).run();}
   catch{throw new HostError("PAYOUT_ALREADY_OPEN",409);}
   return {account_id:a.account_id,amount_paisa:amount};
  }
  case "payout-approve":{
   const b=await batch(e,input.batch_id);
   // The amount is checked again: money that moved since the proposal blocks approval.
   if(b.status!=="proposed")throw new HostError("PAYOUT_NOT_PROPOSED",409);
   if(await payable(e,b.account_id)<b.amount_paisa)throw new HostError("PAYABLE_CHANGED",409);
   const r=await e.DB.prepare("UPDATE joslink_payout_batches SET status='approved',approved_at_ms=?,approved_by=? WHERE batch_id=? AND status='proposed'").bind(t,staffId,b.batch_id).run();
   if(!r.meta?.changes)throw new HostError("PAYOUT_NOT_PROPOSED",409);
   return {batch_id:b.batch_id,status:"approved"};
  }
  case "payout-paid":{
   const b=await batch(e,input.batch_id),ref=input.paid_reference;
   if(b.status!=="approved")throw new HostError("PAYOUT_NOT_APPROVED",409);
   if(typeof ref!=="string"||!/^[A-Za-z0-9._/-]{4,120}$/.test(ref))throw new HostError("INVALID_REFERENCE");
   await e.DB.batch([
    e.DB.prepare("INSERT INTO joslink_collection_ledger(account_id,kind,amount_paisa,batch_id,reference,created_at_ms,actor_staff_id) VALUES(?,'payout',?,?,?,?,?)").bind(b.account_id,-b.amount_paisa,b.batch_id,ref,t,staffId),
    e.DB.prepare("UPDATE joslink_payout_batches SET status='paid',paid_reference=?,closed_at_ms=?,closed_by=? WHERE batch_id=? AND status='approved'").bind(ref,t,staffId,b.batch_id),
   ]);
   return {batch_id:b.batch_id,status:"paid"};
  }
  case "payout-cancel":{
   const b=await batch(e,input.batch_id);
   const r=await e.DB.prepare("UPDATE joslink_payout_batches SET status='cancelled',closed_at_ms=?,closed_by=? WHERE batch_id=? AND status IN('proposed','approved')").bind(t,staffId,b.batch_id).run();
   if(!r.meta?.changes)throw new HostError("PAYOUT_CLOSED",409);
   return {batch_id:b.batch_id,status:"cancelled"};
  }
  case "reverse":{
   if(typeof input.collection_key!=="string")throw new HostError("INVALID_REFERENCE");
   return reverseCollection(e,input.collection_key,staffId);
  }
 }
 throw new HostError("UNKNOWN_OPERATION");
}
async function batch(e:SharedEnv,id:unknown){
 if(!Number.isSafeInteger(id)||(id as number)<=0)throw new HostError("INVALID_BATCH");
 const b=await e.DB.prepare("SELECT batch_id,account_id,amount_paisa,status FROM joslink_payout_batches WHERE batch_id=?").bind(id).first<{batch_id:number;account_id:string;amount_paisa:number;status:string}>();
 if(!b)throw new HostError("BATCH_NOT_FOUND",404);
 return b;
}

/** What one ISP may see about itself: its setup per channel, its charges, what
 * it is owed and its recent entries. Never another ISP's data or any owner
 * credential. */
export async function ispStatement(e:SharedEnv,accountId:string){
 requireShared(e);
 const a=await isp(e,accountId);
 const [modes,charges,entries,batches]=await Promise.all([
  Promise.all(CHANNELS.map(async ch=>[ch,await modeFor(e,a.account_id,ch)] as const)),
  e.DB.prepare("SELECT channel,percent_bp,fixed_paisa,fee_bearer FROM joslink_channel_charges WHERE account_id=?").bind(a.account_id).all<Charge&{channel:string}>(),
  e.DB.prepare("SELECT entry_id,channel,kind,amount_paisa,created_at_ms FROM joslink_collection_ledger WHERE account_id=? ORDER BY entry_id DESC LIMIT 100").bind(a.account_id).all(),
  e.DB.prepare("SELECT batch_id,amount_paisa,status,created_at_ms,closed_at_ms FROM joslink_payout_batches WHERE account_id=? ORDER BY batch_id DESC LIMIT 20").bind(a.account_id).all(),
 ]);
 return {account_id:a.account_id,modes:Object.fromEntries(modes),charges:charges.results,payable_paisa:await payable(e,a.account_id),entries:entries.results,payouts:batches.results};
}
