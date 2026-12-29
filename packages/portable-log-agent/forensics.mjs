// Bounded, dependency-free exports. Raw source text is never represented as
// a verified NAT/PPPoE attribution; non-ASCII/control text is escaped in PDF.
function cell(v){let s=String(v??'');if(/^[\s\u0000-\u001f]*[=+@-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
export function rawCsv(result){
 if(result?.source!=='raw_syslog'||!Array.isArray(result.rows)||result.rows.length>100)throw Error('Invalid raw result');
 return ['evidence_type,received_at,source_ip,raw',...result.rows.map(r=>['raw_syslog',r.received_at,r.source_ip,r.raw].map(cell).join(','))].join('\r\n');
}
const ascii=s=>String(s??'').replace(/[^\x20-\x7e]/gu,c=>[...c].map(v=>'\\u{'+v.codePointAt(0).toString(16)+'}').join(''));
const literal=s=>s.replace(/[\\()]/g,'\\$&');
const byteLength=s=>new TextEncoder().encode(s).byteLength;
export function rawPdf(result){
 if(result?.source!=='raw_syslog'||!Array.isArray(result.rows)||result.rows.length>100)throw Error('Invalid raw result');
 const lines=['Raw syslog evidence | NOT verified subscriber attribution','Non-ASCII/control characters escaped as Unicode code points.','Rows '+result.rows.length+' | search truncated: '+String(!!result.truncated),''];
 for(const row of result.rows){
  const text=ascii(row.received_at)+'  '+ascii(row.source_ip)+'  '+ascii(row.raw);
  for(let i=0;i<text.length;i+=95)lines.push(text.slice(i,i+95));
 }
 return textPdf(lines,2000);
}
// Shared standards-based text PDF writer. Preserve non-ASCII text as reversible
// code point escapes when the built-in PDF font cannot display it.
export function textPdf(lines,maxLines=2000){
 if(!Array.isArray(lines)||!lines.length||lines.length>maxLines||maxLines>50000)throw Error('PDF exceeds bounded export; narrow search or use CSV');
 lines=lines.flatMap(line=>{const text=ascii(line);return text.length?Array.from({length:Math.ceil(text.length/95)},(_,i)=>text.slice(i*95,(i+1)*95)):[''];});
 if(lines.length>maxLines)throw Error('PDF exceeds bounded export; narrow search or use CSV');
 const pages=[];for(let i=0;i<lines.length;i+=48)pages.push(lines.slice(i,i+48));
 const objs=['<< /Type /Catalog /Pages 2 0 R >>','', '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>'];
 const kids=[];
 for(const [i,lines] of pages.entries()){
  const index=objs.length+1; kids.push(index+' 0 R');
  const content='BT /F1 9 Tf 12 TL 32 795 Td '+lines.map((line,j)=>(j?'T* ':'')+'('+literal(line)+') Tj').join('\n')+'\nT* (Page '+(i+1)+' of '+pages.length+') Tj ET';
  objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(index+1)+' 0 R >>','<< /Length '+byteLength(content)+' >>\nstream\n'+content+'\nendstream');
 }
 objs[1]='<< /Type /Pages /Count '+pages.length+' /Kids ['+kids.join(' ')+'] >>';
 let pdf='%PDF-1.4\n',offset=byteLength(pdf);const offsets=[0];
 for(const [i,obj] of objs.entries()){offsets.push(offset);const part=(i+1)+' 0 obj\n'+obj+'\nendobj\n';pdf+=part;offset+=byteLength(part);if(offset>8*1024*1024)throw Error('PDF exceeds bounded export');}
 const xref=offset;
 pdf+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
 return new TextEncoder().encode(pdf);
}

// Separate authenticated request/result channel; no raw data in host ACKs.
// Claims are single-delivery and expire; ambiguous fetch retries reuse the
// exact completed result only while the lease is valid.
export function remoteForensicClient({endpoint,token,node,search,fetcher=fetch,now=Date.now}){
 let busy=false,pending=null;
 const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
 const rpc=async(op,value)=>{
  const url=new URL(endpoint);url.searchParams.set('op',op);
  if(url.protocol!=='https:'||url.username||url.password)throw Error('Trusted ERP endpoint required');
  const res=await fetcher(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({node,...value})});
  if(!res.ok){await res.body?.cancel();return {status:res.status};}
  const reader=res.body?.getReader();if(!reader)throw Error('Remote response unavailable');let size=0,parts=[];
  try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>16384)throw Error('Remote response too large');parts.push(r.value);}}finally{await reader.cancel().catch(()=>{});}
  return {status:res.status,data:JSON.parse(Buffer.concat(parts))};
 };
 const drain=async()=>{
  if(!pending)return true;
  if(pending.expires_ms<=now()){pending=null;return true;}
  const {status,data}=await rpc('remote-complete',pending.payload);
  if(status===409||data?.accepted===true){pending=null;return true;}
  if([400,401,403,404,413,422].includes(status))pending=null;
  throw Error('Remote completion rejected');
 };
 return {async poll(){
  if(busy)return;busy=true;
  try{
   if(!await drain())return;
   const {data}=await rpc('remote-poll',{});
   if(data?.success!==true||!Object.hasOwn(data,'job'))throw Error('Remote poll rejected');
   const job=data.job;
   if(job===null)return;
   if(!job||!uuid.test(job.id)||!uuid.test(job.lease)||!Number.isSafeInteger(job.expires_ms)||job.expires_ms<=now())throw Error('Invalid search lease');
   let result;
   try{result=await search(job.query);}catch{result={source:'raw_syslog',rows:[],truncated:false,error:'unavailable'};}
   while((Buffer.byteLength(JSON.stringify(result))>48000||Buffer.byteLength(JSON.stringify({result:JSON.stringify(result)}))>60000)&&result.rows.length){result.rows.pop();result.truncated=true;}
   const value=JSON.stringify(result);
   const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))).toString('hex');
   pending={expires_ms:job.expires_ms,payload:{id:job.id,lease:job.lease,result:value,digest}};
   await drain();
  }finally{busy=false;}
 }};
}
