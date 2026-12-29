import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs/promises';
import {loadPanelAuth} from './standalone-auth.mjs';
import {rawCsv,rawPdf} from './forensics.mjs';
const assets=new Map([['/','panel.html'],['/panel.js','panel.js'],['/panel.css','panel.css']]);
const cookie=req=>req.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith('session='))?.slice(8);
async function body(req){
 let n=0;const chunks=[];
 for await(const c of req){n+=c.length;if(n>16384)throw Error('Request too large');chunks.push(c);}
 return JSON.parse(Buffer.concat(chunks));
}
export async function openPanel({host,port,tlsCert,tlsKey,authFile,status,search,control,saveRouters}){
 if(!Number.isInteger(port)||port<1||port>65535||!host)throw Error('Explicit panel bind and port required');
 const tls=!!(tlsCert&&tlsKey);
 if(!!tlsCert!==!!tlsKey)throw Error('Complete TLS key and certificate required');
 if(!tls&&!['localhost','127.0.0.1','::1'].includes(host))throw Error('Non-loopback control requires trusted TLS');
 const auth=await loadPanelAuth(authFile);
 const scheme=tls?'https:':'http:';
 const dispatch=async(req,res)=>{
  const json=(code,value)=>{if(res.headersSent||res.destroyed){res.destroy();return;}res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader('Referrer-Policy','no-referrer');
  try{
   const url=new URL(req.url,scheme+'//'+req.headers.host);
   const expected=new URL(scheme+'//'+(host.includes(':')?'['+host+']':host)+':'+port);
   if(url.origin!==expected.origin||req.headers.host!==expected.host)return json(403,{error:'Host denied'});
   if(req.method==='GET'&&assets.has(url.pathname)){
    const name=assets.get(url.pathname);
    const asset=await fs.readFile(new URL(name,import.meta.url));
    res.writeHead(200,{'Content-Type':name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html; charset=utf-8'});
    res.end(asset);return;
   }
   if(req.method==='POST'&&req.headers.origin!==url.origin)return json(403,{error:'Origin denied'});
   if(req.method==='POST'&&req.headers['content-type']!=='application/json')return json(415,{error:'JSON required'});
   if(url.pathname==='/login'&&req.method==='POST'){
    const {password}=await body(req),token=await auth.login(password);
    if(!token)return json(401,{error:'Login denied'});
    res.setHeader('Set-Cookie','session='+token+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=1800'+(tls?'; Secure':''));
    return json(200,{ok:true});
   }
   const session=auth.get(cookie(req));
   if(!session)return json(401,{error:'Sign in required'});
   if(req.method==='GET'&&url.pathname==='/status')return json(200,{...await status(),csrf:session.csrf});
   if(req.method!=='POST'||req.headers['x-csrf-token']!==session.csrf)return json(403,{error:'Denied'});
   if(url.pathname==='/logout'){auth.revoke(cookie(req));return json(200,{ok:true});}
   if(url.pathname==='/search'||url.pathname==='/export'||url.pathname==='/pdf'){
    const result=await search(await body(req));
    if(url.pathname==='/search')return json(200,result);
    if(url.pathname==='/pdf'){const pdf=rawPdf(result);res.writeHead(200,{'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="raw-syslog.pdf"'});res.end(pdf);return;}
    const csv=rawCsv(result);res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="raw-syslog.csv"'});res.end(csv);return;
   }
   if(url.pathname==='/routers'){if(!saveRouters)return json(403,{error:'ERP manages router configuration'});return json(200,await saveRouters(await body(req)));}
   if(url.pathname==='/control'){
    const {action}=await body(req);if(!['start','stop','restart'].includes(action))return json(400,{error:'Invalid action'});
    await control(action);return json(200,{ok:true});
   }
   return json(404,{error:'Not found'});
  }catch{return json(400,{error:'Request failed'});}
 };
 const server=tls?https.createServer({cert:await fs.readFile(tlsCert),key:await fs.readFile(tlsKey),minVersion:'TLSv1.2'},dispatch):http.createServer(dispatch);
 server.requestTimeout=10000;server.headersTimeout=5000;server.maxConnections=32;
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve);});
 return server;
}
