import type {LoaderFunctionArgs} from "react-router";
import {logContext,readLogRows,noStore} from "./cloud-ip-log.server";
import {brandedPdfReport} from "./btrc-reporting.server";
import {EXPORT_LIMIT,logCsv,LOG_HEADERS,rowCells} from "./cloud-ip-log-query";
import {logXlsx,logPrintHtml} from "./cloud-ip-log-export";
export async function downloadLog(args:LoaderFunctionArgs,format:"csv"|"xlsx"|"print"|"pdf"){
  const ctx=await logContext(args,true);
  if(!ctx.filters.start)throw new Response("Select a bounded time range.",{status:400,headers:noStore});
  let rows;
  try{rows=await readLogRows(ctx,EXPORT_LIMIT+1,0);}catch{throw new Response("Log source unavailable",{status:503,headers:noStore});}
  if(rows.length>EXPORT_LIMIT)throw new Response("More than 1,000 records. Narrow your time range or filters; no partial export was generated.",{status:422,headers:noStore});
  const pdf=format==="pdf"?await brandedPdfReport(ctx.env,LOG_HEADERS,rows.map(rowCells),"BTRC-IP-Log","BTRC IP Log "+ctx.filters.from+" to "+ctx.filters.to+" (Asia/Dhaka) · "+ctx.filters.source):null;
  let body:string|ArrayBuffer;
  try{body=format==="xlsx"?logXlsx(rows).buffer as ArrayBuffer:format==="print"?logPrintHtml(rows,ctx.filters.from,ctx.filters.to,ctx.filters.source):logCsv(rows);}
  catch{throw new Response("Report generation failed",{status:503,headers:noStore});}
  try{
    const audit=await ctx.env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(ctx.session.staffId,"report.export","reports","cloud_ip_log",String(rows.length),JSON.stringify({format,source:ctx.filters.source,rows:rows.length,from:ctx.filters.start,to:ctx.filters.end})).run();
    if(!audit.success)throw Error("audit");
  }catch{throw new Response("Export audit unavailable",{status:503,headers:noStore});}
  if(pdf)return pdf;
  if(format==="print")return new Response(body,{headers:{...noStore,"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"}});
  return new Response(body,{headers:{...noStore,"Content-Type":format==="xlsx"?"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="JupiterBD-IP-Log-Report.'+format+'"'}});
}
