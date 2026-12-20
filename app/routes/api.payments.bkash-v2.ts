import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {handleBkashV2Request} from "../lib/bkash-v2.server";
import type {V2Env} from "../lib/bkash-v2-token.server";
export const loader=({request,context}:LoaderFunctionArgs)=>handleBkashV2Request(context.cloudflare.env as V2Env,request);
export const action=({request,context}:ActionFunctionArgs)=>handleBkashV2Request(context.cloudflare.env as V2Env,request);
