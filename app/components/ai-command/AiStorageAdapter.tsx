import {Component,lazy,Suspense,type ReactNode,type ComponentType} from "react";
import {SmartFieldGuide} from "./SmartFieldGuide";
import type {AiStorageWorkspaceProps} from "../../lib/ai-storage-contract";

const views=import.meta.glob<{default:ComponentType<AiStorageWorkspaceProps>}>("../../../src/modules/ai-storage/StorageWorkspace.tsx");
const load=views["../../../src/modules/ai-storage/StorageWorkspace.tsx"];
export const storageViewAvailable=!!load;
const Workspace=lazy(async()=>{if(!load)throw Error("AI storage unavailable");return load();});
class StorageBoundary extends Component<{children:ReactNode;fallback:ReactNode},{failed:boolean}>{
 state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 render(){return this.state.failed?this.props.fallback:this.props.children;}
}
export default function AiStorageAdapter(props:Omit<AiStorageWorkspaceProps,"FieldGuide">){
 const bn=props.language==="bn";
 if(!storageViewAvailable)return null;
 return <StorageBoundary fallback={<section className="ai-card" role="status">{bn?"স্টোরেজ এখন পাওয়া যাচ্ছে না। অন্য AI মেনু ব্যবহার করুন।":"Storage is temporarily unavailable. Other AI tabs remain available."}</section>}>
  <Suspense fallback={<p role="status">{bn?"স্টোরেজ সেটিংস লোড হচ্ছে…":"Loading storage settings…"}</p>}>
   <Workspace {...props} FieldGuide={SmartFieldGuide}/>
  </Suspense>
 </StorageBoundary>;
}
