// Parts of the client portal an ISP may switch off. Service details, billing
// and payment always stay, so a client can never be left unable to pay.
export const PORTAL_SECTIONS=[
 {key:"support",en:"Support Chat",bn:"সাপোর্ট চ্যাট"},
 {key:"usage",en:"My Internet Usage Graph",bn:"ইন্টারনেট ব্যবহারের গ্রাফ"},
 {key:"location",en:"My Internet Connection Location",bn:"সংযোগের লোকেশন"},
 {key:"nid",en:"My National ID (NID)",bn:"জাতীয় পরিচয়পত্র (NID)"},
 {key:"changes",en:"Customer Change Log",bn:"পরিবর্তনের ইতিহাস"}
] as const;
export type PortalSection=typeof PORTAL_SECTIONS[number]["key"];
export const isPortalSection=(v:unknown):v is PortalSection=>PORTAL_SECTIONS.some(s=>s.key===v);
