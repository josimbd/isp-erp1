import {data,type LoaderFunctionArgs} from 'react-router';
import {cacheScope,type CacheEnv} from '../lib/cache-server/identity.server';
import {EnrollmentWorkspace} from '../components/cache-enrollment/EnrollmentWorkspace';
export async function loader({context,request}:LoaderFunctionArgs){await cacheScope(context.cloudflare.env as CacheEnv,request,'license');return data({authorized:true},{headers:{'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}});}
export default function CacheEnrollmentRoute(){return <EnrollmentWorkspace/>;}

export { OptionalModuleBoundary as ErrorBoundary } from "../components/OptionalModuleBoundary";
