import { StudioTable } from "../components/StudioTable";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { useUiLanguage } from "../lib/use-ui-language";
import { Form, Link, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { readDailyBillingPreflight } from "../lib/daily-billing-preflight";

type Drilldown = "active" | "expired" | "today" | "three-day" | "vip";
type CandidateRow = {
  id: number; name: string; client_code: string | null; username: string | null;
  phone: string | null; expire_date: string | null; is_vip: number;
  package_name: string | null;
};
const labels: Record<Drilldown,string> = {
  active:"Active PPPoE subscribers", expired:"Expired (review first)",
  today:"Expire today", "three-day":"Expiry in three days", vip:"VIP exempt"
};
const isDrilldown = (s: string | null): s is Drilldown =>
  s!==null && Object.prototype.hasOwnProperty.call(labels,s);

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session)throw new Response("Authentication required",{status:401});
  const admin=session.role==="admin"||session.role==="super_admin";
  if(!admin&&!hasPermission(session,"billing.view"))
    throw new Response("Billing view permission required",{status:403});

  const preview=await readDailyBillingPreflight(env.DB,new Date());
  const url=new URL(request.url);
  const category=isDrilldown(url.searchParams.get("category"))?url.searchParams.get("category") as Drilldown:null;
  const canViewClients=admin||hasPermission(session,"customers.view");
  const q=(url.searchParams.get("q")||"").trim().slice(0,100);
  const requestedPage=Number(url.searchParams.get("page")||1);
  const page=Number.isSafeInteger(requestedPage)&&requestedPage>0?Math.min(requestedPage,100000):1;
  const limit=50;
  let clients:CandidateRow[]=[];
  let total=0;
  let currentPage=1;
  let totalPages=1;

  if(category&&canViewClients) {
    // Keep every drill-down predicate identical to the five summary counts.
    // All filters are server-side and only approved categories are accepted.
    const filters=[
      "c.archived_at IS NULL",
      "lower(trim(coalesce(c.status,'')))='active'",
      "lower(trim(coalesce(c.protocol_type,'')))='pppoe'",
    ];
    const args:(string|number)[]=[];
    if(category==="expired"){
      filters.push("coalesce(c.is_vip,0)=0","length(trim(coalesce(c.expire_date,'')))>=10",
        "substr(c.expire_date,1,10)<?");
      args.push(preview.date_dhaka);
    }else if(category==="today"){
      filters.push("coalesce(c.is_vip,0)=0","substr(coalesce(c.expire_date,''),1,10)=?");
      args.push(preview.date_dhaka);
    }else if(category==="three-day"){
      filters.push("coalesce(c.is_vip,0)=0","substr(coalesce(c.expire_date,''),1,10)=?");
      args.push(preview.expiry_warning_date);
    }else if(category==="vip"){
      filters.push("coalesce(c.is_vip,0)=1");
    }
    // Non-admin staff must be assigned the Branch/POP of the client's
    // actual MikroTik router. Unmapped customers never leak to other branches.
    if(!admin){
      filters.push(`EXISTS(
        SELECT 1 FROM erp_mikrotik_routers r
        JOIN staff_branch_scopes sc ON sc.staff_id=? AND sc.branch_id=r.branch_id
          AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id)
        WHERE r.id=coalesce(c.mikrotik_router_id,p.mikrotik_router_id)
          AND r.is_active=1
      )`);
      args.push(session.staffId);
    }
    if(q){
      filters.push("(c.name LIKE ? OR c.client_code LIKE ? OR c.username LIKE ? OR c.phone LIKE ?)");
      args.push(...Array(4).fill("%"+q+"%"));
    }
    const sqlWhere="WHERE "+filters.join(" AND ");
    const from="FROM customers c LEFT JOIN packages p ON p.id=c.package_id";
    const count=await env.DB.prepare(`SELECT COUNT(*) AS n ${from} ${sqlWhere}`)
      .bind(...args).first<{n:number}>();
    total=Number(count?.n||0);
    totalPages=Math.max(1,Math.ceil(total/limit));
    currentPage=Math.min(page,totalPages);
    const rows=await env.DB.prepare(`
      SELECT c.id,c.name,c.client_code,c.username,c.phone,c.expire_date,c.is_vip,p.name AS package_name
      ${from} ${sqlWhere}
      ORDER BY substr(coalesce(c.expire_date,''),1,10) ASC,c.id DESC LIMIT ? OFFSET ?`)
      .bind(...args,limit,(currentPage-1)*limit).all<CandidateRow>();
    clients=rows.results||[];
  }
  return {...preview,category,canViewClients,clients,total,page:currentPage,totalPages,q};
}

export default function DailyBillingOperations(){
  const { t } = useUiLanguage();
  const data=useLoaderData<typeof loader>();
  const cards=[
    {key:"active",label:"Active PPPoE subscribers",value:data.active_pppoe,bg:"#e6f1ff",fg:"#164e91"},
    {key:"expired",label:"Expired (review first)",value:data.expired_candidates,bg:"#fff1ef",fg:"#a62d35"},
    {key:"today",label:"Expire today",value:data.expiring_today,bg:"#fff6de",fg:"#8e6000"},
    {key:"three-day",label:"Expiry in three days",value:data.three_day_warning_candidates,bg:"#e6f7ed",fg:"#126443"},
    {key:"vip",label:"VIP exempt",value:data.exempt_vip,bg:"#eef2f7",fg:"#40516b"}
  ] as const;
  const pageLink=(page:number)=>{
    const qs=new URLSearchParams({category:data.category||"active",page:String(page)});
    if(data.q)qs.set("q",data.q);
    return "?"+qs.toString();
  };
  return <main style={{margin:"0 auto",maxWidth:1100,padding:"20px 16px",color:"#163252"}}>
    <Link to="/billing" style={{color:"#1167a0",fontSize:13}}>{t("← Billing")}</Link>
    <h1 style={{fontSize:25,margin:"12px 0 4px"}}>{t("Daily Billing & Expiry Preview")}</h1>
    <p style={{fontSize:13,color:"#52657e",margin:"0 0 18px"}}>
      Asia/Dhaka: {data.date_dhaka} · Scheduled daily preflight at 12:05 AM (UTC 18:05)
    </p>
    <section aria-label={t("Daily billing candidates")} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:12}}>
      {cards.map(card=><Link key={card.key} to={"?category="+card.key}
        aria-label={"View "+card.label+" client list"}
        aria-current={data.category===card.key?"page":undefined}
        style={{display:"block",textDecoration:"none",background:card.bg,color:card.fg,borderRadius:12,
          padding:16,border:data.category===card.key?"2px solid "+card.fg:"1px solid #d9e5ee",
          boxShadow:data.category===card.key?"0 0 0 2px #dce5f1":"none",
          cursor:"pointer",minHeight:107}}>
        <div style={{fontSize:13,fontWeight:700}}>{card.label}</div>
        <strong style={{display:"block",fontSize:30,marginTop:8}}>{card.value.toLocaleString("en-BD")}</strong>
        <span style={{display:"inline-block",marginTop:4,fontSize:11,fontWeight:650}}>{t("View clients →")}</span>
      </Link>)}
    </section>

    {data.category&&<section id="daily-billing-client-drilldown" aria-label={t("Filtered billing clients")}
      style={{marginTop:18,background:"#fff",border:"1px solid #dbe5f0",borderRadius:12,padding:16}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
        <div><h2 style={{fontSize:19,margin:0}}>{cards.find(c=>c.key===data.category)?.label}</h2>
          <p style={{margin:"4px 0",fontSize:12,color:"#63748a"}}>Read-only client details · {data.total} matching clients</p></div>
        <Link to="/billing/daily-operations" style={{color:"#164e91",fontSize:13}}>{t("Clear selection")}</Link>
      </div>
      {!data.canViewClients?<p role="alert" style={{color:"#a62d35",fontSize:13}}>
        {t("Customer view permission is required to open client-level billing details.")}
      </p>:<>
        <Form method="get" action="/billing/daily-operations"
          style={{display:"flex",flexWrap:"wrap",gap:9,margin:"12px 0"}}>
          <input type="hidden" name="category" value={data.category}/>
          <UnifiedSearchBar aria-label={t("Search selected clients")} name="q" defaultValue={data.q} maxLength={100} placeholder={t("Search name, Customer Code, PPPoE or phone")} />
        </Form>
        <div style={{overflowX:"auto"}}>
          <StudioTable tableId="t1" style={{width:"100%",minWidth:630,borderCollapse:"collapse",fontSize:13}}>
            <thead><tr style={{textAlign:"left",background:"#f1f5f9"}}>
              {["Client","Customer Code","PPPoE Username","Package","Expiry Date","VIP","Details"].map(h=>
                <th key={h} style={{padding:"10px",borderBottom:"1px solid #dbe5f0"}}>{h}</th>)}
            </tr></thead>
            <tbody>{data.clients.map(c=><tr key={c.id}>
              <td style={{padding:"10px",borderBottom:"1px solid #e9eef4"}}>{c.name}</td>
              <td style={{padding:"10px",borderBottom:"1px solid #e9eef4"}}>{c.client_code||"—"}</td>
              <td style={{padding:"10px",borderBottom:"1px solid #e9eef4"}}>{c.username||"—"}</td>
              <td style={{padding:"10px",borderBottom:"1px solid #e9eef4"}}>{c.package_name||"—"}</td>
              <td style={{padding:"10px",borderBottom:"1px solid #e9eef4"}}>{c.expire_date?String(c.expire_date).slice(0,10):"—"}</td>
              <td style={{padding:"10px",borderBottom:"1px solid #e9eef4"}}>{Number(c.is_vip)===1?"Yes":"No"}</td>
              <td style={{padding:"10px",borderBottom:"1px solid #e9eef4"}}>
                <Link to={"/customers/"+c.id} style={{color:"#1167a0",fontWeight:700}}>{t("View client")}</Link>
              </td>
            </tr>)}</tbody>
          </StudioTable>
          {data.clients.length===0&&<p role="status" style={{padding:12,color:"#64748b"}}>{t("No matching clients.")}</p>}
        </div>
        <nav aria-label={t("Filtered client pages")} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,marginTop:12,fontSize:13}}>
          <span>Page {data.page} of {data.totalPages} · {data.total} results</span>
          <span style={{display:"flex",gap:12}}>
            {data.page>1&&<Link to={pageLink(data.page-1)} style={{color:"#164e91"}}>{t("Previous")}</Link>}
            {data.page<data.totalPages&&<Link to={pageLink(data.page+1)} style={{color:"#164e91"}}>{t("Next")}</Link>}
          </span>
        </nav>
      </>}
    </section>}

    <section style={{marginTop:16,background:"#fff",border:"1px solid #dbe5f0",borderRadius:12,padding:16}}>
      <h2 style={{fontSize:17,margin:"0 0 8px"}}>{t("Safety controls")}</h2>
      <p style={{fontSize:13,margin:0,color:"#40516b"}}>
        Read-only preview. Expiring subscribers for the 3-day warning are calculated for {data.expiry_warning_date}.
        No customer is disabled, no SMS is sent, no invoice is generated and no BTRC, session,
        payment or audit history is deleted by this preflight.
      </p>
      <p style={{fontSize:13,margin:"10px 0 0",color:"#40516b"}}>
        {t("Existing five-minute invoice schedule, grace periods, VIP protections, payments and Router Agent commands are unchanged.")}
      </p>
    </section>
  </main>;
}
