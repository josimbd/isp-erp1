import { digestHex,isSameOrigin } from "../auth.server";
import { validateDocMagic,STAFF_DOCUMENT_MAX_BYTES,staffDocumentFormats } from "../hrm-staff-document-utils";
import { opticalFail,cleanText,positiveInt,finite,enumValue,uuidRequest,mutationReceipt,authorizePlace,opticalBox,opticalScope,type OpticalScope,type OpticalEnv } from "./optical-identity.server";
type MediaEnv=OpticalEnv&{CUSTOMER_DOCUMENTS?:R2Bucket};
const text=(v:unknown,label:string,max=160,optional=false)=>cleanText(v,label,max,optional);
export async function mutateTj(s:OpticalScope,b:Record<string,unknown>){
 uuidRequest(b.request_id);const operation=enumValue(b.operation,["create","update"] as const,"TJ operation");
 const boxId=operation==="create"?crypto.randomUUID():text(b.box_id,"box ID")!;
 const branch=positiveInt(b.branch_id,"Branch",true),pop=positiveInt(b.pop_id,"POP",true);
 await authorizePlace(s,branch,pop);
 if(operation==="update"){const box=await opticalBox(s,boxId,true);if(box.branch_id!==branch||box.pop_id!==pop)opticalFail("Ordinary edits cannot move the box to a different scope",409);}
 const lat=finite(b.latitude,"latitude"),lon=finite(b.longitude,"longitude"),accuracy=finite(b.gps_accuracy_m,"GPS accuracy");
 if((lat===null)!==(lon===null)||(lat!==null&&Math.abs(lat)>90)||(lon!==null&&Math.abs(lon)>180)||(accuracy!==null&&accuracy<0))opticalFail("Invalid GPS values");
 if(b.photo_url!==undefined&&b.photo_url!==null&&b.photo_url!=="")opticalFail("Upload photo using the private photo endpoint");
 const values=[text(b.box_code,"box code")!,text(b.box_name,"box name")!,text(b.area_zone,"area",180,true),text(b.pole_number,"pole number",120,true),lat,lon,accuracy,text(b.incoming_cable_info,"cable",500,true),enumValue(b.status??"ACTIVE",["ACTIVE","DAMAGED","MAINTENANCE","FAULT"] as const,"status")];
 const sql=operation==="create"?s.db.prepare("INSERT INTO optical_tj_boxes(box_code,box_name,area_zone,pole_number,latitude,longitude,gps_accuracy_m,incoming_cable_info,status,id,tenant_id,branch_id,pop_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(...values,boxId,s.tenant,branch,pop):
 s.db.prepare("UPDATE optical_tj_boxes SET box_code=?,box_name=?,area_zone=?,pole_number=?,latitude=?,longitude=?,gps_accuracy_m=?,incoming_cable_info=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=? AND branch_id IS ? AND pop_id IS ?").bind(...values,boxId,s.tenant,branch,pop);
 return mutationReceipt(s,b,boxId,[sql],"tj_"+operation);
}
const mediaKey=async(tenant:string,box:string)=>"optical/tj/"+await digestHex(tenant)+"/"+await digestHex(box)+"/";
const mime=(v:string):v is "image/jpeg"|"image/png"|"image/webp"=>["image/jpeg","image/png","image/webp"].includes(v);
async function photoRow(s:OpticalScope,id:string,write=false){await opticalBox(s,id,write);const row=await s.db.prepare("SELECT photo_url FROM optical_tj_boxes WHERE tenant_id=? AND id=?").bind(s.tenant,id).first<{photo_url:string|null}>();if(!row)opticalFail("TJ Box unavailable",404);return row;}
export async function readTjPhoto(env:MediaEnv,req:Request){
 const s=await opticalScope(env,req);const id=text(new URL(req.url).searchParams.get("box_id"),"box ID")!;
 const {photo_url}=await photoRow(s,id);if(!env.CUSTOMER_DOCUMENTS||!photo_url||!photo_url.startsWith(await mediaKey(s.tenant,id)))opticalFail("Private photo unavailable",404);
 const object=await env.CUSTOMER_DOCUMENTS.get(photo_url);const type=object?.httpMetadata?.contentType;
 if(!object||!type||!mime(type))opticalFail("Private photo unavailable",404);
 return new Response(object.body,{headers:{"Content-Type":type,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Content-Disposition":"inline"}});
}
export async function uploadTjPhoto(env:MediaEnv,req:Request){
 if(req.method!=="POST"||!isSameOrigin(req))opticalFail("Invalid origin or method",403);
 const s=await opticalScope(env,req,"write");
 if(!env.CUSTOMER_DOCUMENTS)opticalFail("Private media storage unavailable",503);
 if(!req.headers.get("Content-Type")?.toLowerCase().startsWith("multipart/form-data"))opticalFail("Multipart image required",415);
 const limit=STAFF_DOCUMENT_MAX_BYTES+65536,advertised=req.headers.get("Content-Length");
 if(advertised!==null&&(!/^\d+$/.test(advertised)||Number(advertised)>limit))opticalFail("Image exceeds private media limit",413);
 if(!req.body)opticalFail("Image body required",400);
 const reader=req.body.getReader();let size=0;const parts:Uint8Array[]=[];
 try{for(;;){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;if(size>limit){await reader.cancel();opticalFail("Image exceeds private media limit",413);}parts.push(next.value);}}finally{reader.releaseLock();}
 const bytesBody=new Uint8Array(size);let offset=0;for(const part of parts){bytesBody.set(part,offset);offset+=part.length;}
 const f=await new Response(bytesBody,{headers:{"Content-Type":req.headers.get("Content-Type")!}}).formData(),id=text(f.get("box_id"),"box ID")!,ref=uuidRequest(f.get("request_id"));
 await photoRow(s,id,true);
 const file=f.get("file");if(!(file instanceof File)||file.size<12||file.size>STAFF_DOCUMENT_MAX_BYTES||!mime(file.type))opticalFail("Select a valid private JPEG, PNG or WebP image",415);
 const bytes=new Uint8Array(await file.arrayBuffer());if(!validateDocMagic(bytes,file.type))opticalFail("Invalid image signature",415);
 // No arbitrary URL fetch, file name, or overwrite. The mobile view strips
 // avoidable metadata by re-encoding the image before this private upload.
 const sha=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),v=>v.toString(16).padStart(2,"0")).join("");
 const key=(await mediaKey(s.tenant,id))+ref+staffDocumentFormats[file.type];
 const previous=await env.CUSTOMER_DOCUMENTS.head(key);
 if(previous){if(previous.customMetadata?.sha256!==sha)opticalFail("Conflicting photo request",409);}
 else {
  const result=await env.CUSTOMER_DOCUMENTS.put(key,bytes,{onlyIf:{etagDoesNotMatch:"*"},httpMetadata:{contentType:file.type},customMetadata:{sha256:sha,classification:"private-optical"}});
  if(!result){const existing=await env.CUSTOMER_DOCUMENTS.head(key);if(existing?.customMetadata?.sha256!==sha)opticalFail("Conflicting photo request",409);}
 }
 // Do not delete previous photos or retry destructive cleanup. The immutable
 // object key allows review of an orphan if the database write cannot complete.
 return mutationReceipt(s,{request_id:ref,box_id:id,sha256:sha},id,[s.db.prepare("UPDATE optical_tj_boxes SET photo_url=?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND id=?").bind(key,s.tenant,id)],"tj_photo");
}
