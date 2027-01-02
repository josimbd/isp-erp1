import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {readFieldTicketPhoto} from "../lib/field-tickets.server";
import {fieldBoard,fieldChange} from "../lib/field-dispatch.server";
const headers={"Cache-Control":"private, no-store"};
export async function loader({context,request}:LoaderFunctionArgs){if(new URL(request.url).searchParams.has("ticket_photo"))return readFieldTicketPhoto(context.cloudflare.env,request);return Response.json(await fieldBoard(context.cloudflare.env,request),{headers})}
export async function action({context,request}:ActionFunctionArgs){
 if(!request.headers.get("content-type")?.includes("application/json"))throw new Response("JSON required",{status:415});
 const data=await request.json();if(!data||typeof data!=="object"||Array.isArray(data))throw new Response("Invalid action",{status:400});
 return Response.json(await fieldChange(context.cloudflare.env,request,data as Record<string,unknown>),{headers});
}
