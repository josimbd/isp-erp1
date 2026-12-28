import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,lstat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {parseWindowsVolumes,parseLinuxVolumes,scanAvailableDisks,validateAvailableDisks} from './disk-inventory.mjs';
import {makeDashboard,syncMeasured} from './agent.js';

const nodeId='fixture-node-123';
const roots={system_root:'C:\\',volumes:[
 {drive_letter:'C',label:'System',total_bytes:1000,free_bytes:400,drive_type:'Fixed',partition_verified:true,is_system:true,read_only:false,offline:false,media_type:'SSD',local_hint:'raw-local-hint'},
 {drive_letter:'D',label:'Data SSD',total_bytes:2000,free_bytes:1250,drive_type:'Fixed',partition_verified:true,read_only:false,offline:false,media_type:'SSD',local_hint:'disk-1'},
 {drive_letter:'E',label:'Data HDD',total_bytes:3000,free_bytes:2000,drive_type:'Fixed',partition_verified:true,read_only:false,offline:false,media_type:'HDD',local_hint:'disk-2'},
 {drive_letter:'F',label:'Unknown',total_bytes:4000,free_bytes:1000,drive_type:'Fixed',partition_verified:false,read_only:true,offline:false,media_type:'Unspecified',local_hint:'disk-3'},
 {drive_letter:'Z',label:'Network',total_bytes:8000,free_bytes:7000,drive_type:'Network',partition_verified:true,read_only:false,offline:false,media_type:'SSD'}
]};
const blocks={blockdevices:[
 {name:'sda',type:'disk',rota:false,rm:false,ro:false,children:[{name:'sda1',type:'part',ro:false,mountpoints:['/'],label:'OS'},{name:'sda2',type:'part',ro:false,mountpoints:['/mnt/system-extra'],label:'System partition'}]},
 {name:'sdb',type:'disk',rota:true,rm:false,ro:false,children:[{name:'sdb1',type:'part',ro:false,mountpoints:['/mnt/cache'],label:'Storage HDD'}]},
 {name:'nvme0n1',type:'disk',rota:false,rm:false,ro:false,children:[{name:'nvme0n1p1',type:'part',ro:false,mountpoints:['/data'],label:'Storage SSD'}]}
]};
const mounts={filesystems:[
 {target:'/',source:'/dev/sda1',fstype:'ext4',options:'rw,relatime',children:[{target:'/mnt/system-extra',source:'/dev/sda2',fstype:'ext4',options:'rw'},{target:'/mnt/cache',source:'/dev/sdb1',fstype:'xfs',options:'rw'},{target:'/data',source:'/dev/nvme0n1p1',fstype:'ext4',options:'rw'},{target:'/mnt/remote',source:'server:/share',fstype:'nfs',options:'rw'}]}
]};
const df='Filesystem 1-blocks Used Available Capacity Mounted on\n/dev/sda1 1000 700 300 70% /\n/dev/sda2 1000 500 500 50% /mnt/system-extra\n/dev/sdb1 3000 1000 2000 33% /mnt/cache\n/dev/nvme0n1p1 4000 1000 3000 25% /data\nserver:/share 10000 1 9999 1% /mnt/remote';
const observation={total_disk_gb:4,used_disk_gb:1,local_ip:'192.168.20.2',os_type:'windows'};
const response={success:true,license_valid:true,telemetry_only:true,settings:{is_paused:false,prefill_enabled:true,prefill_start_time:'01:00',prefill_end_time:'05:00',prefill_speed_limit_mbps:10,auto_cleanup_percent:80,service_rules:[]}};
const temp=()=>mkdtemp(join(tmpdir(),'cache-disk-fixture-'));
const config=(root,port=12345)=>({erp_origin:'https://erp.example.com',node_id:nodeId,cache_root:root,dashboard_host:'127.0.0.1',dashboard_port:port,license_max_age_ms:300000});
const listen=(server,port=0)=>new Promise((res,rej)=>{server.once('error',rej);server.listen(port,'127.0.0.1',()=>res(server.address().port));});
const close=server=>new Promise(res=>server.close(res));
test('Windows inventory mock fixed volumes only, no raw identifiers, system and unknown holds',async()=>{
 const calls=[];const inventory=await scanAvailableDisks({nodeId,platform:'win32',runner:async(command,args)=>{calls.push({command,args});return JSON.stringify(roots);}});
 assert.equal(calls.length,1);assert.equal(calls[0].command,'powershell.exe');assert.ok(calls[0].args.at(-1).includes('Get-Volume'));
 assert.equal(inventory.length,4);assert.equal(inventory.find(x=>x.mount_path==='C:\\').selectable,false);assert.equal(inventory.find(x=>x.mount_path==='C:\\').is_system,true);
 assert.equal(inventory.find(x=>x.mount_path==='D:\\').disk_type,'SSD');assert.equal(inventory.find(x=>x.mount_path==='E:\\').disk_type,'HDD');assert.equal(inventory.find(x=>x.mount_path==='F:\\').disk_type,'UNKNOWN');assert.equal(inventory.find(x=>x.mount_path==='F:\\').selectable,false);
 assert.ok(!JSON.stringify(inventory).includes('raw-local-hint'));assert.deepEqual(inventory,parseWindowsVolumes(roots,nodeId));
 assert.notEqual(inventory[0].disk_id,parseWindowsVolumes(roots,'other-node')[0].disk_id);
});
test('Linux native commands mock: local physical volumes only, system disk descendants nonselectable',async()=>{
 const calls=[];const rows=await scanAvailableDisks({nodeId,platform:'linux',runner:async(cmd,args)=>{calls.push({cmd,args});return cmd==='lsblk'?JSON.stringify(blocks):cmd==='findmnt'?JSON.stringify(mounts):df;}});
 assert.deepEqual(calls.map(c=>c.cmd),['lsblk','findmnt','df']);assert.ok(calls[2].args.includes('-l'));
 assert.equal(rows.length,4);assert.equal(rows.find(r=>r.mount_path==='/').selectable,false);assert.equal(rows.find(r=>r.mount_path==='/mnt/system-extra').selectable,false);assert.equal(rows.find(r=>r.mount_path==='/mnt/cache').disk_type,'HDD');assert.equal(rows.find(r=>r.mount_path==='/data').disk_type,'SSD');assert.equal(rows.find(r=>r.mount_path==='/data').selectable,true);
 assert.ok(!rows.some(r=>r.mount_path==='/mnt/remote'));assert.deepEqual(rows,parseLinuxVolumes(blocks,mounts,df,nodeId));
 assert.equal(await scanAvailableDisks({nodeId,platform:'linux',runner:async()=>{throw Error('missing command');}}),null);
 assert.throws(()=>validateAvailableDisks([rows[0],{...rows[0],disk_id:'a'.repeat(64)}]));assert.throws(()=>validateAvailableDisks([{...rows[0],selectable:true,is_system:true}]));assert.throws(()=>validateAvailableDisks([{...rows[0],selectable:true,is_system:false,disk_type:'UNKNOWN'}]));assert.throws(()=>validateAvailableDisks([{...rows[0],mount_path:'//remote/share'}]));assert.throws(()=>validateAvailableDisks([{...rows[0],mount_path:'/mnt/../root'}]));
});
test('heartbeat optional disk inventory and persisted pending integrity, no fabricated data',async()=>{
 const dir=await temp(),root=await temp(),c=config(root),disks=parseWindowsVolumes(roots,nodeId),calls=[];let fail=true;
 const fetcher=async(url,opts)=>{calls.push(JSON.parse(opts.body));return fail?new Response('retry',{status:503}):new Response(JSON.stringify(response));};
 await assert.rejects(syncMeasured({config:c,token:'fixture-token',dataDir:dir,fetcher,observe:async()=>({...observation,available_disks:disks})}),/unavailable/);fail=false;
 await syncMeasured({config:c,token:'fixture-token',dataDir:dir,fetcher,observe:async()=>({...observation,available_disks:[]})});
 assert.deepEqual(calls[0],calls[1]);assert.deepEqual(calls[0].available_disks,disks);assert.equal(calls[0].telemetry_only,true);
 await syncMeasured({config:c,token:'fixture-token',dataDir:dir,fetcher,observe:async()=>observation});assert.ok(!('available_disks' in calls[2]));
 const bad=[{...disks[0],selectable:true,is_system:true}];await assert.rejects(syncMeasured({config:c,token:'fixture-token',dataDir:dir,fetcher,observe:async()=>({...observation,available_disks:bad})}),/Invalid available disk/);assert.equal(calls.length,3);
});
test('authenticated local-stats and multi-select desired only, no paths or system IDs accepted',async()=>{
 const root=await temp(),dataDir=await temp(),spare=createServer(),port=await listen(spare);await close(spare);
 const c=config(root,port),disks=parseWindowsVolumes(roots,nodeId),system=disks[0],wanted=disks.filter(x=>x.selectable);let inventory=disks;
 const fixturePassword=['fixture','password','at','least','twenty'].join('-');
 const server=await makeDashboard({config:c,token:'fixture-token',password:fixturePassword,dataDir,observe:async()=>observation,scanDisks:async()=>inventory,fetcher:async()=>{throw Error('unexpected network sync');}});
 await listen(server,port);const origin='http://127.0.0.1:'+port,auth='Basic '+Buffer.from('owner:'+fixturePassword).toString('base64');
 try{
  assert.equal((await fetch(origin+'/api/local-stats')).status,401);
  const stat=await fetch(origin+'/api/local-stats',{headers:{Authorization:auth}});assert.deepEqual((await stat.json()).available_disks,disks);
  const page=await fetch(origin+'/',{headers:{Authorization:auth}}),html=await page.text(),csrf=html.match(/name="csrf" value="([^"]+)"/)[1];assert.ok(html.includes('Available disks'));assert.ok(html.includes('system – not selectable'));assert.ok(html.includes('Planned selection only'));
  const act=(params,source=origin)=>fetch(origin+'/disk-selection',{method:'POST',redirect:'manual',headers:{Authorization:auth,Origin:source,'Content-Type':'application/x-www-form-urlencoded'},body:params.toString()});
  assert.equal((await act(new URLSearchParams({csrf:'wrong',disk_id:wanted[0].disk_id}))).status,403);
  assert.equal((await act(new URLSearchParams({csrf,disk_id:wanted[0].disk_id}),'https://other.example')).status,403);
  assert.equal((await act(new URLSearchParams({csrf,mount_path:'D:\\'}))).status,400);
  assert.equal((await act(new URLSearchParams({csrf,disk_id:system.disk_id}))).status,409);
  assert.equal((await act(new URLSearchParams([['csrf',csrf],...wanted.map(x=>['disk_id',x.disk_id])]))).status,303);
  const saved=JSON.parse(await readFile(join(dataDir,'desired-disks.json'),'utf8'));assert.deepEqual(saved.disk_ids,wanted.map(x=>x.disk_id));assert.equal(saved.status,'PLANNED_NOT_APPLIED');
  const after=await (await fetch(origin+'/api/local-stats',{headers:{Authorization:auth}})).json();assert.equal(after.applied,false);assert.equal(after.storage_root,root);assert.deepEqual(after.desired_disk_ids,saved.disk_ids);
  inventory=[];assert.equal((await act(new URLSearchParams({csrf,disk_id:wanted[0].disk_id}))).status,409);assert.deepEqual(JSON.parse(await readFile(join(dataDir,'desired-disks.json'),'utf8')),saved);assert.ok((await lstat(root)).isDirectory());
 }finally{await close(server);}
});
test('exact optional-schema hold retries a base heartbeat, central desired metadata remains unverified',async()=>{
 const dir=await temp(),root=await temp(),c=config(root),disks=parseWindowsVolumes(roots,nodeId),seen=[];
 const selected=disks.find(x=>x.selectable).disk_id;
 const fetcher=async(url,opts)=>{seen.push(JSON.parse(opts.body));return seen.length===1?new Response(JSON.stringify({success:false,error:'Storage inventory schema not installed; retry base heartbeat without optional inventory'}),{status:503}):new Response(JSON.stringify({...response,storage_selection:{managed:false,applied_state:'UNVERIFIED',desired_disk_ids:[selected],revision:1}}));};
 const got=await syncMeasured({config:c,token:'fixture-token',dataDir:dir,fetcher,observe:async()=>({...observation,available_disks:disks})});
 assert.equal(seen.length,2);assert.ok('available_disks' in seen[0]);assert.ok(!('available_disks' in seen[1]));assert.notEqual(seen[0].request_id,seen[1].request_id);assert.equal(got.storage_selection.applied_state,'UNVERIFIED');assert.equal(got.acceleration_active,false);
});
