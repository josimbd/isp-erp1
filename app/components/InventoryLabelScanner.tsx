import {Component,lazy,Suspense,useState,type ComponentType,type ReactNode} from "react";
import {deviceMac,onuIdentifier} from "../lib/device-barcode";
import type {InventoryLabelCaptureProps,InventoryScannerProps} from "../lib/inventory-label-contract";
import {useUiLanguage} from "../lib/use-ui-language";

// A missing optional module must not make POS or stock views unbuildable.
const modules=import.meta.glob<{default:ComponentType<InventoryLabelCaptureProps>}>("../../src/modules/inventory-pos/InventoryLabelCapture.tsx");
const Capture=lazy(async()=>{
 const load=modules["../../src/modules/inventory-pos/InventoryLabelCapture.tsx"];
 if(!load)throw Error("Inventory label capture unavailable");
 return load();
});
const barcode={deviceMac,onuIdentifier};

class ScannerBoundary extends Component<{fallback:ReactNode;children:ReactNode},{failed:boolean}>{
 state={failed:false};
 static getDerivedStateFromError(){return {failed:true}}
 render(){return this.state.failed?this.props.fallback:this.props.children}
}

function EnabledScanner(props:InventoryScannerProps){
 const [opened,setOpened]=useState(false),{language}=useUiLanguage(),bn=language==="bn";
 const close=()=>setOpened(false);
 return <div className="inventory-label-tools">
  {!opened?<button type="button" onClick={()=>setOpened(true)}>{props.camera?"Scan QR / Barcode":"Photo Auto-Fill"}</button>:
   <ScannerBoundary fallback={<><p role="status">{bn?"স্ক্যানার এখন ব্যবহার করা যাচ্ছে না। হাতে কোড লিখুন।":"Scanner temporarily unavailable. Enter the code manually."}</p><button type="button" onClick={close}>{bn?"বন্ধ করুন":"Close scanner"}</button></>}>
    <Suspense fallback={<p role="status">{bn?"স্ক্যানার লোড হচ্ছে…":"Loading scanner…"}</p>}>
     <Capture {...props} barcode={barcode} onClose={close}/>
    </Suspense>
   </ScannerBoundary>}
 </div>;
}
export function InventoryLabelScanner(props:InventoryScannerProps){
 return props.camera||props.photo?<EnabledScanner {...props}/>:null;
}
