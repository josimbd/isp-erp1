import {collectionPreset,type CollectionPolicy} from "./mikrotik-collection";
import {legacyPolicy,type SyncPolicy,type Transport} from "./mikrotik-workspace";
export const routerRoles=["Core","Branch","POP","Gateway"] as const;
export type RouterRole=typeof routerRoles[number];
export type EndpointDraft={host:string;port:string;username:string;password:string;community:string;tlsVerify:boolean;protocol?:"api"|"api_ssl"|"direct_api";hasSecret?:boolean};
export type EndpointKey=Exclude<Transport,"outbound_agent">;
export type RouterDraft={collection:CollectionPolicy;collectionVersion:string|null;name:string;role:RouterRole;branch_id:number|null;pop_id:number|null;policy:SyncPolicy;
  endpoints:Partial<Record<EndpointKey,EndpointDraft>>;revision:number;policyRevision:number;timeout:number|null};
export const blankEndpoint=():EndpointDraft=>({host:"",port:"",username:"",password:"",community:"",tlsVerify:true});
export function emptyRouter():RouterDraft{return {collection:collectionPreset(true),collectionVersion:null,name:"",role:"Core",branch_id:null,pop_id:null,policy:legacyPolicy([],false),
  endpoints:{},revision:0,policyRevision:0,timeout:null}}
