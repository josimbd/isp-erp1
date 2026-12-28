import type { LoaderFunctionArgs } from "react-router";
import {downloadLog} from "../lib/cloud-ip-log-download.server";
export async function loader(args:LoaderFunctionArgs){return downloadLog(args,new URL(args.request.url).searchParams.get("format")==="pdf"?"pdf":"print");}
