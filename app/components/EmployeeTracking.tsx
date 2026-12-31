import {Component,lazy,Suspense,type ComponentType,type ReactNode} from "react";
import {UnifiedSearchBar} from "./UnifiedSearchBar";
import {useUiLanguage} from "../lib/use-ui-language";
import type {EmployeeTrackingProps} from "../lib/hrm-tracking-contract";

const views=import.meta.glob<{default:ComponentType<EmployeeTrackingProps>}>("../../src/modules/hrm-employee-tracking/EmployeeTracking.tsx");
const load=views["../../src/modules/hrm-employee-tracking/EmployeeTracking.tsx"];
export const trackingUiAvailable=!!load;
const Tracking=lazy(async()=>{if(!load)throw Error("Employee tracking unavailable");return load();});
class TrackingBoundary extends Component<{children:ReactNode;fallback:ReactNode},{failed:boolean}>{
 state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 render(){return this.state.failed?this.props.fallback:this.props.children;}
}
export default function EmployeeTracking({onUnavailable}:{onUnavailable:()=>void}){
 const {language}=useUiLanguage(),bn=language==="bn";
 if(!trackingUiAvailable)return null;
 return <TrackingBoundary fallback={<p role="status">{bn?"কর্মীদের উপস্থিতি-ভিত্তিক ট্র্যাকিং এখন অনুপলব্ধ। অন্যান্য উপস্থিতি রিপোর্ট ব্যবহার করুন।":"Employee tracking is temporarily unavailable. Other attendance reports remain available."}</p>}>
  <Suspense fallback={<p role="status">{bn?"উপস্থিতির তথ্য লোড হচ্ছে…":"Loading attendance tracking…"}</p>}>
   <Tracking Search={UnifiedSearchBar} onUnavailable={onUnavailable}/>
  </Suspense>
 </TrackingBoundary>;
}
