import {btrcCurrentSubscriberSelect} from "./permanent-discount.server";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "./auth.server";
import {customerReportScope,csvReport,brandedPdfReport,reportHeaders} from "./btrc-reporting.server";
import {headers,csvCell,readFilters,validDate,validMonth,whereFor,baseSql,toRow} from "./btrc-client-report-data";

// This loader is mounted as a React Router resource route (no UI component) so
// browsers receive the CSV response directly instead of a rendered HTML page.
export async function downloadBtrcClientCsv({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const session=await getStaffSession(env,request,false,{throwOnError:true})
  .catch(() => { throw new Response("Session verification temporarily unavailable", {status:503,headers:{"Cache-Control":"no-store"}}); });
 if(!session)throw new Response("Unauthorized",{status:401});
 if(!hasPermission(session,"btrc.dis.view")||!hasPermission(session,"btrc.dis.export"))throw new Response("Forbidden",{status:403});
 const f=readFilters(new URL(request.url));
 if(!validDate(f.from)||!validDate(f.to)||!validMonth(f.month)||(f.from&&f.to&&f.from>f.to))throw new Response("Invalid date filter",{status:400});
 const scope=await customerReportScope(env,session),filters=whereFor(f),sql=filters.sql+" AND "+scope.sql,values=[...filters.values,...scope.values];
 const format=new URL(request.url).searchParams.get("format")||"csv";
 if(!["csv","pdf"].includes(format))throw new Response("Invalid export format",{status:400,headers:reportHeaders});
 const rows:unknown[][]=[],batchSize=250,maxRows=format==="pdf"?2000:10000;
 for(let offset=0;offset<=maxRows;offset+=batchSize){
  const batch=await env.DB.prepare((await btrcCurrentSubscriberSelect(env.DB))+baseSql+sql+" ORDER BY c.id DESC LIMIT ? OFFSET ?").bind(...values,Math.min(batchSize,maxRows+1-offset),offset).all<any>();
  const records=batch.results||[];
  rows.push(...records.map(toRow));
  if(rows.length>maxRows)throw new Response("Narrow filters; no partial export generated",{status:422,headers:reportHeaders});
  if(records.length<batchSize)break;
 }
 const warning=scope.netTariff?"":"Net tariff not certified; VAT-exclusive selling price is unavailable.";
 const response=format==="csv"?csvReport(headers,rows,"BTRC-Downstream"):await brandedPdfReport(env,headers,rows,"BTRC-Downstream","BTRC Downstream Report"+(warning?" | "+warning:""));
 response.headers.set("X-BTRC-Net-Tariff",scope.netTariff?"verified":"unverified");
 const audit=await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,"btrc.downstream.export","btrc","downstream_report",String(rows.length),JSON.stringify({format,rows:rows.length,net_tariff_verified:!!scope.netTariff,warning})).run();
 if(!audit.success)throw new Response("Report export audit unavailable",{status:503,headers:reportHeaders});
 return response;
}
