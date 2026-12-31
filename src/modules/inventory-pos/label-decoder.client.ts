import type {InventoryBarcodeReader,InventoryLabel} from "../../../app/lib/inventory-label-contract";
type ScanResult={rawValue:string};
export function inventoryDetector(){
 const Detector=(globalThis as typeof globalThis&{BarcodeDetector?:new()=>{detect:(source:ImageBitmapSource)=>Promise<ScanResult[]>}}).BarcodeDetector;
 return Detector?new Detector():null;
}
/** Native scanner where available; a bundled, lazy-loaded ZXing decoder
 * handles mobile browsers that do not expose BarcodeDetector. Frames stay
 * entirely on the device. Do not request the camera until the user taps Start. */
export async function inventoryScanner(){
 let native:ReturnType<typeof inventoryDetector>=null;
 try{native=inventoryDetector();}catch{/* unsupported native implementation */}
 if(native)return {detect:(source:HTMLVideoElement|HTMLCanvasElement)=>native!.detect(source)};
 const z=await import("@zxing/library");
 const decoder=new z.MultiFormatReader();
 decoder.setHints(new Map([[z.DecodeHintType.POSSIBLE_FORMATS,[z.BarcodeFormat.QR_CODE,z.BarcodeFormat.CODE_128,z.BarcodeFormat.CODE_39,z.BarcodeFormat.EAN_13,z.BarcodeFormat.EAN_8,z.BarcodeFormat.UPC_A,z.BarcodeFormat.UPC_E,z.BarcodeFormat.DATA_MATRIX,z.BarcodeFormat.ITF]]]));
 const canvas=document.createElement("canvas"),ctx=canvas.getContext("2d",{willReadFrequently:true});
 if(!ctx)throw Error("Barcode decoder unavailable");
 return {async detect(source:HTMLVideoElement|HTMLCanvasElement):Promise<ScanResult[]>{
   const w="videoWidth" in source?source.videoWidth:source.width,h="videoHeight" in source?source.videoHeight:source.height;
   if(!w||!h)return [];
   const scale=Math.min(1,1280/Math.max(w,h));
   canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
   ctx.drawImage(source,0,0,canvas.width,canvas.height);
   const rgba=ctx.getImageData(0,0,canvas.width,canvas.height).data,gray=new Uint8ClampedArray(canvas.width*canvas.height);
   for(let i=0,j=0;j<gray.length;i+=4,j++)gray[j]=(rgba[i]+2*rgba[i+1]+rgba[i+2])>>2;
   try{return [{rawValue:decoder.decodeWithState(new z.BinaryBitmap(new z.HybridBinarizer(new z.RGBLuminanceSource(gray,canvas.width,canvas.height)))).getText()}];}
   catch{return [];}
 }};
}
export function createInventoryLabelReader({deviceMac,onuIdentifier}:InventoryBarcodeReader){
 function parseInventoryLabel(raw:string,confidence=100):InventoryLabel{
  if(!Number.isFinite(confidence)||confidence<70||raw.length>4096)return {};
  const seen=new Map<"serial"|"mac"|"model",Set<string>>();
  for(const line of raw.normalize("NFC").split(/[\r\n;|]+/)){
    const label=/^\s*(S\/N|SN|SERIAL(?:\s+(?:NUMBER|NO\.?))?|MAC(?:\s+ADDRESS)?|MODEL(?:\s+(?:NUMBER|NO\.?))?)\s*[:：=]\s*(.*?)\s*$/i.exec(line);
    if(!label)continue;
    const key=/^MAC/i.test(label[1])?"mac":/^MODEL/i.test(label[1])?"model":"serial",value=label[2];
    const checked=key==="mac"?(/^(?:[\da-f]{12}|(?:[\da-f]{2}:){5}[\da-f]{2}|(?:[\da-f]{2}-){5}[\da-f]{2})$/i.test(value)?deviceMac(value):""):
      key==="serial"?(/^[a-z0-9][a-z0-9._-]{5,63}$/i.test(value)?onuIdentifier("SN:"+value)?.value:""):(/^[a-z0-9][a-z0-9 ._()+-]{0,63}$/i.test(value)?value:"");
    if(!checked)continue;
    const values=seen.get(key)??new Set<string>();values.add(checked);seen.set(key,values);
  }
  const parsed:InventoryLabel={};
  for(const [key,values] of seen)if(values.size===1)parsed[key]=[...values][0];
  return parsed;
 }
 async function readInventorySticker(file:File,signal:AbortSignal):Promise<InventoryLabel>{
  if(signal.aborted||!/^image\/(jpeg|png|webp)$/.test(file.type)||file.size<1||file.size>8*1024*1024)return {};
  const bitmap=await createImageBitmap(file).catch(()=>null);
  if(!bitmap)return {};
  try{
    if(signal.aborted||bitmap.width*bitmap.height>24_000_000)return {};
    const canvas=document.createElement("canvas"),scale=Math.min(1,2200/Math.max(bitmap.width,bitmap.height));
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const ctx=canvas.getContext("2d");if(!ctx)return {};
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    let decoded:InventoryLabel={};
    try{
      const result=await (await inventoryScanner()).detect(canvas);
      if(result?.length===1&&result[0].rawValue.length<=280)decoded={...parseInventoryLabel(result[0].rawValue),code:result[0].rawValue};
    }catch{/* Text OCR remains available independently. */}
    if(signal.aborted)return {};
    if(decoded.serial&&decoded.mac&&decoded.model)return decoded;
    const {createWorker}=await import("tesseract.js");
    if(signal.aborted)return {};
    const worker=await createWorker("eng",1,{workerPath:"/ocr/worker.min.js",langPath:"/ocr",corePath:"/ocr",workerBlobURL:false}).catch(()=>null);
    if(!worker)return decoded;
    let cleanup:Promise<unknown>|undefined;
    const stop=()=>cleanup??=worker.terminate().catch(()=>undefined);
    try{
      if(signal.aborted)return {};
      const text=await new Promise<InventoryLabel>((resolve)=>{
        const cancel=()=>{void stop();resolve({});};
        signal.addEventListener("abort",cancel,{once:true});
        if(signal.aborted){signal.removeEventListener("abort",cancel);cancel();return;}
        void worker.recognize(canvas).then(result=>resolve(parseInventoryLabel(result.data.text,result.data.confidence)),()=>resolve({})).finally(()=>signal.removeEventListener("abort",cancel));
      });
      if(signal.aborted)return {};
      const merged={...text,...decoded};
      for(const key of ["serial","mac","model"] as const)if(decoded[key]&&text[key]&&decoded[key]!==text[key])delete merged[key];
      return merged;
    }finally{await stop();}
  }finally{bitmap.close();}
 }

 return {parseInventoryLabel,readInventorySticker};
}
