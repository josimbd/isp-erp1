import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin} from "../lib/auth.server";
import {asStaffId,scopeDocumentStaff,permittedIdentityDocument,permittedStaffDocumentAction,type StaffDocumentEnv,type StaffDocRow} from "../lib/hrm-staff-document-access.server";
import {staffDocumentTypes,staffDocumentFormats,privateDocMime,validateDocMagic,cleanDocFileName,validDocumentDate,isIdentityDoc,STAFF_DOCUMENT_MAX_BYTES} from "../lib/hrm-staff-document-utils";
const reply=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
const publicRow=(d:StaffDocRow)=>({
 id:d.id,staff_id:d.staff_id,document_type:d.document_type,title:d.title,notes:d.notes,
 original_filename:d.original_filename,content_type:d.content_type,byte_size:d.byte_size,
 expires_on:d.expires_on,created_at:d.created_at,uploaded_by:d.uploaded_by
});
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as StaffDocumentEnv,s=await getStaffSession(env,request);
 if(!s)return reply({success:false,error:"Authentication required"},401);
 const staffId=asStaffId(new URL(request.url).searchParams.get("staff_id"));
 if(!staffId)return reply({success:false,error:"Staff ID required"},400);
 if(!permittedStaffDocumentAction(s,staffId,"view"))return reply({success:false,error:"Private employee documents permission required"},403);
 const staff=await scopeDocumentStaff(env,s,staffId);
 if(!staff)return reply({success:false,error:"Staff not found in your authorized scope"},404);
 const rs=await env.DB.prepare("SELECT id,staff_id,document_type,title,notes,original_filename,content_type,byte_size,sha256,r2_key,expires_on,uploaded_by,created_at FROM hrm_staff_documents WHERE staff_id=? ORDER BY CASE WHEN document_type='photo' THEN 0 ELSE 1 END,created_at DESC,id DESC LIMIT 200").bind(staffId).all<StaffDocRow>();
 const canSeeIdentity=permittedIdentityDocument(s,staffId);
 const docs=(rs.results||[]).filter(r=>!isIdentityDoc(r.document_type)||canSeeIdentity);
 return reply({success:true,staff:{id:staff.id,name:staff.name},documents:docs.map(publicRow),
  canUpload:permittedStaffDocumentAction(s,staffId,"upload"),canView:true,
  canDownload:permittedStaffDocumentAction(s,staffId,"download"),
  canIdentity:canSeeIdentity,maxFileBytes:STAFF_DOCUMENT_MAX_BYTES,
  acceptedTypes:["JPEG","PNG","WebP","PDF","DOCX"],
  note:"Private staff documents live in R2, accessed only through authenticated and audited permission-checked routes. Identity files require a separate permission."});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return reply({success:false,error:"Invalid origin or method"},403);
 const env=context.cloudflare.env as StaffDocumentEnv,s=await getStaffSession(env,request);
 if(!s)return reply({success:false,error:"Authentication required"},401);
 if(!env.CUSTOMER_DOCUMENTS)return reply({success:false,error:"Private HR document storage is unavailable"},503);
 const len=Number(request.headers.get("Content-Length")||0);
 if(len>STAFF_DOCUMENT_MAX_BYTES+100000)return reply({success:false,error:"Document upload exceeds the 8 MB limit"},413);
 if(!(request.headers.get("Content-Type")||"").toLowerCase().startsWith("multipart/form-data"))
  return reply({success:false,error:"Upload a permitted document file"},415);
 let data:FormData;try{data=await request.formData();}catch{return reply({success:false,error:"Invalid multipart upload"},400);}
 const staffId=asStaffId(data.get("staff_id"));
 if(!staffId)return reply({success:false,error:"Valid staff ID required"},400);
 if(!permittedStaffDocumentAction(s,staffId,"upload"))return reply({success:false,error:"HR document upload permission required"},403);
 const staff=await scopeDocumentStaff(env,s,staffId);
 if(!staff)return reply({success:false,error:"Staff outside assigned Branch/POP"},404);
 const file=data.get("file"),type=String(data.get("document_type")||"").trim(),title=String(data.get("title")||"").trim(),
 notes=String(data.get("notes")||"").trim(),expires=String(data.get("expires_on")||"").trim();
 if(!staffDocumentTypes.includes(type as any)||!title||title.length>150||notes.length>1000||(expires&&!validDocumentDate(expires)))
  return reply({success:false,error:"Choose document category, title (1-150 chars), optional note and valid expiry date"},400);
 if(isIdentityDoc(type)&&!permittedIdentityDocument(s,staffId))
  return reply({success:false,error:"Special identity-document authorization required"},403);
 if(!(file instanceof File)||file.size<12||file.size>STAFF_DOCUMENT_MAX_BYTES)
  return reply({success:false,error:"Choose one file up to 8 MB"},400);
 const mime=file.type.toLowerCase();
 if(!privateDocMime(mime))return reply({success:false,error:"Only JPEG, PNG, WebP, PDF and DOCX files are accepted"},415);
 if(type==="photo"&&!mime.startsWith("image/"))return reply({success:false,error:"Employee profile photo must be JPEG, PNG or WebP"},415);
 const name=cleanDocFileName(file.name||"staff-document");
 if(!name.toLowerCase().endsWith(staffDocumentFormats[mime]))
  return reply({success:false,error:"File extension does not match its declared document format"},415);
 const bytes=new Uint8Array(await file.arrayBuffer());
 if(!validateDocMagic(bytes,mime))return reply({success:false,error:"File signature does not match its document type"},415);
 const digested=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
 const sha256=Array.from(digested,b=>b.toString(16).padStart(2,"0")).join("");
 const suffix=crypto.randomUUID();
 const key="hrm/staff-private/"+staffId+"/"+suffix+staffDocumentFormats[mime];
 try{await env.CUSTOMER_DOCUMENTS.put(key,bytes,{httpMetadata:{contentType:mime},customMetadata:{staff_id:String(staffId),sha256,classification:"private-hr"}});}
 catch{return reply({success:false,error:"Private HR file storage failed; nothing was saved"},503);}
 try{
  const result=await env.DB.prepare("INSERT INTO hrm_staff_documents(staff_id,document_type,title,notes,original_filename,content_type,byte_size,sha256,r2_key,expires_on,uploaded_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
   .bind(staffId,type,title,notes||null,name,mime,bytes.byteLength,sha256,key,expires||null,s.staffId).run();
  const id=Number(result.meta.last_row_id);
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.staff.document.upload','hrm','staff_document',?,?)")
   .bind(s.staffId,String(id),JSON.stringify({staff_id:staffId,type,size:bytes.byteLength,sha256})).run();
  if(!isIdentityDoc(type)&&type!=="photo"&&(env as {STORAGE_DYNAMIC_ROUTING_ENABLED?:string}).STORAGE_DYNAMIC_ROUTING_ENABLED==="1"){
   try{const storage=await import("../lib/storage-dynamic.server");await storage.enqueueDynamicBinary(env,"media",suffix,bytes,mime);}
   catch{console.warn("Storage document archive queue unavailable");}
  }
  return reply({success:true,id,message:"Private HR document uploaded successfully. View/Download is permission checked and audited."});
 }catch{
  await env.CUSTOMER_DOCUMENTS.delete(key).catch(()=>{});
  return reply({success:false,error:"Database could not save document metadata; file upload was rolled back"},500);
 }
}
