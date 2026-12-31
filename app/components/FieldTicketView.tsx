import {Form,useActionData,useNavigation} from "react-router";
import type {fieldTicketBoard} from "../lib/field-tickets.server";
import {fieldTicketHref,fieldTicketHistoryHref} from "../lib/field-ticket-links";
import {useUiLanguage} from "../lib/use-ui-language";
import type {action} from "../routes/field-tasks";

export default function FieldTicketView({board}:{board:Awaited<ReturnType<typeof fieldTicketBoard>>}){
 const {language}=useUiLanguage(),bn=language==="bn",t=(en:string,bangla:string)=>bn?bangla:en;
 const result=useActionData<typeof action>(),busy=useNavigation().state!=="idle";
 const pageLink=(page:number)=>(board.view==="ticket-history"?fieldTicketHistoryHref:fieldTicketHref)+"&page="+page;
 return <main className="support-workspace field-ticket-view"><style>{`
 .field-ticket-view{color:var(--text);max-width:100%;min-width:0}.field-ticket-nav{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 12px}
 .field-ticket-card{padding:clamp(12px,3vw,18px);background:var(--surface);border:1px solid var(--border);border-radius:12px;display:grid;gap:8px;min-width:0;overflow-wrap:anywhere}
 .field-ticket-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:12px}
 .field-ticket-card h2,.field-ticket-card p{margin:0}.field-ticket-card h2{font-size:1rem;line-height:1.4}
 .field-ticket-card dl{display:grid;gap:5px;margin:0}.field-ticket-card dl>div{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2fr);gap:8px}.field-ticket-card dd{margin:0}
 .field-ticket-card a,.field-ticket-card button{display:inline-flex;align-items:center;justify-content:center;min-height:44px;border-radius:8px;padding:8px 12px}
 .field-ticket-card a{border:1px solid var(--border);color:var(--text);background:var(--surface)}
 .field-ticket-card button{background:var(--color-primary);color:var(--color-on-primary,white);border:0;font-weight:650}.field-ticket-card button:disabled{opacity:.6}
 .field-ticket-card form,.field-ticket-card label{display:grid;gap:6px;min-width:0}.field-ticket-card textarea,.field-ticket-card input{max-width:100%;width:100%;box-sizing:border-box}
 .field-ticket-card textarea{background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:6px;padding:10px}
 `}</style>
 <h1>{board.view==="ticket-history"?t("Resolution history","সমাধানের ইতিহাস"):t("My assigned tickets","আমার নির্ধারিত টিকিট")}</h1>
 <nav className="field-ticket-nav"><a href="/field/tasks">{t("Field dispatch","ফিল্ড ডিসপ্যাচ")}</a>{board.view==="ticket-history"?<a href={fieldTicketHref}>{t("My assigned tickets","আমার নির্ধারিত টিকিট")}</a>:board.canManage&&<a href={fieldTicketHistoryHref}>{t("Resolution history","সমাধানের ইতিহাস")}</a>}</nav>
 {result?.message&&<p role="status">{result.message==="Ticket resolved"?t("Ticket resolved","টিকিট সমাধান করা হয়েছে"):result.message}</p>}
 <div className="field-ticket-grid">
 {board.view==="ticket-history"?board.rows.map(row=><article className="field-ticket-card" key={row.id}>
 <h2>{row.ticket_number} · {row.customer_name}</h2><p>{row.staff_name} · {row.created_at}</p><p style={{whiteSpace:"pre-wrap"}}>{row.note||t("Photo evidence","ছবির প্রমাণ")}</p>
 {row.has_photo===1&&<a href={"/api/field-tasks?ticket_photo="+encodeURIComponent(row.id)} target="_blank" rel="noopener noreferrer">{t("View private photo","ব্যক্তিগত ছবি দেখুন")}</a>}</article>)
 :board.rows.map(row=><article className="field-ticket-card" key={row.id}><h2>{row.ticket_number} · {row.subject}</h2>
 <p>{t(row.status==="in_progress"?"In progress":"Pending",row.status==="in_progress"?"চলমান":"অপেক্ষমাণ")} · {row.priority}</p>
 <p style={{whiteSpace:"pre-wrap"}}>{row.description}</p>
 <dl><div><dt>{t("Customer","গ্রাহক")}</dt><dd>{row.customer_name}</dd></div>
 <div><dt>{t("Phone","মোবাইল")}</dt><dd>{row.phone||"—"}</dd></div>
 <div><dt>{t("Address","ঠিকানা")}</dt><dd>{row.address||"—"}</dd></div>
 {row.onu&&<><div><dt>ONU MAC</dt><dd>{row.onu.mac||"—"}</dd></div><div><dt>PON</dt><dd>{row.onu.pon||"—"}</dd></div></>}</dl>
 <div className="field-ticket-nav">{row.callHref&&<a href={row.callHref}>{t("Call customer","গ্রাহককে কল করুন")}</a>}
 {row.mapsHref&&<a href={row.mapsHref} target="_blank" rel="noopener noreferrer">{t("Navigate in Maps","ম্যাপে পথ দেখুন")}</a>}</div>
 {!!row.visit_blocked?<p>{t("Complete the existing customer-confirmed field visit before resolving this ticket.","টিকিট সমাধানের আগে গ্রাহকের নিশ্চিত করা ফিল্ড ভিজিট শেষ করুন।")}</p>
 :board.canResolve&&<Form action={fieldTicketHref} method="post" encType="multipart/form-data">
 <input type="hidden" name="ticket_id" value={row.id}/><input type="hidden" name="expected_status" value={row.status}/><input type="hidden" name="updated_at" value={row.updated_at??""}/>
 <label>{t("Resolution note","সমাধানের নোট")}<textarea name="note" rows={3} maxLength={2000} required={!board.photoAvailable}/></label>
 {board.photoAvailable&&<label>{t("Optional evidence photo (2 MB max)","প্রমাণের ছবি (সর্বোচ্চ ২ এমবি)")}<input name="photo" type="file" accept="image/jpeg,image/png,image/webp"/></label>}
 <button type="submit" disabled={busy}>{busy?t("Saving…","সংরক্ষণ হচ্ছে…"):t("Mark resolved","সমাধান হয়েছে")}</button></Form>}</article>)}
 </div>
 {(board.page>1||board.hasMore)&&<nav className="field-ticket-nav" aria-label={t("Ticket pages","টিকিট পৃষ্ঠা")}>{board.page>1&&<a href={pageLink(board.page-1)}>{t("Previous","আগের পৃষ্ঠা")}</a>}<span>{t("Page","পৃষ্ঠা")} {board.page}</span>{board.hasMore&&<a href={pageLink(board.page+1)}>{t("Next","পরের পৃষ্ঠা")}</a>}</nav>}
 {!board.rows.length&&<p>{board.view==="ticket-history"?t("No resolution history available.","সমাধানের ইতিহাস নেই।"):t("No active tickets assigned to you.","আপনার নির্ধারিত চলমান টিকিট নেই।")}</p>}
 </main>
}
