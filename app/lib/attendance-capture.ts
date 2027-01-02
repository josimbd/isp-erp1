// A real user click initiates a fresh camera permission request and one frame capture.
// No background camera, stored browser selfie or separate Open Camera / Capture buttons.
async function captureFreshSelfie(t:(text:string)=>string):Promise<{blob:Blob;capturedAt:number}>{
 if(!navigator.mediaDevices?.getUserMedia)throw Error(t("Front camera is unavailable on this device."));
 let stream:MediaStream|null=null;
 const video=document.createElement("video");
 video.muted=true;video.playsInline=true;video.autoplay=true;
 try{
  stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:"user",width:{ideal:720},height:{ideal:720}},audio:false});
  video.srcObject=stream;
  await video.play();
  for(let n=0;n<20&&(!video.videoWidth||!video.videoHeight);n++){
   await new Promise<void>(resolve=>setTimeout(resolve,100));
  }
  if(!video.videoWidth||!video.videoHeight)throw Error(t("Front camera is not ready; please try again."));
  await new Promise<void>(resolve=>setTimeout(resolve,250));
  const canvas=document.createElement("canvas"),scale=Math.min(1,640/video.videoWidth);
  canvas.width=Math.max(1,Math.floor(video.videoWidth*scale));
  canvas.height=Math.max(1,Math.floor(video.videoHeight*scale));
  const context=canvas.getContext("2d");
  if(!context)throw Error(t("Camera capture is unavailable."));
  context.drawImage(video,0,0,canvas.width,canvas.height);
  const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(Error(t("Could not take a selfie."))),"image/jpeg",0.75));
  if(blob.size<1000||blob.size>650000)throw Error(t("Selfie image must be a valid JPEG between 1 KB and 650 KB. Please try again."));
  return {blob,capturedAt:Date.now()};
 }finally{
  stream?.getTracks().forEach(track=>track.stop());
  video.pause();video.srcObject=null;
 }
}
function currentPosition(t:(text:string)=>string):Promise<GeolocationPosition>{
 return new Promise((resolve,reject)=>{
  if(!navigator.geolocation){reject(Error(t("Mobile GPS is unavailable.")));return;}
  navigator.geolocation.getCurrentPosition(resolve,error=>{
   if(error.code===error.PERMISSION_DENIED){reject(error);return;}
   navigator.geolocation.getCurrentPosition(resolve,reject,{enableHighAccuracy:false,maximumAge:60000,timeout:20000});
  },{enableHighAccuracy:true,maximumAge:0,timeout:15000});
 });
}
/** One punch request with fresh selfie and GPS evidence, for a signed-in employee or a kiosk. */
export async function punchForm(punch:string,t:(text:string)=>string){
 const {blob,capturedAt}=await captureFreshSelfie(t),fix=await currentPosition(t),body=new FormData();
 body.set("punch_type",punch);body.set("latitude",String(fix.coords.latitude));body.set("longitude",String(fix.coords.longitude));
 body.set("accuracy",String(fix.coords.accuracy));body.set("position_timestamp",String(fix.timestamp));
 body.set("selfie_captured_at",String(capturedAt));body.set("selfie",new File([blob],"attendance-selfie.jpg",{type:"image/jpeg"}));
 return body;
}
