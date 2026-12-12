// Local, read-only ERP preview. Production Node/cPanel hosting is NOT qualified.
// No credentials, provider sends, write requests, public listener, or cron.
import {createServer} from "node:http";
import {registerHooks} from "node:module";
import {readFileSync,realpathSync,statSync,createReadStream} from "node:fs";
import {join,extname,resolve,sep} from "node:path";
import {pathToFileURL} from "node:url";
import {freshQualificationIdentity,newQualificationDirectory,openQualification,loopbackAddress,projectRoot} from "./packages/portable-runtime/qualification.mjs";
let workerPromise;
export function loadQualificationWorker(){
 // Same compiled Worker as the Cloudflare build. Existing socket transport
 // is not modified; unsupported native sockets fail closed in this process.
 if(!workerPromise){
  registerHooks({resolve(id,context,next){
   if(id==="cloudflare:sockets")return {url:"data:text/javascript,export function connect(){throw Error('Socket transport not qualified for local preview')}",shortCircuit:true};
   return next(id,context);
  }});
  workerPromise=import("./build/server/index.js").then(m=>m.default);
 }
 return workerPromise;
}
const types={".js":"text/javascript; charset=utf-8",".mjs":"text/javascript; charset=utf-8",".css":"text/css; charset=utf-8",".svg":"image/svg+xml",".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".webp":"image/webp",".ico":"image/x-icon",".woff2":"font/woff2",".woff":"font/woff"};
const noStore={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","X-ERP-Qualification":"read-only"};
export async function startLocalPreview({port=0}={}){
 if(!Number.isInteger(port)||port<0||port>65535)throw Error("Invalid preview port");
 const workspace=newQualificationDirectory();
 let platform,server;
 try{
  platform=await openQualification({directory:workspace.directory,identity:freshQualificationIdentity()});
  await platform.env.DB.exec("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)");
  const worker=await loadQualificationWorker();
  const assets=realpathSync(join(projectRoot,"build","client"));
  const host=loopbackAddress();
  let origin;
  server=createServer(async(req,res)=>{
   const finish=(status,body)=>{res.writeHead(status,{"Content-Type":"text/plain; charset=utf-8",...noStore});res.end(req.method==="HEAD"?"":body);};
   try{
    if(req.headers.host!==new URL(origin).host)return finish(403,"Invalid preview host");
    if(!["GET","HEAD"].includes(req.method))return finish(405,"Read-only synthetic preview. Sign-in and changes are not available.");
    if(typeof req.url!=="string"||!req.url.startsWith("/")||req.url.startsWith("//")||req.url.length>4096||/%(?:2f|5c|00)/i.test(req.url)||req.url.includes("\\"))return finish(400,"Invalid path");
    const url=new URL(req.url,origin);
    if(url.origin!==origin)return finish(403,"Invalid preview origin");
    if(url.pathname==="/"){res.writeHead(200,{"Content-Type":"text/html; charset=utf-8",...noStore});return res.end(req.method==="HEAD"?"":"<!doctype html><title>ERP qualification</title><main><h1>ERP local qualification</h1><p>Synthetic read-only preview. Do not enter real credentials. No customer data, login, payments, router commands or updates.</p><a href='/login'>View actual compiled sign-in page</a></main>");}
    if(["/login","/login.data"].includes(url.pathname)){
     // In-memory fixture for the two read-only sign-in views only. Never
     // proxy requests, credentials or public listeners to the real site.
     const previewOrigin=JSON.parse(readFileSync(join(projectRoot,"app/config/license-authority.json"),"utf8")).authority;
     const previewBindings={...platform.env,STAFF_WEBAUTHN_ORIGIN:previewOrigin,MASTER_INSTALLATION:"true"};
     const response=await worker.fetch(new Request(previewOrigin+url.pathname,{method:req.method,headers:{Accept:"text/html"}}),previewBindings,platform.ctx);
     res.writeHead(response.status,{"Content-Type":response.headers.get("Content-Type")||"text/html; charset=utf-8",...noStore});
     return res.end(req.method==="HEAD"?"":Buffer.from(await response.arrayBuffer()));
    }
    // Serve only the public compiled assets, never arbitrary source files,
    // private data, HTML exports, maps, environment or configuration files.
    const path=decodeURIComponent(url.pathname);
    if(path.includes("\\")||path.split("/").some(p=>p===".."||p.startsWith(".")))return finish(404,"Not found");
    const type=types[extname(path).toLowerCase()];
    if(!type)return finish(404,"Not found");
    let file;try{file=realpathSync(join(assets,path.slice(1)));}catch{return finish(404,"Not found");}
    if(!file.startsWith(assets+sep)||!statSync(file).isFile()||statSync(file).size>64*1024*1024)return finish(404,"Not found");
    res.writeHead(200,{"Content-Type":type,...noStore});
    if(req.method==="HEAD")return res.end();
    const stream=createReadStream(file);stream.on("error",()=>res.destroy());stream.pipe(res);
   }catch{if(!res.headersSent)finish(500,"Local qualification request failed");else res.destroy();}
  });
  await new Promise((ok,fail)=>{server.once("error",fail);server.listen(port,host,ok);});
  origin="http://"+host+":"+server.address().port;
  return {origin,close:async()=>{try{await new Promise((ok,fail)=>server.close(e=>e?fail(e):ok()));}finally{try{await platform.dispose();}finally{workspace.dispose();}}}};
 }catch(e){try{server?.close();await platform?.dispose();}finally{workspace.dispose();}throw e;}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 if(process.env.ERP_PORTABLE_MODE!=="qualification"||!process.env.ERP_PREVIEW_PORT||!/^\d{1,5}$/.test(process.env.ERP_PREVIEW_PORT)){
  console.error("Only isolated qualification is supported. Explicit ERP_PORTABLE_MODE=qualification and ERP_PREVIEW_PORT are required.");process.exitCode=1;
 }else{
  const preview=await startLocalPreview({port:Number(process.env.ERP_PREVIEW_PORT)});
  console.log("Local synthetic preview: "+preview.origin);
  let closing=false;const close=async()=>{if(closing)return;closing=true;await preview.close();};
  process.once("SIGINT",close);process.once("SIGTERM",close);
 }
}
