import type {LoaderFunctionArgs} from "react-router";
import {reportHeaders} from "../lib/btrc-reporting.server";
import {loadAudit} from "../lib/monthly-compliance-audit-load.server";

// Resource route: the browser receives the attachment instead of an SSR document.
export async function loader(args:LoaderFunctionArgs){
 const format=new URL(args.request.url).searchParams.get("format");
 if(!format||!["csv","xlsx","pdf"].includes(format))throw new Response("Invalid export format",{status:400,headers:reportHeaders});
 const result=await loadAudit(args);
 if(!(result instanceof Response))throw new Response("Export unavailable",{status:503,headers:reportHeaders});
 return result;
}
