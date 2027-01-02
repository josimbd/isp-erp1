import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import {DatabaseSync} from 'node:sqlite';

const db=new DatabaseSync(':memory:');
db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT); CREATE TABLE customers(id INTEGER PRIMARY KEY,custom_form_data TEXT); CREATE TABLE erp_ui_capabilities(resource_key TEXT,resource_kind TEXT,verb TEXT)');
const customId='custom_00000000-0000-4000-8000-000000000001';
db.prepare('INSERT INTO customers VALUES(1,?)').run(JSON.stringify({[customId]:'sample',other:'private'}));
function statement(sql,args=[]){return {
  bind:(...values)=>statement(sql,values),first:async()=>db.prepare(sql).get(...args),all:async()=>({results:db.prepare(sql).all(...args)}),
  run:async()=>({meta:{changes:db.prepare(sql).run(...args).changes}}),
};}
const ctx=vm.createContext({URL,atob,hasPermission:(s,k)=>s.permissions.includes('*')||s.permissions.includes(k),readEntryLayout:async()=>({fields:[{id:customId,kind:'text',label:'Floor',hidden:false}]})});
ctx.validConnectionButtonDesign=(await import("../app/lib/erp-appearance.ts")).validConnectionButtonDesign;
for(const file of ['customer-entry-storage.ts','list-layout.ts','list-layout.server.ts','ui-table.server.ts']){
  const source=fs.readFileSync('app/lib/'+file,'utf8').replace(/^import [^\n]+;\r?\n/gm,'');
  vm.runInContext(stripTypeScriptTypes(source,{mode:'strip'}).replace(/\bexport /g,''),ctx);
}
const bind={prepare:statement},admin={permissions:['*']},reader={permissions:['customers.view']};
const layout=await ctx.readListLayout(bind,'clients');
layout.items.find(i=>i.label==='Mobile Number').permission='customers.private';
layout.items.push(ctx.listItem(customId,'Floor','column'));
layout.items.push(ctx.listItem('link_00000000-0000-4000-8000-000000000002','Open customer','row','/customers/{id}'));
const profileIcon="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6Y+4AAAAASUVORK5CYII=";
const profile=layout.items.find(i=>i.id==="profile");
Object.assign(profile,{image:profileIcon,display:"icon",symbol:"P"});
layout.items.find(i=>i.id==="usage").enabled=false;
assert.equal(ctx.validActionImage(profileIcon),true);
for(const image of ["https://external.test/pic.png","data:image/svg+xml;base64,QQ==","data:image/png;base64,QQ=="]){
  assert.equal(ctx.validActionImage(image),false);
}
assert.equal((await ctx.saveList(bind,'clients',layout)).status,200);
assert.equal((await ctx.saveList(bind,'clients',layout)).status,409);
const rows=[{id:1,phone:'fixture'}],view=await ctx.listForStaff(bind,reader,'clients',rows);
assert.equal(rows[0].phone,undefined);assert.equal(rows[0].listFields[customId],'sample');assert.equal(rows[0].listFields.other,undefined);
assert.ok(!view.items.some(i=>i.label==='Mobile Number'||i.id==='receive'));assert.equal(view.canManage,false);
assert.equal(view.items.find(i=>i.id==="profile")?.image,profileIcon);
assert.equal(view.items.some(i=>i.id==="usage"),false);
assert.ok((await ctx.listForStaff(bind,admin,'clients',[{id:1}])).items.some(i=>i.id==='receive'));
assert.equal((await ctx.readListLayout(bind,'billing')).revision,0);
const bad={...layout,revision:1,items:layout.items.map(i=>i.id.startsWith('link_')?{...i,href:'//different.example/'}:i)};
assert.equal((await ctx.saveList(bind,'clients',bad)).status,400);
// The real saved-list/publication/projection pipeline must repair legacy
// presentation while preserving field permissions and the actual revision.
for(const list of ['clients','billing']){
  const serverId=list==='clients'?'c18':'c17',statusId=list==='clients'?'c19':'c18';
  const legacy={version:2,revision:7,items:ctx.initialItems(list).map(item=>
    item.id===serverId?{...item,label:'Saved router label',text:'#123456',background:'#fedcba',enabled:false,showByDefault:false}:
    item.id===statusId?{...item,enabled:false,showByDefault:false,permission:'network.private'}:
    item.id==='profile'?{...item,place:'row-button',display:'both',symbol:'◆'}:item)};
  db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run('staff_list_layout_v1:'+list,JSON.stringify(legacy));
  db.prepare('INSERT INTO erp_ui_capabilities VALUES(?,?,?)').run(list+'.'+serverId,'column','view');
  const table={columns:legacy.items.filter(item=>item.place==='column').map(item=>({key:item.id,label:{en:item.label,bn:''},visible:![serverId,statusId].includes(item.id)}))};
  const loaded=await ctx.readListLayout(bind,list);
  const merged=await ctx.mergeTable(bind,list,loaded,table);
  assert.equal(merged.revision,7);assert.equal(merged.rosterVersion,4);assert.equal(merged.rosterOrder,'reference');
  for(const id of [serverId,statusId]){assert.equal(merged.items.find(item=>item.id===id).enabled,true);assert.equal(merged.items.find(item=>item.id===id).showByDefault,true);}
  assert.equal(merged.items.find(item=>item.id==='profile').place,'row');
  const preserved=merged.items.find(item=>item.id===serverId);
  assert.equal(preserved.label,'Saved router label');assert.equal(preserved.text,'#123456');assert.equal(preserved.background,'#fedcba');
  const allowed=await ctx.listForStaff(bind,admin,list,[{id:1}],merged);
  assert.deepEqual(Array.from(allowed.items.filter(item=>item.place==='row'&&item.id!=='receive'),item=>item.id),['profile','extend-date','message','package-scheduler','status-scheduler','history','laser','edit'],'legacy menus restore every reference action, not just initial defaults');
  assert.ok(allowed.items.some(item=>item.id===serverId));assert.ok(allowed.items.some(item=>item.id===statusId));
  const protectedRows=[{id:1,server_name:'PRIVATE-ROUTER',live_traffic:{live_pppoe_ip:'192.0.2.44',ip_state:'live',download_bps:100},connection_status:'online'}];
  const denied=await ctx.listForStaff(bind,reader,list,protectedRows,merged);
  assert.deepEqual(Array.from(denied.items.filter(item=>item.place==='row'),item=>item.id),['profile','message'],'canonical actions are filtered after normalization');
  assert.ok(!denied.items.some(item=>[serverId,statusId].includes(item.id)));
  assert.equal(protectedRows[0].server_name,undefined);assert.equal(protectedRows[0].live_traffic,undefined);assert.equal(protectedRows[0].connection_status,undefined);
  assert.equal(denied.revision,7);assert.equal(denied.rosterOrder,'reference');
  const sourceOnly={...merged,items:merged.items.map(item=>item.id===statusId?{...item,permission:''}:item)};
  const sourceRows=[{id:1,live_traffic:{live_pppoe_ip:'192.0.2.44',ip_state:'live',download_bps:100}}];
  await ctx.listForStaff(bind,reader,list,sourceRows,sourceOnly);
  assert.equal(sourceRows[0].live_traffic.live_pppoe_ip,undefined);assert.equal(sourceRows[0].live_traffic.ip_state,undefined);
  assert.equal(sourceRows[0].live_traffic.download_bps,100,'unrelated authorized telemetry remains intact');
  const edited={...loaded,items:loaded.items.map(item=>item.id===serverId?{...item,enabled:false,showByDefault:false}:item)};
  assert.equal((await ctx.saveList(bind,list,edited)).status,200);
  const explicit=await ctx.readListLayout(bind,list);
  assert.equal(explicit.revision,8);assert.equal(explicit.rosterOrder,'reference');assert.equal(explicit.items.find(item=>item.id===serverId).enabled,false);
  const republished=await ctx.mergeTable(bind,list,explicit,table);
  assert.deepEqual(Array.from(republished.items.filter(item=>item.place==='column'),item=>item.id),Array.from(explicit.items.filter(item=>item.place==='column'),item=>item.id),'older publication cannot undo a V4 saved order');
  assert.equal(republished.items.find(item=>item.id===serverId).enabled,false);assert.equal(republished.items.find(item=>item.id===serverId).showByDefault,false);
  assert.equal(republished.items.find(item=>item.id===serverId).resourcePermission,'ui.resource.column.'+list+'.'+serverId+'.view','new presentation never bypasses published field grants');
}
// Initial and pre-V4 Billing still inherit published labels. The extra
// inherited marker is transient and must not change Clients or persisted saves.
{
  const raw={version:2,revision:13,items:ctx.initialItems('billing').map(item=>item.id==='c17'?{...item,enabled:false,showByDefault:false}:item)};
  db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run('staff_list_layout_v1:billing',JSON.stringify(raw));
  const table={columns:raw.items.filter(item=>item.place==='column').map(item=>({key:item.id,label:{en:'Published '+item.id,bn:'প্রকাশিত '+item.id},visible:item.id!=='c17'}))};
  const inherited=await ctx.readListLayout(bind,'billing');
  assert.equal(inherited.billingPublicationInherited,true);assert.equal(inherited.billingRosterVersion,1);
  const merged=await ctx.mergeTable(bind,'billing',inherited,table);
  assert.equal(merged.items.find(item=>item.id==='c8').label,'Published c8');assert.equal(merged.items.find(item=>item.id==='c8').labelBn,'প্রকাশিত c8');
  assert.equal(merged.items.find(item=>item.id==='c17').enabled,true);assert.equal(merged.items.find(item=>item.id==='c17').showByDefault,true,'pre-V4 network field restoration is preserved');
  assert.deepEqual(await ctx.mergeTable(bind,'billing',merged,table),merged);
  const projected=await ctx.listForStaff(bind,admin,'billing',[],merged);
  assert.equal(projected.billingRosterVersion,1);assert.equal(Object.prototype.hasOwnProperty.call(projected,'billingPublicationInherited'),false,'inherited source bookkeeping is not needed by the roster');
  const customized={...merged,items:merged.items.map(item=>item.id==='c8'?{...item,label:'Saved package label',text:'#135790',showByDefault:false}:item)};
  assert.equal((await ctx.saveList(bind,'billing',customized)).status,200);
  const stored=JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get('staff_list_layout_v1:billing').value);
  assert.equal(stored.rosterOrder,'reference');assert.equal(stored.billingRosterVersion,1);assert.equal(Object.prototype.hasOwnProperty.call(stored,'billingPublicationInherited'),false,'transient publication inheritance is never saved');
  const saved=await ctx.mergeTable(bind,'billing',await ctx.readListLayout(bind,'billing'),table);
  assert.equal(saved.items.find(item=>item.id==='c8').label,'Saved package label');assert.equal(saved.items.find(item=>item.id==='c8').text,'#135790');assert.equal(saved.items.find(item=>item.id==='c8').showByDefault,false);
  db.prepare('DELETE FROM settings WHERE key=?').run('staff_list_layout_v1:billing');
  const fresh=await ctx.mergeTable(bind,'billing',await ctx.readListLayout(bind,'billing'),table);
  assert.equal(fresh.revision,0);assert.equal(fresh.items.find(item=>item.id==='c8').label,'Published c8','a fresh Billing list retains published label inheritance too');
}

// Billing's generic V4/custom stamp could still contain the old package-first
// order and legacy actions. Repair that one uncovered state without treating
// field visibility, labels, colors, custom links or grants as obsolete.
{
  const list='billing',linkId='link_00000000-0000-4000-8000-000000000003';
  const expectedActions=['profile','extend-date','message','package-scheduler','status-scheduler','history','laser','edit'];
  const items=ctx.initialItems(list).map(item=>{
    if(item.id==='c17')return {...item,enabled:false,showByDefault:false,label:'Chosen router label',text:'#234567',background:'#abcdef',permission:'router.private'};
    if(item.id==='c3')return {...item,showByDefault:false,label:'Contact number',labelBn:'যোগাযোগ'};
    if(item.id==='profile')return {...item,enabled:false,place:'row-button',permission:'profile.private',resourcePermission:'ui.resource.action.billing.profile.view',label:'Open chosen client',text:'#123456',background:'#fedcba',display:'icon',symbol:'P',image:profileIcon};
    if(expectedActions.includes(item.id))return {...item,enabled:false};
    return item;
  });
  items.push(ctx.listItem(customId,'Floor','column'),ctx.listItem(linkId,'Custom scoped link','row','/customers/{id}?tab=custom'));
  const stamped={version:3,revision:19,rosterVersion:4,rosterOrder:'custom',rosterActionsVersion:1,
    items:[...items.filter(item=>['c8','c9'].includes(item.id)),...items.filter(item=>!['c8','c9'].includes(item.id))]};
  const storedBefore=JSON.stringify(stamped);
  db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run('staff_list_layout_v1:billing',storedBefore);
  db.prepare('INSERT INTO erp_ui_capabilities VALUES(?,?,?)').run('billing.c3','column','view');
  const oldPublication={columns:stamped.items.filter(item=>item.place==='column').map(item=>({key:item.id,label:{en:'Old publication '+item.id,bn:''},visible:true}))};
  const loaded=await ctx.readListLayout(bind,list);
  assert.equal(loaded.revision,19);assert.equal(loaded.billingRosterVersion,1);assert.equal(loaded.rosterOrder,'reference');
  assert.equal(JSON.stringify(stamped),storedBefore,'normalization never mutates the caller’s saved object');
  assert.equal(db.prepare('SELECT value FROM settings WHERE key=?').get('staff_list_layout_v1:billing').value,storedBefore,'read-time repair does not write configuration');
  const positions=Array.from(loaded.items.filter(item=>item.place==='column'),item=>item.id);
  assert.equal(positions[0],'c2');assert.ok(positions.indexOf('c3')<positions.indexOf('c8'),'Contact precedes Package in the reference source order');
  for(const id of ['c3','c17',customId,linkId])assert.equal(JSON.stringify(loaded.items.find(item=>item.id===id)),JSON.stringify(stamped.items.find(item=>item.id===id)),'preserved saved field/link '+id);
  const beforeProfile=stamped.items.find(item=>item.id==='profile'),afterProfile=loaded.items.find(item=>item.id==='profile');
  for(const key of ['label','permission','resourcePermission','text','background','display','symbol','image','href'])assert.equal(afterProfile[key],beforeProfile[key],'preserved action '+key);
  assert.equal(afterProfile.enabled,true);assert.equal(afterProfile.place,'row');
  assert.deepEqual(Array.from(loaded.items.filter(item=>item.enabled&&item.place==='row'&&item.id!==linkId),item=>item.id),expectedActions);
  for(const id of ['kyc','monitor','devices','usage','invoices','billing','status','grace-date','changelog','statuslog'])assert.equal(loaded.items.find(item=>item.id===id).enabled,false,'legacy built-in is retired from default row menu: '+id);
  const merged=await ctx.mergeTable(bind,list,loaded,oldPublication);
  assert.equal(merged.billingRosterVersion,1);assert.equal(merged.revision,19);
  assert.deepEqual(Array.from(merged.items.filter(item=>item.place==='column'),item=>item.id),positions,'legacy publication cannot restore package-first order');
  for(const id of ['c3','c17']){
    const original=stamped.items.find(item=>item.id===id),actual=merged.items.find(item=>item.id===id);
    for(const key of ['enabled','showByDefault','label','labelBn','text','background','permission'])assert.equal(actual[key],original[key],'publication preserves saved '+id+' '+key);
    assert.equal(actual.resourcePermission,'ui.resource.column.billing.'+id+'.view');
  }
  const projected=await ctx.listForStaff(bind,admin,list,[{id:1}],merged);
  assert.equal(projected.billingRosterVersion,1,'custom-field projection carries the Billing marker');
  assert.deepEqual(Array.from(projected.items.filter(item=>item.place==='row'&&item.id!==linkId),item=>item.id),expectedActions);
  assert.equal(projected.items.some(item=>item.id==='c17'),false,'explicit V4 hidden field stays hidden');
  const firstProjection=JSON.stringify(projected);
  for(let repeat=0;repeat<3;repeat++){
    const reread=await ctx.readListLayout(bind,list),remerged=await ctx.mergeTable(bind,list,reread,oldPublication);
    assert.deepEqual(remerged,merged);assert.deepEqual(ctx.normalizeRosterLayout(list,remerged),merged);
    assert.equal(JSON.stringify(await ctx.listForStaff(bind,admin,list,[{id:1}],remerged)),firstProjection,'whole read/merge/project pipeline is idempotent');
  }
  const protectedRows=[{id:1,phone:'PRIVATE',server_name:'PRIVATE-ROUTER',connection_status:'online',live_traffic:{live_pppoe_ip:'192.0.2.9',ip_state:'live',download_bps:100}}];
  const denied=await ctx.listForStaff(bind,reader,list,protectedRows,merged);
  assert.equal(denied.billingRosterVersion,1);assert.equal(denied.items.some(item=>item.id==='profile'),false,'repair cannot grant a denied action');
  assert.equal(denied.items.some(item=>item.id==='c3'),false);assert.equal(protectedRows[0].phone,undefined);assert.equal(protectedRows[0].server_name,undefined);assert.equal(protectedRows[0].live_traffic.live_pppoe_ip,undefined);
  assert.equal(ctx.normalizeRosterLayout(list,denied).items.some(item=>item.id==='profile'),false,'a repeated pass cannot restore a permission-filtered action');
  const noCustom=await ctx.listForStaff(bind,admin,list,[],{...merged,items:merged.items.filter(item=>item.id!==customId)});
  assert.equal(noCustom.billingRosterVersion,1,'ordinary projection also carries the marker');

  // After this repair is shown, an authorized new save is intentional. Preserve
  // a subsequent Code → PPPoE → Name order, disabled canonical action, legacy action,
  // custom placement and visibility instead of repeating the one-time repair.
  const futureItems=loaded.items.map(item=>item.id==='laser'?{...item,enabled:false}:item.id==='kyc'?{...item,enabled:true}:item.id===linkId?{...item,place:'row-button'}:item);
  const future={revision:loaded.revision,items:[...['c0','c1','c2'].map(id=>futureItems.find(item=>item.id===id)),...futureItems.filter(item=>!['c0','c1','c2'].includes(item.id))]};
  assert.equal((await ctx.saveList(bind,list,future)).status,200);
  const saved=JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get('staff_list_layout_v1:billing').value);
  assert.equal(saved.billingRosterVersion,1);assert.equal(saved.revision,20);assert.equal(saved.rosterOrder,'custom');
  const custom=await ctx.readListLayout(bind,list),customMerged=await ctx.mergeTable(bind,list,custom,oldPublication);
  assert.deepEqual(Array.from(customMerged.items.filter(item=>item.place==='column').slice(0,3),item=>item.id),['c0','c1','c2'],'intentional Code → PPPoE → Name order remains custom');assert.equal(customMerged.items.find(item=>item.id==='laser').enabled,false);assert.equal(customMerged.items.find(item=>item.id==='kyc').enabled,true);assert.equal(customMerged.items.find(item=>item.id===linkId).place,'row-button');
  assert.equal(customMerged.items.find(item=>item.id==='c17').enabled,false);assert.equal(customMerged.items.find(item=>item.id==='c3').showByDefault,false);assert.equal(customMerged.items.find(item=>item.id==='c3').resourcePermission,'ui.resource.column.billing.c3.view');
  assert.deepEqual(ctx.normalizeRosterLayout(list,customMerged),customMerged);
  assert.equal((await ctx.saveList(bind,list,future)).status,409,'revision compare-and-swap remains intact');

  // No Billing marker or Billing-only repair is applied to Clients (Monitoring
  // consumes the existing Clients projection), even for the same generic stamp.
  const clients={revision:22,rosterVersion:4,rosterOrder:'custom',rosterActionsVersion:1,items:ctx.initialItems('clients').reverse()};
  assert.deepEqual(ctx.normalizeRosterLayout('clients',clients),clients);
  const clientView=await ctx.listForStaff(bind,admin,'clients',[],clients);
  assert.equal(Object.prototype.hasOwnProperty.call(clientView,'billingRosterVersion'),false);
  const baseline=ctx.normalizeRosterLayout('clients',{revision:0,items:ctx.initialItems('clients')});
  const columns=baseline.items.filter(item=>item.place==='column');
  const legacy={...baseline,revision:4,rosterOrder:'custom',items:[
    ...columns.slice(0,3).reverse(),...columns.slice(3),...baseline.items.filter(item=>item.place!=='column'),
  ].map(item=>item.id==='c2'?{...item,label:'Saved name',enabled:false,permission:'customers.view'}:item)};
  const repaired=ctx.normalizeRosterLayout('clients',legacy);
  assert.equal(repaired.rosterOrder,'reference');
  assert.equal(repaired.revision,4);
  assert.deepEqual(Array.from(repaired.items.slice(0,3),item=>item.id),['c2','c1','c0']);
  assert.deepEqual(repaired.items[0],legacy.items[2],'legacy repair must keep saved column grants and appearance');
  assert.deepEqual(ctx.normalizeRosterLayout('clients',repaired),repaired);
  const deliberate={...legacy,clientRosterVersion:1};
  assert.deepEqual(ctx.normalizeRosterLayout('clients',deliberate),deliberate,'a newly saved custom order must remain custom');
}
console.log('PASS stamped legacy Billing repair, canonical actions, preserved grants/visibility/appearance, pipeline idempotence and later intentional customization');

console.log('PASS list settings isolation, view permissions, custom values, allowed links and conflict handling');

// Settings share the layout revision. Monitor inherits Clients and Billing is independent.
{
 const design={size:"standard",style:"rounded",width:74,height:34,circleSize:25,fontSize:13,onColor:"#14532d",offColor:"#991b1b",onTextColor:"#fffbea",offTextColor:"#ffffff"};
 const current=await ctx.readListLayout(bind,"clients");
 const originalBilling=await ctx.readListLayout(bind,"billing");
 for(const invalid of [{width:15},{height:2},{circleSize:32},{fontSize:60},{offTextColor:"url(test)"},{onColor:"var(--x)"},{routerId:1}]){
  assert.equal((await ctx.saveList(bind,"clients",{...current,connectionButton:{...design,...invalid}})).status,400);
 }
 assert.equal((await ctx.saveList(bind,"clients",{...current,connectionButton:design})).status,200);
 assert.equal((await ctx.saveList(bind,"clients",{...current,connectionButton:null})).status,409);
 const loaded=await ctx.readListLayout(bind,"clients");
 assert.deepEqual({...loaded.connectionButton},design);
 assert.deepEqual({...((await ctx.listForStaff(bind,reader,"clients",[])).connectionButton)},design);
 assert.deepEqual(await ctx.readListLayout(bind,"billing"),originalBilling);
 const {connectionButton,...legacy}=loaded;
 assert.equal((await ctx.saveList(bind,"clients",legacy)).status,200);
 const kept=await ctx.readListLayout(bind,"clients");
 assert.deepEqual({...kept.connectionButton},design);
 assert.equal((await ctx.saveList(bind,"clients",{...kept,connectionButton:null})).status,200);
 assert.equal((await ctx.readListLayout(bind,"clients")).connectionButton,undefined);
 console.log("PASS per-list saved ON/OFF settings, validation, concurrent edit protection, legacy save and reset");
}

for(const list of ['clients','billing']){
  const staff={permissions:['customers.view','billing.single.view','payments.create']};
  const record={id:1,client_type:'private',monthly_bill:900,period_due:100,received:800,discount:20,billing_payment_mode:'prepaid'};
  const restricted=await ctx.listForStaff(bind,staff,list,[record]);
  for(const field of ['client_type','monthly_bill','period_due','received','discount','billing_payment_mode'])
    assert.equal(Object.hasOwn(record,field),false,list+' leaked '+field);
  assert.ok(!restricted.items.some(i=>i.place==='column'&&['Client Type','Monthly Bill','Received','VAT','Due','Advance','Payment Date'].includes(i.label)));
}
console.log('PASS single-client staff have no roster amounts or client type');
