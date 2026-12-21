import {useEffect,useRef,useState} from "react";
import {inventoryScanner,parseInventoryLabel,readInventorySticker,type InventoryLabel} from "../lib/inventory-label.client";

export function InventoryLabelScanner({camera,photo,onApply}:{camera:boolean;photo:boolean;onApply:(label:InventoryLabel)=>void}){
 const video=useRef<HTMLVideoElement>(null),file=useRef<HTMLInputElement>(null),capture=useRef<HTMLInputElement>(null);
 const stream=useRef<MediaStream|null>(null),loop=useRef<number>(0),lease=useRef(0),work=useRef<AbortController|null>(null);
 const [opened,open]=useState(false),[status,setStatus]=useState(""),[results,setResults]=useState<InventoryLabel[]>([]);
 const close=()=>{++lease.current;clearTimeout(loop.current);stream.current?.getTracks().forEach(t=>t.stop());stream.current=null;work.current?.abort();};
 useEffect(()=>{if(!opened)return;return close;},[opened,camera,photo]);
 const add=(result:InventoryLabel)=>{if(!Object.keys(result).length)return;setResults(prev=>prev.some(r=>JSON.stringify(r)===JSON.stringify(result))?prev:[result,...prev].slice(0,20));};
 async function start(){
   close(); const current=lease.current;
   try{
     if(!navigator.mediaDevices?.getUserMedia){setStatus("Camera access is unavailable. Enter the code manually or use a label photo if enabled.");return;}
     const detector=await inventoryScanner();
     if(current!==lease.current)return;
     const cameraFeed=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"}},audio:false});
     if(current!==lease.current||!video.current){cameraFeed.getTracks().forEach(t=>t.stop());return;}
     stream.current=cameraFeed;video.current.srcObject=cameraFeed;
     await video.current.play();
     if(current!==lease.current)return;
     setStatus("Point the camera at a label. Tap a result to use it.");
     const tick=async()=>{
       if(current!==lease.current||!video.current)return;
       try{
         const codes=await detector.detect(video.current);
         if(current!==lease.current)return;
         for(const {rawValue} of codes)if(rawValue&&rawValue.length<=280&&!/[\u0000-\u001F]/.test(rawValue)){
           add({...parseInventoryLabel(rawValue),code:rawValue});
         }
       }catch{/* Frames can be unavailable while the camera adjusts. */}
       if(current===lease.current)loop.current=window.setTimeout(tick,350);
     };
     void tick();
   }catch{if(current===lease.current){close();setStatus("Could not start the camera. Check permission or enter the code manually.");}}
 }
 async function inspect(image:File){
   work.current?.abort();const controller=new AbortController();work.current=controller;
   setStatus("Reading label on this device…");
   try{
     const result=await readInventorySticker(image,controller.signal);
     if(!controller.signal.aborted){add(result);setStatus(Object.keys(result).length?"Review the result before using it.":"No readable label found. Try a sharper photo or enter it manually.");}
   }catch{if(!controller.signal.aborted)setStatus("Could not read the label. Enter it manually.");}
 }
 if(!camera&&!photo)return null;
 return <div className="inventory-label-tools">
   {!opened&&<button type="button" onClick={()=>open(true)}>{camera?"Scan QR / Barcode":"Photo Auto-Fill"}</button>}
   {opened&&<section aria-label="Inventory label capture">
     {camera&&<><video ref={video} playsInline muted aria-label="Barcode camera"/><button type="button" onClick={()=>void start()}>Start scan</button></>}
     {photo&&<><input ref={capture} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" hidden onChange={e=>{const image=e.currentTarget.files?.[0];e.currentTarget.value="";if(image)void inspect(image);}}/><button type="button" onClick={()=>capture.current?.click()}>Take photo</button><input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={e=>{const image=e.currentTarget.files?.[0];e.currentTarget.value="";if(image)void inspect(image);}}/><button type="button" onClick={()=>file.current?.click()}>Upload sticker</button></>}
     <button type="button" onClick={()=>{close();open(false);setResults([]);setStatus("");}}>Close scanner</button>
     {status&&<p role="status">{status}</p>}
     {!!results.length&&<ul>{results.map((result,i)=><li key={i}><button type="button" onClick={()=>onApply(result)}>{[result.serial,result.mac,result.model,result.code].filter(Boolean).join(" · ")}</button></li>)}</ul>}
   </section>}
 </div>;
}
