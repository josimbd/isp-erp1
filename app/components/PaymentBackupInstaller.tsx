import {useState} from "react";
import bootstrap from "../../containers/payment-backup/bootstrap.py?raw";

function cidr(input:string){
 const m=/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(input);
 if(!m)return null;
 const parts=m.slice(1,5).map(Number),prefix=Number(m[5]);
 if(parts.some(n=>n>255)||prefix<16||prefix>30)return null;
 const ip=parts.reduce((n,v)=>n*256+v,0),size=2**(32-prefix),base=Math.floor(ip/size)*size;
 if(ip===base||ip===base+size-1)return null;
 return {ip,base,prefix,address:parts.join(".")};
}
export function PaymentBackupInstaller({url,image}:{url:string;image:string|null}){
 const [gateway,setGateway]=useState(""),[address,setAddress]=useState(""),[disk,setDisk]=useState(""),[notice,setNotice]=useState("");
 const u=new URL(url),id=u.pathname.split("/").pop()??"",slug="jp-"+id.slice(0,12);
 const validUrl=u.protocol==="https:"&&/^\/api\/proxy-installer\/[0-9a-f-]{36}$/.test(u.pathname)&&/^[a-f0-9]{64}$/.test(u.searchParams.get("token")??"")&&u.searchParams.get("format")==="container";
 const g=cidr(gateway),a=cidr(address),validNet=!!g&&!!a&&g.base===a.base&&g.prefix===a.prefix&&g.ip!==a.ip;
 const validDisk=/^[A-Za-z0-9_-]{1,32}$/.test(disk);
 const official=image==="python:3.11-alpine";
 const safeImage=official||image&&/^ghcr\.io\/[a-z0-9-]+\/[a-z0-9-]+:v\d+\.\d+\.\d+$/.test(image);
 const chunks=(typeof btoa==="function"?btoa(bootstrap):"").match(/.{1,1400}/g)??[];
 const bootCode="exec(__import__('base64').b64decode("+chunks.map((_,i)=>"__import__('os').environ['JUPITER_BOOT_"+i+"']").join("+")+"))";
 const ubuntuBoot=chunks.map((v,i)=>" --env JUPITER_BOOT_"+i+"="+v).join("");
 const routerBoot=chunks.map((v,i)=>"/container/envs/add list="+slug+" key=JUPITER_BOOT_"+i+' value="'+v+'"').join("\n ");
 const ubuntu=validUrl&&safeImage?`sudo docker run -d --name ${slug} --restart unless-stopped --env JUPITER_ENROLL_URL='${url}' --volume ${slug}:/data${official?ubuntuBoot:''} ${image}${official?" python3 -c "+JSON.stringify(bootCode):""}`:"";
 const script=validUrl&&safeImage&&validNet&&validDisk?`{
 :if ([/container/config/get registry-url] != "${official?"https://registry-1.docker.io":"https://ghcr.io"}") do={ :error "Required registry not selected; review existing registry configuration first" }
 :if ([:len [/interface/find where name="${slug}-br"]] > 0 || [:len [/interface/find where name="${slug}-ve"]] > 0 || [:len [/container/find where name="${slug}"]] > 0 || [:len [/container/envs/find where list="${slug}"]] > 0 || [:len [/container/mounts/find where list="${slug}"]] > 0) do={ :error "Node resources already exist; no changes made" }
 /interface/bridge/add name=${slug}-br
 /ip/address/add address=${gateway} interface=${slug}-br
 /interface/veth/add name=${slug}-ve address=${address} gateway=${g.address}
 /interface/bridge/port/add bridge=${slug}-br interface=${slug}-ve
 /container/envs/add list=${slug} key=JUPITER_ENROLL_URL value="${url}"
 ${official?routerBoot:""}
 /container/mounts/add list=${slug} src=${disk}/${slug}-data dst=/data
 /container/add name=${slug} remote-image=${official?"library/python:3.11-alpine":image!.replace("ghcr.io/","")}${official?' entrypoint=python3 cmd="-c '+bootCode+'"':""} interface=${slug}-ve root-dir=${disk}/${slug}-image mountlists=${slug} envlist=${slug} start-on-boot=yes logging=yes check-certificate=yes
}`:"";
 async function copy(value:string){try{await navigator.clipboard.writeText(value);setNotice("Copied — use within the enrollment window.");}catch{setNotice("Clipboard unavailable. Try again on HTTPS.");}}
 return <div className="pg-sv-stack">
 <p className="pg-muted">Dedicated Tunnel and enrollment are supplied automatically. The single-use URL expires in 10 minutes; pull the image first. Never share the installer.</p>
 <button type="button" disabled={!ubuntu} onClick={()=>void copy(ubuntu)}>Copy Ubuntu Docker installer</button>
 <div className="pg-field-grid"><label>Unused router bridge IP / CIDR<input value={gateway} onChange={e=>setGateway(e.target.value)} placeholder="Gateway IPv4/prefix"/></label><label>Container IP / CIDR<input value={address} onChange={e=>setAddress(e.target.value)} placeholder="Container IPv4/prefix"/></label><label className="pg-full-field">Existing storage disk name<input value={disk} onChange={e=>setDisk(e.target.value)} placeholder="e.g. disk1"/></label></div>
 <p className="pg-muted">RouterOS ARM64 container package and device-mode must be enabled. Choose a new unused subnet with existing outbound routing, DNS and HTTPS/Tunnel access. The script does not change firewall, NAT, default routes or global registry configuration. Public Docker Hub registry must already be configured for the official image. No custom image build is required. Start the container after extraction.</p>
 <button type="button" className="pg-primary" disabled={!script} onClick={()=>void copy(script)}>Copy MikroTik RouterOS Script</button>
 {script&&<p className="pg-muted">After image extraction: <code>{"/container/start [find where name=\""+slug+"\"]"}</code></p>}
 {notice&&<p role="status">{notice}</p>}
 </div>;
}
