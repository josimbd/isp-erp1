import type { ReactNode } from "react";
import type { EntryField, EntrySection } from "../lib/customer-entry";
import { useUiLanguage } from "../lib/use-ui-language";

// Decorative line icons are keyed by field identity, never by translated labels.
const paths = {
  person: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z",
  location: "M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z M12 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
  calendar: "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z M7 3v4 M17 3v4 M3 10h18",
  phone: "M8 3H5a2 2 0 0 0-2 2c0 9 7 16 16 16a2 2 0 0 0 2-2v-3l-5-2-2 2a12 12 0 0 1-6-6l2-2-2-5Z",
  lock: "M6 11h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2Z M8 11V7a4 4 0 1 1 8 0v4",
  mail: "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z M2 7l10 7L22 7",
  network: "M12 19h.01 M8 15a6 6 0 0 1 8 0 M5 11a10 10 0 0 1 14 0 M2 7a15 15 0 0 1 20 0",
  package: "M3 7l9-4 9 4-9 4-9-4Z M3 7v10l9 4 9-4V7 M12 11v10",
  money: "M3 6h18v12H3z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z M6 12h.01 M18 12h.01",
  field: "M4 5h16v14H4z M7 9h10 M7 13h7",
} as const;
function iconFor(field: string): keyof typeof paths {
  if (/(date|month|day|expiry)/.test(field)) return "calendar";
  if (/(zone|district|thana|upazila|address|location|latitude|longitude|road|house|box)/.test(field)) return "location";
  if (/(mobile|phone)/.test(field)) return "phone";
  if (/(password|secret)/.test(field)) return "lock";
  if (/email/.test(field)) return "mail";
  if (/(server|protocol|profile|network|connection_type|fiber|router)/.test(field)) return "network";
  if (/(package|product|service)/.test(field)) return "package";
  if (/(bill|price|amount)/.test(field)) return "money";
  if (/(name|user|client_type|connected|assigned|reference|affiliate|personal)/.test(field)) return "person";
  return "field";
}
export function ClientFieldIcon({field}: {field: string}) {
  return <svg className="client-field-icon" aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={paths[iconFor(field)]}/></svg>;
}
export function ClientSectionHeader({title, tone}: {title: string; tone: string}) {
  const {t} = useUiLanguage();
  return <header className="client-section-heading"><span className="client-section-icon"><ClientFieldIcon field={tone === "contact" ? "location" : tone === "network" ? "network" : tone === "service" ? "service" : "personal"}/></span><div><h2>{title}</h2><small>{t("Required fields")} <em className="client-required" aria-hidden="true">*</em></small></div></header>;
}

// Apply the reference arrangement only to the complete, canonical contact
// group; a tenant's custom/hidden/reordered fields retain the normal layout.
export function isReferenceContactLayout(fields: readonly EntryField[]): boolean {
  const expected = ["mobile_number","phone","email","district","upazila","road_number","house_number","present_address","permanent_address","facebook_url","linkedin_url","twitter_url","ekyc","location"];
  const visible = fields.filter(f=>f.section==="contact"&&!f.hidden);
  return visible.length===expected.length && visible.every((f,i)=>f.kind==="standard"&&f.id===expected[i]);
}
// The existing standard note stays hidden whenever the tenant disables it.
// In the standard staff/affiliate sequence, show it once on that same row;
// deliberately customized note sections and staff ordering are left alone.
export function referenceServiceNote(visible: EntryField[], fields: readonly EntryField[], section: EntrySection): EntryField[] {
  const note=fields.find(f=>f.id==="special_note"&&f.kind==="standard"&&!f.hidden&&f.section==="identity");
  if(!note)return visible;
  const identity=fields.filter(f=>f.section==="identity"&&f.kind==="standard"&&!f.hidden);
  if(identity.at(-1)?.id!==note.id)return visible;
  const service=fields.filter(f=>f.section==="service"&&!f.hidden);
  const tail=["reference_by","connected_by","assigned_to","affiliate_id"];
  const start=service.findIndex(f=>f.id===tail[0]);
  if(start<0||!tail.every((id,i)=>service[start+i]?.id===id))return visible;
  if(section==="identity")return visible.filter(f=>f.id!==note.id);
  if(section!=="service")return visible;
  const at=visible.findIndex(f=>f.id==="affiliate_id");
  return at<0?visible:[...visible.slice(0,at+1),note,...visible.slice(at+1)];
}

/** Two main cards for the standard client layout. Separately configured or
 * reordered sections retain their titles, position and visibility. */
export function ClientGroupedSections({sections,children,extra}:{
  sections:readonly {id:EntrySection;label:string}[];
  children:ReactNode[];
  extra?:ReactNode;
}) {
  const {t}=useUiLanguage();
  const parts=sections.map(({id,label},i)=>({id,title:t(label),content:children[i]}));
  const groups:Array<{id:EntrySection;title:string;parts:typeof parts}>=[];
  for(let i=0;i<parts.length;i++){
    const first=parts[i],next=parts[i+1];
    const personal=first.id==="identity"&&next?.id==="contact";
    const service=first.id==="network"&&next?.id==="service";
    if(personal||service){
      const defaults=personal?[t("Personal Information"),t("Contact Information")]:[t("Network & Product Information"),t("Service Information")];
      const title=first.title===defaults[0]&&next.title===defaults[1]
        ?t(personal?"Personal & Contact Information":"Network, Product & Service Information")
        :first.title+" / "+next.title;
      groups.push({id:first.id,title,parts:[first,next]});i++;
    }else groups.push({id:first.id,title:first.title,parts:[first]});
  }
  return <>{groups.map((group,index)=><section key={group.id} className="new-customer-card client-grouped-card" data-help-section="" data-tone={group.id} data-form-group={group.parts.map(part=>part.id).join(" ")}>
    <ClientSectionHeader title={group.title} tone={group.id}/>
    {group.parts.map(part=>part.content)}
    {index===groups.length-1&&extra&&<div className="client-form-extras">{extra}</div>}
  </section>)}{groups.length===0&&extra}</>;
}

// Keep server/protocol with the actual package/profile selection in the default
// entry arrangement. Custom section/order overrides remain authoritative.
export function referenceServiceConnectionFields(visible: EntryField[], fields: readonly EntryField[], section: EntrySection): EntryField[] {
  const network=fields.filter(f=>f.section==="network"&&!f.hidden);
  const service=fields.filter(f=>f.section==="service"&&!f.hidden);
  const start=["client_code","package_id","monthly_bill_override","mikrotik_profile"];
  if(network[0]?.id!=="package_server"||network[1]?.id!=="protocol_type"||!network.slice(0,2).every(f=>f.kind==="standard")||!start.every((id,i)=>service[i]?.id===id&&service[i].kind==="standard"))return visible;
  if(section==="network")return visible.filter(f=>f.id!=="package_server"&&f.id!=="protocol_type");
  if(section!=="service"||!start.every((id,i)=>visible[i]?.id===id))return visible;
  return [network[0],network[1],visible[1],visible[3],visible[0],visible[2],...visible.slice(4)];
}

// Only group adjacent controls. This preserves each tenant's visible field order
// and keeps the supplemental trace outside the normal four-column rows.
export function renderClientRows(
  fields: EntryField[], section: EntrySection, render: (field: EntryField) => ReactNode,
  addressLabel: string,
) {
  const groupFor = (id: string) => {
    if (section==="service" && ["reference_by","connected_by","assigned_to","affiliate_id","special_note"].includes(id)) return "client-service-staff-row";
    if (["present_address","permanent_address"].includes(id)) return "client-address-row";
    if (["registration_form_no","customer_photo","registration_form_photo","nid_photo","nid_back_photo"].includes(id)) return "client-upload-row";
    if (["facebook_url","linkedin_url","twitter_url"].includes(id)) return "client-social-fields";
    if (id==="is_vip") return "client-form-flags";
    return "";
  };
  const nodes: ReactNode[] = [];
  for (let i=0; i<fields.length; i++) {
    const field=fields[i], group=groupFor(field.id);
    if (!group) { nodes.push(render(field)); continue; }
    const children=[render(field)];
    while (i+1<fields.length && groupFor(fields[i+1].id)===group) children.push(render(fields[++i]));
    const address=group==="client-address-row";
    nodes.push(<div key={field.id} className={group} role={address?"group":undefined} aria-label={address?addressLabel:undefined}>{children}</div>);
  }

  return nodes;
}
