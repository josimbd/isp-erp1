// One scoped read contract shared by the header badge and dashboard card.
import {hasPermission,type StaffSession} from "./auth.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "./customer-branch-scope.server";
import {listActionGranted,readListLayout} from "./list-layout.server";
import {mergeTable,tableSettings} from "./ui-table.server";

const pendingWhere="c.archived_at IS NULL AND lower(trim(COALESCE(c.status,'')))<>'left' AND lower(trim(COALESCE(c.billing_status,'')))='pending'";
const master=(staff:StaffSession)=>staff.role==="admin"||staff.role==="super_admin";
const scope=(staff:StaffSession)=>master(staff)?{
  sql:`(NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=?) OR ${STAFF_CUSTOMER_SCOPE_SQL})`,
  args:[staff.staffId,staff.staffId,staff.staffId,staff.staffId]
}:{sql:STAFF_CUSTOMER_SCOPE_SQL,args:[staff.staffId]};
const denied={read:false,view:false,approve:false} as const;
const layoutFor=async(db:D1Database)=>{
  const [layout,table]=await Promise.all([readListLayout(db,"clients"),tableSettings(db,"clients")]);
  return mergeTable(db,"clients",layout,table);
};
type PendingClientRow={id:number;name:string;mobile:string|null;package_name:string|null;request_date:string|null};

export async function readPendingClientCount(db:D1Database,staff:StaffSession):Promise<{allowed:boolean;count:number|null}>{
  if(!hasPermission(staff,"customers.view"))return {allowed:false,count:null};
  const allowed=await layoutFor(db).then(layout=>layout.items.some(item=>item.id==="c22"&&item.enabled)&&listActionGranted(staff,layout,"c22")).catch(()=>false);
  if(!allowed)return {allowed:false,count:null};
  const {sql,args}=scope(staff);
  try{
    const row=await db.prepare(`SELECT COUNT(*) AS total FROM customers c WHERE ${pendingWhere} AND ${sql}`).bind(...args).first<{total:number}>();
    const count=row?.total;
    return {allowed:true,count:typeof count==="number"&&Number.isSafeInteger(count)&&count>=0?count:null};
  }catch{return {allowed:true,count:null};}
}
export async function readPendingClientCard(db:D1Database,staff:StaffSession){
  if(!master(staff)||!hasPermission(staff,"customers.view"))return {access:denied,rows:null};
  const access=await layoutFor(db).then(layout=>{
    const allowed=(id:string)=>layout.items.some(item=>item.id===id&&item.enabled)&&listActionGranted(staff,layout,id);
    return ["c2","c3","c8","c22"].every(allowed)?{read:true,view:allowed("profile"),approve:allowed("edit")&&hasPermission(staff,"customers.update")}:denied;
  }).then(async a=>({...a,approve:a.approve&&!!await db.prepare("SELECT 1 FROM config_options WHERE category='billing-status' AND status='active' AND lower(trim(COALESCE(NULLIF(code,''),name)))='active' LIMIT 1").first().catch(()=>null)})).catch(()=>denied);
  if(!access.read)return {access,rows:null};
  const {sql,args}=scope(staff);
  const rows=await db.prepare(`SELECT c.id,c.name,COALESCE(NULLIF(trim(c.mobile_number),''),c.phone) AS mobile,p.name AS package_name,c.created_at AS request_date
    FROM customers c LEFT JOIN packages p ON p.id=c.package_id
    WHERE ${pendingWhere} AND ${sql}
    ORDER BY c.created_at DESC,c.id DESC LIMIT 5`).bind(...args).all<PendingClientRow>().then(r=>r.results).catch(()=>null);
  return {access,rows};
}
