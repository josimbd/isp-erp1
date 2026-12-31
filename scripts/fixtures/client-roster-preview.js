// Synthetic visual-test data and router/network boundaries; no production access.
const search=new URLSearchParams(location.search),requestedPage=window.__previewPage||search.get('page'),compactNetwork=requestedPage==='network-control',page=compactNetwork?'monitoring':['billing','monitoring','left','scheduler','daily','print','router-settings',...(brandPagesFixture?['master','configuration','analyzer','vpn','network','collector','dashboard']:[])].includes(requestedPage)?requestedPage:'customers',mode=search.get('theme')==='dark'?'dark':'light';
const connectionStatusScenario=search.get('scenario')==='connection-status'||window.__previewScenario==='connection-status';
const persistLanguage=search.get('persistLanguage')==='1';
const videoScenario=search.get('scenario')==='video',language=videoScenario?'bn':persistLanguage?(/(?:^|;\s*)jupiter-ui-language=en(?:;|$)/.test(document.cookie)?'en':'bn'):(search.get('language')==='bn'?'bn':'en');
const billingParityScenario=page==='billing'&&search.get('layout')==='billing-stamped',expandedRosterScenario=videoScenario||billingParityScenario;
const operationalColumns=page==='billing'&&search.get('scenario')==='operational-columns';
const readOnlyMonitoring=page==='monitoring'&&search.get('permissions')==='read-only';
const hiddenBillingMonitoring=page==='monitoring'&&search.get('permissions')==='billing-hidden';
const savedState=__savedRosterStates[page==='billing'?'billing':'clients']?.[videoScenario?'video':search.get('layout')]?.[search.get('permissions')==='fields-denied'?'denied':'authorized'];
try{if(search.get('persistTheme')!=='1')localStorage.setItem('jupiter-dashboard-theme',mode);if(!persistLanguage){localStorage.setItem('jupiter-ui-language',language);document.cookie=`jupiter-language=${language}; Path=/`;}}catch{}
const configType=search.get('category')==='package'?'package':'billing-status';
const routePath=page==='master'?'/settings/master':page==='network'?'/network/devices':page==='collector'?'/network/collector/ubuntu':page==='configuration'?'/configuration/'+configType:page==='vpn'?'/network/vpn-nodes':page==='analyzer'||page==='dashboard'?'/':page==='router-settings'?'/modules/mikrotik':page==='scheduler'?'/customers/scheduler':page==='billing'?'/billing/list':page==='left'?'/customers/left':page==='monitoring'?'/network/online-clients':page==='daily'?'/billing/collections':page==='print'?'/billing/invoices/print':'/customers';
const DataContext=React.createContext(null),OutletContext=React.createContext(null);
// Model same-route React Router transitions in offline previews without reloading the document.
let tableQuery=location.search;const tableListeners=new Set();
const listenTable=cb=>{tableListeners.add(cb);return()=>tableListeners.delete(cb)};
function useTableQuery(){return React.useSyncExternalStore(listenTable,()=>tableQuery)}
function setTableQuery(params){const next=new URLSearchParams(params);if(!window.__previewPage&&requestedPage)next.set('page',requestedPage);tableQuery='?'+next.toString();try{history.replaceState(history.state,'',tableQuery)}catch{}for(const cb of tableListeners)cb()}
function fixturePresence(row){const age=Date.now()-Date.parse(row.last_checked_at);return age>=0&&age<=300000&&["online","offline"].includes(row.connection_status)?row.connection_status:"unknown"}
function fixtureRouteData(data,query){
 if(page==='dashboard'&&data.receiptPeriod?.status==='ready'){
  const q=new URLSearchParams(query),period=data.receiptPeriod,today=period.today,from=q.get('from')??today,to=q.get('to')??today,branch=q.get('branch');
  const days=(Date.parse(to)-Date.parse(from))/86400000+1;
  const valid=/^\d{4}-\d{2}-\d{2}$/.test(from)&&/^\d{4}-\d{2}-\d{2}$/.test(to)&&Number.isSafeInteger(days)&&days>0&&days<=31&&to<=today&&(!branch||period.branches.some(row=>row.id===Number(branch)));
  const receiptPeriod=valid?{...period,from,to,days,branchId:branch?Number(branch):null,total:days*(branch?100:500),transactions:days*(branch?1:5)}:{status:'invalid',today,reason:'filters'};
  data={...data,receiptPeriod};
 }

 if(page==='daily'){
  const p=new URLSearchParams(query),tab=p.get('tab');
  // Every collection tab receives the same role-filter parameters from its loader.
  if(search.has('collection-staff'))data={...data,collectionTab:tab||'collected',q:p.get('q')||'',
   receivedBy:p.getAll('received_by'),approvedBy:p.getAll('approved_by'),entryBy:p.getAll('entry_by')};
  if(tab==='paybill'||tab==='webhook'){
   const rows=(tab==='paybill'?data.providerHistory||[]:[]).map(row=>({...row,channel:'paybill',kind:row.status?'unmatched':'payment',
     payment_status:row.status||'completed',transaction_reference:row.transaction_reference||row.reference,client_code:row.client_code||row.entered_customer_code}));
   return {...data,collectionTab:tab,providerCanPrint:true,provider:{rows,total:rows.length,page:1,pages:1,limit:25,
    filters:{},options:{methods:[{id:'bkash',name:'bkash'}],pops:[{id:1,name:'Fixture POP'}],resellers:[{id:2,name:'Fixture Reseller'}],staff:[{id:3,name:'Fixture Staff'}]},
    stats:{amount:rows.reduce((sum,row)=>sum+row.amount,0),completed:rows.filter(row=>!row.status).reduce((sum,row)=>sum+row.amount,0),attention:rows.filter(row=>row.status).reduce((sum,row)=>sum+row.amount,0)}}};
  }
 }
 if(operationalColumns){
  // Simulate two Inspector visibility updates followed by a new published layout revision.
  const size=new URLSearchParams(query).get('limit');
  data={...data,total:data.rows.length,listView:{...data.listView,revision:size==='100'?11:10,
   items:data.listView.items.filter(item=>size!=='25'||item.id!=='c0')}};
 }
 if(page==='left'){
  const p=new URLSearchParams(query),recovery=p.get('recovery')||'',q=(p.get('q')||'').toLowerCase();
  const rows=data.rows.filter(r=>(!recovery||(recovery==='recovered'?r.recovery_status==='recovered':r.recovery_status!=='recovered'))&&(!q||[r.name,r.phone,r.client_code,r.username].some(v=>String(v||'').toLowerCase().includes(q))));
  return {...data,rows,total:rows.length,pageTotals:fixtureLeftTotals(rows),filters:{...data.filters,recovery,q:p.get('q')||''}};
 }
 if(page==='dashboard')return {...data};
 if(!['billing','monitoring','customers'].includes(page))return data;
 const ledgerNetwork=readOnlyMonitoring||search.get("ledger_denied")==="1"?[]:["remoteAddress","assignedIp","callerMac","olt","pon","opticalRx","opticalTx","downloadRate","uploadRate"];
 const params=new URLSearchParams(query),key=params.get('sort'),asc=params.get('dir')==='asc',size=params.get('limit'),rowsKey=page==='customers'?'data':page==='billing'?'rows':'clients';
 const fields={monthly:'monthly_bill',speed:'speed_mbps',phone:'phone',clientType:'client_type',connectionType:'connection_type',advance:'advance',paymentDate:page==='billing'?'period_last_payment':'last_payment',name:'name',code:'client_code',username:'username',zone:'zone_name',server:'server_name',package:'package_name',expire:'expire_date',presence:page==='monitoring'?'live_status':'connection_status',state:page==='billing'?'period_payment_status':'payment_status',amount:page==='billing'?'period_amount':'monthly_bill',received:page==='billing'?'period_received':'received',due:page==='billing'?'period_due':'due',month:'period_invoice_count',date:'bill_due_date'};
 const field=fields[key],rows=field?[...data[rowsKey]].sort((a,b)=>{const x=a[field],y=b[field],n=['monthly','speed','advance','amount','received','due','month'].includes(key)?Number(x??0)-Number(y??0):String(x??'').localeCompare(String(y??''),undefined,{numeric:true});return n*(asc?1:-1)||b.id-a.id}):data[rowsKey];
 const payment=page==='billing'?(params.get('payment_status')||''):'',live=params.get('connection_status')||'',byPayment=page==='billing'&&['paid','unpaid','partial','no-invoice'].includes(payment)?rows.filter(r=>r.period_payment_status===payment):rows,visible=page==='billing'&&live?byPayment.filter(r=>fixturePresence(r)===live):byPayment;
 // Only this explicitly requested synthetic status scenario changes fixture rows.
 // Real SQL filtering and permissions are independently exercised by loader tests.
 const statusFixture=params.get("status_fixture")==="1"&&["customers","billing"].includes(page);
 const statusOptions=["pending","active","free","personal","inactive"].map(value=>({value,label:value[0].toUpperCase()+value.slice(1)}));
 const selectedBillingStatus=statusFixture?params.get("billing_status")||"":"";
 const projected=statusFixture?visible.map(r=>({...r,billing_status:statusOptions[(Number(r.id)-1)%statusOptions.length].value})).filter(r=>(page!=="billing"||r.billing_status==="active")&&(!selectedBillingStatus||r.billing_status===selectedBillingStatus)):visible;
 const statusData=statusFixture?(page==="customers"?{filters:{...data.filters,billingStatus:selectedBillingStatus},filterOptions:{...data.filterOptions,billingStatuses:statusOptions}}:{billings:statusOptions}):{};
 const design=params.get("list_switch"),viewKey=page==="monitoring"?"actionView":"listView";
 const savedButton=design==="small"||design==="large"?{[viewKey]:{...data[viewKey],connectionButton:{
   size:"standard",style:"rounded",onColor:"#144e38",offColor:"#8e284d",onTextColor:"#eefcf0",offTextColor:"#ffdfee",
   ...(design==="small"?{width:44,height:20,circleSize:14,fontSize:9}:{width:96,height:40,circleSize:34,fontSize:14})
 }}}:{};
 const wanted=new Set((params.get("ledger_info")||"").split(","));const fixtureValues={remoteAddress:"100.64.1.11",assignedIp:"192.0.2.11",callerMac:"02:00:00:00:00:11",olt:"Fixture OLT",pon:"PON-1",opticalRx:-19.25,opticalTx:2.15,downloadRate:18.5,uploadRate:2.25};
 return {...data,...statusData,...savedButton,ledgerNetwork,[rowsKey]:projected.map(r=>({...r,ledgerNetworkValues:r.id===1?Object.fromEntries(ledgerNetwork.filter(k=>wanted.has(k)).map(k=>[k,fixtureValues[k]])):undefined})),...(page==='billing'?{f:{...data.f,payment,live,...(statusFixture?{billing:selectedBillingStatus}:{})},...(payment||live?{total:projected.length}:{})}:{}),...(statusFixture?{total:projected.length}:{}),...(size?{pageSize:Number(size)||100,limit:page==='customers'?size:Number(size)||100,showAll:size==='all'}:{})};
}

const routeLocation={pathname:routePath,search:operationalColumns?location.search:compactNetwork?'?view=network':page==='configuration'?new URLSearchParams([...['view','workspace'].flatMap(key=>search.has(key)?[[key,search.get(key)]]:[])]).toString().replace(/^(.+)/,'?$1'):'',hash:'',key:'fixture'};
const rootData={syncOwner:'fixture-installation:1',language,ui:null,brand:null,appearance:null,stats:{openTickets:3,unpaidInvoices:2,pendingShortcutAllowed:true,pendingClientCount:4},subscription:null,sessionRole:'super_admin',sessionPermissions:['*'],assignedRoleNames:['Super Admin'],staffPhotoId:null,staffName:'Admin',staffId:1,hardware:['mikrotik.view']};
if(page==="collector")rootData.collectorOperator=search.get("dock")!=="denied";
if(search.get("dock")==="hidden")rootData.hiddenMenuPaths=[routePath];
if(search.get("dock")==="denied")Object.assign(rootData,{sessionRole:"staff",sessionPermissions:["dashboard.view","network.view"],hardware:[]});
if(search.get('header_shortcuts')==='off')rootData.hiddenMenuPaths=['/customers/inactive-pending','/support','/network/online-clients'];
if(search.get('header_shortcuts')==='unknown')rootData.stats.pendingClientCount=null;
if(search.get('header_shortcuts')==='zero')rootData.stats.pendingClientCount=0;
if(search.get('header_shortcuts')==='denied')rootData.stats.pendingShortcutAllowed=false;
// Match the real root loader's nullable badges and hidden menu paths rather
// than granting or exposing any unauthorized counts in the shell fixture.
if(search.get('header_badges')==='unknown')Object.assign(rootData.stats,{openTickets:null,unpaidInvoices:null});
if(search.get('header_badges')==='denied')Object.assign(rootData,{sessionRole:'staff',sessionPermissions:['customers.view'],hiddenMenuPaths:['/support','/billing/list'],stats:{openTickets:null,unpaidInvoices:null,pendingShortcutAllowed:true,pendingClientCount:4}});
if(page==='dashboard'&&search.get('dashboard_role')==='billing'){
 // This positive fixture is a billing collector, not a billing read-only
 // viewer. Keep explicit per-action grants; never model it with a wildcard.
 const grants=['dashboard.view','billing.view','payments.view','payments.create'];
 const missing=search.get('collection_denied');
 Object.assign(rootData,{sessionRole:'staff',sessionPermissions:grants.filter(key=>key!==missing),assignedRoleNames:['Billing Staff'],hardware:[]});
}
// Existing local-controls context is intentionally false outside a known
// native tool when StudioWorkspace wraps the current route.
if(page==='dashboard'&&search.get('toolbar_guard')==='off')rootData.studioTools=[{id:'billing-columns',href:'/billing/list',en:'Billing List',bn:'বিলিং তালিকা',groups:['/billing/list'],preview:true,permission:null}];
if(page==='dashboard'&&search.get('studio_available')==='1')Object.assign(rootData,{studioAvailable:true,studioTools:[]});


if(operationalColumns)rootData.studioTools=[{id:'billing-columns',href:'/billing/list',en:'Billing List',bn:'বিলিং তালিকা',groups:['/billing/list'],preview:true,permission:null}];
if(operationalColumns&&search.get('permissions')==='billing-only')Object.assign(rootData,{sessionRole:'staff',sessionPermissions:['billing.view'],assignedRoleNames:['Staff']});
if(operationalColumns&&search.get('permissions')==='no-studio-tools')rootData.studioTools=[];
if(readOnlyMonitoring)Object.assign(rootData,{sessionRole:'staff',sessionPermissions:['customers.view'],assignedRoleNames:['Monitoring'],staffName:'Observer'});
if(hiddenBillingMonitoring)Object.assign(rootData,{sessionRole:'staff',sessionPermissions:['customers.view','customers.update','network.mikrotik.manage','network.nms.view','network.olt.view','btrc.accounting.view','billing.view','payments.view','payments.create'],assignedRoleNames:['Staff'],staffName:'Staff'});
if(savedState)Object.assign(rootData,{sessionRole:savedState.actor.role,sessionPermissions:savedState.actor.permissions});
if(page==='master'){
 // The visual fixture does not execute the root loader. Model its verified
 // installation ownership separately from the session's role/permissions.
 const masterAccess=search.get('master-access');
 Object.assign(rootData,{
  platformOwner:masterAccess==='platform-owner',
  paymentTabs:{payments:search.get('gateways')!=='denied'},
  delegatedStudio:false,
  tenantStudioTools:masterAccess==='tenant-admin',
 });
}
const publishedMenuScenario=search.get('menu')==='published';
if(search.has('published')||savedState||publishedMenuScenario){
 const catalog=__r('app/lib/ui-catalog.ts'),config=catalog.defaultUi();
 if(publishedMenuScenario)config.navigation.items=catalog.defaultMenu();
 if(search.get('published')==='type')Object.assign(config.theme.typography,{fontFamily:'serif',body:{size:15,weight:600}});
 if(search.get('published')==='surface')config.theme.presets.find(preset=>preset.key===config.theme.activePreset)[mode].background=mode==='dark'?'#1a2335':'#edf5ef';
 if(search.get('published')==='palette'){
  const palette=config.theme.presets.find(preset=>preset.key===config.theme.activePreset)[mode];
  Object.assign(palette,{primary:'#276749',secondary:'#9e3571',accent:'#ae6c18'});
 }
 if(search.get('published')==='custom'){
  const palette=config.theme.presets.find(preset=>preset.key===config.theme.activePreset)[mode];
  Object.assign(palette,{primary:'#276749',header:'#284239',background:'#edf5ef',sidebar:'#e2eee5',sidebarText:'#163925'});
 }
 rootData.ui={...config,revision:1,customNav:publishedMenuScenario};
 // Match the real root loader's public brand projection, including the theme
 // consumed by the shell's appearance effect dependencies.
 rootData.brand={...config.branding,address:'',helpline:'',publicTheme:config.theme};
 if(savedState){rootData.ui.tables=[savedState.table];rootData.ui.navigation.behavior=expandedRosterScenario?'collapsible':'fixed';}
}
function createRosterRows(){
const names=['Rafiqul Islam','Abdullah Al Mamun','Fatema Akter','Tanvir Hasan','Mizanur Rahman'];
const amount=[500,600,1000,500,800];const recieved=[500,0,600,500,800];
const rows=names.map((name,i)=>({id:i+1,client_code:'JBD-'+(1001+i),username:['rafiq1081','mamun2082','fatema3001','tanvir4005','mizan5007'][i],name,phone:'0171234567'+i,mobile_number:'0171234567'+i,address:'Sadhona, Gazipur',present_address:'Sadhona, Gazipur',email:'',status:'active',billing_status:'active',connection_status:i===1?'offline':i===4?'unknown':'online',observed_connection_status:i===1?'offline':i===4?'unknown':'online',online_since:'2026-11-23T11:00:00Z',offline_since:i===1?'2026-11-23T09:10:00Z':null,package_name:['Basic 20 Mbps','Basic 20 Mbps','Premium 50 Mbps','Basic 20 Mbps','Standard 30 Mbps'][i],speed_mbps:i===2?50:i===4?30:20,zone_name:'Sadhona',sub_zone_name:'South',box_name:'Box-0'+(i+4),expire_date:i===1?'2026-11-22':'2026-11-28',monthly_bill:amount[i],due:amount[i]-recieved[i],received:recieved[i],advance:0,last_payment:recieved[i]?'2026-11-22':null,list_payment_status:recieved[i]===amount[i]?'paid':recieved[i]?'partial':'unpaid',period_amount:amount[i],period_received:recieved[i],period_due:amount[i]-recieved[i],period_invoice_count:1,period_payment_status:recieved[i]===amount[i]?'paid':recieved[i]?'partial':'unpaid',period_payment_method:recieved[i]?i===2?'nagad':'bkash':null,period_last_payment:recieved[i]?'2026-11-22':null,period_receipt_payment_id:recieved[i]===amount[i]?i+1:null,server_name:'JOS-R5',client_type:'Home',connection_type:'PPPoE',mikrotik_profile:'Basic_20M',live_rx_mbps:null,live_tx_mbps:null,traffic_fresh:false,listFields:{}}));
for(const row of rows){if(row.connection_status==='online')row.live_traffic={is_fresh:true,sampled_at:new Date().toISOString(),rate_sampled_at:new Date().toISOString(),download_bps:14_200_000,upload_bps:2_100_000,rate_history:[{sampled_at:new Date(Date.now()-60_000).toISOString(),download_bps:9_400_000,upload_bps:1_700_000},{sampled_at:new Date(Date.now()-30_000).toISOString(),download_bps:16_800_000,upload_bps:2_800_000},{sampled_at:new Date().toISOString(),download_bps:14_200_000,upload_bps:2_100_000}]};}
for(const row of rows){
 row.last_checked_at=new Date(Date.now()-(row.id===5?600_000:15_000)).toISOString();
 row.connection_history=row.connection_status==='unknown'?{state:'unknown',lastConnectedAt:null,lastDisconnectedAt:null}:{state:'connected',lastConnectedAt:row.connection_status==='offline'?'2026-11-22T08:00:00Z':row.online_since,lastDisconnectedAt:row.offline_since};
}
rows[4].live_traffic={is_fresh:false,sampled_at:new Date(Date.now()-600_000).toISOString(),rate_sampled_at:null,download_bps:null,upload_bps:null,rate_history:[{sampled_at:new Date(Date.now()-630_000).toISOString(),download_bps:9_400_000,upload_bps:1_700_000},{sampled_at:new Date(Date.now()-600_000).toISOString(),download_bps:null,upload_bps:null}]};
for(const row of rows)if(row.live_traffic)Object.assign(row.live_traffic,{ip_state:row.connection_status==='online'?'live':'stale',live_pppoe_ip:row.connection_status==='online'?(row.id===3?'2001:db8::13':'100.64.1.'+(10+row.id)):null});
return rows;
}
function createVideoRosterRows(){
 const base=createRosterRows(),now=Date.now();
 // Reproduce the video's page size, language, missing-month invoices and stale
 // telemetry using invented subscribers. No production customer data is used.
 return Array.from({length:13},(_,index)=>{
  const id=index+1,row=JSON.parse(JSON.stringify(base[index%base.length]));
  const presence=[1,2,5].includes(id)?'online':[11,12].includes(id)?'unknown':'offline';
  const paid=[9,10,12,13].includes(id),due=id===11;
  const amount=id===9?5000:due?2500:id===12?1200:300+index*100;
  return {...row,id,name:`Fixture Subscriber ${String(id).padStart(2,'0')}`,client_code:`DEMO-${1000+id}`,username:id===12?'':`demo${1000+id}`,phone:`0171000${String(id).padStart(4,'0')}`,mobile_number:`0171000${String(id).padStart(4,'0')}`,
   address:'',present_address:'',zone_name:'',sub_zone_name:'',box_name:'',
   connection_status:presence,observed_connection_status:presence,
   online_since:presence==='online'?new Date(now-(id+3)*86_400_000).toISOString():null,
   offline_since:presence==='offline'?new Date(now-(id+2)*86_400_000).toISOString():null,
   last_checked_at:new Date(now-(presence==='unknown'?600_000:15_000)).toISOString(),
   connection_history:presence==='unknown'?{state:'unknown',lastConnectedAt:null,lastDisconnectedAt:null}:{state:'connected',lastConnectedAt:new Date(now-(id+3)*86_400_000).toISOString(),lastDisconnectedAt:presence==='offline'?new Date(now-(id+2)*86_400_000).toISOString():null},
   package_name:id===9?'Enterprise 100 Mbps':`ISP ${10+index*10} Mbps`,mikrotik_profile:id===6?'11.1-35MBPS-525TK':'',speed_mbps:10+index*10,
   server_name:id<7?'DEMO-R5':'',monthly_bill:amount,expire_date:[11,12].includes(id)?null:'2026-11-'+String(id===1?30:10+index).padStart(2,'0'),
   list_payment_status:paid?'paid':due?'unpaid':'no-invoice',due:due?amount:0,received:paid?amount:0,
   last_payment:paid?'2026-10-15':null,period_amount:due?amount:0,period_received:0,period_due:due?amount:0,
   period_invoice_count:due?1:0,period_payment_status:due?'unpaid':'no-invoice',period_payment_method:null,period_last_payment:null,period_receipt_payment_id:null,
   live_traffic:{is_fresh:false,sampled_at:new Date(now-10*86_400_000).toISOString(),rate_sampled_at:null,download_bps:null,upload_bps:null,rate_history:[],ip_state:presence==='offline'?'offline':'stale',live_pppoe_ip:null},
  };
 });
}
// End shared fixture row seed.
const rows=savedState?.rows||(search.get("scenario")==="all-columns"?createVideoRosterRows():createRosterRows());
if(operationalColumns){
 rows.push(...createVideoRosterRows().slice(5,8));
 Object.assign(rows[7],{name:'Synthetic Enterprise Accounts Department',username:'enterprise-accounts-fixture',billing_status:'pending',server_name:'',period_last_payment:null});
}
if(search.get("scenario")==="all-columns")rows[0].live_traffic=createRosterRows()[0].live_traffic;
if(search.get("long_label")==="1"&&rows[0])rows[0].address="Synthetic address · "+"Building-Avenue-South-".repeat(16);
// Deterministic connection evidence cases for the actual-route compact display.
if(connectionStatusScenario){
 const now=Date.now(),connected=new Date(now-200*86_400_000).toISOString();
 rows.push({...rows[0],id:6,name:'Verified Session Fixture',client_code:'JBD-1006',username:'session6006',period_receipt_payment_id:6,
  live_traffic:{...rows[0].live_traffic,live_pppoe_ip:'100.64.1.16'}});
 const cases=[
  {connection_status:'online',online_since:null,offline_since:null,connection_history:{state:'unknown',lastConnectedAt:null,lastDisconnectedAt:null}},
  {connection_status:'offline',offline_since:new Date(now-11_050_000).toISOString(),connection_history:{state:'connected',lastConnectedAt:connected,lastDisconnectedAt:new Date(now-11_050_000).toISOString()}},
  {connection_status:'offline',offline_since:'1970-01-02T00:00:00Z',connection_history:{state:'never',lastConnectedAt:null,lastDisconnectedAt:null}},
  {connection_status:'unknown',offline_since:null,connection_history:{state:'unknown',lastConnectedAt:null,lastDisconnectedAt:null}},
  {connection_status:'offline',offline_since:new Date(now-125*86_400_000-11_050_000).toISOString(),connection_history:{state:'connected',lastConnectedAt:connected,lastDisconnectedAt:new Date(now-125*86_400_000-11_050_000).toISOString()}},
  {connection_status:'online',online_since:new Date(now-11_050_000).toISOString(),offline_since:new Date(now-3_600_000).toISOString(),connection_history:{state:'connected',lastConnectedAt:connected,lastDisconnectedAt:new Date(now-3_600_000).toISOString()}},
 ];
 for(let i=0;i<rows.length;i++)Object.assign(rows[i],{online_since:null},cases[i],{observed_connection_status:cases[i].connection_status,last_checked_at:new Date(now-15_000).toISOString()});
}
if(savedState){
 const list=page==='billing'?'billing':'clients',key=`jupiter-list-columns:${list}:${savedState.view.revision}`,seedKey=`fixture-legacy-seeded:${list}:${videoScenario?'video':search.get('layout')}:${search.get('permissions')||'authorized'}`;
 if(!localStorage.getItem(seedKey)){localStorage.setItem(key,JSON.stringify(savedState.legacyHidden));localStorage.setItem(seedKey,'1');}
 window.__fixtureSavedState={...savedState,legacyKey:key};
}
function entryData(id,params){
 const entry_period=params.get("billing_period"),entry_request=params.get("collection_request");
 const row=rows.find(x=>x.id===id),authorized=!readOnlyMonitoring&&savedState?.canReadFinance!==false;
 const invoices=expandedRosterScenario&&row?.list_payment_status==='paid'?[{id:100+id,customer_id:id,invoice_number:'DEMO-OCT-'+id,amount:row.received,received:row.received,status:'paid',billing_period:'2026-10'}]:!row||row.period_payment_status==='no-invoice'?[]:[{id:100+id,customer_id:id,invoice_number:'JBD-2026-'+id,amount:row.period_amount,received:row.period_received,status:row.period_payment_status,billing_period:'2026-11'}];
 if(row&&search.get('entry')==='other-month'&&row.period_payment_status==='no-invoice')invoices.push({id:200+id,customer_id:id,invoice_number:'JBD-OCT-'+id,amount:400,received:0,status:'unpaid',billing_period:'2026-10'});
 return{initialCustomer:row,entry_period,entry_request,canCreate:authorized,canCreateInvoice:authorized,canPrintInvoice:authorized,referencedMonthsAvailable:authorized&&search.get("references")==="enabled",canAssignReceiver:authorized,entryByName:"Fixture Cashier",canDiscount:authorized,canBackdate:false,staffId:19,staff:[{id:19,name:"Fixture Cashier"},{id:20,name:"Scoped Colleague"}],invoices:invoices.filter(invoice=>!entry_period||invoice.billing_period===entry_period)};
}
window.__fixtureRequests=[];
const fixtureConnectionState=new Map();
const fixtureInvoiceProfiles=new Map();
const fixtureBillingSettings=new Map();
let fixtureInvoiceSequence=1000;
const fixturePackages=[{id:1,name:'Basic 20 Mbps',price:500,can_update_current:true},{id:2,name:'Premium 50 Mbps',price:900,can_update_current:true}];
const canReadFixtureBilling=()=>!readOnlyMonitoring&&!hiddenBillingMonitoring&&savedState?.canReadFinance!==false;
function invoiceProfile(id){
 if(fixtureInvoiceProfiles.has(id))return fixtureInvoiceProfiles.get(id);
 const row=rows.find(item=>item.id===id);if(!row)return null;
 const invoices=[{id:100+id,customer_id:id,invoice_number:'JBD-2026-'+id,package_id:1,package_name:'Basic 20 Mbps',amount:500,notes:'Original fixture bill',status:'paid',issue_date:'2026-11-01',due_date:'2026-11-28',paid_date:'2026-11-02',billing_period:'2026-11',completed_amount:500,completed_discount:0,pending_amount:0,pending_discount:0,due:0,reserved_balance:500,minimum_amount:500,financial_editable:true,edit_restriction:null,edit_snapshot:'fixture-invoice-'+(100+id)+'-1'}];
 const profile={success:true,customer_id:id,customer:{id,name:row.name,client_code:row.client_code,username:row.username,package_id:1,package_name:'Basic 20 Mbps',monthly_bill:500,status:'active',due:0,customer_snapshot:'fixture-customer-'+id+'-1'},invoices,packages:fixturePackages,canCreate:true,canEdit:true,canUpdateCurrentPackage:true,limit:200};
 fixtureInvoiceProfiles.set(id,profile);return profile;
}
function profileInvoiceRequest(method,u,body){
 if(!canReadFixtureBilling())return Response.json({success:false,message:'Billing is not available to this fixture role.'},{status:403});
 const id=Number(method==='GET'?u.searchParams.get('customer_id'):body?.customer_id),profile=invoiceProfile(id);
 if(!profile)return Response.json({success:false,message:'Customer unavailable'},{status:404});
 if(method==='GET')return Response.json(profile);
 const outcome=window.__fixtureInvoiceOutcome;window.__fixtureInvoiceOutcome=null;
 if(outcome==='conflict')return Response.json({success:false,message:'The bill changed. Refresh and reopen its latest version.'},{status:409});
 const pkg=fixturePackages.find(item=>item.id===body?.package_id)||null;
 let invoice;
 if(method==='POST'){
  if(body?.notify!==false||!/^20\d\d-\d\d$/.test(body?.billing_period||''))return Response.json({success:false,message:'Expected an explicit month with notifications disabled.'},{status:400});
  if(profile.invoices.some(item=>item.billing_period===body.billing_period))return Response.json({success:false,message:'This billing month already exists.'},{status:409});
  const invoiceId=++fixtureInvoiceSequence;
  invoice={id:invoiceId,customer_id:id,invoice_number:'JBD-FIX-'+invoiceId,package_id:pkg?.id??null,package_name:pkg?.name??null,amount:body.amount,notes:body.notes,status:'unpaid',issue_date:body.billing_period+'-01',due_date:body.due_date,paid_date:null,billing_period:body.billing_period,completed_amount:0,completed_discount:0,pending_amount:0,pending_discount:0,due:body.amount,reserved_balance:0,minimum_amount:0,financial_editable:true,edit_restriction:null,edit_snapshot:'fixture-invoice-'+invoiceId+'-1'};
  profile.invoices.unshift(invoice);
 }else if(method==='PATCH'){
  invoice=profile.invoices.find(item=>item.id===body?.invoice_id);
  if(!invoice)return Response.json({success:false,message:'Invoice unavailable for this customer.'},{status:404});
  if(body.expected_snapshot!==invoice.edit_snapshot||body.expected_customer_snapshot!==profile.customer.customer_snapshot)return Response.json({success:false,message:'The saved invoice or service changed.'},{status:409});
  if(body.amount<invoice.minimum_amount||!body.notes?.trim())return Response.json({success:false,message:'A revision requires valid allocations and remarks.'},{status:400});
  Object.assign(invoice,{package_id:pkg?.id??null,package_name:pkg?.name??null,amount:body.amount,notes:body.notes,due:body.amount-invoice.completed_amount-invoice.completed_discount,edit_snapshot:invoice.edit_snapshot+'-next'});
  invoice.status=invoice.due===0?'paid':invoice.completed_amount>0?'partial':'unpaid';
  if(body.update_current_package){
   if(!pkg?.can_update_current)return Response.json({success:false,message:'Current service change unavailable.'},{status:409});
   Object.assign(profile.customer,{package_id:pkg.id,package_name:pkg.name,monthly_bill:pkg.price,customer_snapshot:profile.customer.customer_snapshot+'-next'});
   Object.assign(rows.find(item=>item.id===id),{package_id:pkg.id,package_name:pkg.name,monthly_bill:pkg.price});
  }
 }else return Response.json({success:false,message:'Unsupported fixture method'},{status:405});
 profile.customer.due=profile.invoices.reduce((sum,item)=>sum+item.due,0);
 const received=profile.invoices.reduce((sum,item)=>sum+item.completed_amount,0);
 Object.assign(rows.find(item=>item.id===id),{due:profile.customer.due,received,list_payment_status:profile.customer.due>0?(received>0?'partial':'unpaid'):'paid'});
 if(outcome==='unknown')throw new TypeError('Fixture lost the response after saving the exact invoice.');
 return Response.json({success:true,customer_id:id,invoice_id:invoice.id,invoice,invoice_number:invoice.invoice_number,current_package_updated:Boolean(body.update_current_package),router_sync:body.update_current_package?'queued':'unchanged',...(body.update_current_package?{current_package:{id:pkg.id,name:pkg.name,monthly_bill:pkg.price}}:{}),message:method==='POST'?'Bill generated.':'Bill updated.'},{status:method==='POST'?201:200});
}
function billingSettingsRequest(url,payload){
 const u=new URL(url,'https://fixture.invalid'),match=u.pathname.match(/^\/customers\/(\d+)\/billing-date\/settings$/),id=Number(match?.[1]),row=rows.find(item=>item.id===id);
 if(!row)return {success:false,customer_id:id,error:'Customer unavailable'};
 if(!fixtureBillingSettings.has(id))fixtureBillingSettings.set(id,{success:true,customer_id:id,customer:{id,name:row.name,client_code:row.client_code,username:row.username},values:{expiry:'2026-11-28',graceUntil:null,isVip:false,remarks:'Original fixture billing note'},editable:{expiry:true,graceUntil:true,isVip:true,remarks:true},today:'2026-11-24',expiryMin:'2026-11-28',version:'1'.padStart(64,'0')});
 const settings=fixtureBillingSettings.get(id);
 if(payload){
  const outcome=window.__fixtureSettingsOutcome;window.__fixtureSettingsOutcome=null;
  if(outcome==='conflict'||payload.customer_id!==id||payload.version!==settings.version)return {success:false,customer_id:id,error:'Settings changed. Reload before trying again.'};
  for(const key of Object.keys(payload.changes||{}))if(!settings.editable[key])return {success:false,customer_id:id,error:'This field is not editable.'};
  Object.assign(settings.values,payload.changes);settings.version=(parseInt(settings.version.slice(-8),16)+1).toString(16).padStart(64,'0');
  Object.assign(row,{expire_date:settings.values.expiry,is_vip:settings.values.isVip?1:0,grace_until:settings.values.graceUntil,billing_remarks:settings.values.remarks});
  if(outcome==='unknown')throw new TypeError('Fixture lost the response after saving billing settings.');
  if(outcome==='missing')return null;
 }
 return JSON.parse(JSON.stringify(settings));
}
const fixtureRouter={can_edit:true,id:51,name:'DEMO Core-PPPoE',host:'192.0.2.51',port:2207,username:'demo-readonly',protocol_version:'v3',timeout_seconds:10,routeros_version:'7.x',board_name:'Demo CCR',last_test_at:null,last_test_status:'not_tested',last_test_message:null,api_ssl_configured:1,telemetry_router_id:61,telemetry_last_seen_at:null,telemetry_online:0,connection_mode:'api_ssl',router_agent_last_seen_at:null,router_agent_version:null,router_agent_online:0,ui_hidden:0,is_active:1,branch_id:1,pop_id:11,branch_name:'Demo Branch',pop_name:'Demo POP'};
const routerSettings={canAdd:true,routers:[fixtureRouter],standaloneTelemetry:[],canEditTelemetry:true,routerLoadError:false,canManage:true,branches:[{id:1,name:'Demo Branch',can_unassign:1,whole_branch:1}],pops:[{id:11,branch_id:1,name:'Demo POP'}]};
window.fetch=async(url,options={})=>{
 const method=(options.method||'GET').toUpperCase(),u=new URL(String(url),'https://fixture.invalid');
 let body=null;try{body=typeof options.body==='string'?JSON.parse(options.body):null;}catch{}
 window.__fixtureRequests.push({url:String(url),method,...(body?{body}:{})});
 if(u.pathname==="/api/hrm/attendance"){
  if(method!=="GET")return Response.json({success:false,error:"Synthetic fixture never records attendance"},{status:403});
  const variant=search.get("attendance_title");
  if(variant==="unavailable")return Response.json({success:false,error:"Synthetic attendance unavailable"},{status:503});
  const day=new Date(Date.now()+6*3600000).toISOString().slice(0,10),checkedIn=day+"T09:00:00+06:00";
  return Response.json({success:true,multiShift:false,sharedKiosk:false,
   attendance:variant==="review"?[]:[{id:1,date:day,check_in:checkedIn,check_out:null,status:"present",gross_hours:0,break_minutes:0,work_hours:0,overtime_hours:0}],
   punches:variant==="review"?[{id:1,occurred_at:checkedIn,punch_type:"check_in",source:"mobile_gps",processing_status:"pending"}]:[]});
 }

 if(u.pathname==="/api/mikrotik/sync-selected-clients"&&method==="POST")
   return Response.json({success:true,synced:body.ids.length,online:body.ids.length,offline:0});
 if(search.get("scenario")==="all-columns"&&u.pathname==="/api/client-remote-ip"){
  if(method==="GET"&&options.headers?.["X-Requested-With"]==="JupiterERP"&&u.searchParams.get("list")==="clients"&&u.searchParams.get("customer_id")==="2")
   return Response.json({success:true,customer_id:2,ip:"100.64.1.12"});
  return Response.json({success:false},{status:409});
 }
 if(page==="dashboard"&&method==="GET"&&u.pathname==="/api/network-ingest/status"){
  if(u.searchParams.get("view")!=="dashboard")throw Error("Dashboard must request the bounded network projection");
  // Synthetic fault/slow transport only; never reaches the network.
  if(window.__fixtureTelemetryMode==="slow"){
   await new Promise((resolve,reject)=>{
    const signal=options.signal;
    const finish=()=>{signal?.removeEventListener("abort",cancel);resolve();};
    const cancel=()=>{window.__fixtureTelemetryAborts=(window.__fixtureTelemetryAborts||0)+1;reject(new DOMException("Fixture aborted","AbortError"));};
    if(signal?.aborted){cancel();return;}
    signal?.addEventListener("abort",cancel,{once:true});
    window.__fixtureFinishTelemetry=finish;
   });
  }
  const mode=window.__fixtureTelemetryMode;
  if(mode==="401"||mode==="403"||mode==="503")return Response.json({success:false},{status:Number(mode)});
  const fresh=search.get("header_shortcuts")==="fresh",now=new Date().toISOString();
  const trafficSamples=[...trafficPreview].reverse();
  if(fresh)trafficSamples[0]={...trafficSamples[0],received_at:now};
  return Response.json({success:true,routers:fresh?[{id:1,name:"Core router",is_active:1,last_seen_at:now}]:[],telemetry:fresh?[{router_id:1,received_at:now,uptime:"12d 4h"}]:[],trafficSamples,pingSamples:[]});
 }
 if(page==="dashboard"&&method==="GET"&&u.pathname.includes("overview"))return Response.json(analyzerPreview);
 if(page==='collector'&&method==='GET'){return Response.json(u.pathname.includes("evidence")?{profiles:search.get("view")==="sync"?[
  {kind:"router",id:1,name:"Fixture A",last_ingest_at:null},{kind:"router",id:2,name:"Fixture B",last_ingest_at:"2026-01-01T00:00:00Z"}
 ]:[]}:{nodes:collectorPreview,devices:[],actions:[],pops:[],vaultDownloads:false,scope:{selected:"all",options:[],multiTenant:false},health:{enrollment_required:false,enrolled:3,online:2}})}
 if(page==='network'&&method==='GET')return Response.json({success:true,routers:[],data:[]});
 if(page==='router-settings'){
  if(method!=='GET')return Response.json({success:false,error:'Preview only: writes and live probes disabled.'},{status:403});
  if(u.pathname==='/api/mikrotik/workspace'||u.pathname==='/api/mikrotik/routers/'+fixtureRouter.id){
    const modes=['api','api_ssl','direct_rest','outbound_agent','snmp','tunnel_rest'];
    const policy={routes:modes.map(key=>({key,enabled:true})),tabs:['routers','queue','discovery','clients','unmapped'],metrics:['version','publicIp','tunnelIp','cpu','ram','uptime','active','poll'],push:true,pull:true,interval:30,retries:2};
    const card={counts:{total:24,online:17,offline:7,disabled:3},countsBasis:'accounts',online:true,seen:'2026-01-02T10:30:00Z',states:{api:'Offline',api_ssl:'Active',direct_rest:'Standby',outbound_agent:'Active',snmp:'Standby',tunnel_rest:'Standby'},
      metrics:{RouterOS:fixtureRouter.routeros_version,'Public IP':null,'Tunnel IP':null,'CPU %':12,'RAM used / total':'128 / 512 MiB',Uptime:'1d','Last Poll':'2026-01-02T10:30:00Z'}};
    if(u.pathname.endsWith('/workspace')&&u.searchParams.get('card')==='1')return Response.json(card);
    if(u.pathname.endsWith('/workspace'))return Response.json({policy,revision:1,rows:[],packages:[],hasMore:false,health:[],legacy:[],monitor:null,snmp:null,
      collection:{discovery:true,monitoring:true,ping:false,graph:true},rights:{clients:true,edit:true,profiles:true,assign:true,create:true,update:true,accounting:true},
      card});
    return Response.json({name:fixtureRouter.name,role:'Core',branch_id:1,pop_id:11,revision:1,policyRevision:1,timeout:10,policy,
      endpoints:{api_ssl:{host:fixtureRouter.host,port:String(fixtureRouter.port),username:fixtureRouter.username,password:'',community:'',tlsVerify:true,hasSecret:true}}});
  }
  if(u.pathname==='/api/mikrotik/routers')return Response.json({success:true,data:[fixtureRouter],standaloneTelemetry:[]});
  if(u.pathname==='/api/mikrotik/pppoe-agents')return Response.json({success:true,agents:[],telemetry_routers:[],unlinked_telemetry:[],can_link:false});
  if(u.pathname==='/api/mikrotik/collection')return Response.json({success:true,version:'fixture',policy:{discovery:true,ping:false,graph:true,monitoring:true}});
  if(u.pathname==='/api/mikrotik/connection-modes')return Response.json({success:true,modes:['direct_rest','tunnel_rest','outbound_agent'].map((mode_key,index)=>({mode_key,priority:index+1,enabled:index===2?1:0,endpoint_url:null,health_status:'not_tested',latency_ms:null,last_checked_at:null,last_seen_at:null,last_error:null,is_active_route:0}))});
 }
 if(u.pathname==='/api/customers'&&u.searchParams.get('view')==='profile'){
  const id=Number(u.searchParams.get('customer_id')),row=rows.find(item=>item.id===id);
  if(!row)return Response.json({success:false,error:'Customer unavailable'},{status:404});
  const customer=Object.fromEntries(['name','client_code','username','phone','address','package_name','speed_mbps'].map(key=>[key,row[key]]));
  if(!readOnlyMonitoring&&!hiddenBillingMonitoring&&savedState?.canReadFinance!==false)Object.assign(customer,{monthly_bill:row.monthly_bill,expire_date:row.expire_date,billing_status:row.billing_status});
  return Response.json({success:true,customer_id:id,customer,canViewBilling:canReadFixtureBilling()});
 }
 if(u.pathname==='/api/invoices')return profileInvoiceRequest(method,u,body);
 if(u.pathname==='/api/sms-send'){
  if(method!=='GET')return Response.json({success:false,error:'Visual tests must not send messages'},{status:403});
  const id=Number(u.searchParams.get('customer_id')),row=rows.find(item=>item.id===id);
  if(!row)return Response.json({success:false,error:'Customer unavailable'},{status:404});
  const digits=String(row.phone||'').replace(/\D/g,''),phone=digits.startsWith('0')?'88'+digits:digits;
  return Response.json({success:true,customer_id:id,name:row.name,client_code:row.client_code,phone:phone||null,can_send:rootData.sessionPermissions.includes('*')||rootData.sessionPermissions.includes('billing.create_invoice'),gateway_ready:true});
 }
 if(u.pathname==='/api/customers')return Response.json({success:true,data:rows.filter(row=>row.name.toLowerCase().includes((u.searchParams.get('q')||'').toLowerCase()))});

 if(u.pathname==='/api/customer-connection-control'){
  const id=Number(method==='POST'?body?.customer_id:u.searchParams.get('customer_id'));
  const current=fixtureConnectionState.get(id)||(billingParityScenario?{desired_state:[4,6].includes(id)?'off':'on',sync_state:'pending',version:7}:videoScenario?{desired_state:'on',sync_state:id===10?'synced':'pending',version:7}:{desired_state:id===2?'off':'on',sync_state:id===3?'pending':'synced',version:7});
  if(method==='POST'){
   if(body?.expected_version!==current.version)return Response.json({success:false,error:'Concurrent request; refresh and retry'},{status:409});
   const next={desired_state:body.desired_state,sync_state:'pending',version:current.version+1};fixtureConnectionState.set(id,next);
   return Response.json({success:true,...next});
  }
  return Response.json({success:true,router_mapped:true,pppoe_unique:!expandedRosterScenario||![11,12].includes(id),data:current,agent:{router_name:expandedRosterScenario?'DEMO-R5':'JOS-R5',connection_mode:'router_agent',agent_online:1,agent_version:'v1.21',last_seen_at:new Date().toISOString(),agent_error:null,command_status:current.sync_state==='pending'?'pending':'completed',command_error:null}});
 }
 if(u.pathname==='/api/nms'){
  const id=Number(u.searchParams.get('customer_id')),r=rows.find(x=>x.id===id);
  return Response.json({success:true,customer_id:id,optical_state:'fresh',optical:{olt_name:'Fixture OLT',pon_port_key:'0/1',onu_key:'4',serial_number:'FIXTURE-ONU-04',mac_address:'02:00:00:00:00:04',distance_m:1200,rx_power_dbm:-18.4,tx_power_dbm:2.1,status:'online',last_seen_at:new Date().toISOString()},traffic:{download_bps:r?.live_traffic?.download_bps??null,upload_bps:r?.live_traffic?.upload_bps??null,sampled_at:new Date().toISOString(),state:'fresh',history:r?.live_traffic?.rate_history||[]}});
 }
 if(u.pathname==='/api/payments'&&method==='GET'&&u.searchParams.get('view')==='collection-customers'){
  const allowed=key=>rootData.sessionPermissions.includes('*')||rootData.sessionPermissions.includes(key);
  if(!allowed('customers.view')||!(allowed('payments.create')||allowed('payments.unmatched.assign')))
   return Response.json({success:false},{status:403});
  const term=(u.searchParams.get('q')||'').trim().slice(0,80).toLowerCase();
  const data=term.length<2?[]:rows.filter(row=>!row.archived_at&&[row.client_code,row.username,row.name,row.phone,row.mobile_number]
   .some(value=>String(value||'').toLowerCase().includes(term))).slice(0,12)
   .map(({id,client_code,name,username,phone,mobile_number,expire_date,package_name})=>({id,client_code,name,username,phone,mobile_number,expire_date,package_name}));
  return Response.json({success:true,data});
 }
 if(u.pathname==='/api/payments'&&method==='POST')return Response.json({success:true,receipt_id:'fixture-pending-entry',applied:600,advance:0,due:0},{status:201});
 return Response.json({success:true,data:[],required:false});
};
function navigateCollection(to){
 if(page!=='daily'||typeof to!=='string'||!to.startsWith('/billing/collections?'))return;
 const next=new URL(to,'https://fixture.invalid').searchParams;
 for(const flag of ['collection-staff','provider-history','history-dictionary','theme','language'])
  if(search.has(flag))next.set(flag,search.get(flag));
 setTableQuery(next);
}
const link=({to,children,end,className,preventScrollReset,prefetch,...props})=>React.createElement('a',{...props,onClick:event=>{
 props.onClick?.(event);
 if(event.defaultPrevented||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||event.button!==0||
    event.currentTarget.getAttribute('aria-disabled')==='true'||typeof to!=='string')return;
 if(page==='daily'&&event.currentTarget.closest('.collection .tabs')){
  event.preventDefault();navigateCollection(to);
 }else if(event.currentTarget.closest('.bl-quickbar,[data-connection-card]')){
  event.preventDefault();setTableQuery(new URL(to,'https://fixture.invalid').searchParams);
 }
},href:typeof to==='string'?to:to.pathname,className:typeof className==='function'?className({isActive:false,isPending:false}):className},children);
const navLink=({to,children,end,className,...props})=>{
 const href=typeof to==='string'?to:to.pathname,target=new URL(href,'https://fixture.invalid').pathname;
 const active=routePath===target||(!end&&target!=='/'&&routePath.startsWith(target+'/'));
 return React.createElement('a',{...props,href,'aria-current':active?'page':undefined,className:typeof className==='function'?className({isActive:active,isPending:false}):[className,active?'active':''].filter(Boolean).join(' ')},children);
};
// Exercise the real shell invalidation effect through loading/idle renders,
// rather than a no-op counter that could conceal a revalidation loop.
window.__revalidations=0;window.__fixtureRevalidationState='idle';
let revalidationSnapshot={state:'idle',revision:0};const revalidationListeners=new Set();
const revalidate=()=>{
 window.__revalidations++;
 revalidationSnapshot={...revalidationSnapshot,state:'loading'};window.__fixtureRevalidationState='loading';
 for(const listener of revalidationListeners)listener();
 const next=window.__fixturePendingObservation;delete window.__fixturePendingObservation;
 return new Promise(resolve=>{const finish=()=>{
  if(next){const rows=routeData[page==='customers'?'data':page==='billing'?'rows':'clients'];const r=rows?.find(r=>r.id===next.id);if(r)Object.assign(r,{connection_status:next.status,live_status:next.status,last_checked_at:next.at});}
  revalidationSnapshot={state:'idle',revision:revalidationSnapshot.revision+1};window.__fixtureRevalidationState='idle';for(const listener of revalidationListeners)listener();resolve()};if(next)window.__finishObservation=finish;else setTimeout(finish,0)});
};
window.__fixtureRefresh=revalidate;
window.__fixtureSetTelemetryAllowed=allowed=>{if(page!=="dashboard")throw Error("Dashboard fixture only");routeData.canReadNetworkTelemetry=allowed;return revalidate();};
window.__fixtureRootTelemetryPermission=permissions=>{rootData.sessionPermissions=permissions;return revalidate();};
const useFixtureRevalidator=()=>{const snapshot=React.useSyncExternalStore(React.useCallback(listener=>{revalidationListeners.add(listener);return()=>revalidationListeners.delete(listener)},[]),()=>revalidationSnapshot,()=>revalidationSnapshot);return React.useMemo(()=>({...snapshot,revalidate}),[snapshot]);};
const Router={
 // This local presentation fixture has no real route manifest or async loader.
 UNSAFE_DataRouterContext:React.createContext(null),UNSAFE_FrameworkContext:React.createContext(null),
 matchRoutes:()=>{throw Error('Unexpected manifest lookup in presentation fixture')},
 Await:({resolve,children})=>{if(resolve?.then)throw Error('Unexpected async data in presentation fixture');return typeof children==='function'?children(resolve):children},
 Link:link,NavLink:navLink,Form:({children,navigate,reloadDocument,...props})=>React.createElement('form',{...props,onSubmit:event=>{
  event.preventDefault();
  if(page==='daily'&&search.has('collection-staff')&&props.method==='get'){
   const params=new URLSearchParams(new FormData(event.currentTarget));
   params.set('collection-staff','1');
   setTableQuery(params);
  }
 }},children),
 useLoaderData:()=>React.useContext(DataContext),useParams:()=>page==='router-settings'?{module:'mikrotik'}:{},useOutletContext:()=>React.useContext(OutletContext),useActionData:()=>undefined,useRouteLoaderData:()=>rootData,useLocation:()=>routeLocation,useSearchParams:()=>[new URLSearchParams(useTableQuery()),setTableQuery],useNavigate:()=>navigateCollection,useNavigation:()=>({state:'idle'}),useRevalidator:useFixtureRevalidator,useRouteError:()=>null,isRouteErrorResponse:()=>false,
 Outlet:({context})=>{const q=useTableQuery(),{revision}=useFixtureRevalidator();const data=React.useMemo(()=>fixtureRouteData(routeData,q),[q,revision]);return React.createElement(OutletContext.Provider,{value:context},React.createElement(DataContext.Provider,{value:data},React.createElement(Route)))},
 Meta:()=>React.createElement('title',null,'JupiterBD — local UI fixture'),Links:()=>React.createElement('style',{'data-fixture-styles':true},styleText),Scripts:()=>null,ScrollRestoration:()=>null,
 // This preview has no data-router registry. Local fetchers below own their own state.
 useFetchers:()=>[],
 useFetcher:()=>{
  const [data,setData]=React.useState(),[state,setState]=React.useState('idle');
  const load=React.useCallback(async(url)=>{
   window.__fixtureRequests.push({url,method:'LOADER'});setState('loading');
   try{const u=new URL(url,'https://fixture.invalid'),params=u.searchParams,id=Number(params.get('customer_id'));
    const result=/\/billing-date\/settings$/.test(u.pathname)?billingSettingsRequest(url):params.get('view')==='approved-receipt'?{customer_id:id,billing_period:params.get('billing_period'),receipt_payment_id:params.has('billing_period')?(rows.find(row=>row.id===id)?.period_receipt_payment_id??null):(Number(rows.find(row=>row.id===id)?.received)>0?id:null)}:entryData(id,params);
    await Promise.resolve();setData(result);
   }finally{setState('idle');}
  },[]);
  const submit=React.useCallback(async(body,options)=>{
   const url=options.action;window.__fixtureRequests.push({url,method:options.method.toUpperCase(),body});setState('submitting');
   try{await new Promise(resolve=>setTimeout(resolve,20));setData(body?.intent==='reveal-secret'?{revealedSecret:'fixture-only-pppoe-secret'}:billingSettingsRequest(url,body));}finally{setState('idle');}
  },[]);
  const reset=React.useCallback(()=>{setData(undefined);setState('idle');},[]);
  return{data,state,load,submit,reset,Form:Router.Form};
 }
};
const initialItems=__r('app/lib/list-layout.ts').initialItems;
const options={staff:[],boxes:[],zones:[{id:1,name:'Sadhona'}],subZones:[{id:2,name:'South',parent_id:1}],packages:[],servers:[],protocols:[],profiles:[],clientTypes:[],connectionTypes:[],billingStatuses:[],routers:[{id:51,name:'Demo Core',branch_id:1,pop_id:11}],branches:[{id:1,name:'Demo Branch'}],pops:[{id:11,branch_id:1,name:'Demo POP'}]};
const filters={server:'',protocol:'',profile:'',zone:'',subZone:'',box:'',packageId:'',clientType:'',connectionType:'',billingStatus:'',connectionStatus:'',assignedTo:'',paymentStatus:'',internetState:'',expireFrom:'',expireTo:'',routerId:'',branchId:'',popId:'',attention:''};
const previewPageSize=Number(search.get('limit'))||100,preferenceOwner='fixture:'+String(search.get('staff')||'admin');
// Inject the supplied offline example after the other sample customers are constructed.
if(window.__ledgerExample&&rows[0])Object.assign(rows[0],window.__ledgerExample);
const clients={preferenceOwner,listView:__savedRosterStates.defaultViews.clients,data:rows,filterPayments:true,filterInternet:true,search:'',status:'',page:1,total:5,totalPages:1,pageSize:previewPageSize,limit:String(previewPageSize),sort:'default',direction:'asc',filters,filterOptions:options,stats:{active:5,due:2,expiredDue:5,disabled:0,newThisMonth:1,presence:{available:true,total:5,online:3,offline:1,unknown:1}},canBulk:true,canSync:true,canNotify:true,canPay:true,canBillingView:true,canNetworkDetails:true,canRevealSecret:rootData.sessionRole==='super_admin',canSearchMac:true,canFilterAttention:true,networkSearchAvailable:true,smsConfigured:true,emailConfigured:false,staff:[],boxes:[]};
const billing={preferenceOwner,listView:__savedRosterStates.defaultViews.billing,rows,summary:{},periodSummary:{total_clients:5,total_bills:5,billed_clients:5,paid_clients:3,unpaid_clients:1,partial_clients:1,due_clients:2,billed_amount:3400,collected:2400,due:1000,overdue_clients:0},currentPeriod:'2026-11',billingPeriod:'2026-11',f:{q:'',method:'',server:'',protocol:'',zone:'',sub:'',box:'',pkg:'',billing:'',payment:'',live:'',connection:'',client:'',status:'',from:'',to:''},total:5,pages:1,page:1,limit:previewPageSize,showAll:false,sortKey:'default',sortDirection:'desc',servers:[],protocols:[],zones:[{id:1,name:'Sadhona'}],subs:[],boxes:[],packages:[],billings:[],connections:[],clients:[],staff:[],auditRows:[],canBulk:true,canPay:true,canSync:true,canNotify:true,canGenerate:true,canViewPayments:true,canEditPayment:true,canNetworkDetails:true,canSearchNetwork:true,networkSearchAvailable:true,canFilterMethod:true,canFilterPayment:true,smsConfigured:true,emailConfigured:false};
Object.assign(clients,{canViewPayments:true,canEditPayment:true,canFilterServer:true,canFilterConnection:true});
Object.assign(billing,{canFilterServer:true,canFilterConnection:true});
if(savedState){
 const target=page==='customers'?clients:billing;
 target.listView=savedState.view;
 Object.assign(target,{canNetworkDetails:savedState.canReadNetwork,canSearchNetwork:savedState.canReadNetwork,networkSearchAvailable:savedState.canReadNetwork,canFilterServer:savedState.canReadNetwork,canFilterConnection:savedState.canReadNetwork,canPay:savedState.canReadFinance,canViewPayments:savedState.canReadFinance,canEditPayment:savedState.canReadFinance,canFilterPayment:savedState.canReadFinance,canFilterMethod:savedState.canReadFinance,filterPayments:savedState.canReadFinance,filterInternet:savedState.canReadNetwork,canFilterAttention:savedState.canReadFinance,canSearchMac:savedState.canReadNetwork});
 if(savedState.canReadFinance)billing.periodSummary={total_clients:5,total_bills:4,billed_clients:4,paid_clients:2,unpaid_clients:1,partial_clients:1,due_clients:2,collected:1900,due:1000};
 else{billing.periodSummary={};billing.summary={};clients.stats={active:5,newThisMonth:1,presence:{available:false}};}
}
if(videoScenario||search.get("scenario")==="all-columns"){
 const active=search.get("scenario")==="all-columns"&&search.get("status_fixture")==="1"?3:13;
 Object.assign(clients,{total:13,pageSize:100,limit:'100',stats:{active,due:1,newThisMonth:1,presence:{available:true,total:13,online:3,offline:8,unknown:2}}});
 Object.assign(billing,{total:13,limit:100,periodSummary:{total_clients:13,total_bills:1,billed_clients:1,paid_clients:0,unpaid_clients:1,partial_clients:0,due_clients:1,collected:0,due:2500}});
}
if(billingParityScenario){
 const permitted=permission=>savedState.actor.permissions.includes('*')||savedState.actor.permissions.includes(permission);
 Object.assign(billing,{total:13,limit:100,canSync:permitted('network.mikrotik.manage'),canNotify:permitted('billing.create_invoice'),canGenerate:savedState.actor.role==='super_admin'&&permitted('billing.create_invoice'),
  periodSummary:savedState.canReadFinance?{total_clients:13,total_bills:1,billed_clients:1,paid_clients:0,unpaid_clients:1,partial_clients:0,due_clients:1,collected:0,due:2500}:{}});
}

// Render the real monitoring route with the same three financial states and
// measured/absent/stale telemetry used by the other actual-route fixtures.
// Permission variants model the loader's flags AND omit redacted financial data.
const canViewMonitoringBilling=!readOnlyMonitoring&&!hiddenBillingMonitoring;
for(const row of rows)row.has_profile_photo=row.has_profile_photo??(row.id%3!==0?1:0);
const monitoringClients=rows.map(row=>({
 has_profile_photo:row.has_profile_photo,
 address:row.address,client_type:row.client_type,monthly_bill:row.monthly_bill,speed_mbps:row.speed_mbps,advance:row.advance,
 id:row.id,name:row.name,phone:row.phone,client_code:row.client_code,username:row.username,
 server_name:row.server_name,protocol_type:'pppoe',connection_type:row.connection_type,
 mikrotik_profile:row.mikrotik_profile,zone_name:row.zone_name,sub_zone_name:row.sub_zone_name,
 box_name:row.box_name,package_name:row.package_name,live_status:row.connection_status,
 last_checked_at:row.last_checked_at,online_since:readOnlyMonitoring?null:connectionStatusScenario?row.online_since:row.connection_status==='online'?new Date(Date.now()-(row.id+1)*3_600_000).toISOString():null,
 offline_since:readOnlyMonitoring?null:row.offline_since,connection_history:readOnlyMonitoring?undefined:row.connection_history,
 olt_name:readOnlyMonitoring?null:'Fixture OLT',
 network:{live_pppoe_ip:row.live_traffic?.live_pppoe_ip??null,
  ip_state:row.connection_status==='online'?'live':row.connection_status==='offline'?'offline':'stale',
  ip_checked_at:row.last_checked_at,upload_bps:row.live_traffic?.upload_bps??null,download_bps:row.live_traffic?.download_bps??null,
  rate_sampled_at:row.live_traffic?.rate_sampled_at??null,rate_history:row.live_traffic?.rate_history||[],allocated_ip:readOnlyMonitoring||hiddenBillingMonitoring?null:'100.64.1.'+(10+row.id)},
 ...(canViewMonitoringBilling?{payment_status:row.list_payment_status,due:row.due,received:row.received,expire_date:row.expire_date,last_payment:row.last_payment,payment_method:row.period_payment_method||(row.received>0?'cash':null)}:{})
}));
const monitoring={ledgerFields:{presence:!readOnlyMonitoring},clients:monitoringClients,stats:{total:5,online:3,offline:1,unknown:1},
 actionView:videoScenario?savedState.view:__savedRosterStates.monitoringActions[readOnlyMonitoring?'read-only':hiddenBillingMonitoring?'billing-hidden':'full'],
 options:{olts:readOnlyMonitoring?[]:[{id:1,name:'Fixture OLT'}],zones:[{id:1,name:'Sadhona'}],subZones:[{id:2,parent_id:1,name:'South'}],boxes:[{id:3,parent_id:2,name:'Box-04'}],servers:['JOS-R5'],protocols:['pppoe'],types:['PPPoE']},
 f:{q:'',server:'',protocol:'',status:'',zone:'',sub_zone:'',box:'',connection_type:'',olt:''},preferenceOwner,pageSize:previewPageSize,matching:5,currentPage:1,totalPages:1,
 ...(search.get("monitoring-navigation")==="1"?{canCreateClient:!readOnlyMonitoring}:{}),canOlt:!readOnlyMonitoring,canAccounting:!readOnlyMonitoring,canInternet:!readOnlyMonitoring,canNetworkDetails:!readOnlyMonitoring,canViewAllocatedIp:!readOnlyMonitoring&&!hiddenBillingMonitoring,
 canViewBillingStatus:canViewMonitoringBilling,canPay:!readOnlyMonitoring,canViewPayments:!readOnlyMonitoring,canEditPayment:!readOnlyMonitoring&&!hiddenBillingMonitoring,
 canViewExpiry:canViewMonitoringBilling,canViewPaymentMetadata:canViewMonitoringBilling,
 availability:{sessions:true,usage:true,allocations:true}};
if(search.get("scenario")==="pending-entries"){
 // Keep the original paid, due and partial amounts. A submitted entry has not settled them.
 for(const row of [...rows,...monitoringClients]){
  row.pending_collection_count=row.id===2?2:row.id===3?1:0;
  row.billing_status="active";
 }
 // Simulate a stale row after the user loses access to collection details.
 if(search.get("permissions")==="payments-denied"){
  for(const view of [clients,billing,monitoring])view.canViewPayments=false;
 }
}
if(connectionStatusScenario){
 clients.total=6;clients.stats.active=6;
 clients.stats.presence={available:true,total:6,online:2,offline:3,unknown:1};
 billing.total=6;Object.assign(billing.periodSummary,{total_clients:6,total_bills:6,billed_clients:6,paid_clients:4,collected:2900,billed_amount:billing.rows.reduce((sum,r)=>sum+Number(r.period_amount||0),0),overdue_clients:0});
 monitoring.matching=6;monitoring.stats={total:6,online:2,offline:3,unknown:1};
}
if(compactNetwork){
 Object.assign(monitoring,{networkView:true,canReadCompactOptical:!readOnlyMonitoring,compactOpticalAvailable:true,canSearchMac:!readOnlyMonitoring,interfaceSourceUnavailable:false});
 Object.assign(monitoring.options,{interfaces:['bridge-demo']});
 monitoring.f.interface='';
 if(!readOnlyMonitoring)for(const c of monitoringClients){
  c.compactOptical={olt_name:'DEMO OLT',pon_port_key:'PON-1',onu_key:String(c.id),rx_power_dbm:c.id===2?null:c.id===3?-28.9:-18.4,status:c.id===2?'los':'online',last_seen_at:new Date().toISOString(),router_bridge_interface:'bridge-demo',router_vlan_id:100};
  c.network.live_pppoe_mac='02:00:00:00:00:'+String(c.id).padStart(2,'0');
 }
}
const daily={initialCustomer:null,canCreate:true,canApprove:false,canAssignReceiver:true,canEditRemarks:false,
  payments:[{id:90,customer_id:1,customer_name:rows[0].name,client_code:rows[0].client_code,customer_phone:rows[0].phone,
    invoice_id:101,amount:600,applied_amount:500,advance_amount:100,discount_amount:0,monthly_bill:500,
    payment_date:'2026-11-20',payment_method:'cash',balance_due:0,payment_status:'completed',
    approved_at:'2026-11-20',received_by_name:'Fixture Cashier',billing_period:'2026-11'}],
  page:1,pages:1,limit:25,total:1,period:'monthly',periodValue:'2026-11',from:'2026-11-01',to:'2026-11-30',q:'fixture',zones:[],staff:[],
  summary:{received:600,discount:0,transactions:1},due:{due:0},methodTotals:[]};
if(search.get('collection-parity')==='1'){
 const row=rows[1];
 daily.payments=[{...daily.payments[0],customer_id:row.id,customer_name:row.name,client_code:row.client_code,
   customer_phone:row.phone,invoice_id:102,amount:0,applied_amount:0,advance_amount:0,discount_amount:0,
   monthly_bill:row.monthly_bill,balance_due:row.period_amount,payment_status:'pending',approved_at:null}];
}
if(search.get('collection-staff')==='1'){
 daily.staff=[{id:20,name:'Sam'},{id:21,name:'Sam'},{id:320,name:'রহিম'}];
 daily.canEditRemarks=true;daily.pages=2;daily.total=26;
 daily.payments[0].received_by=9;daily.payments[0].received_by_name='Previous receiver';
}
if(search.get('collection-review')==='1'){
 daily.canApprove=true;
 daily.staffId=1;
 daily.payments=[{...daily.payments[0],payment_status:'pending',approved_at:null,entry_by:2,received_by:2}];
}
if(search.get('provider-history')==='1'){
 // Match the route loader. The export and print capabilities are independent.
 const rights=search.get('history-rights');
 daily.exportAllowed=rights==='csv'||rights==='both';
 daily.printAllowed=rights==='print'||rights==='both';
 daily.canReviewUnmatched=true;
 daily.canAssignUnmatched=true;
 daily.providerHistory=[{id:111,payment_date:'2026-11-20',payment_method:'bkash',reference:'FIXTURE-PAYBILL-001',
   verification_source:'provider-server-verify:inquiry',settlement_status:'auto_settled',client_code:'F-01',customer_name:'Fixture Customer',amount:500,payer_phone:'••••5678'},{id:112,payment_date:'2026-11-20',payment_method:'nagad',transaction_reference:'FIXTURE-UNMATCHED',
   entered_customer_code:'F-02',amount:200,status:'unmatched'}];
}
if(search.get('history-dictionary')==='1'){
 rootData.studioWords={'Customer-initiated Paybill transactions from connected payment gateways will appear here.':
   {en:'Fixture history description',bn:'পরীক্ষার পেমেন্ট বিবরণ'}};
}
const printInvoiceId=Number(search.get('invoice_id')||101);
const printRow=rows.find(row=>row.id===printInvoiceId-100);
const printData={invoices:printRow?[{id:printInvoiceId,invoice_number:'JBD-2026-'+printRow.id,amount:printRow.period_amount,
 status:printRow.period_payment_status,issue_date:'2026-11-01',due_date:'2026-11-30',billing_period:'2026-11',
 customer_name:printRow.name,client_code:printRow.client_code,username:printRow.username,phone:printRow.phone,address:'Fixture address',
 package_name:printRow.package_name,payments_json:printRow.period_received?JSON.stringify([{amount:printRow.period_received,discount:0,advance:0,method:'cash',payment_date:'2026-11-08'}]):'[]'}]:[],
 brand:{showLogo:true,logo:'/jupiter-logo.svg',companyName:'JupiterBD',address:'Synthetic print preview',currency:'BDT'},
 canEdit:false,exactInvoice:true};
if(videoScenario)Object.assign(monitoring,{stats:{total:13,online:3,offline:8,unknown:2},matching:13});
const scheduleKind=search.get('kind')==='status'?'status':'package',scheduleFrom=search.get('from')||'clients';
const scheduler={kind:scheduleKind,customerId:1,back:scheduleFrom==='billing'?'/billing/list':scheduleFrom==='monitoring'?'/network/online-clients':'/customers',from:scheduleFrom,ready:true,
 customer:{id:1,name:rows[0].name,username:rows[0].username,desired_state:'on',...(scheduleKind==='package'?{package_id:1,package_name:'Basic 20 Mbps',monthly_bill:500}:{})},
 eligibility:null,packages:scheduleKind==='package'?[{id:2,name:'Premium 50 Mbps',price:900,mikrotik_router_id:10,mikrotik_profile_name:'premium'}]:[],schedules:[],snapshotKey:'fixture-snapshot',number:'JBD-SCH-00000000-0000-4000-8000-000000000001',customers:[],staff:[],canWrite:true};
const trafficPreview=[1.1,1.2,1.3,1.35,1.25,1.22,1.36,1.44,1.4,1.52,1.45,1.48].map((rate,i)=>({router_id:1,interface_name:"aggregate",source_timestamp:new Date(Date.now()-(11-i)*60000).toISOString(),rx_bps:rate*1e9,tx_bps:(rate*.36+(i%3)*.014)*1e9}));
const collectorPreview=[["Dhaka collector",31,45,1],["Branch collector",19,36,1],["Backup collector",0,0,0]].map(([name,cpu,ram,on],i)=>({id:"fixture-collector-"+i,name,pop_id:1,enabled:1,enrolled:1,online:on,last_seen_at:new Date(Date.now()-(on?30:3600)*1000).toISOString(),version:"1.4.0",capabilities:"[]",targets:"[]",metrics:JSON.stringify({cpu_percent:cpu,ram_percent:ram})}));
const devicePreview={devices:["Core router","Branch router","South POP switch"].map((name,i)=>({id:i+1,family:i===2?"switch":"mikrotik",name,vendor:i===2?"Switch":"MikroTik",vendorKey:i===2?"fixture_switch":"mikrotik",role:i===2?"Access":"Gateway",branch_id:1,pop_id:10,location:i===0?"Head office":"Branch POP",modes:[{key:i===2?"snmp2":"outbound_agent",enabled:true}],interval:30,retries:1,direction:"both",revision:1,seen:new Date().toISOString(),online:i!==1,canEdit:true,metrics:{"OS version":i===2?"—":"7.14"}})),vendors:[{key:"mikrotik",label:"MikroTik",family:"mikrotik",modes:["outbound_agent"]},{key:"fixture_switch",label:"Switch",family:"switch",modes:["snmp2"]}],disabled:[],canAdmin:true,canClients:true,canUpdateClients:true,canAdd:["mikrotik"],roles:[],branches:[],pops:[],canManageProfiles:true,canBackup:true,canRouterBackup:true};
if(window.__ledgerExample){const r=billing.rows,states=k=>r.filter(v=>v.period_payment_status===k).length;Object.assign(billing.periodSummary,{total_clients:r.length,billed_clients:r.filter(v=>Number(v.period_invoice_count)>0).length,paid_clients:states('paid'),unpaid_clients:states('unpaid'),partial_clients:states('partial'),due_clients:states('unpaid')+states('partial'),collected:r.reduce((n,v)=>n+Number(v.period_received||0),0),due:r.reduce((n,v)=>n+Number(v.period_due||0),0),billed_amount:r.reduce((n,v)=>n+Number(v.period_amount||0),0)})}
if(billing.canFilterConnection)for(const state of ['online','offline'])billing.periodSummary[state+'_clients']=billing.rows.filter(row=>fixturePresence(row)===state).length;
const demoLabels=['Active','Inactive','Pending','Left','Free','Personal'];
const configPreview={type:configType,category:{title:configType==='package'?'Package':'Billing Status'},items:(configType==='package'?['Home 20 Mbps','Fiber 50 Mbps','Business 100 Mbps']:demoLabels).map((name,i)=>({id:i+1,operational_id:i+1,name,status:'active',code:name.toLowerCase(),description:configType==='package'?'Monthly fibre service':[['সক্রিয়','Active account'],['নিষ্ক্রিয়','Inactive account'],['অপেক্ষমাণ','Awaiting activation'],['চলে গেছেন','Left service'],['বিনামূল্যে','Complimentary service'],['ব্যক্তিগত','Personal account']][i].join(' · '),price:[500,850,1400][i]||0,speed_mbps:[20,50,100][i]||0,bandwidth_allocation_mb:[20,50,100][i]||0,vat_percent:5,vas_services:[],display_on_profile:1})),parents:[],routers:[],profiles:[],clientTypes:[],vasServices:[],administration:null,administrationView:false,canManageAdministration:false,packagePolicy:null,extensionSections:[],extensionValues:{}};
if(page==='configuration'&&configType==='package'&&search.get('package-fixture')){
 const managed=search.get('package-fixture')!=='scoped';
 configPreview.canManageAdministration=managed;
 const seed=configPreview.items[0];
 configPreview.items=Array.from({length:44},(_,i)=>({...seed,id:i+1,operational_id:i+1,name:'Fixture package '+String(i+1).padStart(2,'0')}));
 if(managed&&search.get('view')==='administration'){configPreview.administrationView=true;configPreview.administration={policy:null,tariffsReady:true,rates:[],branches:[],pops:[],merchants:[{id:1,provider:'BKASH_PAYBILL',branch_id:null,pop_id:null,owner:null}]};}
}
const demoHealth={online:3,offline:1,stale:0,unknown:0};
const analyzerPreview={asOf:Date.now(),customers:{total:6,active:5,expired:1},billingStatuses:demoLabels.map((label,i)=>({label,value:label.toLowerCase(),count:i===0?4:i===2?2:0})),cash:{today:500,month:2900,advance:250},debt:{amount:1000},routers:demoHealth,collector:demoHealth,tunnels:demoHealth,olt:demoHealth,spikes:{total:0},paybill:{stamp:null},monthly:{stamp:null},preflight:{stamp:null},canOpenCollector:true};
const dashboardPreview={canReadNetworkTelemetry:true,hardwareSummary:{view:{olt:true,switch:true,optical:true}},centralOverview:analyzerPreview,staffId:1,staffDisplayName:"Operator",dashboardRole:"super_admin",cardPermissions:["*"],canPunchAttendance:false,optical:{},popExpenses:[],readPopExpenses:false,recentCollections:[],expiringClients:1,sharedLayout:null,todayCollection:{total:500,cash:500,digital:0,other:0},billingHistory:[{month:new Date().toISOString().slice(0,7),billed:3900,collected:2900,due:1000}],zoneSummary:[],stats:{customers:6,activeCustomers:5},tickets:[],unpaid:[],unpaidClientCount:1,monthly:[],monthlyAvailable:true,finance:{collected:2900,due:1000,billed:3900},billingCounts:{billingClients:6,paidClients:4,partialClients:1,unpaidClients:1},statuses:[],statusesAvailable:true,presence:{total:6,available:true,online:4,offline:2,unknown:0},network:{onlineRouters:2},operations:[]};

if(page==="dashboard"&&search.get("header_shortcuts")==="fresh"){
 Object.assign(dashboardPreview,{
   sharedLayout:{order:[],extras:[],revision:""},canReadFinance:true,canReadProblems:true,canReadTasks:true,
    canOpenClients:true,canOpenExpiryList:search.get("dashboard_scope")!=="scoped"&&search.get("dashboard_role")!=="billing",canOpenReceipts:true,canOpenPopControls:true,canOpenJournal:true,canOpenPurchases:true,
   summary:{directory:{total:6,active:5,inactive:1,registered:2},counts:{pending:2,processing:1},clients:{total:5,enabled:3,disabled:2}},popCount:{total:1},
   monthlySales:{products:30000,services:18000},topUnpaidAccess:{read:true,view:false,receive:false}
 });
 Object.assign(rootData,{canManageSms:true,smsModuleEnabled:true});
}
if(page==="dashboard"&&search.get("color_preview")==="1"){
 dashboardPreview.canReadProblems=true;dashboardPreview.canOpenClients=true;
 dashboardPreview.canOpenExpiryList=search.get("dashboard_scope")!=="scoped"&&search.get("dashboard_role")!=="billing";
 dashboardPreview.readPopExpenses=true;dashboardPreview.popExpenses={total:0};
 rootData.canManageSms=true;rootData.smsModuleEnabled=true;
}
const attendanceTitleCase=search.get("attendance_title");
if(page==="dashboard"&&attendanceTitleCase){
 dashboardPreview.canPunchAttendance=attendanceTitleCase!=="denied";
 if(attendanceTitleCase==="widget-off")rootData.hiddenWidgets=["attendance"];
 if(attendanceTitleCase==="studio-off")rootData.studioCards=[{id:"attendance",enabled:false,archived:false}];
}
if(page==='dashboard'&&search.has('finance_primary')){
 const mode=search.get('finance_primary');
 if(mode==='ready'||mode==='custom'||mode==='hidden'){
  dashboardPreview.operations=Array.from({length:10},()=>({total:null}));dashboardPreview.operations[7]={total:1};dashboardPreview.operations[8]={total:4000};dashboardPreview.operations[9]={total:3000,discount:200};
 }
 if(mode==='custom')dashboardPreview.sharedLayout={...dashboardPreview.sharedLayout,order:['extra:Left Clients','extra:Total Client'],extras:['extra:Left Clients','extra:Total Client'],revision:'00000000-0000-4000-8000-000000000001'};
 if(mode==='hidden')rootData.hiddenWidgets=['finance:Collected Bill'];
}
if(page==='dashboard'&&search.get('header_shortcuts')==='saved')dashboardPreview.sharedLayout={order:[],extras:[],revision:'',topMenu:['tickets','onlineClients','receive']};
if(page==='dashboard'&&search.has('pending_case')){
 const variant=search.get('pending_case');
 dashboardPreview.pendingClientAccess={read:true,view:true,approve:variant!=='view'};
 dashboardPreview.pendingClients=[{id:71,name:"Fixture Client",mobile:null,package_name:"Demo",request_date:"2026-01-01"}];
 if(variant==='zero'){rootData.stats.pendingClientCount=0;dashboardPreview.pendingClients=[];}
 if(variant==='unknown'){rootData.stats.pendingClientCount=null;dashboardPreview.pendingClients=null;}
 if(variant==='disabled')rootData.studioCards=[{id:'pending-clients',enabled:false,archived:false}];
 if(variant==='count'){
   Object.assign(rootData,{sessionRole:'staff',sessionPermissions:['dashboard.view','customers.view'],hardware:[]});
   Object.assign(dashboardPreview,{dashboardRole:'staff',hardwareSummary:{view:{olt:false,switch:false,optical:false}},cardPermissions:rootData.sessionPermissions,centralOverview:null});
 }
 if(variant==='hidden')rootData.hiddenMenuPaths=['/modules/mikrotik','/support','/customers/new','/customers/inactive-pending'];
}
if(page==='dashboard'&&search.get('live_presence')==='unknown')dashboardPreview.presence={total:6,online:0,offline:0,unknown:6,available:true};
if(page==='dashboard'&&search.get('live_presence')==='unavailable')dashboardPreview.presence={total:0,online:0,offline:0,unknown:0,available:false};
if(page==='dashboard'&&search.get('live_presence')==='zero')dashboardPreview.presence={total:0,online:0,offline:0,unknown:0,available:true};
// Synthetic reporting evidence, never production data: preserve the original
// daily total while exercising canonical methods and non-additive proof.
if(page==='dashboard'&&search.has('protocol_case')){
 dashboardPreview.protocolReporting=search.get('protocol_case')==='unavailable'?{configured:{status:'unavailable',reason:'schema_unavailable'},pppoeMatch:{status:'unavailable',reason:'exact_inventory_not_requested'},allProtocolMatch:{status:'unavailable',reason:'exact_inventory_not_requested'}}:{configured:{status:'ready',total:6,pppoe:4,staticIp:1,other:0,unknown:1},pppoeMatch:{status:'unavailable',reason:'exact_inventory_not_requested'},allProtocolMatch:{status:'unavailable',reason:'exact_inventory_not_requested'}};
}
if(page==='dashboard'&&search.has('snapshot_case')){
 const date=new Date(Date.now()+6*60*60*1000).toISOString().slice(0,10),mode=search.get('snapshot_case'),month=date.slice(0,7);
 dashboardPreview.customerSnapshot=mode==='unavailable'?{available:false,reason:'scope_or_schema_unavailable'}:{available:true,data:{asOf:date,total:8,categories:[{key:'pending',count:1,percent:12.5},{key:'active',count:3,percent:37.5},{key:'blocked',count:1,percent:12.5},{key:'inactive',count:1,percent:12.5},{key:'left',count:1,percent:12.5},{key:'free',count:1,percent:12.5},{key:'unknown',count:0,percent:0}],expiry:{eligible:3,expired:1,notExpired:1,unknownDate:1,unknownEligibility:0,vipExempt:0},newThisMonth:{month,count:2,unknownDate:0}}};
 dashboardPreview.billingSnapshot=mode==='unavailable'?{available:false,reason:'scope_or_schema_unavailable'}:{available:true,data:{period:month,invoiceCount:6,billedMinor:400000,collectedMinor:300000,dueMinor:mode==='unreconciled'?105000:80000,discountMinor:20000,dueClients:2,unreconciledInvoices:mode==='unreconciled'?1:0,collectedPercent:mode==='unreconciled'?null:75,percentReason:mode==='unreconciled'?'unreconciled_invoice':null}};
}
if(page==='dashboard'&&search.has('period_case')){
 const today=new Date(Date.now()+6*60*60*1000).toISOString().slice(0,10);
 dashboardPreview.receiptPeriod=search.get('period_case')==='denied'?null:search.get('period_case')==='unavailable'?{status:'unavailable',today,reason:'read'}:{status:'ready',today,from:/^\d{4}-\d{2}-\d{2}$/.test(search.get('from')||'')?search.get('from'):today,to:/^\d{4}-\d{2}-\d{2}$/.test(search.get('to')||'')?search.get('to'):today,days:1,branches:[{id:1,name:'Fixture North'},{id:2,name:'Fixture South'}],branchId:null,total:500,transactions:5};
 dashboardPreview.canOpenScopedCollectionLink=search.get('dashboard_scope')!=='scoped'&&search.get('dashboard_role')!=='billing';
}
if(page==='dashboard'&&search.has('reporting_case')){
 const scenario=search.get('reporting_case'), date=new Date(Date.now()+6*60*60*1000).toISOString().slice(0,10);
 const methods=[['cash',300],['bkash',100],['nagad',50],['bank',25],['cheque',10],['other',10],['unknown',5]];
 const receipts={status:'ready',date,total:500,transactions:7,rows:methods.map(([method,amount])=>({method,amount,transactions:1,verified_transactions:method==='bkash'?1:0,verified_amount:method==='bkash'?100:0}))};
 const packages={status:'ready',asOfDate:date,total:5,unverifiedActivation:1,rows:[{kind:'package',packageId:1,name:'Fixture Basic',connections:2,shareBps:4000},{kind:'package',packageId:2,name:'Fixture Plus',connections:2,shareBps:4000},{kind:'unassigned',packageId:null,name:null,connections:1,shareBps:2000}]};
 if(scenario==='ready'){dashboardPreview.todayCollection={total:500,cash:300,digital:185,other:15};dashboardPreview.reporting={receipts,packages};}
 if(scenario==='mismatch')dashboardPreview.reporting={receipts:{...receipts,total:600},packages:{status:'unavailable'}};
 if(scenario==='unavailable')dashboardPreview.reporting={receipts:{status:'unavailable'},packages:{status:'unavailable'}};
 if(scenario==='denied')dashboardPreview.reporting={receipts:null,packages:null};
}
// Synthetic published owner width: a wide card must retain native Studio geometry.
if(page==='dashboard'&&search.get('video_studio')==='wide')rootData.studioCards=[{id:'extra:Total Client',kind:'card',scope:'dashboard',sort_order:0,enabled:1,archived:0,revision:1,en:'Total Client',bn:'মোট গ্রাহক',spec:{type:'builtin',width:'full'}}];
if(page==='dashboard'&&search.get('snapshot')==='incomplete')dashboardPreview.billingCounts={billingClients:6,paidClients:4,partialClients:null,unpaidClients:1};
if(page==='dashboard'&&search.get('snapshot')==='mismatch')dashboardPreview.billingCounts={billingClients:6,paidClients:4,partialClients:2,unpaidClients:1};
if(page==='dashboard'&&search.get('snapshot')==='zero')dashboardPreview.billingCounts={billingClients:0,paidClients:0,partialClients:0,unpaidClients:0};
if(page==='dashboard'&&search.get('dashboard_role')==='billing')Object.assign(dashboardPreview,{dashboardRole:'staff',hardwareSummary:{view:{olt:false,switch:false,optical:false}},cardPermissions:rootData.sessionPermissions,centralOverview:null});
// Denied dashboard loader projection is synthetic here: actual loader rejects
// a missing dashboard.view grant before rendering; verify UI also fails closed.
if(page==='dashboard'&&search.get('dashboard_preferences')==='denied'){
 Object.assign(rootData,{sessionRole:'staff',sessionPermissions:['billing.view']});
 Object.assign(dashboardPreview,{dashboardRole:'staff',cardPermissions:rootData.sessionPermissions,centralOverview:null});
}
if(page==='dashboard'){
 dashboardPreview.canReadNetworkTelemetry=dashboardPreview.cardPermissions.includes("*")||dashboardPreview.cardPermissions.some(k=>["network.mikrotik.view","network.olt.view","network.switch.view"].includes(k));
 if(search.get("telemetry_denied")==="1")dashboardPreview.canReadNetworkTelemetry=false;
}
const leftRows=[
 {history_id:8101,customer_id:911,client_code:'LEFT-HISTORY-911',username:'left-history',name:'Former Client History',phone:'01700000911',zone_name:'Sadhona',sub_zone_name:'South',box_name:'Box-04',connection_type:'PPPoE',client_type:'Regular',protocol_type:'pppoe',package_name:'20 Mbps',speed_mbps:20,monthly_bill:700,balance:150,server_name:'JOS-R5',billing_status:'Inactive',customer_status:'left',left_at:'2026-11-09T10:00:00Z',recovery_status:'nonrecovered',assigned_name:'Fixture Staff',recovered_by_name:null},
 {history_id:null,customer_id:912,client_code:'LEFT-BILLING-912',username:'left-billing',name:'Former Billing Classified',phone:'01700000912',zone_name:'Sadhona',sub_zone_name:'South',box_name:'Box-04',connection_type:'PPPoE',client_type:'VIP',protocol_type:'pppoe',package_name:'30 Mbps',speed_mbps:30,monthly_bill:900,balance:0,server_name:'JOS-R5',billing_status:'Left',customer_status:'active',left_at:null,recovery_status:null,assigned_name:null,recovered_by_name:null},
 {history_id:8103,customer_id:913,client_code:'LEFT-RECOVERED-913',username:'left-recovered',name:'Recovered Former Client',phone:'01700000913',zone_name:'Sadhona',sub_zone_name:'North',box_name:'Box-05',connection_type:'PPPoE',client_type:'Regular',protocol_type:'pppoe',package_name:'10 Mbps',speed_mbps:10,monthly_bill:500,balance:0,server_name:'JOS-R5',billing_status:'Inactive',customer_status:'left',left_at:'2026-10-04T10:00:00Z',recovery_status:'recovered',assigned_name:'Fixture Staff',recovered_by_name:'Fixture Manager'}
];
// Match the Left loader's new scoped page-total contract using synthetic rows only.
function fixtureLeftTotals(rows){
 const unique=[...new Map(rows.map(row=>[row.customer_id,row])).values()];
 return {customers:unique.length,monthly:unique.reduce((total,row)=>total+row.monthly_bill,0),due:unique.reduce((total,row)=>total+row.balance,0)};
}
const left={rows:leftRows,total:leftRows.length,page:1,pageSize:100,totalPages:1,pageTotals:fixtureLeftTotals(leftRows),canCreateClient:search.get('permissions')!=='fields-denied',filters:{billing:'',q:'',zone:'',connection:'',clientType:'',packageId:'',protocol:'',from:'',to:'',assigned:'',recovery:'',recoveredBy:''},zones:[{id:1,name:'Sadhona'}],billings:[{value:'left',label:'Left'}],connections:[{name:'PPPoE',value:'PPPoE'}],clientTypes:[{name:'Regular',value:'Regular'},{name:'VIP',value:'VIP'}],packages:[{id:1,name:'20 Mbps'}],protocols:[{name:'PPPoE',value:'pppoe'}],staff:[{id:1,name:'Fixture Staff',is_active:1,can_assign:1,department:'Fixture Operations'},{id:2,name:'Fixture Manager',is_active:1,can_assign:1,department:'Fixture Operations'}],canManage:search.get('permissions')!=='fields-denied',canExport:search.get('permissions')!=='fields-denied'};
const masterSettings={loginLocationRequired:true,canManageLicenses:true,sections:[],enterprise:[],exportAlerts:[]};
const routeData=page==='master'?masterSettings:page==='left'?left:page==='dashboard'?dashboardPreview:page==='configuration'?configPreview:page==='router-settings'?routerSettings:page==='scheduler'?scheduler:page==='billing'?billing:page==='monitoring'?monitoring:page==='daily'?daily:page==='print'?printData:clients;
window.__fixtureUpdates=[];
window.__fixtureCustomerUpdates=__r('app/lib/customer-updates.ts');
window.__fixtureCustomerUpdates.subscribeCustomerUpdates(update=>window.__fixtureUpdates.push(update));
