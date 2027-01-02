import {inventoryPolicy,inventoryUnavailable,inventoryProjectionPolicy} from "../lib/inventory-usage-policy.server";
import {inventoryGlobalAccess,inventoryProjectionFilter} from "../lib/inventory-workspace-scope.server";
import {stockIssueReady} from "../lib/inventory-stock-issue.server";
import type {LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";

export type LedgerRow={id:number;created_at:string;item:string;unit:string;branch:string;type:string;quantity:number;balance:number|null;serial:string|null;party:string|null;reference:string;actor:string|null;total:number};
const headers={"Cache-Control":"private, no-store"};
const types=["purchase","sale","assignment","return","transfer_in","transfer_out","adjustment","reversal","wastage"];
const day=/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const reply=(error:string,status:number)=>Response.json({success:false,error},{status,headers});

// Read-only movement history, limited to the viewer's stock locations.
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,session=await getStaffSession(env,request);
 if(!session)return reply("Authentication required",401);
 const elevated=await inventoryGlobalAccess(env,session);
 if(!elevated&&!hasPermission(session,"inventory.view"))return reply("Inventory view permission required",403);
 const params=new URL(request.url).searchParams,read=(key:string)=>(params.get(key)??"").trim();
 const branch=read("branch_id"),type=read("type"),from=read("from"),to=read("to"),q=read("q").slice(0,80),page=Number(read("page")||1);
 if(branch&&!/^[1-9]\d*$/.test(branch)||type&&!types.includes(type)||[from,to].some(v=>v&&!day.test(v))||!Number.isSafeInteger(page)||page<1||page>10_000)return reply("Check the ledger filters",400);
 const {settings,tenant}=await inventoryPolicy(env);
 if(!settings.flags.inventory)return inventoryUnavailable();
 try{
  const allowed=(await env.DB.prepare(`SELECT b.id FROM jos_inventory_branches b WHERE b.active=1
    AND (?=1 OR EXISTS(SELECT 1 FROM jos_inventory_staff_branches s WHERE s.staff_id=? AND s.branch_id=b.id))`).bind(elevated?1:0,session.staffId).all<{id:number}>())
   .results.map(b=>b.id).filter(id=>!settings.hiddenBranchIds.includes(id));
  if(branch&&!allowed.includes(Number(branch)))return reply("Branch access denied",403);
  const ids=JSON.stringify(branch?[Number(branch)]:allowed),issues=await stockIssueReady(env.DB);
  const filter=await inventoryProjectionFilter(env,"i"),visible=inventoryProjectionPolicy(settings,tenant,!!filter.sql);
  // Client identity needs its own permission; staff and locations do not.
  const names=hasPermission(session,"customers.view")?1:0,size=params.get("export")==="1"?2000:50;
  const rows=(await env.DB.prepare(`WITH moves AS (
    SELECT l.id,l.created_at,l.inventory_item_id,l.branch_id,i.name AS item,i.unit,b.name AS branch,l.movement_type AS type,l.quantity_delta AS quantity,
     COALESCE(u.serial_number,p.serial) AS serial,l.reference_type||' #'||l.reference_id AS reference,a.name AS actor,
     CASE l.reference_type WHEN 'pos' THEN CASE WHEN d.kind='purchase' OR ?=1 THEN d.counterparty END
      WHEN 'inventory_client_assignment' THEN (SELECT name FROM customers WHERE id=CAST(l.reference_id AS INTEGER) AND ?=1)
      ${issues?`WHEN 'stock_issue' THEN (SELECT CASE WHEN s.target_kind='client' AND ?=0 THEN NULL WHEN l.movement_type='transfer_in' THEN (SELECT name FROM jos_inventory_branches WHERE id=s.branch_id) ELSE s.target_name END
       FROM inventory_stock_issues s WHERE s.id=CAST(l.reference_id AS INTEGER) AND s.tenant_id=?)`:""} END AS party
    FROM jos_inventory_stock_ledger l JOIN inventory_items i ON i.id=l.inventory_item_id JOIN jos_inventory_branches b ON b.id=l.branch_id
    LEFT JOIN jos_inventory_serial_units u ON u.id=l.serial_unit_id LEFT JOIN staff a ON a.id=l.actor_id
    LEFT JOIN inventory_pos_documents d ON l.reference_type='pos' AND d.id=CAST(l.reference_id AS INTEGER) AND d.tenant_id=?
    LEFT JOIN inventory_pos_lines p ON p.document_id=d.id AND l.idempotency_key='pos:'||p.document_id||':'||p.line_no
    WHERE l.branch_id IN (SELECT value FROM json_each(?)) AND (?='' OR l.movement_type=?)
     AND (?='' OR date(l.created_at,'+6 hours')>=?) AND (?='' OR date(l.created_at,'+6 hours')<=?)${filter.sql}${visible.sql}
   ), hits AS (SELECT * FROM moves WHERE ?='' OR instr(lower(item),lower(?))>0 OR instr(lower(COALESCE(serial,'')),lower(?))>0 OR instr(lower(COALESCE(party,'')),lower(?))>0),
   shown AS (SELECT *,COUNT(*) OVER() AS total FROM hits ORDER BY id DESC LIMIT ${size} OFFSET ?)
   SELECT id,created_at,item,unit,branch,type,quantity,serial,party,reference,actor,total,
    round((SELECT quantity FROM jos_inventory_branch_stock s WHERE s.branch_id=shown.branch_id AND s.inventory_item_id=shown.inventory_item_id)
     -COALESCE((SELECT sum(n.quantity_delta) FROM jos_inventory_stock_ledger n WHERE n.inventory_item_id=shown.inventory_item_id AND n.branch_id=shown.branch_id AND n.id>shown.id),0),3) AS balance
   FROM shown ORDER BY id DESC`).bind(names,names,...(issues?[names,tenant]:[]),tenant,ids,type,type,from,from,to,to,...filter.bindings,...visible.bindings,q,q,q,q,(page-1)*size).all<LedgerRow>()).results;
  return Response.json({success:true,rows,total:rows[0]?.total??0,page},{headers});
 }catch{return reply("Stock ledger is not available yet",503);}
}
