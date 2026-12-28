import type {LoaderFunctionArgs} from "react-router";
import {loader as dis} from "./btrc-dis-report";
import {loader as upstream} from "./btrc-upstream-report";
import {loader as traffic} from "./btrc-traffic-graph";

// Resource route only. The existing loaders own authentication, scope, filters,
// calculation and export permissions; no duplicate report queries.
export async function loader(args:LoaderFunctionArgs){
 const url=new URL(args.request.url),report=url.searchParams.get("report"),format=url.searchParams.get("format");
 if(!["csv","pdf","json"].includes(format||"")||format==="json"&&report!=="dis")throw new Response("Invalid export format",{status:400,headers:{"Cache-Control":"private, no-store"}});
 const handlers={dis,upstream,traffic};
 if(!report||!Object.hasOwn(handlers,report))throw new Response("Unknown BTRC report",{status:404,headers:{"Cache-Control":"private, no-store"}});
 const result=await handlers[report as keyof typeof handlers](args);
 if(!(result instanceof Response))throw new Response("Export unavailable",{status:503,headers:{"Cache-Control":"private, no-store"}});
 return result;
}
