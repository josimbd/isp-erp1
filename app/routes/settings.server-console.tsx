import { data, useFetcher, useLoaderData, useLocation, type ActionFunctionArgs, type LoaderFunctionArgs } from "react-router";
import { ManagementWorkspace } from "../components/ManagementWorkspace";
import { consolePrivateHeaders, loadServerConsole, requireConsoleOwner, saveServerConsole, type ServerConsoleEnv } from "../lib/server-console.server";
import { useUiLanguage } from "../lib/use-ui-language";

const path="/settings/server-console";
export const headers=()=>consolePrivateHeaders;

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as ServerConsoleEnv;
  await requireConsoleOwner(env,request);
  try{return data(await loadServerConsole(env,request),{headers:consolePrivateHeaders});}
  catch{
    throw new Response("Console settings temporarily unavailable",{status:503,headers:consolePrivateHeaders});
  }
}

export async function action({context,request}:ActionFunctionArgs) {
  const env=context.cloudflare.env as ServerConsoleEnv;
  const actor=await requireConsoleOwner(env,request,true);
  try{
    if(request.headers.get("Content-Type")?.split(";",1)[0]?.trim()!=="application/x-www-form-urlencoded")
      return data({ok:false as const,status:415},{status:415,headers:consolePrivateHeaders});
    const reader=request.body?.getReader();
    let input="", size=0;
    const utf8=new TextDecoder("utf-8",{fatal:true});
    if(!reader)return data({ok:false as const,status:400},{status:400,headers:consolePrivateHeaders});
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>1024){await reader.cancel();return data({ok:false as const,status:413},{status:413,headers:consolePrivateHeaders});}
      input+=utf8.decode(value,{stream:true});
    }
    const fields=new URLSearchParams(input+utf8.decode());
    if(fields.size!==2||fields.getAll("origin").length!==1||fields.getAll("revision").length!==1)
      return data({ok:false as const,status:400},{status:400,headers:consolePrivateHeaders});
    const changed=await saveServerConsole(env,request,actor,fields.get("origin"),fields.get("revision"));
    return data({ok:true as const,changed},{headers:consolePrivateHeaders});
  }catch(error){
    const status=error instanceof Response?error.status:503;
    return data({ok:false as const,status},{status,headers:consolePrivateHeaders});
  }
}

export default function ServerConsolePage() {
  const config=useLoaderData<typeof loader>();
  const save=useFetcher<typeof action>();
  const {search}=useLocation();
  const {language}=useUiLanguage(),bn=language==="bn";
  const title=bn?"সার্ভার ওয়েব কনসোল (Cockpit)":"Server Web Console (Cockpit)";
  const active=new URLSearchParams(search).get("view")==="configuration"?"console-configuration":"console-overview";
  const icon=(d:string)=><svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5"><path d={d}/></svg>;
  const views=[
    {id:"console-overview",label:bn?"সারসংক্ষেপ":"Overview",to:path,icon:icon("M3 4h14v11H3z M6 7l3 2.5L6 12 M10 12h4"),
      status:config.origin?(bn?"ঠিকানা সেট করা":"Destination configured"):(bn?"ঠিকানা সেট করা হয়নি":"Not configured")},
    {id:"console-configuration",label:bn?"কনফিগারেশন":"Configuration",to:path+"?view=configuration",icon:icon("M3 5h5m3 0h6M3 10h9m3 0h2M3 15h3m3 0h8M8 3v4m4 1v4m-6 1v4")},
  ];
  const busy=save.state!=="idle";
  return <article className="server-console" data-section-key="server-web-console">
    <h1>{title}</h1>
    <ManagementWorkspace title={title} views={views} active={active}
      searchLabel={bn?"অংশ খুঁজুন":"Find a section"} emptyLabel={bn?"কোনো অংশ পাওয়া যায়নি":"No matching sections"} backLabel={bn?"বিভাগের তালিকা":"Back to sections"}>
      {active==="console-overview"?<>
        <h2>{views[0].label}</h2>
        <p>{bn?"কনসোল নতুন ট্যাবে খুলবে। Cloudflare Access ও Cockpit-এর নিজস্ব সাইন-ইন বহাল থাকবে। এই পেজ সংযোগ বা সাইন-ইন যাচাই করে না।":
          "The console opens in a new tab. Cloudflare Access and Cockpit keep their own sign-in controls. This page does not verify access or server health."}</p>
        {config.origin?<a className="server-console-launch" data-menu-key="open-server-console" href={config.origin} target="_blank" rel="noopener noreferrer">
          {bn?"নতুন ট্যাবে Cockpit খুলুন":"Open Cockpit in new tab"}
        </a>:<p role="status">{config.withdrawn?(bn?"আগের ঠিকানাটি এখন আর অনুমোদিত নয়।":"The saved destination is no longer approved."):
          (bn?"কনসোলের ঠিকানা সেট করা হয়নি।":"No console destination is configured.")}</p>}
      </>:<>
        <h2>{views[1].label}</h2>
        <p>{bn?"শুধু Cloudflare Access দিয়ে সুরক্ষিত এবং আগে যাচাই করা ঠিকানা অনুমোদন তালিকায় রাখুন।":"Only allowlist an existing destination after verifying that Cloudflare Access protects it."}</p>
        <save.Form method="post" key={config.revision} className="server-console-control" data-section-key="server-console-destination">
          <input name="revision" type="hidden" value={config.revision}/>
          <label htmlFor="console-origin">{bn?"অনুমোদিত HTTPS ঠিকানা":"Approved HTTPS destination"}</label>
          <select id="console-origin" name="origin" defaultValue={config.origin??""} disabled={busy}>
            <option value="">{bn?"কোনো ঠিকানা নয়":"No destination"}</option>
            {config.options.map(origin=><option key={origin} value={origin}>{origin}</option>)}
          </select>
          <button data-menu-key="save-server-console" disabled={busy||!config.options.length&&!config.withdrawn} type="submit">
            {busy?(bn?"সেভ হচ্ছে…":"Saving…"):(bn?"ঠিকানা সেভ করুন":"Save destination")}
          </button>
        </save.Form>
        {!config.options.length&&<p role="status">{bn?"রানটাইমে কোনো ঠিকানা অনুমোদিত নেই।":"No trusted runtime destinations are configured."}</p>}
        {!busy&&save.data&&(save.data.ok?
          <p role="status">{save.data.changed?(bn?"ঠিকানা সেভ হয়েছে।":"Destination saved."):(bn?"ঠিকানা অপরিবর্তিত।":"Destination unchanged.")}</p>:
          <p role="alert">{save.data.status===409?(bn?"সেটিং বদলেছে। পেজ রিফ্রেশ করুন।":"Settings changed. Reload the page."):
            (bn?"ঠিকানা সেভ হয়নি।":"Could not save the destination.")}</p>)}
      </>}
    </ManagementWorkspace>
  </article>;
}
