// Only public, fingerprinted JavaScript emitted by the current route manifest.
// Route loader URLs and arbitrary links must never become prefetch requests.
export function preloadModulePath(href:string,origin:string){
  try{
    const url=new URL(href,origin);
    if(url.origin!==origin||url.search||url.hash||!/^\/assets\/[\w.$-]+-[\w-]{8,}\.js$/.test(url.pathname))return null;
    return url.href;
  }catch{return null;}
}
export function navigationIntentPath(href:string,origin:string,activePath:string){
  try{
    const url=new URL(href,origin);
    if(url.origin!==origin||url.pathname===activePath||url.pathname.startsWith("/api/")||url.pathname.startsWith("/assets/")||url.pathname.endsWith(".data"))return null;
    return url.pathname;
  }catch{return null;}
}
