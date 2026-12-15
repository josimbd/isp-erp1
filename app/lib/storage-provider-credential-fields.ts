// Client-safe field catalog only. Never import server credential material into UI.
export const storageCredentialFields:Readonly<Record<string,readonly string[]>>={
 oracle_storage:["readToken","writeToken"],external_storage:["readToken","writeToken"],prometheus_grafana:["readToken","writeToken"],
 firebase_rtdb:["clientEmail","privateKey"],upstash_redis:["token"],supabase_storage:["token"],
 cloudflare_r2:["token"],cloudflare_d1_backup:["token"],backblaze_b2:["region","keyId","applicationKey"],
 cloudinary:["apiKey","apiSecret"],github_private_vault:["token","branch"],telegram_backup:["token"],
};
export function providerCredentialFields(kind:string):readonly string[]{
 return Object.prototype.hasOwnProperty.call(storageCredentialFields,kind)?storageCredentialFields[kind]:[];
}
