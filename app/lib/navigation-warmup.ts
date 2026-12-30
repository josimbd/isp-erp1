// Only public, fingerprinted JavaScript emitted by the current route manifest.
// Route loader URLs and arbitrary links must never become prefetch requests.
export function preloadModulePath(href:string,origin:string){
  try{
    const url=new URL(href,origin);
    if(url.origin!==origin||url.username||url.password||url.search||url.hash||!/^\/assets\/[\w.$-]+-[\w-]{8,}\.js$/.test(url.pathname))return null;
    return url.href;
  }catch{return null;}
}
export function navigationIntentPath(href:string,origin:string,activePath:string){
  try{
    const url=new URL(href,origin);
    const path=decodeURIComponent(url.pathname);
    if(url.origin!==origin||url.username||url.password||path===activePath||/^\/(?:api|assets)(?:\/|$)/i.test(path)||/\.data(?:\/|$)/i.test(path)||path.includes("\\"))return null;
    return url.pathname;
  }catch{return null;}
}
