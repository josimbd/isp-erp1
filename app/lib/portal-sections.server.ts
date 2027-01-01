import {isPortalSection,type PortalSection} from "./portal-sections";
export const PORTAL_SECTIONS_KEY="client_portal_hidden_sections.v1";
/** Sections switched off for every client of this installation. Unreadable settings hide nothing. */
export async function hiddenPortalSections(db:D1Database):Promise<PortalSection[]>{
 try{
  const row=await db.prepare("SELECT value FROM settings WHERE key=?").bind(PORTAL_SECTIONS_KEY).first<{value:string}>();
  const saved=JSON.parse(row?.value||"[]") as unknown;return Array.isArray(saved)?saved.filter(isPortalSection):[];
 }catch{return [];}
}
