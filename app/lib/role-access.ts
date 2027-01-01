import {levelAllows} from "./access-levels";

export type AccessPage={key:string;label:string;path:string;parent:string;max:number};
export type AccessAction={permission_key:string;module:string;action:string;description:string|null;page:string};
export type RoleLimits={id:number;levels:Record<string,number>;options:string[];on:string[]};
export type Draft={actions:Record<string,boolean>;levels:Record<string,number>;rights:Record<string,boolean>};
export const emptyDraft=():Draft=>({actions:{},levels:{},rights:{}});

/** One role's saved access plus unsaved changes. Every page and action comes from the server catalog. */
export function roleAccess(pages:AccessPage[],actions:AccessAction[],granted:string[],limits:RoleLimits|undefined,draft:Draft){
 const pageOf=new Map(pages.map(p=>[p.key,p])),saved=new Set(granted),on=new Set(limits?.on);
 const attached=new Map<string,AccessAction[]>();
 for(const a of actions){const key=pageOf.has(a.page)?a.page:"";attached.set(key,[...attached.get(key)??[],a]);}
 const savedAction=(key:string)=>saved.has(key)&&limits?.levels["action."+key]!==0;
 const allowed=(key:string)=>draft.actions[key]??savedAction(key);
 const own=(key:string)=>{
  const set=draft.levels[key]??limits?.levels[key];
  if(set!==undefined)return set;
  // No limit is stored yet. Describe the page by the actions this role really has.
  const mine=attached.get(key)??[];
  if(!mine.length)return 3;
  if(!mine.some(a=>allowed(a.permission_key)))return 0;
  return ([1,2] as const).find(n=>mine.every(a=>!allowed(a.permission_key)||levelAllows(a.permission_key,n)))??3;
 };
 const level=(key:string):number=>{
  let value=3;
  for(let p=pageOf.get(key),seen=0;p&&seen<12;p=pageOf.get(p.parent),seen++)value=Math.min(value,own(p.key),p.max);
  return value;
 };
 const right=(key:string)=>draft.rights[key]??on.has(key);
 const children=(key:string)=>pages.filter(p=>p.parent===key);
 const isPart=(p:AccessPage)=>/^(card|widget)\./.test(p.key);
 return {allowed,level,right,children,isPart,attached:(key:string)=>attached.get(key)??[],
  roots:pages.filter(p=>!pageOf.has(p.parent)),
  counts:{pages:pages.filter(p=>!isPart(p)&&level(p.key)>0).length,allPages:pages.filter(p=>!isPart(p)).length,
   actions:actions.filter(a=>allowed(a.permission_key)).length,allActions:actions.length},
  savedAction,savedLevel:(key:string)=>limits?.levels[key],savedRight:(key:string)=>on.has(key)};
}

/** Set pages to a level and give the actions that level includes. Parents open when a child needs them. */
export function stageLevel(draft:Draft,pages:AccessPage[],actions:AccessAction[],keys:string[],level:number,current:(key:string)=>number):Draft{
 const levels={...draft.levels},granted={...draft.actions},pageOf=new Map(pages.map(p=>[p.key,p])),chosen=new Set(keys);
 for(const key of keys){
  const page=pageOf.get(key);if(!page)continue;
  levels[key]=Math.min(level,page.max);
  for(let parent=pageOf.get(page.parent),seen=0;level>0&&parent&&seen<12;parent=pageOf.get(parent.parent),seen++)
   if(!chosen.has(parent.key)&&current(parent.key)<level)levels[parent.key]=Math.min(level,parent.max);
 }
 for(const a of actions)if(chosen.has(a.page))granted[a.permission_key]=levelAllows(a.permission_key,level);
 return {...draft,levels,actions:granted};
}

/** Only real differences are sent. Allowing an action also lifts an old block on that action. */
export function rolePayload(view:ReturnType<typeof roleAccess>,draft:Draft,limits:RoleLimits|undefined){
 const changes=Object.entries(draft.actions).filter(([key,allowed])=>allowed!==view.savedAction(key)).map(([permission_key,allowed])=>({permission_key,allowed}));
 const levels=Object.fromEntries(Object.entries(draft.levels).filter(([key,value])=>value!==(view.savedLevel(key)??3)));
 for(const c of changes)if(c.allowed&&limits?.levels["action."+c.permission_key]===0)levels["action."+c.permission_key]=3;
 const rights=Object.fromEntries(Object.entries(draft.rights).filter(([key,value])=>value!==view.savedRight(key)));
 return {changes,levels,rights,count:changes.length+Object.keys(levels).length+Object.keys(rights).length};
}
