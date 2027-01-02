#!/usr/bin/env node
// Invoice and monthly billing emails carry only the tenant's own published name
// and portal origin. Appearance and provider calls are stubbed; nothing is sent.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
if (!vm.SourceTextModule) {
  const child=spawnSync(process.execPath,['--experimental-vm-modules',fileURLToPath(import.meta.url)],{stdio:'inherit'});
  process.exit(child.status??1);
}
let companyName='',appearanceFails=false;
const sent=[];
const fetch=async(url,init)=>{sent.push({url,key:init.headers.Authorization,body:JSON.parse(init.body)});return new Response('{}',{status:200});};
let ownChannel={};
const context=vm.createContext({URL,Response,Intl,JSON,String,console,fetch});
const settings=new vm.SyntheticModule(['published'],function(){this.setExport('published',async()=>{if(appearanceFails)throw new Error('no appearance');return {revision:1,config:{branding:{companyName}}};});},{context,identifier:'ui-settings.server'});
const otp=new vm.SyntheticModule(['savedChannels'],function(){this.setExport('savedChannels',async()=>ownChannel);},{context,identifier:'otp-settings.server'});
const source=stripTypeScriptTypes(readFileSync('app/lib/email.ts','utf8'),{mode:'strip'});
const mod=new vm.SourceTextModule(source,{context,identifier:'app/lib/email.ts',importModuleDynamically:async spec=>{const m={'./ui-settings.server':settings,'./otp-settings.server':otp}[spec];assert.ok(m,'unexpected import '+spec);if(m.status==='unlinked')await m.link(()=>{});if(m.status!=='evaluated')await m.evaluate();return m;}});
const managed=new vm.SyntheticModule(['billingEmailManaged','sendManagedInvoiceEmail'],function(){this.setExport('billingEmailManaged',()=>false);this.setExport('sendManagedInvoiceEmail',async()=>{throw new Error('managed lane not expected');});},{context,identifier:'billing-email.server'});
await mod.link(spec=>{assert.equal(spec,'./billing-email.server');return managed;});
await mod.evaluate();
const {sendInvoiceEmail,sendMonthlyBillingEmail,invoiceEmailReady}=mod.namespace;
const env={DB:{},RESEND_API_KEY:'k',INVOICE_FROM_EMAIL:'billing@isp.example.invalid'};
const invoice={to:'client@example.invalid',customerName:'Rahim',invoiceNumber:'INV-7',amount:1050,dueDate:'2027-01-10'};
const last=()=>sent.at(-1).body;
const brandFree=b=>assert.doesNotMatch(JSON.stringify(b),/jupiter/i,'no other installation brand');

companyName='Padma Net';
assert.equal((await sendInvoiceEmail(env,{...invoice,invoiceUrl:'https://erp.padma.example.invalid/invoice/abc'})).success,true);
assert.equal(last().from,'Padma Net <billing@isp.example.invalid>');
assert.match(last().subject,/^Padma Net invoice INV-7$/);
assert.match(last().html,/<h2[^>]*>Padma Net<\/h2>/);
assert.match(last().html,/https:\/\/erp\.padma\.example\.invalid\/client\/login/);
brandFree(last());
console.log('PASS invoice email uses the tenant name and the invoice link origin for the portal');

companyName='Bad" <x@evil>, Name\r\nBcc: y';
await sendInvoiceEmail(env,{...invoice,invoiceUrl:'https://erp.padma.example.invalid/invoice/abc'});
assert.doesNotMatch(last().from.split(' <')[0],/[<>"\r\n,;]/);
assert.match(last().from,/ <billing@isp\.example\.invalid>$/);
console.log('PASS tenant name cannot break or extend the From header');

companyName='';appearanceFails=true;
await sendMonthlyBillingEmail({...env,INVOICE_FROM_NAME:'Meghna Fiber'},invoice);
assert.equal(last().from,'Meghna Fiber <billing@isp.example.invalid>');
assert.doesNotMatch(last().html,/href=/,'no portal link without a configured origin');
assert.doesNotMatch(last().text,/Sign in:/);
brandFree(last());
console.log('PASS monthly email falls back to the sender binding and omits an unknown portal link');

await sendMonthlyBillingEmail({...env,PUBLIC_APP_URL:'https://portal.meghna.example.invalid/some/path/'},invoice);
assert.equal(last().from,'billing@isp.example.invalid');
assert.match(last().html,/href="https:\/\/portal\.meghna\.example\.invalid\/client\/login"/);
assert.match(last().html,/contact your internet service provider/);
assert.doesNotMatch(last().html,/<h2/);
brandFree(last());
console.log('PASS monthly email with no name sends from the address alone and uses the configured portal origin');

const before=sent.length;
assert.equal((await sendInvoiceEmail({DB:{}},{...invoice,invoiceUrl:'https://x.example.invalid/i'})).success,false);
assert.equal(sent.length,before,'nothing sent without a provider');
console.log('PASS unconfigured provider sends nothing');

// A hosted ISP has no installation bindings: its own saved channel is used, never another sender.
appearanceFails=false;companyName='Padma Net';
const hosted={DB:{}};
ownChannel={};
assert.equal(await invoiceEmailReady(hosted),false);
assert.match((await sendInvoiceEmail(hosted,{...invoice,invoiceUrl:'https://padma.example.invalid/i/1'})).error,/^Email provider not configured/);
ownChannel={RESEND_API_KEY:'own-key-123456',EMAIL_FROM:'Padma Billing <bill@padma.example.invalid>'};
assert.equal(await invoiceEmailReady(hosted),true);
assert.equal((await sendInvoiceEmail(hosted,{...invoice,invoiceUrl:'https://padma.example.invalid/i/1'})).success,true);
assert.equal(last().from,'Padma Billing <bill@padma.example.invalid>');assert.equal(sent.at(-1).key,'Bearer own-key-123456');
ownChannel={RESEND_API_KEY:'own-key-123456',EMAIL_FROM:'bill@padma.example.invalid'};
await sendMonthlyBillingEmail(hosted,invoice);
assert.equal(last().from,'Padma Net <bill@padma.example.invalid>');
ownChannel={RESEND_API_KEY:'own-key-123456',EMAIL_FROM:'not-an-address'};
assert.equal(await invoiceEmailReady(hosted),false);
ownChannel={RESEND_API_KEY:'own-key-123456',EMAIL_FROM:'bill@padma.example.invalid'};
await sendInvoiceEmail({...env},{...invoice,invoiceUrl:'https://padma.example.invalid/i/1'});
assert.equal(sent.at(-1).key,'Bearer k','installation bindings come first');
console.log('PASS a hosted ISP sends invoice email only with its own saved channel; installation bindings come first');
