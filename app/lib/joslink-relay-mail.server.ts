import type {ClientEnv,RelayMail} from "./joslink-sms-client.server";

/** Entry for the ERP's own email senders. Off unless JOSLINK_RELAY_CLIENT is
 * "on" on this installation; only then is the JOSLink client loaded and the
 * owner asked whether this ISP's Email is on the owner's setup. null means
 * send as usual. */
export async function relayMail(env:unknown,mail:RelayMail){
 if((env as {JOSLINK_RELAY_CLIENT?:string}).JOSLINK_RELAY_CLIENT!=="on")return null;
 const {relayEmail}=await import("./joslink-sms-client.server");
 return relayEmail(env as ClientEnv,mail);
}
const money=(amount:number)=>new Intl.NumberFormat("en-BD",{style:"currency",currency:"BDT"}).format(amount);
/** Plain-text invoice notice for the relay, which sends text only. */
export function invoiceMailText(input:{customerName:string;invoiceNumber:string;amount:number;dueDate:string|null;link:string|null}){
 const lines=["Dear "+input.customerName+",","","Your invoice "+input.invoiceNumber+" for "+money(input.amount)+" is ready."];
 if(input.dueDate)lines.push("Due date: "+input.dueDate+".");
 if(input.link)lines.push("View and pay: "+input.link);
 lines.push("","Thank you.");
 return {subject:"Invoice "+input.invoiceNumber,text:lines.join("\n")};
}
