import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import type { OpticalEnv } from "../lib/optical/optical-identity.server";
import {readTjPhoto,uploadTjPhoto} from "../lib/optical/optical-tj.server";
type Env=OpticalEnv&{CUSTOMER_DOCUMENTS?:R2Bucket};
export async function loader({context,request}:LoaderFunctionArgs){return readTjPhoto(context.cloudflare.env as Env,request);}
export async function action({context,request}:ActionFunctionArgs){const {opticalJson}=await import("../lib/optical/optical-identity.server");return opticalJson(await uploadTjPhoto(context.cloudflare.env as Env,request));}
