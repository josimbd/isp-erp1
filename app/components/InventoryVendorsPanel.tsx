import {Form,Link} from "react-router";
import {StudioTable} from "./StudioTable";
import type {InventoryVendor} from "../lib/inventory-vendor-directory.server";
import type {readVendorPurchaseFinance} from "../lib/inventory-vendor-finance.server";
import {useUiLanguage} from "../lib/use-ui-language";

type Ledger=Awaited<ReturnType<typeof readVendorPurchaseFinance>>;
type Props={base:string;vendors:InventoryVendor[];selected:InventoryVendor|null;search:string;status:"all"|"active"|"inactive";ledger:Ledger|null;ledgerReady:boolean;canFinance:boolean;showLedger?:boolean;message?:string};
const money=(n:number|null|undefined)=>n==null?"—":(n/100).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});

export function InventoryVendorsPanel({base,vendors,selected,search,status,ledger,ledgerReady,canFinance,showLedger=true,message}:Props){
 const {t}=useUiLanguage();
 const filter=(search?"&q="+encodeURIComponent(search):"")+(status==="all"?"":"&status="+status);
 const target=base+filter+(selected?"&vendor="+encodeURIComponent(selected.id):"");
 const fields=(row?:InventoryVendor)=><>
   <label>{t("Vendor name")}<input name="name" required maxLength={140} defaultValue={row?.name}/></label>
   <label>{t("Phone")}<input name="phone" type="tel" maxLength={40} defaultValue={row?.phone}/></label>
   <label>{t("Email")}<input name="email" type="email" maxLength={254} defaultValue={row?.email}/></label>
 </>;
 return <section className="support-workspace" aria-label={t("Vendors & Suppliers")} data-section-key="inventory-vendor-directory">
   <h2>{t("Vendors & Suppliers")}</h2>
   {message&&<p role="status">{t(message)}</p>}
   <Form method="get" action="/modules/inventory" className="expired-grid">
     <input type="hidden" name="tab" value="vendors"/>
     <label>{t("Search by vendor name, phone or email")}<input name="q" type="search" maxLength={140} defaultValue={search}/></label>
     <label>{t("Status")}<select name="status" defaultValue={status}>
       <option value="all">{t("All")}</option><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option>
     </select></label>
     <button>{t("Search")}</button>{(search||status!=="all")&&<Link to={base}>{t("Clear filters")}</Link>}
   </Form>
   <details className="expired-editor">
     <summary>{t("Add vendor")}</summary>
     <Form method="post" action={target} className="expired-grid">
       {fields()}
       <label>{t("Status")}<select name="status" defaultValue="1"><option value="1">{t("Active")}</option><option value="0">{t("Inactive")}</option></select></label>
       <button name="intent" value="vendor-create">{t("Save vendor")}</button>
     </Form>
   </details>
   <div className="overflow-x-auto">
     <StudioTable tableId="vendor-directory"><thead><tr>{["Vendor","Phone","Email","Status","Actions"].map(col=><th key={col}>{t(col)}</th>)}</tr></thead>
       <tbody>{vendors.map(row=><tr key={row.id}>
         <td><Link to={base+filter+"&vendor="+encodeURIComponent(row.id)} aria-current={row.id===selected?.id?"true":undefined}>{row.name}</Link></td>
         <td>{row.phone||"—"}</td><td>{row.email||"—"}</td><td>{t(row.status===1?"Active":"Inactive")}</td>
         <td><Form method="post" action={base+filter}>
           <input type="hidden" name="vendor_id" value={row.id}/><input type="hidden" name="name" value={row.name}/>
           <input type="hidden" name="phone" value={row.phone}/><input type="hidden" name="email" value={row.email}/>
           <input type="hidden" name="status" value={row.status===1?"0":"1"}/>
           <input type="hidden" name="former_name" value={row.name}/><input type="hidden" name="former_phone" value={row.phone}/>
           <input type="hidden" name="former_email" value={row.email}/><input type="hidden" name="former_status" value={row.status}/>
           <button name="intent" value="vendor-edit" aria-label={`${t(row.status===1?"Deactivate":"Activate")} ${row.name}`}>{t(row.status===1?"Deactivate":"Activate")}</button>
         </Form></td>
       </tr>)}</tbody>
     </StudioTable>
   </div>
   {!vendors.length&&<p>{t("No vendors found.")}</p>}
   {vendors.length===250&&<p>{t("Refine the search to see additional vendors.")}</p>}
   {selected&&<section className="expired-editor" key={selected.id}>
     <h3>{selected.name}</h3>
     <details><summary>{t("Edit vendor")}</summary>
       <Form method="post" action={target} className="expired-grid" key={JSON.stringify([selected.name,selected.phone,selected.email,selected.status])}>
         <input type="hidden" name="vendor_id" value={selected.id}/>
         <input type="hidden" name="former_name" value={selected.name}/>
         <input type="hidden" name="former_phone" value={selected.phone}/>
         <input type="hidden" name="former_email" value={selected.email}/>
         <input type="hidden" name="former_status" value={selected.status}/>
         {fields(selected)}
         <label>{t("Status")}<select name="status" defaultValue={selected.status}><option value="1">{t("Active")}</option><option value="0">{t("Inactive")}</option></select></label>
         <button name="intent" value="vendor-edit">{t("Save changes")}</button>
       </Form>
     </details>
     {showLedger&&<><h3>{t("Vendor ledger")} · BDT</h3>
     {!canFinance?<p>{t("Finance permission is required to view balances and record payments.")}</p>:
      !ledgerReady?<p>{t("Vendor purchase linking has not been enabled on this installation.")}</p>:
      ledger&&<VendorLedger ledger={ledger} target={target}/>}</>}
   </section>}
 </section>;
}

function VendorLedger({ledger,target}:{ledger:Ledger;target:string}){
 const {t}=useUiLanguage();
 const {entries,totals}=ledger;
 return <>
  <p>{t("Only purchases linked to this vendor are shown. Older receipts are not matched by name. Paid and due use posted journal entries only.")}</p>
  <p>{t("Total Purchase")}: {money(totals.purchaseMinor)} · {t("Paid")}: {money(totals.paidMinor)} · {t("Payable Due")}: {money(totals.dueMinor)} · {t("Without posted payable")}: {totals.unpostedCount} · {t("Reversed")}: {totals.reversedCount}</p>
  <div className="overflow-x-auto">
   <StudioTable tableId="vendor-ledger"><thead><tr>{["Receipt","Purchase","Paid","Due","Finance status","Action"].map(col=><th key={col}>{t(col)}</th>)}</tr></thead>
    <tbody>{entries.map(row=><tr key={row.purchaseId}>
      <td><Link to={"/modules/inventory?tab=stock&invoice="+row.purchaseId}>#{row.purchaseId}</Link> · {row.issuedAt}</td>
      <td>{money(row.totalMinor)}</td><td>{money(row.paidMinor)}</td><td>{money(row.dueMinor)}</td><td>{t({not_posted:"Not posted",outstanding:"Outstanding",paid:"Paid",reversed:"Reversed"}[row.financeStatus])}</td>
      <td>{row.voucherId==null&&row.financeStatus==="not_posted"&&row.totalMinor>0?<details><summary>{t("Post payable")}</summary>
        <Form method="post" action={target}>
          <input type="hidden" name="purchase_id" value={row.purchaseId}/>
          <label>{t("Posting date")}<input name="date" type="date" required min={row.issuedAt.slice(0,10)}/></label>
          <button name="intent" value="vendor-post-payable">{t("Post payable")}</button>
        </Form></details>:row.voucherId!=null&&(row.dueMinor??0)>0?<details><summary>{t("Record payment")}</summary>
        <p>{t("Record a payment already made. This posts to the cash ledger and does not send funds.")}</p>
        <Form method="post" action={target}>
          <input type="hidden" name="purchase_id" value={row.purchaseId}/>
          <label>{t("Payment date")}<input name="date" type="date" required/></label>
          <label>{t("Payment amount")}<input name="amount" type="number" min=".01" max={(row.dueMinor??0)/100} step=".01" required/></label>
          <label>{t("Unique payment reference")}<input name="payment_ref" maxLength={60} required/></label>
          <button name="intent" value="vendor-pay">{t("Record payment in accounting journal")}</button>
        </Form></details>:null}
      </td>
    </tr>)}</tbody>
   </StudioTable>
  </div>
  {!entries.length&&<p>{t("No linked purchases.")}</p>}
  {entries.length===100&&<p>{t("Showing up to 100 recent purchases. Totals include all linked purchases.")}</p>}
  <Link to="/finance/journal">{t("View accounting journal and correction history")}</Link>
 </>;
}
