import {resources} from "./access-levels";
import config from "../config/default-role-access.json";

const roles:Record<string,Record<string,number>>=config.roles;
const areaOf=new Map(Object.entries(config.areas).flatMap(([area,pages])=>pages.map(page=>[page,area] as const)));
const {root:selfRoot,pages:selfPages}=config.selfService;

/** Starting menu level of a built-in role. A level saved by the ISP admin always replaces it. */
export function defaultRoleLevel(role:string,page:string):number{
 if(!Object.hasOwn(roles,role)||!Object.hasOwn(resources,page)||config.always.includes(page))return 3;
 const grants=roles[role],parent=resources[page].parent,selfOnly=!grants.hr;
 if(parent===selfRoot)return selfOnly&&!selfPages.includes(page)?0:3;
 if(parent)return 3;
 if(page===selfRoot&&selfOnly)return 3;
 const area=areaOf.get(page);
 return area?grants[area]??0:0;
}
export function defaultRoleLevels(role:string):Record<string,number>{
 return Object.fromEntries(Object.keys(resources).flatMap(page=>{const level=defaultRoleLevel(role,page);return level<3?[[page,level]]:[]}));
}
