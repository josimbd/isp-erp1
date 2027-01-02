import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {handlePaybillHost,type PaybillHostEnv} from "../lib/joslink-paybill-host.server";

/** bKash PayBill calls to one of the JOSLink owner's billers. "shared" finds
 * the ISP by client code; an ISP account ID is that ISP's separate biller.
 * Each call is checked and passed on, signed, to the ISP's own receiver. */
export function loader(_:LoaderFunctionArgs){
 return Response.json({ErrorCode:"406",ErrorMsg:"POST required"},{status:405,headers:{Allow:"POST","Cache-Control":"private, no-store"}});
}
export async function action({request,context,params}:ActionFunctionArgs){
 return handlePaybillHost(context.cloudflare.env as PaybillHostEnv,request,params.biller,params.op);
}
