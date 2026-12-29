import sharedSearch from "./unified-search-fixture.cjs";
// Exercise the real payment UI with isolated loader/fetch boundaries. No live transactions.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { DatabaseSync } from "node:sqlite";

const compiled = ts.transpileModule(fs.readFileSync("app/components/BillingStatusAction.tsx", "utf8"), {
  fileName: "BillingStatusAction.tsx",
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  reportDiagnostics: true,
});
assert.equal(compiled.diagnostics?.length || 0, 0);
const brandCompiled = ts.transpileModule(fs.readFileSync("app/components/BrandIcon.tsx", "utf8"), {
  fileName: "BrandIcon.tsx", compilerOptions: {module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}, reportDiagnostics:true,
});
assert.equal(brandCompiled.diagnostics?.length || 0, 0);
const compileFixture = (source) => ts.transpileModule(fs.readFileSync(source, "utf8"), {
  fileName: source, compilerOptions: {module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}, reportDiagnostics:true,
});
const vatExports=await import("../app/lib/billing-discount.ts");
const displayCompiled=compileFixture("app/lib/display-format.ts");
assert.equal(displayCompiled.diagnostics?.length || 0, 0);
const displayExports={};
vm.runInNewContext(displayCompiled.outputText,{exports:displayExports,Intl,Date});
const referencedMonthsCompiled=compileFixture("app/components/ReferencedMonthsField.tsx");
const invoiceMonthTagsCompiled=compileFixture("app/components/InvoiceMonthTags.tsx");
const referencedMonthsLogic=compileFixture("app/lib/payment-referenced-months.ts");
assert.equal(referencedMonthsCompiled.diagnostics?.length || 0, 0);

const defaults = { customerId: 7, customerCode: "C-007", customerName: "Fixture client", phone: "01000000000", due: 600,
  received: 100, period: "2026-11", status: "partial", allowed: true, canViewPayments: true };
function fixture({ status = 201, body = { success: true, receipt_id: "test-payment", applied: 450, advance: 0, due: 0 }, reject = false, canCreate = true, canDiscount = true,
  collectionData = {}, deferMonths = false, language = "en",
  receiptData = { customer_id: 7, billing_period: null, receipt_payment_id: 31 } } = {}) {
  let owner, current;
  const calls = [], loads = [], posts = [], published = [];
  let updates = 0;
  const data = {
    initialCustomer: { id: 7, client_code: "C-007", name: "Fixture client", phone: "01000000000" },
    invoices: [
      { id: 11, customer_id: 7, invoice_number: "OLD", amount: 999, received: 0, status: "unpaid", billing_period: "2026-10" },
      { id: 12, customer_id: 8, invoice_number: "OTHER", amount: 100, received: 0, status: "unpaid", billing_period: "2026-11" },
      { id: 13, customer_id: 7, invoice_number: "CURRENT", amount: 600, received: 150, status: "partial", billing_period: "2026-11" },
      { id: 14, customer_id: 7, invoice_number: "PAID", amount: 600, received: 600, status: "paid", billing_period: "2026-09" },
      { id: 15, customer_id: 7, invoice_number: "CANCELLED", amount: 100, received: 0, status: "cancelled", billing_period: "2026-11" },
    ], canCreate, canDiscount, canPrintInvoice:true, canBackdate: false, staffId: 19, entryByName:"Fixture Cashier",staff:[{id:19,name:"Fixture Cashier"},{id:20,name:"Scoped Colleague"}],
    referencedMonthsAvailable:true,...collectionData,
  };
  const monthReplies=[];
  const fetcher={state:"idle",data:undefined,load(url){
    loads.push(url);
    const params=new URL(url,"https://fixture.test").searchParams;
    const entry_period=params.get("billing_period"),entry_request=params.get("collection_request");
    const respond=()=>{this.data=params.get("view")==="approved-receipt"?receiptData:{...data,entry_period,entry_request};owner.dirty=true;};
    if(entry_request&&deferMonths) monthReplies.push(respond); else respond();
    return Promise.resolve();
  }};
  const hook = () => { const index = current.cursor++; return { index, old: current.hooks[index] }; };
  const react = {
    useState(initial) { const { index, old } = hook(); const slot = old || { value: typeof initial === "function" ? initial() : initial }; current.hooks[index] = slot;
      return [slot.value, value => { slot.value = typeof value === "function" ? value(slot.value) : value; owner.dirty = true; }]; },
    useRef(initial) { const { index, old } = hook(); return current.hooks[index] = old || { current: initial }; },
    useEffect(effect, deps) { const { index, old } = hook(); const changed = !old || deps.some((value, i) => !Object.is(value, old.deps[i]));
      const slot = current.hooks[index] = old || {}; if (changed) { slot.deps = deps; current.effects.push(() => { slot.cleanup?.(); slot.cleanup = effect(); }); } },
  };
  const disclosure = ({ summary, summaryProps, className, panelClassName, onToggle, children }) => ({type:"details",props:{className,
    onToggle:event=>onToggle?.(event.currentTarget.open),children:[{type:"summary",props:{...summaryProps,children:summary}},{type:"nav",props:{className:panelClassName,children}}]}});
  const loadingExports = {};
  const jsx = (type, props) => type === disclosure || (type && type === loadingExports.LoadingSubmitButton)
    ? type(props) : ({ type, props });
  vm.runInNewContext(compileFixture("app/components/LoadingSubmitButton.tsx").outputText,{
    exports:loadingExports,require(name){
      if(name==="react")return react;
      if(name==="react/jsx-runtime")return {jsx,jsxs:jsx,Fragment:Symbol("fragment")};
      if(name==="../lib/use-ui-language")return {useUiLanguage:()=>({t:text=>text,language})};
      throw new Error("Unexpected loading button import "+name);
    },
  });
  const exports = {};
  const brandExports = {};
  vm.runInNewContext(brandCompiled.outputText, {exports:brandExports,require(name){
    if(name==="react/jsx-runtime")return {jsx,jsxs:jsx};
    if(name==="../lib/use-ui-language")return {useUiLanguage:()=>({t:value=>value,language:"en"})};
    if(name.endsWith(".css"))return {};
    throw new Error("Unexpected brand import "+name);
  }});
  const monthsLogic={}, monthsExports={};
  vm.runInNewContext(referencedMonthsLogic.outputText,{exports:monthsLogic,Intl,Date});
  vm.runInNewContext(referencedMonthsCompiled.outputText,{exports:monthsExports,require(name){
    if(name==="react")return react;
    if(name==="react/jsx-runtime")return {jsx,jsxs:jsx};
    if(name==="../lib/payment-referenced-months")return monthsLogic;
    throw new Error("Unexpected month field import "+name);
  }});
  const tagsExports={};
  vm.runInNewContext(invoiceMonthTagsCompiled.outputText,{exports:tagsExports,require(name){if(name==="react")return react;if(name==="react/jsx-runtime")return {jsx,jsxs:jsx};throw Error(name);}});
  vm.runInNewContext(compiled.outputText, {
    exports, URL, crypto, document: { activeElement: { focus() {} }, querySelector:()=>({}) }, Intl, Date, Number,
    fetch(url, options) { calls.push({ url, options }); return new Promise((resolve, rejectPromise) => posts.push(() => reject ? rejectPromise(new Error("uncertain response")) : resolve(Response.json(body, { status })))); },
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name === "react-router") return { useFetcher: () => fetcher };
      if (name === "react-dom") return { createPortal:child=>child };
      if (name === "./ListColumns") return { ListActionDisclosure: disclosure, restoreDisclosureFocus() {} };
      if (name === "../lib/customer-updates") return { publishCustomerUpdate(customerId,change) { published.push({customerId,change}); } };
      if (name === "./GlobalLoadingProvider") return {useBeginUiAction:()=>()=>()=>{}};
      if (name === "./LoadingSubmitButton") return loadingExports;
      if (name === "./BrandIcon") return brandExports;
      if (name === "./ReferencedMonthsField") return monthsExports;
      if (name === "../lib/billing-discount") return vatExports;
      if (name === "../lib/display-format") return displayExports;
      if (name === "./InvoiceMonthTags") return tagsExports;
      if (name === "./bill-receive-appearance") return {useBillReceiveAppearance:()=>({text:()=>undefined,style:{}})};
      if (name === "../lib/use-ui-language") return { useUiLanguage: () => ({ t: value => language==="bn"&&["Cash","Nagad"].includes(value)?"নগদ":value, language }) };
      if (name.endsWith(".css")) return {};
      throw new Error("Unexpected import " + name);
    },
  });
  Object.assign(exports,brandExports,monthsExports);
  function render() {
    current = owner; owner.cursor = 0; owner.effects = []; owner.dirty = false;
    owner.tree = (typeof owner.component === "function" ? owner.component : exports[owner.component])(owner.props);
    const dialog = find(owner.tree, node => node.type === "dialog");
    if (dialog?.props.ref) dialog.props.ref.current = { showModal() {} };
    const textarea=find(owner.tree,n=>n.type==="textarea");
    if(textarea?.props.ref)textarea.props.ref.current={focus(){owner.noteFocused=true;}};
    for (const effect of owner.effects) effect();
  }
  const api = { calls, loads, data, monthReplies, published, get noteFocused(){return owner.noteFocused===true;}, get tree() { return owner.tree; }, get updates() { return updates; },
    mount(component = "QuickCollectDialog", props = {}) { owner = { component, props: { ...defaults, onClose() {}, onSubmitted() { updates++; }, ...props }, hooks: [], effects: [], dirty: true }; render(); return api; },
    update(props) { owner.props = { ...owner.props, ...props }; render(); return api; },
    async flush() { for (let i = 0; i < 8; i++) { await Promise.resolve(); if (owner.dirty) render(); } },
    submit() { return find(owner.tree, node => node.type === "form")?.props.onSubmit({ preventDefault() {} }); },
    respond() { posts.shift()?.(); },
    refreshCapability(available) { fetcher.data={...fetcher.data,referencedMonthsAvailable:available};owner.dirty=true; },
  };
  return api;
}
function nodes(tree) { if (Array.isArray(tree)) return tree.flatMap(nodes); if (!tree || typeof tree !== "object") return []; return [tree, ...nodes(tree.props?.children)]; }
function find(tree, match) { return nodes(tree).find(match); }
function text(tree) { if (Array.isArray(tree)) return tree.map(text).join(" "); if (tree == null || typeof tree === "boolean") return ""; if (typeof tree === "object") return text(tree.props?.children); return String(tree); }
const invoiceSelect = fixture => find(fixture.tree, node => node.props?.["data-collection-invoice"] !== undefined);
const cashInput = fixture => find(fixture.tree, node => node.type === "input" && node.props["data-collection-amount"] !== undefined);
const setCash = (fixture, amount) => cashInput(fixture).props.onChange({target:{value:String(amount)}});
const chooseMonth = (fixture,month)=>find(fixture.tree,n=>n.props?.["data-collection-invoice-month"]!==undefined).props.onChange({target:{value:month}});
const setNote=(f,value)=>find(f.tree,n=>n.type==="textarea").props.onChange({target:{value}});
const chooseInvoice = (fixture, id) => invoiceSelect(fixture).props.onChange({target:{value:String(id)}});
const allocation = (fixture, kind) => text(find(fixture.tree, node => node.props?.["data-allocation"] === kind));

for(const brand of ["whatsapp","bkash","nagad","cash"]){
 const icon=fixture().mount("BrandIcon",{brand});
 assert.equal(icon.tree.type,"svg");assert.equal(icon.tree.props["data-brand"],brand);assert.equal(icon.tree.props["aria-hidden"],"true");
 assert.ok(nodes(icon.tree).some(node=>node.type==="path"||node.type==="polyline"),"known methods use bundled vector geometry");
 assert.equal(nodes(icon.tree).some(node=>node.type==="image"||node.type==="img"||node.type==="script"),false,"logos need no runtime external images or scripts");
 assert.equal(icon.loads.length+icon.calls.length,0);
}
for(const [method,label,brand] of [["bKash","bKash","bkash"],["nagad","Nagad","nagad"],["cash","Cash","cash"],["bank_transfer","Bank Transfer",null],[null,"Not recorded",null]]){
 const badge=fixture().mount("PaymentMethodBadge",{method});assert.match(text(badge.tree),new RegExp(label));
 assert.equal(find(badge.tree,node=>typeof node.type==="function"&&node.type.name==="BrandIcon")?.props.brand??null,brand);
}

const f = fixture().mount();
await f.flush();
assert.deepEqual(f.loads, ["/billing/collections?customer_id=7&billing_period=2026-11"]);
assert.equal(find(f.tree, node => node.props?.["data-collection-invoice"] !== undefined)?.props.value, "13", "selected month/customer invoice only");
assert.equal(cashInput(f)?.props.value, "450.00", "prefill excludes approved and already pending payments");
assert.equal(nodes(f.tree).some(node => node.type === "option" && node.props.value === 11),false,"another month requires an explicit month choice");
assert.equal(nodes(f.tree).some(node => node.type === "option" && node.props.value === 14),false,"another month’s Paid invoice is not silently surfaced");
assert.equal(nodes(f.tree).some(node => node.type === "option" && [12,15].includes(node.props.value)), false, "foreign and cancelled invoices are excluded");
const methodSelect=find(f.tree,node=>node.type==="select"&&node.props["data-collection-method"]!==undefined);
assert.equal(text(find(f.tree,n=>n.props?.className==="quick-collect-method")).startsWith("Payment Method"),true);
assert.equal(methodSelect.props.value,"cash");
const methods=nodes(methodSelect).filter(node=>node.type==="option");
assert.deepEqual(methods.map(n=>n.props.value),["cash","bkash","nagad","rocket","bank","bank_transfer","manual_send_money","other"]);
const switchMethod=(context,value)=>find(context.tree,n=>n.props?.["data-collection-method"]!==undefined).props.onChange({target:{value}});
switchMethod(f,"bkash");await f.flush();
const external=()=>find(f.tree,n=>n.props?.["data-collection-reference"]!==undefined);
external().props.onChange({target:{value:"NONCASH-REF"}});await f.flush();
switchMethod(f,"cash");await f.flush();assert.equal(external(),undefined,"Cash has its own receipt field, isolated from gateway references");
switchMethod(f,"bkash");await f.flush();
assert.equal(external().props.value,"NONCASH-REF","Switching back restores intentionally typed reconciliation reference");
switchMethod(f,"cash");await f.flush();assert.equal(external(),undefined);
const paper=fixture().mount();await paper.flush();
find(paper.tree,n=>n.props?.["data-collection-cash-receipt"]!==undefined).props.onChange({target:{value:"CASH-0047"}});
find(paper.tree,n=>n.props?.["data-collection-payer"]!==undefined).props.onChange({target:{value:"Fixture Payer"}});
find(paper.tree,n=>n.type==="input"&&n.props.type==="number"&&n.props.min==="0").props.onChange({target:{value:"1"}});
cashInput(paper).props.onChange({target:{value:"1"}});setNote(paper,"Cash adjustment");await paper.flush();
assert.match(text(find(paper.tree,n=>n.props?.["data-collection-payable"]!==undefined)),/449/);
assert.match(text(find(paper.tree,n=>n.props?.["data-allocation"]==="due")),/448/);
switchMethod(paper,"nagad");await paper.flush();
assert.equal(find(paper.tree,n=>n.props?.["data-collection-reference"]!==undefined).props.value,"");
switchMethod(paper,"cash");await paper.flush();const paperSubmit=paper.submit();
assert.match(paper.calls[0].options.headers["Idempotency-Key"],/^[0-9a-f-]{36}$/)
const paperBody=JSON.parse(paper.calls[0].options.body);
assert.equal(paperBody.reference,"CASH-0047");assert.equal(paperBody.payer_name,"Fixture Payer");assert.equal(paperBody.linked_customer_id,7);
paper.respond();await paperSubmit;
const bangla=fixture({language:"bn"}).mount();await bangla.flush();
const bnMethod=find(bangla.tree,n=>n.props?.["data-collection-method"]!==undefined);
const bnOptions=nodes(bnMethod).filter(n=>n.type==="option");
assert.equal(bnMethod.props.value,"cash");
assert.deepEqual(bnOptions.filter(n=>["cash","nagad"].includes(n.props.value)).map(n=>[n.props.value,text(n)]),[["cash","ক্যাশ (Cash)"],["nagad","নগদ (Nagad)"]]);
assert.equal(new Set(bnOptions.map(text)).size,bnOptions.length,"Bangla methods display each canonical method distinctly");
switchMethod(bangla,"nagad");setNote(bangla,"মাসিক জমা");await bangla.flush();
const bSubmit=bangla.submit();assert.equal(JSON.parse(bangla.calls[0].options.body).payment_method,"nagad");bangla.respond();await bSubmit;
assert.equal(find(f.tree,n=>n.props?.className==="quick-collect-extra quick-collect-customer").type,"div","Collection details do not require opening a disclosure");
const previewOptions=nodes(f.tree).filter(node => node.type === "input" && node.props.type === "checkbox");
assert.equal(previewOptions.length,2);
for (const checkbox of previewOptions) {
  assert.equal(checkbox.props.disabled, undefined); assert.equal(checkbox.props.checked??checkbox.props.defaultChecked, false);
  assert.equal(checkbox.props.name,undefined);
  assert.ok(find(f.tree,node=>node.props?.id===checkbox.props["aria-describedby"]));
}
assert.equal(find(f.tree,n=>n.props?.["data-collection-preview-date"]!==undefined),undefined);
previewOptions[0].props.onChange({currentTarget:{checked:true}});await f.flush();
assert.equal(find(f.tree,n=>n.props?.["data-collection-preview-date"]!==undefined).props.name,undefined);

const codeLabel=find(f.tree,n=>n.props?.["data-collection-client-code"]!==undefined);
assert.equal(text(codeLabel),"C-007");
assert.match(text(f.tree),/Received Date.*User Name.*Client Code.*C-007.*Mobile No.*Package.*Receive From.*Monthly Bill.*Due Amount.*Received By.*Payment Method/);
assert.match(text(f.tree),/Payable Amount.*Discount.*Received Amount.*VAT Amount.*Total Received Amount.*Balance Due.*Remarks/);
assert.equal(find(f.tree,n=>n.props?.["data-collection-print-invoice"]!==undefined)?.props.href,"/billing/invoices/print?invoice_id=13&customer_id=7");
const noPrint=fixture({collectionData:{canPrintInvoice:false}}).mount();await noPrint.flush();
assert.equal(find(noPrint.tree,n=>n.props?.["data-collection-print-invoice"]!==undefined),undefined);

const note=find(f.tree,n=>n.type==="textarea");
assert.ok(note&&note.props.required,"Paying only remaining balance of a previously partial invoice requires a note");
assert.equal(nodes(find(f.tree,n=>n.props?.className==="quick-collect-extra quick-collect-customer")).includes(note),false,"Remarks is not inside collapsed details");
note.props.onChange({target:{value:"Fixture note"}});await f.flush();
let chipValues=[];
const chips=fixture().mount("ReferencedMonthsField",{label:"Bill Month (reference only)",initialYear:2026,months:[],bn:false,available:true,onChange:months=>{chipValues=Array.from(months);}});
const checkbox=(month)=>find(chips.tree,n=>n.props?.["data-collection-reference-month"]===month);
assert.equal(nodes(chips.tree).filter(n=>n.props?.["data-collection-reference-month"]).length,12);
checkbox("2026-08").props.onChange({target:{checked:true}});
chips.update({months:chipValues});
checkbox("2026-11").props.onChange({target:{checked:true}});
chips.update({months:chipValues});
assert.deepEqual(chipValues,["2026-08","2026-11"]);
assert.equal(checkbox("2026-08").props.checked,true);
find(chips.tree,n=>n.props?.["aria-label"]==="Remove month August 2026").props.onClick();
assert.deepEqual(chipValues,["2026-11"]);
chips.update({months:Array.from({length:12},(_,i)=>"2025-"+String(i+1).padStart(2,"0"))});
assert.equal(checkbox("2026-11").props.disabled,true);
chips.update({months:[],available:false});
assert.equal(checkbox("2026-11"),undefined);
assert.equal(find(chips.tree,n=>n.props?.["data-collection-reference-month-disabled"]!==undefined).props.disabled,true);
assert.match(text(chips.tree),/Saving reference months is not enabled yet/);
const off=fixture({collectionData:{referencedMonthsAvailable:false}}).mount();await off.flush();
const offField=find(off.tree,n=>typeof n.type==="function"&&n.props?.months!==undefined);
assert.equal(offField.props.available,false);
assert.equal(offField.props.label,"Bill Month (reference only)");
setNote(off,"Normal collection without optional tags");await off.flush();
const offSubmit=off.submit();
assert.equal(Object.hasOwn(JSON.parse(off.calls[0].options.body),"referenced_months"),false);
off.respond();await offSubmit;

const monthField=find(f.tree,n=>typeof n.type==="function"&&n.props?.months!==undefined);
const beforeTags={loads:f.loads.length,invoice:invoiceSelect(f).props.value,amount:cashInput(f).props.value,applied:allocation(f,"applied"),advance:allocation(f,"advance")};
monthField.props.onChange(["2026-08","2026-10"]);await f.flush();
assert.deepEqual({loads:f.loads.length,invoice:invoiceSelect(f).props.value,amount:cashInput(f).props.value,applied:allocation(f,"applied"),advance:allocation(f,"advance")},beforeTags);
assert.equal(find(f.tree,n=>n.props?.["data-collection-print-invoice"]!==undefined).props.href,"/billing/invoices/print?invoice_id=13&customer_id=7");
f.refreshCapability(false);await f.flush();
const retainedField=find(f.tree,n=>typeof n.type==="function"&&n.props?.months!==undefined);
assert.equal(retainedField.props.available,false);
assert.deepEqual(retainedField.props.months,["2026-08","2026-10"],"Revalidation may not discard selected tags");
assert.equal(find(f.tree,n=>n.type==="button"&&n.props.type==="submit").props.disabled,true);
await f.submit();assert.equal(f.calls.length,0,"A stale capability cannot silently downgrade a tagged submit");
f.refreshCapability(true);await f.flush();
const first = f.submit();
const second = f.submit();
assert.equal(f.calls.length, 1, "same-frame duplicate submit is blocked");
const payload = JSON.parse(f.calls[0].options.body);
assert.equal(f.calls[0].url, "/api/payments");
assert.equal(payload.invoice_id, 13);
assert.equal(payload.linked_customer_id, 7);
assert.equal(payload.customer_code, "C-007");
assert.equal(payload.notes,"Fixture note");
assert.deepEqual(payload.referenced_months,["2026-08","2026-10"]);
assert.equal(payload.collection_entry_context,"web_row_receive_bill");
assert.equal(payload.amount, 450);
assert.equal(payload.expected_remaining_paisa,45000,"Confirmation uses remaining balance including pending");
assert.equal(payload.received_by, 19);
assert.equal(payload.payment_method,"cash");
assert.equal(payload.reference,"","A prior non-Cash reference cannot leak into Cash");
assert.equal(payload.auto_unblock, undefined);
assert.equal(payload.send_sms, undefined);
assert.equal(payload.sendSmsAfterApproval,undefined);
assert.equal(payload.next_billing_date,undefined);
assert.equal(payload.expectedScheduleToken,undefined);
f.respond(); await first; await second; await f.flush();
assert.match(text(f.tree), /Submitted for approval/);
assert.doesNotMatch(text(f.tree), /Approval pending/,'a submission acknowledgement is not a persistent claim about current approval status');
assert.equal(f.updates, 1, "row revalidation requested once after accepted entry");
assert.equal(find(f.tree, node => node.type === "form"), undefined, "accepted entry cannot be submitted twice");
assert.equal(nodes(f.tree).some(node => node.type === "a" && /payment-receipt/.test(node.props.href || "")), false, "pending reference is not an approved receipt id");

const readOnlyCollector=fixture().mount();await readOnlyCollector.flush();
assert.equal(find(readOnlyCollector.tree,n=>n.type==="input"&&n.props.readOnly)?.props.value,"Fixture Cashier");
const assign=fixture({collectionData:{canAssignReceiver:true,staff:[{id:19,name:"Fixture Cashier"},{id:20,name:"রহিম"},{id:21,name:"রহিম"}]}}).mount();await assign.flush();
const receiveSelect=()=>find(assign.tree,n=>n.props?.["data-collection-receiver"]!==undefined);
const staffField=find(assign.tree,n=>n.props?.className==="quick-collect-fact"&&nodes(n).includes(receiveSelect()));
assert.deepEqual(nodes(staffField).filter(n=>n.type==="select"||n.type==="input").map(n=>n.type),["select"],"Received By has one native picker");
const staffChoices=nodes(receiveSelect()).filter(n=>n.type==="option");
assert.deepEqual(staffChoices.map(n=>String(n.props.value)),["19","20","21"],"The signed-in employee appears once and both same-name peers are available");
assert.notEqual(text(staffChoices[1]),text(staffChoices[2]));
assert.equal(receiveSelect().props.value,"19");
receiveSelect().props.onChange({target:{value:"999"}});await assign.flush();assert.equal(receiveSelect().props.value,"19","Unscoped staff cannot be selected");
find(assign.tree,n=>n.props?.["data-collection-payer"]!==undefined).props.onChange({target:{value:"Fixture Family Member"}});
receiveSelect().props.onChange({target:{value:"20"}});await assign.flush();assert.equal(receiveSelect().props.value,"20");
setNote(assign,"Fixture receiver test");await assign.flush();const assigned=assign.submit();const assignedPayload=JSON.parse(assign.calls[0].options.body);
assert.equal(assignedPayload.received_by,20);assert.equal(assignedPayload.entry_by,undefined,"Authenticated entry attribution cannot be overridden");
assert.equal(assignedPayload.payer_name,"Fixture Family Member","Changing the receiver leaves the payer name intact");
assert.equal(assignedPayload.vat,undefined);assert.equal(assignedPayload.send_sms,undefined);assign.respond();await assigned;
const noDiscount=fixture({canDiscount:false}).mount();await noDiscount.flush();
assert.equal(find(noDiscount.tree,n=>n.type==="input"&&n.props.type==="number"&&n.props.min==="0"),undefined);
const uncertain = fixture({ reject: true }).mount(); await uncertain.flush();
setNote(uncertain,"Fixture uncertainty test");await uncertain.flush();
const attempted = uncertain.submit(); uncertain.respond(); await attempted; await uncertain.flush();
assert.match(text(uncertain.tree), /Check payment history before submitting again/);
assert.equal(find(uncertain.tree, node => node.type === "fieldset")?.props.disabled, true);
await uncertain.submit(); assert.equal(uncertain.calls.length, 1, "unknown financial outcome is not automatically retried");

const conflict = fixture({ status: 409, body: { success: false, error: "Invoice balance changed. Reload and review the payment." } }).mount();
await conflict.flush(); setNote(conflict,"Fixture conflict test");await conflict.flush(); const rejected = conflict.submit(); conflict.respond(); await rejected; await conflict.flush();
assert.match(text(conflict.tree), /Invoice balance changed/);
assert.equal(conflict.updates, 0);
assert.equal(find(conflict.tree, node => node.type === "form") !== undefined, true);

const denied = fixture({ canCreate: false }).mount(); await denied.flush();
assert.equal(find(denied.tree, node => node.type === "form"), undefined);
assert.match(text(denied.tree), /Payment collection permission required/);
const disabled = fixture().mount("BillingStatusAction", { allowed: false });
assert.equal(find(disabled.tree, node => node.type === "button"), undefined, "Denied collection is absent");
assert.equal(disabled.loads.length, 0, "collapsed rows perform no payment read");
const entered = fixture().mount("BillingStatusAction",{pendingCount:2,period:"2026-11",status:"unpaid"});
const pendingShortcut=()=>find(entered.tree,node=>node.props?.["data-menu-key"]==="pending-bill-entries");
assert.match(text(pendingShortcut()), /2\s+Pending/);
assert.equal(pendingShortcut().props.href,"/billing/collections?period=custom&status=pending&filter_customer_id=7&month=2026-11");
assert.doesNotMatch(text(entered.tree),/✓ Paid/);
entered.update({period:undefined,pendingCount:1});await entered.flush();
assert.equal(pendingShortcut().props.href,"/billing/collections?period=custom&status=pending&filter_customer_id=7");
entered.update({canViewPayments:false});await entered.flush();assert.equal(pendingShortcut(),undefined);
entered.update({canViewPayments:true,pendingCount:0});await entered.flush();assert.equal(pendingShortcut(),undefined);
const paid = fixture().mount("BillingStatusAction", { status: "paid", receiptPaymentId: 31, canEditPayment: false });
assert.match(text(paid.tree), /✓ Paid/);
assert.equal(find(paid.tree,node=>node.type==="summary")?.props["data-menu-key"],"billing-status-paid","appearance control identity must not depend on the customer's name");
assert.equal(find(paid.tree, node => node.type === "a" && node.props.href === "/billing/payment-receipt?payment_id=31") !== undefined, true);
assert.equal(nodes(paid.tree).some(node => node.type === "a" && /Refund|Edit/.test(text(node))), false);
const paidCollection = find(paid.tree, node => node.type === "button" && node.props["data-menu-key"] === "collect-payment-advance");
assert.equal(text(paidCollection), "Collect Payment / Advance");
paidCollection.props.onClick();await paid.flush();
const paidDialog = find(paid.tree, node => typeof node.type === "function" && node.type.name === "QuickCollectDialog");
assert.equal(paidDialog?.props.customerId, 7, "Paid collection stays bound to the clicked customer");
assert.equal(paidDialog?.props.status, "paid", "an initially paid row still opens its collection dialog");
paidDialog.props.onSubmitted();await paid.flush();
assert.deepEqual(paid.published,[{customerId:7,change:"payment"}],"An accepted collection publishes one customer-bound invalidation");
assert.match(text(paid.tree), /Payment submitted.*Check approval/, "an advance on a paid bill retains a factual submission acknowledgement");
const paidDenied = fixture().mount("BillingStatusAction", { status:"paid", allowed:false });
assert.equal(find(paidDenied.tree, node => node.props?.["data-menu-key"] === "collect-payment-advance"), undefined);
assert.equal(paidDenied.loads.length, 0);
const privatePaid = fixture().mount("BillingStatusAction", { status: "paid", receiptPaymentId: 31, canViewPayments: false });
assert.equal(nodes(privatePaid.tree).filter(node => node.type === "a").length, 0);
const wrongMonth = fixture({body:{success:true,receipt_id:"old-month-payment",applied:999,advance:0,due:0}}).mount("QuickCollectDialog", { period: "2026-12", status:"no-invoice" }); await wrongMonth.flush();
assert.equal(find(wrongMonth.tree, node => node.type === "form"),undefined);
assert.match(text(wrongMonth.tree), /No eligible invoice for the selected month/);
await wrongMonth.submit();assert.equal(wrongMonth.calls.length,0);
chooseMonth(wrongMonth,"2026-10");await wrongMonth.flush();
assert.equal(wrongMonth.loads.at(-1),"/billing/collections?customer_id=7&billing_period=2026-10&collection_request=1");
assert.equal(invoiceSelect(wrongMonth).props.value, "11");
assert.equal(cashInput(wrongMonth).props.value, "999.00");
assert.equal(invoiceSelect(wrongMonth).type,"input","One eligible invoice stays internal");
const oldMonthSubmit = wrongMonth.submit();assert.equal(wrongMonth.calls.length,1);
assert.equal(JSON.parse(wrongMonth.calls[0].options.body).invoice_id,11);
assert.equal(JSON.parse(wrongMonth.calls[0].options.body).linked_customer_id,7);
assert.equal(JSON.parse(wrongMonth.calls[0].options.body).billing_period,undefined,"collection does not fabricate an invoice in the selected month");
wrongMonth.respond();await oldMonthSubmit;await wrongMonth.flush();
const allMonths = fixture().mount("QuickCollectDialog", { period: undefined }); await allMonths.flush();
assert.equal(find(allMonths.tree, node => node.props?.["data-collection-invoice"] !== undefined)?.props.value, "11", "Customers may collect an outstanding invoice from any month");
assert.match(text(allMonths.tree), /Due Amount/);
assert.equal(nodes(allMonths.tree).some(node => node.type === "option" && node.props.value === 12), false, "all-month collection still excludes another customer");
const tagSelector=find(allMonths.tree,node=>typeof node.type==="function"&&node.type.name==="InvoiceMonthTags");
assert.ok(tagSelector);assert.equal(tagSelector.props.choices.some(x=>x.id===12),false);
tagSelector.props.onChange([11,13]);await allMonths.flush();
assert.equal(cashInput(allMonths).props.value,"1449.00");
assert.equal(cashInput(allMonths).props.readOnly,true);
assert.equal(find(allMonths.tree,node=>node.props?.["data-collection-method"]!==undefined).props.disabled,true);

// Selected invoice totals must not use the customer's current package price.
// The loader's received amount includes completed and pending payments + discounts.
const selectedTotals=fixture({collectionData:{
  initialCustomer:{id:7,client_code:"C-007",name:"Fixture client",phone:"01000000000",monthly_bill:500},
  invoices:[
    {id:71,customer_id:7,invoice_number:"NOV",amount:525.25,received:100.10,status:"partial",billing_period:"2026-11"},
    {id:72,customer_id:7,invoice_number:"DEC",amount:731.50,received:37.25,status:"partial",billing_period:"2026-12"},
  ]
}}).mount("QuickCollectDialog",{period:undefined});
await selectedTotals.flush();
const amountText=(key)=>text(find(selectedTotals.tree,n=>n.props?.[key]!==undefined));
const fmt=n=>"৳ "+n.toLocaleString("en-BD",{maximumFractionDigits:2});
const tags=()=>find(selectedTotals.tree,n=>typeof n.type==="function"&&n.type.name==="InvoiceMonthTags");
const monthNow=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka"}).format(new Date()).slice(0,7);
const checkPrevious=(pairs)=>assert.equal(amountText("data-collection-previous-due").replace(/\s*:\s*/,": "),"Previous Due (included): "+fmt(pairs.filter(([period])=>period<monthNow).reduce((sum,[,cents])=>sum+cents,0)/100));
assert.equal(amountText("data-collection-monthly-bill"),fmt(525.25));
assert.equal(amountText("data-collection-due"),fmt(425.15));
checkPrevious([["2026-11",42515]]);
tags().props.onChange([71,72]);await selectedTotals.flush();
assert.equal(amountText("data-collection-monthly-bill"),fmt(1256.75));
assert.equal(amountText("data-collection-due"),fmt(1119.40));
checkPrevious([["2026-11",42515],["2026-12",69425]]);
assert.equal(amountText("data-collection-payable"),fmt(1119.40));
assert.equal(cashInput(selectedTotals).props.value,"1119.40");
assert.equal(amountText("data-collection-total-received"),fmt(1119.40));
assert.match(text(selectedTotals.tree),/VAT is not tracked.*No additional VAT is added/);
tags().props.onChange([72]);await selectedTotals.flush();
assert.equal(amountText("data-collection-monthly-bill"),fmt(731.50));
assert.equal(amountText("data-collection-due"),fmt(694.25));
checkPrevious([["2026-12",69425]]);
assert.equal(amountText("data-collection-payable"),fmt(694.25));
assert.equal(cashInput(selectedTotals).props.value,"694.25");
assert.equal(cashInput(selectedTotals).props.readOnly,false);
setCash(selectedTotals,500);await selectedTotals.flush();
assert.equal(amountText("data-collection-total-received"),fmt(500));
assert.equal(allocation(selectedTotals,"due"),fmt(194.25));
tags().props.onChange([]);await selectedTotals.flush();
assert.equal(amountText("data-collection-monthly-bill"),"—");
assert.equal(amountText("data-collection-due"),"—");
assert.equal(amountText("data-collection-payable"),"—");
assert.equal(cashInput(selectedTotals).props.value,"");



for (const [status, action] of [["unpaid", "Pay Now"], ["partial", "Pay Remaining"], ["no-invoice", "Open Collection"]]) {
  const row = fixture().mount("BillingStatusAction", { status, style: { color:"#123456", background:"#abcdef" } });
  const button = find(row.tree, node => node.type === "button" && node.props["data-menu-key"] === "receive-bill");
  assert.equal(text(find(button, node => node.props?.className === "billing-status-hover")), action, "action is real hover/focus text, not only a tooltip");
  assert.ok(button.props["aria-label"].includes(action), "keyboard and screen-reader action matches the status");
  assert.equal(button.props.style["--billing-status-custom-background"], "#abcdef");
  assert.equal(button.props.style["--billing-status-custom-color"], "#123456");
  assert.equal(button.props.disabled,false);
  button.props.onClick();await row.flush();
  assert.equal(find(row.tree,node=>typeof node.type==="function"&&node.type.name==="QuickCollectDialog")?.props.customerId,7);
}

const noInvoiceDenied = fixture().mount("BillingStatusAction", {status:"no-invoice",allowed:false});
assert.equal(find(noInvoiceDenied.tree,node=>node.props?.["data-menu-key"]==="receive-bill"),undefined,"No-invoice collection is absent without permission");
const noInvoices = fixture({collectionData:{invoices:[],canCreateInvoice:true}}).mount("QuickCollectDialog",{status:"no-invoice",period:undefined});await noInvoices.flush();
assert.match(text(noInvoices.tree),/Fixture client.*C-007/);
assert.match(text(noInvoices.tree),/No existing invoice is available for this customer/);
assert.equal(find(noInvoices.tree,node=>node.type==="form"),undefined);
assert.equal(find(noInvoices.tree,node=>node.props?.["data-menu-key"]==="create-customer-bill")?.props.href,"/billing?customer_id=7");
assert.deepEqual(noInvoices.loads,["/billing/collections?customer_id=7"]);
assert.equal(noInvoices.calls.length,0,"opening No invoice never creates a bill, sends a notification, or records money");
const cannotCreateInvoice = fixture({collectionData:{invoices:[],canCreateInvoice:false}}).mount("QuickCollectDialog",{status:"no-invoice"});await cannotCreateInvoice.flush();
assert.equal(find(cannotCreateInvoice.tree,node=>node.props?.["data-menu-key"]==="create-customer-bill"),undefined);
assert.match(text(cannotCreateInvoice.tree),/Invoice creation permission is required/);

const paidAdvance = fixture({collectionData:{invoices:[{id:14,customer_id:7,invoice_number:"PAID",amount:600,received:600,status:"paid",billing_period:"2026-11"}]},
  body:{success:true,receipt_id:"advance-payment",applied:0,advance:735.25,due:0}}).mount("QuickCollectDialog",{status:"paid",due:0});
await paidAdvance.flush();assert.equal(invoiceSelect(paidAdvance).props.value,"14");
assert.equal(cashInput(paidAdvance).props.value,"","advance requires the operator to enter an amount");
assert.equal(cashInput(paidAdvance).props.max,"100000000");
assert.match(text(paidAdvance.tree),/New cash will be submitted as Advance/);
assert.equal(find(paidAdvance.tree,n=>n.type==="input"&&n.props.type==="number"&&n.props.min==="0"),undefined,"Zero-due anchor does not show discount");
setCash(paidAdvance,735.25);await paidAdvance.flush();
assert.deepEqual([allocation(paidAdvance,"applied"),allocation(paidAdvance,"advance"),allocation(paidAdvance,"due")],["৳ 0","৳ 735.25","৳ 0"]);
setCash(paidAdvance,600);await paidAdvance.flush();
assert.equal(find(paidAdvance.tree,n=>n.type==="textarea").props.required,false,"Exact issued Paid collection remains optional without discount");
assert.equal(allocation(paidAdvance,"advance"),"৳ 600");
setCash(paidAdvance,735.25);await paidAdvance.flush();
await paidAdvance.submit();await paidAdvance.flush();
assert.equal(paidAdvance.calls.length,0,"Paid Advance requires a remark");
assert.match(text(paidAdvance.tree),/Required.*Explain the difference from the issued bill/);
assert.equal(paidAdvance.noteFocused,true,"Missing reason focuses the visible field");
find(paidAdvance.tree,n=>n.type==="textarea").props.onChange({target:{value:"  Advance reason  "}});await paidAdvance.flush();
const advanceSubmit=paidAdvance.submit();const advanceDuplicate=paidAdvance.submit();
assert.equal(paidAdvance.calls.length,1,"advance retains the same-frame duplicate guard");
const advancePayload=JSON.parse(paidAdvance.calls[0].options.body);
assert.equal(advancePayload.expected_remaining_paisa,0);
assert.equal(advancePayload.notes,"Advance reason");
assert.deepEqual([advancePayload.linked_customer_id,advancePayload.invoice_id,advancePayload.customer_code,advancePayload.amount,advancePayload.discount_amount],[7,14,"C-007",735.25,0]);
paidAdvance.respond();await advanceSubmit;await advanceDuplicate;await paidAdvance.flush();
assert.match(text(paidAdvance.tree),/Submitted for approval.*Advance.*735\.25/);
assert.equal(nodes(paidAdvance.tree).some(node=>node.type==="a"&&/payment-receipt/.test(node.props.href||"")),false);

const changing=fixture({deferMonths:true}).mount();await changing.flush();
const dateBefore=find(changing.tree,n=>n.type==="input"&&n.props.type==="date").props.value;
for(const period of ["2026-09","2026-10","2026-09"]){chooseMonth(changing,period);await changing.flush();}
changing.monthReplies.shift()();await changing.flush();assert.equal(invoiceSelect(changing),undefined,"Earlier same-month response is stale");
changing.monthReplies.shift()();await changing.flush();assert.equal(invoiceSelect(changing),undefined,"Earlier other-month response is stale");
changing.monthReplies.shift()();await changing.flush();assert.equal(invoiceSelect(changing).props.value,"14");
assert.match(text(changing.tree),/New cash will be submitted as Advance/);
assert.equal(find(changing.tree,n=>n.type==="input"&&n.props.type==="date").props.value,dateBefore);
assert.equal(changing.calls.length,0);

const surplus=fixture({body:{success:true,receipt_id:"surplus-payment",applied:440,advance:60.75,due:0}}).mount();await surplus.flush();
setCash(surplus,500.75);await surplus.flush();
const discountInput=find(surplus.tree,node=>node.type==="input"&&node.props.type==="number"&&node.props.min==="0");
discountInput.props.onChange({target:{value:"10"}});await surplus.flush();
assert.equal(cashInput(surplus).props.value,"500.75","changing discount never silently removes intended advance cash");
assert.deepEqual([allocation(surplus,"applied"),allocation(surplus,"advance"),allocation(surplus,"due")],["৳ 440","৳ 60.75","৳ 0"]);
find(surplus.tree,n=>n.type==="textarea").props.onChange({target:{value:"Surplus reason"}});await surplus.flush();
const surplusSubmit=surplus.submit();assert.equal(surplus.calls.length,1);
assert.equal(JSON.parse(surplus.calls[0].options.body).amount,500.75);
assert.equal(JSON.parse(surplus.calls[0].options.body).discount_amount,10);
surplus.respond();await surplusSubmit;await surplus.flush();

const noteRules=fixture().mount();await noteRules.flush();
const noteField=()=>find(noteRules.tree,n=>n.type==="textarea");
const discountField=()=>find(noteRules.tree,n=>n.type==="input"&&n.props.type==="number"&&n.props.min==="0");
for(const amount of ["449.99","450.00","600.01"]){
  setCash(noteRules,amount);setNote(noteRules,"   ");await noteRules.flush();
  assert.equal(noteField().props.required,true,"Below or above the original invoice amount requires a remark");
  await noteRules.submit();await noteRules.flush();assert.equal(noteRules.calls.length,0);
}
setCash(noteRules,"600.00");await noteRules.flush();
assert.equal(noteField().props.required,false,"Exact original without discount remains optional even when excess becomes advance");
assert.equal(allocation(noteRules,"advance"),"৳ 150","Optional remark does not alter the proposed split");
const fresh=fixture({collectionData:{invoices:[{id:13,customer_id:7,invoice_number:"NEW",amount:600,received:0,status:"unpaid",billing_period:"2026-11"}]}}).mount();await fresh.flush();
const freshNote=()=>find(fresh.tree,n=>n.type==="textarea");
assert.equal(freshNote().props.required,false,"Exact issued cash without prior payments or discount is optional");
find(fresh.tree,n=>n.type==="input"&&n.props.type==="number"&&n.props.min==="0").props.onChange({target:{value:"0.50"}});
setCash(fresh,"599.50");await fresh.flush();
assert.equal(freshNote().props.required,true,"Authorized discount requires a reason even when cash equals the post-discount balance");
await fresh.submit();assert.equal(fresh.calls.length,0);
setNote(fresh," Discount reason ");await fresh.flush();
const discounted=fresh.submit();assert.equal(JSON.parse(fresh.calls[0].options.body).notes,"Discount reason");fresh.respond();await discounted;

const fullyPending=fixture({collectionData:{invoices:[{id:13,customer_id:7,invoice_number:"PENDING",amount:600,received:600,status:"unpaid",billing_period:"2026-11"}]}}).mount();await fullyPending.flush();
assert.equal(cashInput(fullyPending).props.value,"");
assert.match(text(fullyPending.tree),/no remaining balance/);
assert.doesNotMatch(text(fullyPending.tree),/✓ Paid|Payment approved/);

const multi=fixture().mount();multi.data.invoices.push({id:18,customer_id:7,invoice_number:"SAME-MONTH",amount:100,received:0,status:"unpaid",billing_period:"2026-11"});await multi.flush();
assert.equal(invoiceSelect(multi).type,"select");
assert.equal(invoiceSelect(multi).props.value,"","Multiple authoritative same-month invoices require an explicit choice");
await multi.submit();assert.equal(multi.calls.length,0);
chooseInvoice(multi,18);await multi.flush();assert.equal(invoiceSelect(multi).props.value,"18");
const forbiddenChoice=fixture().mount();forbiddenChoice.data.invoices.push({id:18,customer_id:7,invoice_number:"ANOTHER",amount:100,received:0,status:"unpaid",billing_period:"2026-11"});await forbiddenChoice.flush();chooseInvoice(forbiddenChoice,12);await forbiddenChoice.flush();
assert.equal(invoiceSelect(forbiddenChoice).props.value,"");setCash(forbiddenChoice,100);await forbiddenChoice.flush();
await forbiddenChoice.submit();assert.equal(forbiddenChoice.calls.length,0,"tampering the invoice choice cannot submit another customer's invoice");
const foreignCustomer=fixture({collectionData:{initialCustomer:{id:8,client_code:"C-008",name:"Foreign"}}}).mount();await foreignCustomer.flush();
assert.equal(find(foreignCustomer.tree,node=>node.type==="form"),undefined);assert.equal(foreignCustomer.calls.length,0);
const revoked=fixture().mount();await revoked.flush();revoked.update({allowed:false});await revoked.flush();
assert.equal(find(revoked.tree,node=>node.type==="form"),undefined);assert.equal(revoked.calls.length,0);
const invalidAmounts=fixture().mount();await invalidAmounts.flush();setCash(invalidAmounts,"1.999");await invalidAmounts.flush();await invalidAmounts.submit();await invalidAmounts.flush();
assert.equal(invalidAmounts.calls.length,0);assert.match(text(invalidAmounts.tree),/Use at most two decimal places/);
setCash(invalidAmounts,600);find(invalidAmounts.tree,node=>node.type==="input"&&node.props.type==="number"&&node.props.min==="0").props.onChange({target:{value:"451"}});
await invalidAmounts.flush();await invalidAmounts.submit();await invalidAmounts.flush();
assert.equal(invalidAmounts.calls.length,0);assert.match(text(invalidAmounts.tree),/Check the payment amount and discount/);

// A confirmed local submission must not leave a stale approval claim after the
// server's amounts change while the status remains partially paid.
for (const changed of [{ due:500, received:200 }, { period:"2026-12" }, { customerId:8 }, { status:"paid" }]) {
  const row = fixture().mount("BillingStatusAction");
  find(row.tree, node => node.type === "button" && node.props["data-menu-key"] === "receive-bill").props.onClick();await row.flush();
  const dialog = find(row.tree, node => typeof node.type === "function" && node.type.name === "QuickCollectDialog");
  assert.ok(dialog);dialog.props.onSubmitted();await row.flush();
  assert.match(text(row.tree), /Payment submitted.*Check approval/);
  row.update({});await row.flush();
  assert.doesNotMatch(text(row.tree), /approval pending/i,"unchanged amounts after a possible rejection never imply the payment is still pending");
  row.update(changed);await row.flush();
  assert.doesNotMatch(text(row.tree), /Payment submitted.*Check approval/, "ledger/customer/month changes clear the local submission notice");
  if(changed.period || changed.customerId || changed.status === "paid")assert.equal(find(row.tree,node=>typeof node.type === "function"&&node.type.name === "QuickCollectDialog"),undefined);
}
f.update({ due:300, received:300, status:"partial" });await f.flush();
assert.doesNotMatch(text(f.tree), /Approval pending/);
assert.match(text(f.tree), /Check payment history for current status/, "an open submission dialog does not claim approval or continued pending after a ledger update");

const latest = fixture().mount("BillingStatusAction", { status:"paid", period:undefined });
assert.equal(latest.loads.length,0,"paid rows do not read receipt data until their menu opens");
find(latest.tree,node=>node.type==="details").props.onToggle({currentTarget:{open:true}});await latest.flush();
const latestChild=find(latest.tree,node=>typeof node.type==="function"&&node.type.name==="ApprovedReceiptLink");assert.ok(latestChild);
latest.mount(latestChild.type,latestChild.props);await latest.flush();
assert.deepEqual(latest.loads,["/billing/collections?customer_id=7&view=approved-receipt"]);
assert.match(text(latest.tree),/Latest Approved Receipt/);
assert.equal(find(latest.tree,node=>node.type==="a")?.props.href,"/billing/payment-receipt?payment_id=31");
const noReceipt = fixture({receiptData:{customer_id:7,billing_period:null,receipt_payment_id:null}}).mount("BillingStatusAction",{status:"paid",period:undefined});
find(noReceipt.tree,node=>node.type==="details").props.onToggle({currentTarget:{open:true}});await noReceipt.flush();
assert.match(text(noReceipt.tree),/Payment History/);
const missingChild=find(noReceipt.tree,node=>typeof node.type==="function"&&node.type.name==="ApprovedReceiptLink");
noReceipt.mount(missingChild.type,missingChild.props);await noReceipt.flush();
assert.match(text(noReceipt.tree),/Approved receipt unavailable/);assert.equal(find(noReceipt.tree,node=>node.type==="a"),undefined);
find(privatePaid.tree,node=>node.type==="details").props.onToggle({currentTarget:{open:true}});await privatePaid.flush();
assert.equal(find(privatePaid.tree,node=>typeof node.type==="function"&&node.type.name==="ApprovedReceiptLink"),undefined,"no view permission means no lazy receipt read");
assert.equal(privatePaid.loads.length,0);

// Execute the actual collection loader and shared Branch/POP predicate against
// isolated SQLite, including legacy invoices and the minimal receipt projection.
const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
 CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code TEXT,username TEXT,name TEXT,phone TEXT,monthly_bill REAL,expire_date TEXT,billing_status TEXT,present_address TEXT,address TEXT,box_id INTEGER,package_id INTEGER,mikrotik_router_id INTEGER,archived_at TEXT);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,mikrotik_router_id INTEGER);
 CREATE TABLE config_options(id INTEGER PRIMARY KEY,name TEXT,parent_id INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  ${process.getBuiltinModule('fs').readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,invoice_number TEXT,customer_id INTEGER,package_id INTEGER,amount REAL,status TEXT,due_date TEXT,issue_date TEXT,billing_period TEXT,archived_at TEXT);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT,approved_at TEXT,payment_date TEXT);
 INSERT INTO erp_mikrotik_routers VALUES(1,10,1,1),(2,20,2,1);
 INSERT INTO staff_branch_scopes VALUES(19,10,1);
 INSERT INTO staff VALUES(19,'Cashier',1);
 INSERT INTO packages VALUES(1,'Basic',1),(2,'Foreign',2);
 INSERT INTO customers(id,client_code,username,name,phone,package_id,mikrotik_router_id) VALUES
   (7,'C-007','ppp7','Customer 7','01000000000',1,1),(8,'C-008','ppp8','Foreign',NULL,2,2),(9,'C-009','ppp9','No receipt',NULL,1,1);
 INSERT INTO invoices VALUES
   (71,'LEGACY-CURRENT',7,1,600,'partial','2026-11-30','2026-11-03',NULL,NULL),
   (72,'LEGACY-OLD',7,1,500,'partial','2026-10-31','2026-10-03',NULL,NULL),
   (73,'NO-MONTH',7,1,100,'unpaid',NULL,NULL,NULL,NULL),
   (74,'ARCHIVED',7,1,100,'paid',NULL,'2026-11-01','2026-11','2026-11-02'),
   (75,'OLDER-PAID',7,1,100,'paid',NULL,'2026-09-01','2026-09',NULL),
   (76,'LATEST-PAID',7,1,200,'paid',NULL,'2026-10-01','2026-10',NULL),
   (77,'CANCELLED',7,1,100,'cancelled',NULL,'2026-11-01','2026-11',NULL),
   (81,'FOREIGN',8,2,100,'paid',NULL,'2026-11-01','2026-11',NULL);
 INSERT INTO payments VALUES
   (710,71,7,100,0,'completed','2026-11-20 10:00:00','2026-11-20'),
   (711,71,7,50,0,'pending','2026-11-25 10:00:00','2026-11-25'),
   (712,71,7,10,0,'completed',NULL,'2026-11-25'),
   (713,81,7,100,0,'completed','2026-11-26 10:00:00','2026-11-26'),
   (714,74,7,100,0,'completed','2026-11-26 10:00:00','2026-11-26'),
   (715,81,8,100,0,'completed','2026-11-26 10:00:00','2026-11-26'),
   (716,71,7,20,0,'completed','2026-11-22 10:00:00','2026-11-22'),
   (720,72,7,50,0,'completed','2026-10-20 10:00:00','2026-10-20'),
   (750,75,7,100,0,'completed','2026-09-02 10:00:00','2026-09-02'),
   (760,76,7,200,0,'completed','2026-10-02 10:00:00','2026-10-02');
`);
const sqlCalls=[];
function statement(sql,args=[]) {
  return {
    bind(...values){
      assert.ok(values.length<=100,"A D1 statement supports at most 100 bound parameters");
      return statement(sql,values);
    },
    async first(){sqlCalls.push(sql);return sqlite.prepare(sql).get(...args)??null;},
    async all(){sqlCalls.push(sql);return {results:sqlite.prepare(sql).all(...args)};},
    run(){throw new Error("Receipt/invoice reads must never write");},
  };
}
let principal={staffId:19,role:"cashier",name:"Cashier",permissions:["payments.view","payments.create"]};
const scopeExports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync("app/lib/customer-branch-scope.server.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:scopeExports});
const providerExports={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync("app/lib/provider-payment-history.server.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
 exports:providerExports,Response,require:name=>{if(name==="./customer-branch-scope.server")return scopeExports;throw Error(name);}
});
const staffExports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync("app/lib/payment-staff.server.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:staffExports});
const metadataExports={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync("app/lib/payment-referenced-months.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:metadataExports});
const routeExports={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync("app/routes/daily-collection.tsx","utf8"),{fileName:"daily-collection.tsx",compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{
 exports:routeExports,URL,Response,Intl,Date,console,
 require(name){
   if(name==="../lib/billing-discount")return vatExports;
   if(name==="../lib/display-format")return displayExports;
   if(name==="../lib/transfer-access")return {authorizedExport:()=>{throw Error("No export during loader receipt tests");}};
   if(name==="../lib/cascade.server")return {cascade:process.getBuiltinModule("node:module").createRequire(import.meta.url)("./fixtures/cascade-route-fixture.cjs").fixtureCascade};
   if(name==="../lib/auth.server")return {getStaffSession:async()=>principal,hasPermission:(actor,key)=>actor?.permissions.includes("*")||actor?.permissions.includes(key)};
   if(name==="../lib/customer-branch-scope.server")return scopeExports;
   if(name==="../lib/provider-payment-history.server")return providerExports;
   if(name==="../lib/payment-staff.server")return staffExports;
   if(name==="../lib/payment-referenced-months")return metadataExports;
   if(name==="../components/use-staff-list-refresh")return {useStaffListRefresh:()=>{}};
   if(name==="../lib/customer-updates")return {publishCustomerUpdate(){}};
   if(name==="../lib/ui-settings.server")return {requirePrint:async()=>{}};
   if(["react","react-router","react/jsx-runtime","../components/BillingStatusAction","../components/BillReceiveButton","../components/NagadSandboxRunner","../components/use-preference-menu","../lib/use-ui-language","../locales"].includes(name)||name.endsWith(".css"))return {};
   if(name.endsWith("/UnifiedSearchBar"))return sharedSearch;
      throw new Error("Unexpected collection import "+name);
 }
});
const request=(query)=>routeExports.loader({request:new Request("https://erp.example.invalid/billing/collections?"+query),context:{cloudflare:{env:{DB:{prepare:statement}}}}});
const receiptQuery="customer_id=7&view=approved-receipt";
const cashier=principal;
for(const deniedActor of [null,{...cashier,permissions:[]}]){
 principal=deniedActor;sqlCalls.length=0;await assert.rejects(request(receiptQuery),error=>error.status===403);assert.equal(sqlCalls.length,0,"unauthorized receipt lookups cannot read customer or payment data");
}
principal=cashier;
for(const invalid of ["","0","-7","7.0","bad","9007199254740993"]){sqlCalls.length=0;await assert.rejects(request("view=approved-receipt&customer_id="+invalid),error=>error.status===400);assert.equal(sqlCalls.length,0);}
await assert.rejects(request(receiptQuery+"&billing_period=2026-13"),error=>error.status===400);
sqlCalls.length=0;await assert.rejects(request("customer_id=8&view=approved-receipt"),error=>error.status===404);
assert.equal(sqlCalls.some(sql=>sql.includes("FROM payments p")),false,"foreign customer is rejected before receipt data is read");
let response=await request(receiptQuery);assert.equal(response.headers.get("Cache-Control"),"no-store");
assert.deepEqual(await response.json(),{customer_id:7,billing_period:null,receipt_payment_id:716},"latest actual approved receipt excludes pending, unapproved, archived and mismatched invoices");
assert.deepEqual(await (await request(receiptQuery+"&billing_period=2026-10")).json(),{customer_id:7,billing_period:"2026-10",receipt_payment_id:720},"legacy invoice issue month scopes the receipt correctly");
assert.equal((await (await request(receiptQuery+"&billing_period=2026-12")).json()).receipt_payment_id,null,"no current-month receipt is invented");
assert.equal((await (await request("customer_id=9&view=approved-receipt")).json()).receipt_payment_id,null,"no approved records yields an explicit unavailable result");
const linked=await request("customer_id=7");
assert.equal(linked.referencedMonthsAvailable,false);
sqlite.exec(fs.readFileSync("migrations/0162_payment_referenced_months.sql","utf8"));
assert.equal((await request("customer_id=7")).referencedMonthsAvailable,true);
assert.deepEqual(await (await request(receiptQuery)).json(),{customer_id:7,billing_period:null,receipt_payment_id:716},"Receipt lookup shape does not change when the add-on is enabled");
// Apply the canonical settlement schema to the isolated ledger fixture only.
// Slice the table/index DDL from the real migration; RBAC seeds are outside this fixture.
const settlementMigration=fs.readFileSync("migrations/0137_payment_settlement_migration.sql","utf8");
const settlementStart=settlementMigration.indexOf("CREATE TABLE IF NOT EXISTS payment_settlements (");
const settlementEnd=settlementMigration.indexOf("-- All legacy payments remain untouched",settlementStart);
assert.ok(settlementStart>=0&&settlementEnd>settlementStart,"Canonical settlement DDL must exist");
sqlite.exec("CREATE TABLE branches(id INTEGER PRIMARY KEY); CREATE TABLE pops(id INTEGER PRIMARY KEY,name TEXT,branch_id INTEGER);");
sqlite.exec(settlementMigration.slice(settlementStart,settlementEnd));
sqlite.exec("CREATE TABLE IF NOT EXISTS erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT)");
sqlite.exec("ALTER TABLE payments ADD COLUMN payer_phone TEXT");
for(const column of ["received_by","entry_by","approved_by","advance_amount","payment_method","transaction_id","reference","notes","created_at"])
  sqlite.exec("ALTER TABLE payments ADD COLUMN "+column);
sqlite.exec(`
 ALTER TABLE config_options ADD COLUMN category;
 ALTER TABLE customers ADD COLUMN assigned_to;
 ALTER TABLE config_options ADD COLUMN status;
 CREATE TABLE payment_change_history(id INTEGER PRIMARY KEY,payment_id,field_name,old_value,new_value,created_at,changed_by);
 UPDATE payments SET referenced_months_json='["2026-10","2026-12"]' WHERE id=716;
 UPDATE payments SET referenced_months_json='["2026-09"]' WHERE id=715;
`);
const ledger=await request("period=monthly&period_value=2026-11");
assert.deepEqual(Array.from(ledger.payments.find(payment=>payment.id===716).referenced_months),["2026-10","2026-12"]);
assert.equal(ledger.payments.find(payment=>payment.id===716).referenced_months_json,undefined);
assert.equal(ledger.payments.some(payment=>payment.id===715),false,"Foreign customer's referenced months remain absent from scoped Daily Collection");
for(const filter of ["received_by=Sam","approved_by=0","entry_by=1&entry_by=bogus","approved_by=&approved_by=21","received_by=20,21","received_by=9007199254740992"]){
  sqlCalls.length=0;
  await assert.rejects(request(filter),error=>error.status===400);
  assert.equal(sqlCalls.length,0,"An invalid staff filter cannot fall back to the unfiltered ledger");
}
sqlite.exec(`
  INSERT INTO staff VALUES(20,'Sam',1),(21,'Sam',1),(22,'Inactive',0),(23,'Other branch',1);
  INSERT INTO staff_branch_scopes VALUES(20,10,1),(22,10,1),(23,20,2);
  INSERT INTO pops(id) VALUES(81);
  INSERT INTO staff_direct_pop_scopes(staff_id,pop_id) VALUES(19,81),(21,81);
  UPDATE payments SET received_by=20,entry_by=19,approved_by=21,payment_method='bkash' WHERE id IN (710,715);
  UPDATE payments SET received_by=21,entry_by=20,approved_by=19,payment_method='bkash' WHERE id=716;
  UPDATE payments SET advance_amount=0 WHERE id IN (710,715,716);
  UPDATE payments SET received_by=21,entry_by=20,approved_by=21,payment_method='sslcommerz',advance_amount=5 WHERE id=712;
  INSERT INTO payment_settlements(payment_id,invoice_id,customer_id,gateway,amount,settlement_mode,verification_source)
    SELECT id,invoice_id,customer_id,'bkash',amount,'auto','provider-server-verify:inquiry' FROM payments WHERE id IN (710,715,716);
  INSERT INTO payment_settlements(payment_id,invoice_id,customer_id,gateway,amount,settlement_mode,verification_source)
    SELECT id,invoice_id,customer_id,'sslcommerz',amount,'auto','callback' FROM payments WHERE id=712;
`);
const filterQuery="tab=paybill&from=2026-11-01&to=2026-11-30&received_by=20&approved_by=21&entry_by=19";
const filtered=await request(filterQuery);
assert.equal(filtered.collectionTab,"paybill");
assert.deepEqual(Array.from(filtered.staff,member=>member.id),[19,20,21],"Active peers include direct POP and branch assignments");
assert.deepEqual(Array.from(filtered.provider.rows,p=>p.id),[710],"Identical staff names are distinct; a matching receiver cannot bypass customer scope");
assert.equal((await request(filterQuery+"&period=daily&period_value=2026-10-20")).provider.rows.length,0);
const scopedPeriod="period=monthly&period_value=2026-11";
const selectedReceivers="received_by=20&received_by=21&received_by=20";
const idsOf=items=>Array.from(items,item=>item.id).sort((a,b)=>a-b);
const usual=await request(scopedPeriod+"&"+selectedReceivers);
assert.deepEqual(Array.from(usual.receivedBy),["20","21"]);
assert.deepEqual(idsOf(usual.payments),[710,712,716],"Either receiver matches and the foreign customer's receipt is excluded");
assert.equal(usual.total,3);
assert.equal(usual.summary.transactions,3);
assert.equal(usual.summary.received,135,"Each collection and its advance are counted once even with a repeated ID");
assert.deepEqual(Array.from(usual.methodTotals,row=>[row.method,row.transactions,row.received]),[["bkash",2,120],["sslcommerz",1,15]]);
const sourceQuery=scopedPeriod+"&"+selectedReceivers;
assert.deepEqual(idsOf((await request(sourceQuery+"&tab=webhook")).provider.rows),[712],"Webhook tab retains its historic scoped population");
const legacyPaybillHistory=(await request(sourceQuery+"&tab=paybill")).provider;
assert.deepEqual(idsOf(legacyPaybillHistory.rows),[710,716],"Legacy inquiry rows remain on their historic Paybill tab");
assert.ok(legacyPaybillHistory.rows.every(row=>row.channel==="unknown"),"Inquiry alone does not prove channel");
const combinedQuery=scopedPeriod+"&"+selectedReceivers+"&approved_by=19&approved_by=21&entry_by=20";
const combined=await request(combinedQuery);
assert.deepEqual(idsOf(combined.payments),[712,716],"OR within Received By and Approved By intersects with Entry By");
assert.deepEqual(idsOf((await request(combinedQuery+"&tab=webhook")).provider.rows),[712]);
assert.equal(combined.summary.received,35);
assert.deepEqual(idsOf((await request(scopedPeriod+"&received_by=20&entry_by=20")).payments),[]);
assert.deepEqual(idsOf((await request(scopedPeriod+"&received_by=")).payments),idsOf(ledger.payments),"All and an old blank GET parameter agree");
const manyIds=new URLSearchParams(scopedPeriod);
for(let id=1001;id<1120;id++)manyIds.append("received_by",String(id));
manyIds.append("received_by","20");
assert.deepEqual(idsOf((await request(manyIds.toString())).payments),[710],"Selecting over 100 staff remains scoped and within D1's bind limit");
sqlite.exec(`
  WITH RECURSIVE n(i) AS (VALUES(1001) UNION ALL SELECT i+1 FROM n WHERE i<1201)
    INSERT INTO payments(id,customer_id,invoice_id,amount,payment_method,payment_date,payment_status)
    SELECT i,7,71,1,'rocket','2026-11-30','completed' FROM n;
  INSERT INTO payment_settlements(payment_id,invoice_id,customer_id,gateway,amount,settlement_mode)
    SELECT id,invoice_id,customer_id,'rocket',amount,'auto' FROM payments WHERE id BETWEEN 1001 AND 1201;
`);
const history=(await request("tab=webhook&from=2026-11-01&to=2026-11-30&limit=100")).provider;
assert.equal(history.rows.filter(p=>p.payment_method==="rocket").length,100);
assert.equal(history.total,202);
const prior=(await request("tab=webhook&from=2026-11-01&to=2026-11-30&limit=100&page=3")).provider;
assert.equal(prior.rows.length,2,"Older evidence stays reachable after paginating provider receipts");
const unmatchedDdl=fs.readFileSync("migrations/0029_customer_payment_matching.sql","utf8");
sqlite.exec(unmatchedDdl.slice(unmatchedDdl.indexOf("CREATE TABLE IF NOT EXISTS unmatched_payments ("),unmatchedDdl.indexOf("CREATE TABLE IF NOT EXISTS payment_reassignment_requests (")));
sqlite.exec(`
  INSERT INTO unmatched_payments(receipt_number,entered_customer_code,amount,payment_method,payment_date,created_by) VALUES
    ('fixture-1','U1',40,'bkash','2026-11-20',19),('fixture-2','U2',40,'nagad','2026-11-21',NULL),('fixture-3','U3',55,'bkash','2026-11-22',20);
  WITH RECURSIVE people(id) AS (VALUES(100) UNION ALL SELECT id+1 FROM people WHERE id<420)
    INSERT INTO staff SELECT id,'Staff '||id,1 FROM people;
`);
principal={...cashier,role:"super_admin",permissions:["*"]};
assert.equal((await request("period=custom")).staff.length,325,"Eligible staff after position 300 remain available");
const reviewRows=async query=>(await request("tab=paybill&period=custom&status=unmatched"+query)).provider.rows.filter(p=>p.kind==="unmatched");
assert.equal((await reviewRows("")).length,3);
assert.deepEqual(Array.from(await reviewRows("&entry_by=19"),p=>p.receipt_number),["fixture-1"]);
assert.deepEqual(Array.from(await reviewRows("&entry_by=20&entry_by=19&entry_by=20"),p=>p.receipt_number),["fixture-3","fixture-1"]);
for(const role of ["received_by","approved_by"])
  assert.equal((await reviewRows("&"+role+"=19&"+role+"=20")).length,0,"Unmatched receipts have no "+role);
principal=cashier;
assert.equal(linked.invoices.find(invoice=>invoice.id===71).billing_period,"2026-11","legacy nullable billing_period uses actual issue month");
assert.equal(linked.invoices.find(invoice=>invoice.id===72).billing_period,"2026-10");
assert.equal(linked.invoices.find(invoice=>invoice.id===73).billing_period,null,"unknown issue month stays unknown");
assert.ok(linked.invoices.every(invoice=>invoice.customer_id===7));
assert.equal(linked.invoices.find(invoice=>invoice.id===71).received,180,"the available balance includes pending as well as completed payments");
assert.equal(linked.invoices.find(invoice=>invoice.id===76).received,200,"the latest real paid invoice is returned for advance collection");
assert.equal(linked.invoices.some(invoice=>[74,75,77,81].includes(invoice.id)),false,"archived, older paid, cancelled and foreign invoices are excluded");
assert.equal(linked.canCreateInvoice,false);
const emptyLinked=await request("customer_id=9");assert.equal(emptyLinked.invoices.length,0);assert.equal(emptyLinked.initialCustomer.id,9);
for(const permissions of [[...cashier.permissions,"billing.create_invoice"],[...cashier.permissions,"billing.view"]]){
 principal={...cashier,permissions};assert.equal((await request("customer_id=9")).canCreateInvoice,false,"Create Bill requires the existing page and invoice-creation permissions");
}
principal={...cashier,permissions:[...cashier.permissions,"billing.view","billing.create_invoice"]};
assert.equal((await request("customer_id=9")).canCreateInvoice,true);
sqlCalls.length=0;await assert.rejects(request("customer_id=8"),error=>error.status===404);
assert.equal(sqlCalls.some(sql=>sql.includes("FROM invoices i")),false,"invoice creation permission never bypasses customer scope");
sqlite.close();
console.log("PASS Billing status action: Paid/No invoice collection, explicit cross-month choice, paid-invoice advance and surplus allocation, customer/permission locks, pending balance, duplicate/uncertain guards, scoped Create Bill, approval acknowledgement and approved receipt scope");
const profileSource=fs.readFileSync('app/routes/customers.$customerId.tsx','utf8');
const legacyButtonSource=fs.readFileSync('app/components/BillReceiveButton.tsx','utf8');
const billingListSource=fs.readFileSync('app/routes/billing-list.tsx','utf8');
assert.match(profileSource,/<BillReceiveButton id=\{Number\(c\.id\)\} paid=\{false\} allowed=\{canReceivePayment\}/);
assert.doesNotMatch(profileSource,/billing\/collections\?customer_id=/);
assert.match(legacyButtonSource,/<QuickCollectDialog key=/);
assert.match(legacyButtonSource,/phone=\{phone\} period=\{period\}.*allowed=\{allowed\}/);
assert.match(billingListSource,/receivePeriod=\{d\.billingPeriod\}/);
await import("./test-bill-receive-invoice-print.mjs");
