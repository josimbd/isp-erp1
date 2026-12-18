import {data,useFetcher,useLoaderData,useLocation,useRevalidator,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import type {FormEvent} from "react";
import type {AuthEnv} from "../lib/auth.server";
import {ManagementWorkspace} from "../components/ManagementWorkspace";
import {aiClientKinds,aiOperations,aiPresets} from "../lib/ai-operations-policy";
import {changeAISettings,loadAISettings,loadAISettingsAudit} from "../lib/ai-operations-settings.server";
import {consolePrivateHeaders,requireConsoleOwner} from "../lib/server-console.server";
import {readStorageRoutingJson} from "../lib/storage-routing-draft.server";
import type {CollectorAITaskEnv} from "../lib/collector-telemetry.server";
import {useUiLanguage} from "../lib/use-ui-language";

const path="/settings/ai-operations";
export const headers=()=>consolePrivateHeaders;
export async function loader({context,request}:LoaderFunctionArgs){
  const env=context.cloudflare.env as AuthEnv & CollectorAITaskEnv;
  await requireConsoleOwner(env,request);
  const includeAudit=new URL(request.url).searchParams.get("view")==="activity";
  const [cfg,audit]=await Promise.all([
    loadAISettings(env,includeAudit),includeAudit?loadAISettingsAudit(env):null,
  ]);
  return data({...cfg,audit},{headers:consolePrivateHeaders});
}
export async function action({context,request}:ActionFunctionArgs){
  const env=context.cloudflare.env as AuthEnv;
  const actor=await requireConsoleOwner(env,request,true);
  try{
    const changed=await changeAISettings(env,actor,await readStorageRoutingJson(request));
    return data({ok:true as const,changed},{headers:consolePrivateHeaders});
  }catch(error){
    const status=error instanceof Response?error.status:503;
    return data({ok:false as const,status},{status,headers:consolePrivateHeaders});
  }
}

export default function AIOperationsSettings(){
  const cfg=useLoaderData<typeof loader>(),save=useFetcher<typeof action>();
  const refresh=useRevalidator();
  const {search}=useLocation(),{t}=useUiLanguage();
  const title=t("AI & Access Management"),busy=save.state!=="idle";
  const views=[
    {id:"access",label:t("AI clients & permissions"),to:path},
    {id:"activity",label:t("Activity, Tasks & Audit"),to:path+"?view=activity"},
    {id:"controls",label:t("Emergency controls"),to:path+"?view=controls"},
  ];
  const view=new URLSearchParams(search).get("view");
  const active=view==="activity"||view==="controls"?view:"access";
  function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(busy)return;
    const values:Record<string,string|number>=Object.fromEntries(
      [...new FormData(e.currentTarget)].filter((v):v is [string,string]=>typeof v[1]==="string"));
    if(values.hours!==undefined)values.hours=Number(values.hours);
    save.submit({...values,revision:cfg.revision},{method:"POST",encType:"application/json"});
    e.currentTarget.reset();
  }
  const password=<label>{t("Current administrator password")} <input name="password" type="password" autoComplete="current-password" required maxLength={1024}/></label>;
  const digest=<label>{t("Client credential SHA-256 (not the raw token)")} <input name="credentialHash" type="password" autoComplete="new-password" required pattern="[0-9a-f]{64}" maxLength={64}/></label>;
  const lifetime=<label>{t("Credential lifetime in hours")} <input name="hours" type="number" defaultValue={24} min={1} max={720} required/></label>;
  const identifier="[a-zA-Z0-9][a-zA-Z0-9_\\-]{0,79}";
  const targets=<>
    <label>{t("Tenant ID")} <input name="tenant" defaultValue={cfg.tenant} pattern={identifier} required/></label>
    <label>{t("Enrolled server ID")} <input name="server" pattern={identifier} required/></label>
    <label>{t("Scoped account ID")} <input name="account" pattern={identifier} required/></label>
  </>;
  return <article className="server-console" data-section-key="ai-operations-settings">
    <h1>{title}</h1>
    <ManagementWorkspace title={title} views={views} active={active}
      searchLabel={t("Find an AI settings section")} emptyLabel={t("No matching sections")} backLabel={t("Back to AI settings")}>
      <p role="status">{t("Execution gateway not connected. These settings do not run operations or verify any live session.")}</p>
      {save.data&&(save.data.ok?
        <p role="status">{t(save.data.changed?"AI access policy saved.":"AI access policy unchanged.")}</p>:
        <p role="alert">{t(save.data.status===409?"Settings changed or a grant would be overwritten. Reload and review.":"AI settings request was rejected.")}</p>)}
      {active==="access"&&<>
        <h2>{views[0].label}</h2>
        <p>{t("Register only the SHA-256 digest of a unique high-entropy client token generated outside the browser. New clients receive no permissions.")}</p>
        <form onSubmit={submit} autoComplete="off"><fieldset className="server-console-control" disabled={busy}>
          <legend>{t("Register AI client")}</legend>
          <input type="hidden" name="op" value="register"/>
          <label>{t("Client name")} <input name="label" required maxLength={64}/></label>
          <label>{t("AI client type")} <select name="kind">{aiClientKinds.map(kind=><option key={kind} value={kind}>{kind}</option>)}</select></label>
          {digest}{lifetime}{password}<button type="submit">{t("Register client")}</button>
        </fieldset></form>
        {!cfg.clients.length&&<p>{t("No AI clients registered.")}</p>}
        {cfg.clients.map(c=><details key={c.id}>
          <summary>{c.label} · {c.kind} · {t(!c.active?"Revoked":c.expired?"Expired":"Registered")}</summary>
          <p>{t("Client ID")}: <code>{c.id}</code> · {t("Credential expiry")}: <time>{new Date(c.expiresAt).toISOString()}</time></p>
          {c.grants.length>0&&<ul>{c.grants.map(g=><li key={JSON.stringify([g.tenant,g.server,g.account,g.operation])}>
            {g.tenant} / {g.server} / {g.account}: {g.operation} · {t(g.mode==="approval_required"?"Approval required":g.mode==="automatic"?"Automatic":"Blocked")}
          </li>)}</ul>}
          {c.active&&<>
            <form onSubmit={submit}><fieldset className="server-console-control" disabled={busy}>
              <legend>{t("Set exact operation permission")}</legend>
              <input type="hidden" name="op" value="grant"/><input type="hidden" name="id" value={c.id}/>
              {targets}
              <label>{t("Operation")} <select name="operation">{Object.keys(aiOperations).map(op=><option key={op}>{op}</option>)}</select></label>
              <label>{t("Permission")} <select name="mode" defaultValue="approval_required">
                <option value="automatic">{t("Automatic")}</option><option value="approval_required">{t("Approval required")}</option><option value="blocked">{t("Blocked")}</option>
              </select></label>
              {password}<button type="submit">{t("Save permission")}</button>
            </fieldset></form>
            <form onSubmit={submit}><fieldset className="server-console-control" disabled={busy}>
              <legend>{t("Apply a scoped permission preset")}</legend>
              <input type="hidden" name="op" value="preset"/><input type="hidden" name="id" value={c.id}/>
              {targets}
              <label>{t("Permission preset")} <select name="preset">{Object.keys(aiPresets).map(p=><option key={p}>{p}</option>)}</select></label>
              {password}<button type="submit">{t("Apply preset")}</button>
            </fieldset></form>
            <form onSubmit={submit}><fieldset className="server-console-control" disabled={busy}>
              <legend>{t("Rotate client credential")}</legend>
              <input type="hidden" name="op" value="rotate"/><input type="hidden" name="id" value={c.id}/>
              {digest}{lifetime}{password}<button type="submit">{t("Rotate credential")}</button>
            </fieldset></form>
            <form onSubmit={submit}>
              <input type="hidden" name="op" value="revoke"/><input type="hidden" name="id" value={c.id}/>
              <button type="submit" disabled={busy}>{t("Revoke client")}</button>
            </form>
          </>}
        </details>)}
      </>}
      {active==="activity"&&<>
        <h2>{views[1].label}</h2>
        {!cfg.taskReport?<p>{t("Gateway task feed, live sessions, progress and usage: Unknown. No verified activity source is connected.")}</p>:<>
          <p>{t("Verified Oracle task snapshot")}: {cfg.taskReport.total}. <time>{new Date(cfg.taskReport.observed_at_ms).toISOString()}</time></p>
          <p>{t("Live sessions, completion percentages and usage are not provided by this snapshot.")}</p>
          {cfg.taskReport.items.length>0&&<ul aria-label={t("Recent Gateway tasks")}>
            {cfg.taskReport.items.map(task=><li key={task.task_ref}>
              <code>{task.task_ref}</code> · <code>{task.worker_ref}</code> · {task.kind} · {t(task.lease_expired?"Lease expired; outcome unknown":task.state)}
            </li>)}
          </ul>}
          {cfg.taskReport.next_offset!==null&&<p>{t("Showing the first 25 records only.")}</p>}
        </>}
        <button type="button" disabled={refresh.state!=="idle"} onClick={()=>void refresh.revalidate()}>{t("Refresh task snapshot")}</button>
        <details>
          <summary>{t("Oracle task report connection")}</summary>
          <p>{t(cfg.reportDisconnected?"ERP task report disconnected.":cfg.reportCredentialSaved?"Read credential saved. Refresh to verify the connection.":"No read credential saved through ERP.")}</p>
          {!cfg.reportRuntimeAllowed&&<p>{t("The deployment still has Oracle task reports disabled. Saving a credential does not activate the runtime.")}</p>}
          {!cfg.reportVaultReady&&<p>{t("The server credential vault is unavailable.")}</p>}
          <form onSubmit={submit} autoComplete="off"><fieldset className="server-console-control" disabled={busy||!cfg.reportVaultReady}>
            <legend>{t("Save read-only task report credential")}</legend>
            <input type="hidden" name="op" value="report_credential"/>
            <label>{t("Oracle receiver installation ID")} <input name="installation" pattern="[a-zA-Z0-9][a-zA-Z0-9_\\-]{0,63}" required maxLength={64}/></label>
            <label>{t("Dedicated read-only token")} <input name="readToken" type="password" autoComplete="new-password" pattern="[a-zA-Z0-9_\\-]{32,256}" required maxLength={256}/></label>
            {password}<button type="submit">{t("Save read credential")}</button>
          </fieldset></form>
          {!cfg.reportDisconnected&&<form onSubmit={submit}>
            <input type="hidden" name="op" value="report_disconnect"/>
            <button type="submit" disabled={busy}>{t("Disconnect task report")}</button>
          </form>}
        </details>
        <h3>{t("ERP permission change history")}</h3>
        {!cfg.audit?.length&&<p>{t("No recorded AI access changes.")}</p>}
        {cfg.audit?.map(event=><details key={event.id}>
          <summary><time>{event.at} UTC</time> · {event.action} · {t("Staff ID")} {event.operatorId}</summary>
          <p>{t("Subject")}: <code>{event.subject}</code></p>
          {event.previous.length>0&&<ul aria-label={t("Previous permissions")}>
            {event.previous.map((g,i)=><li key={i}>{g.tenant} / {g.server} / {g.account}: {g.operation} · {g.mode}</li>)}
          </ul>}
          {event.current.length>0&&<ul aria-label={t("Updated permissions")}>
            {event.current.map((g,i)=><li key={i}>{g.tenant} / {g.server} / {g.account}: {g.operation} · {g.mode}</li>)}
          </ul>}
        </details>)}
        <p><a href="/security-activity">{t("Open existing ERP security activity")}</a></p>
      </>}
      {active==="controls"&&<>
        <h2>{views[2].label}</h2>
        <p>{t(cfg.emergencyStopped?"AI operations stopped by policy.":"AI operations not stopped by policy; transport is not connected.")}</p>
        <form onSubmit={submit}>
          <input type="hidden" name="op" value={cfg.emergencyStopped?"resume":"stop"}/>
          {cfg.emergencyStopped&&password}
          <button type="submit" disabled={busy}>{t(cfg.emergencyStopped?"Clear emergency stop":"Emergency stop")}</button>
        </form>
        <p><a href="/settings/server-console">{t("Open human-only Cockpit access")}</a></p>
      </>}
    </ManagementWorkspace>
  </article>;
}
