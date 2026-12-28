import {data as responseData,Form,Link,useActionData,useLoaderData,useNavigation,useSearchParams,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {privateHeaders,viewConstitution,modifyConstitution,type ConstitutionEnv} from "../lib/ai-constitution.server";
import {useUiLanguage} from "../lib/use-ui-language";
import "../styles/ai-constitution.css";

export function headers(){return privateHeaders;}
export async function loader({request,context}:LoaderFunctionArgs){
 try{return responseData(await viewConstitution(context.cloudflare.env as ConstitutionEnv,request),{headers:privateHeaders});}
 catch(e){throw new Response("Private constitution unavailable",{status:e instanceof Response?e.status:503,headers:privateHeaders});}
}
export async function action({request,context}:ActionFunctionArgs){
 try{return responseData(await modifyConstitution(context.cloudflare.env as ConstitutionEnv,request),{headers:privateHeaders});}
 catch(e){const status=e instanceof Response?e.status:503;return responseData({success:false as const,status},{status,headers:privateHeaders});}
}
const tabs=[["rules","Active Rules"],["add","Add Rule"],["history","History"],["restore","Restore Default"],["api","API Access"]] as const;
export default function ConstitutionSettings(){
 const {current,history,selected,apiConfigured}=useLoaderData<typeof loader>(),{t}=useUiLanguage(),[params]=useSearchParams();
 const tab=tabs.find(([id])=>id===params.get("tab"))?.[0]||"rules";
 const result=useActionData<typeof action>(),busy=useNavigation().state!=="idle";
 const rev=current?.revision||0;
 const password=<label>{t("Current admin password")}<input name="password" type="password" required autoComplete="current-password" maxLength={256}/></label>;
 const expected=<input type="hidden" name="expected" value={rev}/>;
 return <section className="constitution-workspace">
  <header><h1>{t("AI & System Rules")}</h1><p>{t("Private owner-only constitution")}</p></header>
  <div className="constitution-layout"><nav aria-label={t("AI & System Rules")}>{tabs.filter(([id])=>current||id==="rules"||id==="api").map(([id,label])=><Link key={id} to={"?tab="+id} aria-current={tab===id?"page":undefined}>{t(label)}</Link>)}</nav>
   <div className="constitution-panel" aria-busy={busy}>
    {result&&<p role={result.success?"status":"alert"}>{t(result.success?"Rules saved and verified":result.status===409?"Revision changed. Reload and try again.":result.status===429?"Too many attempts":"Private rules request failed")}{result.success&&"revision" in result?" #"+result.revision:""}</p>}
    {!current&&tab!=="api"?<Form method="post"><fieldset disabled={busy}>
     <h2>{t("Import approved baseline")}</h2><p>{t("Paste the original approved policy privately. The source digest must match.")}</p>
     <input type="hidden" name="intent" value="import"/>{expected}
     <label>{t("Original approved constitution")}<textarea name="source" rows={12} required autoComplete="off" spellCheck={false}/></label>{password}
     <button type="submit">{t("Import and verify")}</button>
    </fieldset></Form>:tab==="rules"&&current?<><h2>{t("Active Rules")} <small>#{rev}</small></h2>
     {current.rules.map(rule=><article key={rule.id} className="constitution-rule">
      <h3>{rule.title} <small>{t(rule.required?"Required":rule.enabled?"ON":"OFF")}</small></h3>
      {rule.required?<details><summary>{t("Read approved baseline")}</summary><pre>{rule.body}</pre><p>{t("Required rules cannot be turned off or changed.")}</p></details>:
       <><Form method="post"><fieldset key={rev} disabled={busy}>{expected}<input type="hidden" name="intent" value="edit"/><input type="hidden" name="id" value={rule.id}/>
        <label>{t("Title")}<input name="title" defaultValue={rule.title} maxLength={140} required/></label>
        <label>{t("Rule text")}<textarea name="body" defaultValue={rule.body} rows={6} required/></label>{password}<button>{t("Save changes")}</button></fieldset></Form>
       <Form method="post"><fieldset disabled={busy}>{expected}<input type="hidden" name="intent" value="toggle"/><input type="hidden" name="id" value={rule.id}/><input type="hidden" name="enabled" value={rule.enabled?"off":"on"}/>{password}<button>{t(rule.enabled?"Turn OFF":"Turn ON")}</button></fieldset></Form></>}
     </article>)}</>:tab==="add"&&current?<Form method="post"><fieldset disabled={busy}><h2>{t("Add Rule")}</h2>{expected}<input type="hidden" name="intent" value="add"/>
     <label>{t("Title")}<input name="title" required maxLength={140}/></label><label>{t("Rule text")}<textarea name="body" rows={8} required/></label>{password}<button>{t("Add Rule")}</button></fieldset></Form>:
     tab==="history"&&current?<><h2>{t("History")}</h2><p>{t("Latest 50 immutable revisions")}</p>
      <ul>{history.map(h=><li key={h.revision}><Link to={"?tab=history&revision="+h.revision}>#{h.revision} · {t(h.operation)} · {h.created_at}</Link> · {t("Staff ID")}: {h.actor_staff_id}</li>)}</ul>
      {selected&&<article className="constitution-rule"><h3>#{selected.revision}</h3>{selected.rules.map(r=><details key={r.id}><summary>{r.title} · {t(r.required?"Required":r.enabled?"ON":"OFF")}</summary><pre>{r.body}</pre></details>)}</article>}
     </>:tab==="restore"&&current?<Form method="post"><fieldset disabled={busy}><h2>{t("Restore Default")}</h2>
      <p>{t("Restore creates a new revision from the verified original. History and other ERP data remain unchanged.")}</p>{expected}<input type="hidden" name="intent" value="restore"/>{password}<label className="constitution-confirm"><input type="checkbox" name="confirm" value="yes" required/>{t("I confirm restoring the constitution baseline")}</label><button>{t("Restore Default")}</button></fieldset></Form>:
      <><h2>{t("API Access")}</h2><p>{t("Read-only Bearer API")} <code>/api/ai-constitution</code></p><p>{t(apiConfigured?"API verifier configured":"API verifier not configured")}</p><p>{t("Store the token only in protected repository secrets. Configure the verifier hash, expiry and encryption key privately in the Worker. No token is shown here.")}</p></>}
   </div></div>
 </section>;
}
