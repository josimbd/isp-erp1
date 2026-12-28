import { useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import { Link, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import agent from "../../packages/portable-log-agent/agent.mjs?raw";
import ubuntu from "../../packages/portable-log-agent/install-ubuntu.sh?raw";
import windows from "../../packages/portable-log-agent/install-windows.ps1?raw";
import dockerfile from "../../packages/portable-log-agent/Dockerfile?raw";
import compose from "../../packages/portable-log-agent/docker-compose.yml?raw";
import asset0 from "../../packages/portable-log-agent/disk-policy.mjs?raw";
import asset1 from "../../packages/portable-log-agent/critical-alerts.mjs?raw";
import asset2 from "../../packages/portable-log-agent/standalone-auth.mjs?raw";
import asset3 from "../../packages/portable-log-agent/standalone-license.mjs?raw";
import asset4 from "../../packages/portable-log-agent/control-panel.mjs?raw";
import asset5 from "../../packages/portable-log-agent/panel.html?raw";
import asset6 from "../../packages/portable-log-agent/panel.js?raw";
import asset7 from "../../packages/portable-log-agent/panel.css?raw";
import telemetryBridge from "../../packages/portable-log-agent/read-only-telemetry.py?raw";
import routerProbe from "../../scripts/mikrotik/oracle-api-ssl-probe.py?raw";
import snmpProbe from "../../scripts/mikrotik/oracle-inspector-snmp.py?raw";
import archiveOffload from "../../packages/portable-log-agent/archive-offload.mjs?raw";
import forensics from "../../packages/portable-log-agent/forensics.mjs?raw";
import cloudSync from "../../packages/portable-log-agent/cloud-sync.mjs?raw";
import standaloneStore from "../../packages/portable-log-agent/standalone-store.mjs?raw";
import transports from "../../packages/portable-log-agent/alert-transports.mjs?raw";
import macos from "../../packages/portable-log-agent/install-macos.sh?raw";
import asset8 from "../../packages/portable-log-agent/run-windows.bat?raw";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";

const files:Record<string,{body:string;type:string;name:string}>={
 "disk-policy.mjs":{body:asset0,type:"text/plain; charset=utf-8",name:"disk-policy.mjs"},
 "critical-alerts.mjs":{body:asset1,type:"text/plain; charset=utf-8",name:"critical-alerts.mjs"},
 "standalone-auth.mjs":{body:asset2,type:"text/plain; charset=utf-8",name:"standalone-auth.mjs"},
 "standalone-license.mjs":{body:asset3,type:"text/plain; charset=utf-8",name:"standalone-license.mjs"},
 "control-panel.mjs":{body:asset4,type:"text/plain; charset=utf-8",name:"control-panel.mjs"},
 "panel.html":{body:asset5,type:"text/plain; charset=utf-8",name:"panel.html"},
 "panel.js":{body:asset6,type:"text/plain; charset=utf-8",name:"panel.js"},
 "panel.css":{body:asset7,type:"text/plain; charset=utf-8",name:"panel.css"},
 "run-windows.bat":{body:asset8,type:"text/plain; charset=utf-8",name:"run-windows.bat"},
 "alert-transports.mjs":{body:transports,type:"text/plain; charset=utf-8",name:"alert-transports.mjs"},
 macos:{body:macos,type:"text/plain; charset=utf-8",name:"install-macos.sh"},
 "standalone-store.mjs":{body:standaloneStore,type:"text/plain; charset=utf-8",name:"standalone-store.mjs"},
 "cloud-sync.mjs":{body:cloudSync,type:"text/plain; charset=utf-8",name:"cloud-sync.mjs"},
 "forensics.mjs":{body:forensics,type:"text/plain; charset=utf-8",name:"forensics.mjs"},
 "archive-offload.mjs":{body:archiveOffload,type:"text/plain; charset=utf-8",name:"archive-offload.mjs"},
 "read-only-telemetry.py":{body:telemetryBridge,type:"text/plain; charset=utf-8",name:"read-only-telemetry.py"},
 "oracle-api-ssl-probe.py":{body:routerProbe,type:"text/plain; charset=utf-8",name:"oracle-api-ssl-probe.py"},
 "oracle-inspector-snmp.py":{body:snmpProbe,type:"text/plain; charset=utf-8",name:"oracle-inspector-snmp.py"},
 agent:{body:agent,type:"text/javascript; charset=utf-8",name:"agent.mjs"},
 ubuntu:{body:ubuntu,type:"text/plain; charset=utf-8",name:"install-ubuntu.sh"},
 windows:{body:windows,type:"text/plain; charset=utf-8",name:"install-windows.ps1"},
 dockerfile:{body:dockerfile,type:"text/plain; charset=utf-8",name:"Dockerfile"},
 compose:{body:compose,type:"text/plain; charset=utf-8",name:"docker-compose.yml"}
};
// A deterministic USTAR package of the existing portable agent. Every file is
// static and allowlisted; no tenant configuration/credentials enter the archive.
function bundle(){
 const encoder=new TextEncoder(),chunks:Uint8Array[]=[];
 for(const file of Object.values(files)){
  const data=encoder.encode(file.body),header=new Uint8Array(512);
  const put=(offset:number,value:string)=>header.set(encoder.encode(value),offset);
  put(0,file.name);put(100,"0000644\0");put(108,"0000000\0");put(116,"0000000\0");put(124,data.length.toString(8).padStart(11,"0")+"\0");put(136,"00000000000\0");
  put(148,"        ");put(156,"0");put(257,"ustar\0");put(263,"00");
  put(148,header.reduce((n,b)=>n+b,0).toString(8).padStart(6,"0")+"\0 ");
  chunks.push(header,data,new Uint8Array((512-data.length%512)%512));
 }
 chunks.push(new Uint8Array(1024));
 const output=new Uint8Array(chunks.reduce((n,c)=>n+c.length,0));let pos=0;
 for(const chunk of chunks){output.set(chunk,pos);pos+=chunk.length;}return output;
}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,session=await getStaffSession(env,request);
 if(!session)throw new Response("Unauthorized",{status:401});
 if(!(session.role==="admin"||session.role==="super_admin"))throw new Response("Forbidden",{status:403});
 const asset=new URL(request.url).searchParams.get("asset");
 if(asset==="bundle"){return new Response(bundle(),{headers:{"Content-Type":"application/x-tar","Content-Disposition":'attachment; filename="jupiterbd-log-agent.tar"',"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});}
 if(asset){const file=Object.hasOwn(files,asset)?files[asset]:undefined;if(!file)throw new Response("Not found",{status:404});return new Response(file.body,{headers:{"Content-Type":file.type,"Content-Disposition":'attachment; filename="'+file.name+'"',"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});}
 const encoder=new TextEncoder();
 const manifest=await Promise.all(Object.entries(files).map(async([asset,file])=>({asset,name:file.name,sha256:Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(file.body))),b=>b.toString(16).padStart(2,"0")).join("")})));
 const bundleSha=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bundle())),b=>b.toString(16).padStart(2,"0")).join("");
 return {manifest,bundleSha};
}
const card:React.CSSProperties={border:"1px solid #dbe3ef",borderRadius:14,background:"#fff",padding:18};
const copyBtn:React.CSSProperties={border:0,borderRadius:8,padding:"9px 12px",background:"#174ea6",color:"#fff",fontWeight:700};
export default function LogAgentDownloads(){
 const {t}=useUiLanguage();
 const {manifest,bundleSha}=useLoaderData<typeof loader>();const [copied,setCopied]=useState(""),[copyError,setCopyError]=useState("");
 const checksums=manifest.map(file=>file.sha256+"  "+file.name).join("\n");
 const verifyLinux="printf '%s  %s\\n' '"+bundleSha+"' jupiterbd-log-agent.tar | sha256sum -c - && mkdir jupiterbd-log-agent && tar -xf jupiterbd-log-agent.tar -C jupiterbd-log-agent";
 const command=verifyLinux+" && sudo sh jupiterbd-log-agent/install-ubuntu.sh";
 const verifyMac=verifyLinux.replace("sha256sum -c -","shasum -a 256 -c -");
 const verifyWindows="if ((Get-FileHash -Algorithm SHA256 -LiteralPath .\\jupiterbd-log-agent.tar).Hash.ToLowerInvariant() -ne '"+bundleSha+"') { throw 'Bundle checksum mismatch' }; New-Item -ItemType Directory -Path .\\jupiterbd-log-agent -ErrorAction Stop | Out-Null; tar -xf .\\jupiterbd-log-agent.tar -C .\\jupiterbd-log-agent";

 const copy=async(text:string,key:string)=>{try{await navigator.clipboard.writeText(text);setCopyError("");setCopied(key);window.setTimeout(()=>setCopied(""),1800)}catch{setCopyError("Clipboard unavailable; copy the command manually.");}};
 return <main style={{maxWidth:1120,margin:"0 auto",padding:"22px 16px",display:"grid",gap:16,color:"#172033"}}>
  <header><small style={{color:"#64748b"}}>{t("Log & BTRC / Downloads")}</small><h1 style={{fontSize:28,margin:"5px 0"}}>{t("Download Portable Log Agent")}</h1><p style={{color:"#64748b"}}>{t("Download the existing agent runner and installation files from this ERP. Pairing credentials must be provisioned securely on the target host.")}</p></header>
  <nav aria-label="Log and BTRC sections" style={{position:"sticky",top:0,zIndex:5,display:"flex",gap:6,overflowX:"auto",padding:6,background:"#f1f5f9",borderRadius:12}}><Link to="/btrc/log-control" style={{padding:10,color:"#174ea6",fontWeight:700,whiteSpace:"nowrap"}}>{t("Log Servers & Failover")}</Link><Link to="/btrc/log-control?tab=forensic" style={{padding:10,color:"#174ea6",fontWeight:700,whiteSpace:"nowrap"}}>{t("BTRC Forensic Search")}</Link><Link to="/btrc/log-control?tab=disk" style={{padding:10,color:"#174ea6",fontWeight:700,whiteSpace:"nowrap"}}>{t("Built-in & VPS Disk Settings")}</Link><Link to="/downloads/log-agent" aria-current="page" style={{padding:10,color:"#174ea6",fontWeight:700,whiteSpace:"nowrap"}}>{t("Download Portable Agent")}</Link></nav>
  {copyError&&<p role="alert">{t(copyError)}</p>}
  <section style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(250px,1fr))",gap:14}}>
   <article style={card}><h2>Windows</h2><p>{t("Install Node.js 22+, download the verified archive, securely provision the protected ProgramData config, then run elevated PowerShell.")}</p><a href="/downloads/log-agent?asset=agent" download>Download agent.mjs</a><br/><a href="/downloads/log-agent?asset=windows" download>Download install-windows.ps1</a><pre style={{whiteSpace:"pre-wrap",fontSize:12}}>ProgramData/JupiterBDLogAgent/agent-env.json</pre><button style={copyBtn} onClick={()=>copy(verifyWindows,"windows")}>{copied==="windows"?t("Copied"):t("Copy verification & extraction")}</button></article>
   <article style={card}><h2>Ubuntu / Linux</h2><p>{t("Requires Node.js 22+, systemd and a root-owned environment file. The installer does not accept credentials in shell arguments.")}</p><button style={copyBtn} onClick={()=>copy(command,"install")}>{copied==="install"?t("Copied"):t("Copy verified installer command")}</button><button style={copyBtn} onClick={()=>copy(checksums,"linux")}>{copied==="linux"?t("Copied"):t("Copy SHA256SUMS")}</button><pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",fontSize:11,background:"#f8fafc",padding:10,borderRadius:8}}>{command}</pre><a href="/downloads/log-agent?asset=ubuntu" download>Download install-ubuntu.sh</a><p style={{fontSize:12,color:"#64748b"}}>{t("Provision /etc/jupiterbd-log-agent.env with the pairing URL, token, server ID and allowed router source IPs before running the command.")}</p></article>
   <article style={card}><h2>macOS</h2><p>{t("Verify the bundle, then install using a dedicated unprivileged service user and protected private environment file. Native boot testing is pending.")}</p><button style={copyBtn} onClick={()=>copy(verifyMac,"mac")}>{copied==="mac"?t("Copied"):t("Copy verification & extraction")}</button><a href="/downloads/log-agent?asset=macos" download>Download install-macos.sh</a></article>
   <article style={card}><h2>Docker</h2><p>{t("Use the existing Dockerfile and Compose file with a protected .agent.env, a persistent volume and a restricted firewall rule.")}</p><a href="/downloads/log-agent?asset=agent" download>Download agent.mjs</a><br/><a href="/downloads/log-agent?asset=dockerfile" download>Download Dockerfile</a><br/><a href="/downloads/log-agent?asset=compose" download>Download docker-compose.yml</a></article>
  </section>
  <section style={card}><h2>{t("Complete package files")}</h2><p><a download href="/downloads/log-agent?asset=bundle">{t("Download complete portable archive")}</a> · SHA-256 <code style={{overflowWrap:"anywhere"}}>{bundleSha}</code></p><p>{t("Alternatively download every runtime asset, verify the SHA-256 manifest from this authenticated page, and retain the protected host configuration separately. No pairing token is included in downloads.")}</p><ul>{manifest.map(file=><li key={file.asset}><a download={file.name} href={"/downloads/log-agent?asset="+encodeURIComponent(file.asset)}>{file.name}</a> <code style={{overflowWrap:"anywhere"}}>{file.sha256}</code></li>)}</ul><p>Standalone mode requires a trusted offline signed entitlement, explicit syslog listener and source allowlist. The local control panel requires its password verifier and trusted TLS for LAN access.</p></section>
  <section style={card}><h2>Security and runtime notes</h2><ul><li>Pairing token is one-time visible; store it in a protected OS secret file.</li><li>Set LOG_ALLOWED_SOURCE_IPS to explicitly permitted router IPv4 addresses.</li><li>Raw syslog data is not proof of subscriber attribution; use the ERP forensic search for audited canonical NAT mappings.</li><li>Agent ingestion, disk retention and remote config are heartbeat based; verify the target host reports the desired configuration revision before treating it as applied.</li></ul></section>
 </main>;
}
