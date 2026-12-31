import {data,type LoaderFunctionArgs} from 'react-router';
import {cacheScope,type CacheEnv} from '../lib/cache-server/identity.server';
import {CacheWorkspace} from '../components/cache-management/workspace';
export async function loader({context,request}:LoaderFunctionArgs){await cacheScope(context.cloudflare.env as CacheEnv,request,'manage');return data({canManage:true},{headers:{'Cache-Control':'private, no-store'}});}
export default function CacheSettings(){return <CacheWorkspace configureOnly/>;}

export { OptionalModuleBoundary as ErrorBoundary } from "../components/OptionalModuleBoundary";
