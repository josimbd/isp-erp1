import {data,useLoaderData,type LoaderFunctionArgs} from 'react-router';
import {cacheScope,type CacheEnv} from '../lib/cache-server/identity.server';
import {CacheWorkspace} from '../components/cache-management/workspace';
export async function loader({context,request}:LoaderFunctionArgs){const scope=await cacheScope(context.cloudflare.env as CacheEnv,request,'read');return data({canManage:scope.canManage},{headers:{'Cache-Control':'private, no-store'}});}
export default function CacheManagement(){return <CacheWorkspace mayManage={useLoaderData<typeof loader>().canManage}/>;}

export { OptionalModuleBoundary as ErrorBoundary } from "../components/OptionalModuleBoundary";
