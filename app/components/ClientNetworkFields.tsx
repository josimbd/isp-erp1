import {useEffect,useState} from "react";
import {ClientParentPlace} from "./ClientParentPlace";
import type {RouterPlaces} from "../lib/customer-onboarding-options.server";
import {clientFormMode,defaultPackageProtocol,networkFieldNames,protocolNames,visibleNetworkField,type NetworkInventory,type NetworkPolicy,type NetworkField} from "../lib/package-network";
export function ClientNetworkFields({places={},policy,inventory,packageId,current,onProtocol}:{places?:RouterPlaces;policy:NetworkPolicy;inventory:NetworkInventory;packageId:string;current?:Record<string,unknown>;onProtocol:(protocol:string)=>void}){
 const pkg=inventory.packages.find(p=>String(p.id)===packageId);
 const locked=clientFormMode(policy,pkg,null)==="package";
 const [choice,setChoice]=useState<NetworkPolicy["mode"]>(locked?"package":"selectable");
 const mode=clientFormMode(policy,pkg,choice);
 policy={...policy,mode};
 const selector=<label className="client-form-field">Client network mode
  <select name="net_client_form_mode" value={mode} onChange={e=>setChoice(e.target.value==="package"?"package":"selectable")}>
   {!locked&&<option value="selectable">Option 1 · Form Selectable</option>}
   <option value="package">Option 2 · Package Auto-Bind</option>
  </select></label>;
 const [router,setRouter]=useState(visibleNetworkField(policy,"mikrotik_router_id")?String(current?.mikrotik_router_id??pkg?.router_id??""):String(pkg?.router_id??""));
 const fallback=defaultPackageProtocol(policy,pkg)??"";
 const available=policy.configuredProtocolChoices?.filter(o=>!Object.hasOwn(protocolNames,o.value)||policy.protocols.some(p=>p===o.value))??policy.protocols.map(value=>({value,label:protocolNames[value]}));
 const initial=String(current?.protocol_type??fallback);
 const [protocol,setProtocol]=useState(visibleNetworkField(policy,"protocol_type")&&available.some(o=>o.value===initial)?initial:fallback);
 useEffect(()=>{onProtocol(mode==="package"?fallback:protocol);},[mode,fallback,protocol,onProtocol]);
 if(mode==="package")return <>{selector}<p>{pkg?[protocolNames[fallback as keyof typeof protocolNames],pkg.server_name,pkg.profile_name].filter(Boolean).join(" · "):"Select a package to see its network settings."}</p><ClientParentPlace places={places} routerId={pkg?.router_id}/></>;
 const allowed=inventory.packages.filter(p=>router!==""&&String(p.router_id)===router);
 const options=(field:NetworkField,list:{id:string;name:string}[],initialValue:string,change?:(s:string)=>void)=>
 visibleNetworkField(policy,field)&&<label key={field} className="client-form-field">{networkFieldNames[field]}<select key={field+(field==="mikrotik_profile"||field==="pppoe_server"||field==="ip_pool"?router:"")} name={"net_"+field} defaultValue={initialValue} onChange={e=>change?.(e.currentTarget.value)}><option value="">Package default</option>{list.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}</select></label>;
 const names=(values:(string|null)[])=>[...new Set(values.filter((v):v is string=>!!v))].map(v=>({id:v,name:v}));
 return <>{selector}{options("protocol_type",available.map(o=>({id:o.value,name:o.label})),protocol,s=>setProtocol(s||fallback))}
 {options("mikrotik_router_id",[...(!policy.requireConnected&&pkg?.router_id===null?[{id:"billing-only",name:"No router / Billing only · শুধু বিলিং"}]:[]),...inventory.routers.filter(r=>!policy.requireConnected||r.online===1).map(r=>({id:String(r.id),name:r.name}))],router,s=>setRouter(s||String(pkg?.router_id??"")))}
 {protocol==="pppoe"&&options("pppoe_server",names(allowed.map(p=>p.pppoe_server)),String(current?.pppoe_server??pkg?.pppoe_server??""))}
 {options("mikrotik_profile",names(inventory.profiles.filter(p=>String(p.router_id)===router).map(p=>p.profile_name)),String(current?.mikrotik_profile??pkg?.profile_name??""))}
 {options("ip_pool",names(allowed.map(p=>p.ip_pool)),String(current?.ip_pool??pkg?.ip_pool??""))}<ClientParentPlace places={places} routerId={router==="billing-only"?null:router||null}/></>;
}
