// Read-only local disk discovery. No serials, UUIDs, filesystem mutation,
// shell interpolation, mount operation, privileged command or network scan.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';

const MAX_DISKS=32,MAX_OUTPUT=1024*1024;
const validBytes=n=>Number.isSafeInteger(n)&&n>=0;
const cleanText=(s,max=120)=>typeof s==='string'?s.replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,max):'';
const sensitiveText=s=>typeof s==='string'&&(/(?:cache_|enroll_)[a-f0-9]{16,}|\b[a-f0-9]{24,}\b|\b[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\b/i.test(s));
const bool=v=>v===true||v===false;
const flag=v=>v===true||v===1||v==='1';
const diskType=v=>v==='SSD'||v==='HDD'?v:'UNKNOWN';
const localWindowsRoot=p=>typeof p==='string'&&/^[A-Z]:\\$/.test(p);
const localLinuxRoot=p=>typeof p==='string'&&p.startsWith('/')&&!p.startsWith('//')&&p.length<=240&&!/[\u0000-\u001f\u007f\\;'"|&$<>\x60%]/.test(p)&&p===p.trim()&&(p==='/'||p.slice(1).split('/').every(x=>x&&x!=='.'&&x!=='..'));
const systemMount=p=>p==='/'||['/boot','/usr','/etc','/var','/home','/root','/run','/proc','/sys','/dev','/tmp','/snap'].some(x=>p===x||p.startsWith(x+'/'));
function scopedId(nodeId,kind,mount,localHint){return createHash('sha256').update(JSON.stringify(['cache-disk-v1',nodeId,kind,mount,localHint])).digest('hex');}
function row(nodeId,kind,mount,label,total,free,type,isSystem,selectable,hint){
 if(!validBytes(total)||!validBytes(free)||total<=0||free>total||sensitiveText(mount))return null;
 return {disk_id:scopedId(nodeId,kind,mount,hint),label:(!sensitiveText(label)?cleanText(label):'')||mount,mount_path:mount,total_bytes:total,free_bytes:free,disk_type:diskType(type),is_system:isSystem===true,selectable:selectable===true&&isSystem!==true&&diskType(type)!=='UNKNOWN'};
}
export function validateAvailableDisks(input){
 if(!Array.isArray(input)||input.length>MAX_DISKS)throw Error('Invalid available disk inventory');
 const ids=new Set(),paths=new Set();
 return input.map(d=>{
  if(!d||typeof d!=='object'||Array.isArray(d)||Object.keys(d).some(k=>!['disk_id','label','mount_path','total_bytes','free_bytes','disk_type','is_system','selectable'].includes(k))||
   typeof d.disk_id!=='string'||!(/^[a-f0-9]{64}$/.test(d.disk_id))||ids.has(d.disk_id)||typeof d.label!=='string'||d.label!==cleanText(d.label)||!d.label||sensitiveText(d.label)||sensitiveText(d.mount_path)||
   !(localWindowsRoot(d.mount_path)||localLinuxRoot(d.mount_path))||paths.has(d.mount_path)||!validBytes(d.total_bytes)||d.total_bytes<=0||!validBytes(d.free_bytes)||d.free_bytes>d.total_bytes||
   !['SSD','HDD','UNKNOWN'].includes(d.disk_type)||!bool(d.is_system)||!bool(d.selectable)||(d.is_system||d.disk_type==='UNKNOWN')&&d.selectable)throw Error('Invalid available disk row');
  ids.add(d.disk_id);paths.add(d.mount_path);return {disk_id:d.disk_id,label:d.label,mount_path:d.mount_path,total_bytes:d.total_bytes,free_bytes:d.free_bytes,disk_type:d.disk_type,is_system:d.is_system,selectable:d.selectable};
 });
}
function observedRows(rows){
 rows=rows.filter(Boolean).sort((a,b)=>a.mount_path.localeCompare(b.mount_path));const paths=new Map();
 for(const d of rows){if(paths.has(d.mount_path)){const prev=paths.get(d.mount_path);paths.set(d.mount_path,{...prev,is_system:prev.is_system||d.is_system,selectable:false,disk_type:prev.disk_type===d.disk_type?prev.disk_type:'UNKNOWN'});}else paths.set(d.mount_path,d);}
 return validateAvailableDisks([...paths.values()].slice(0,MAX_DISKS));
}
export function parseWindowsVolumes(raw,nodeId){
 const data=typeof raw==='string'?JSON.parse(raw):raw;if(!data||!Array.isArray(data.volumes)||!localWindowsRoot(data.system_root))throw Error('Unknown Windows disk inventory');
 const rows=[];
 for(const v of data.volumes){
  if(!v||v.drive_type!=='Fixed'||typeof v.drive_letter!=='string'||!/^[A-Z]$/.test(v.drive_letter))continue;
  const mount=v.drive_letter+':\\',isSystem=mount===data.system_root||flag(v.is_system)||flag(v.is_boot);
  // Only known fixed-volume partition identity can be planned; uncertainty
  // is displayed but not selectable. Do not infer SSD/HDD from bus names.
  const selectable=v.partition_verified===true&&v.read_only===false&&v.offline===false&&!isSystem;
  rows.push(row(nodeId,'windows',mount,v.label,v.total_bytes,v.free_bytes,diskType(v.media_type),isSystem,selectable,cleanText(v.local_hint,150)||mount));
 }
 return observedRows(rows);
}
const WINDOWS_SCRIPT=String.raw`$ErrorActionPreference='Stop';$system=([IO.Path]::GetPathRoot($env:SystemRoot)).ToUpperInvariant();$rows=@();foreach($v in Get-Volume){if($v.DriveType.ToString() -ne 'Fixed' -or -not $v.DriveLetter){continue};$d=$null;$p=$null;$mt='UNKNOWN';try{$p=Get-Partition -DriveLetter $v.DriveLetter -ErrorAction Stop;$d=$p|Get-Disk -ErrorAction Stop;if($d.UniqueId){$pd=@(Get-PhysicalDisk|Where-Object{$_.UniqueId -eq $d.UniqueId});if($pd.Count -eq 1 -and $pd[0].MediaType.ToString() -in @('SSD','HDD')){$mt=$pd[0].MediaType.ToString()}}}catch{};$rows+=@{drive_letter=$v.DriveLetter.ToString().ToUpperInvariant();label=$v.FileSystemLabel;total_bytes=[long]$v.Size;free_bytes=[long]$v.SizeRemaining;drive_type=$v.DriveType.ToString();is_system=if($d){[bool]$d.IsSystem}else{$false};is_boot=if($d){[bool]$d.IsBoot}else{$false};partition_verified=[bool]($d -and $p);read_only=if($d){[bool]$d.IsReadOnly}else{$true};offline=if($d){[bool]$d.IsOffline}else{$true};media_type=$mt;local_hint=if($d){[string]$d.Number}else{''}}};@{system_root=$system;volumes=$rows}|ConvertTo-Json -Depth 4 -Compress`;
function flatMounts(items,out=[]){for(const f of items??[]){out.push(f);flatMounts(f.children,out);}return out;}
function blockTree(items,physical=null,out=[]){
 for(const b of items??[]){
  const root=b.type==='disk'?b:physical;
  out.push({b,root});blockTree(b.children,root,out);
 }
 return out;
}
function parseDf(text){
 const found=new Map();for(const line of String(text).split(/\r?\n/).slice(1)){
  const m=line.match(/^(\S+)\s+(\d+)\s+\d+\s+(\d+)\s+\d+%\s+(.+)$/);
  if(m&&localLinuxRoot(m[4])&&m[1].startsWith('/dev/'))found.set(m[4],{total:Number(m[2]),free:Number(m[3])});
 }return found;
}
export function parseLinuxVolumes(lsblk,findmnt,df,nodeId){
 const blocks=typeof lsblk==='string'?JSON.parse(lsblk):lsblk, mounts=typeof findmnt==='string'?JSON.parse(findmnt):findmnt;
 if(!Array.isArray(blocks?.blockdevices)||!Array.isArray(mounts?.filesystems)||typeof df!=='string')throw Error('Unknown Linux disk inventory');
 const tree=blockTree(blocks.blockdevices),mounted=flatMounts(mounts.filesystems),sizes=parseDf(df);
 const systemPhysical=new Set(tree.filter(({b,root})=>root&&(b.mountpoints??[]).some(p=>typeof p==='string'&&systemMount(p))).map(({root})=>root.name));
 const rows=[],fsAllowed=new Set(['ext4','ext3','xfs','btrfs','ntfs','ntfs3','exfat']);
 for(const m of mounted){
  if(!m||!localLinuxRoot(m.target)||typeof m.source!=='string'||!m.source.startsWith('/dev/')||m.source.includes('[')||!fsAllowed.has(m.fstype))continue;
  const candidates=tree.filter(({b,root})=>root&&Array.isArray(b.mountpoints)&&b.mountpoints.includes(m.target));
  const s=sizes.get(m.target);if(candidates.length!==1||!s)continue;
  const {b,root}=candidates[0],isSystem=systemMount(m.target)||systemPhysical.has(root.name),knownFixed=[false,0,'0'].includes(root.rm),knownWritable=[false,0,'0'].includes(root.ro)&&[false,0,'0'].includes(b.ro);
  const options=typeof m.options==='string'?m.options.split(','):[],selectable=!isSystem&&knownFixed&&knownWritable&&options.includes('rw')&&!options.includes('ro')&&!options.includes('bind');
  const type=[false,0,'0'].includes(root.rota)?'SSD':[true,1,'1'].includes(root.rota)?'HDD':'UNKNOWN';
  rows.push(row(nodeId,'linux',m.target,b.label,s.total,s.free,type,isSystem,selectable,cleanText(root.name,100)+':'+cleanText(b.name,100)));
 }
 return observedRows(rows);
}
function runNative(command,args){return execFileSync(command,args,{encoding:'utf8',timeout:10000,maxBuffer:MAX_OUTPUT,windowsHide:true,env:{...process.env,LC_ALL:'C'}});}
export async function scanAvailableDisks({nodeId,platform=process.platform,runner=runNative}={}){
 if(typeof nodeId!=='string'||!nodeId)return null;
 try{
  if(platform==='win32')return parseWindowsVolumes(await runner('powershell.exe',['-NoProfile','-NonInteractive','-Command',WINDOWS_SCRIPT]),nodeId);
  if(platform==='linux'){
   const blocks=await runner('lsblk',['--json','--bytes','--output','NAME,TYPE,ROTA,RM,RO,SIZE,MOUNTPOINTS,FSTYPE,LABEL']);
   const mounts=await runner('findmnt',['--json','--output','TARGET,SOURCE,FSTYPE,OPTIONS']);
   const capacity=await runner('df',['-B1','-P','-l']);
   return parseLinuxVolumes(blocks,mounts,capacity,nodeId);
  }
 }catch{return null;}
 return null;
}
