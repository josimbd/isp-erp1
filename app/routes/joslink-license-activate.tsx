import {useLoaderData,type LoaderFunctionArgs} from "react-router";
import {loader as statusLoader} from "./api.joslink-license";
import {JoslinkLicenseModal,type State} from "../components/JoslinkLicenseModal";
export async function loader(args:LoaderFunctionArgs){
 const result=await statusLoader(args);
 if(result.status===404||result.status===401||result.status===403)throw result;
 return result;
}
export default function JoslinkLicenseActivate(){return <JoslinkLicenseModal initial={useLoaderData<typeof loader>() as State}/>;}
