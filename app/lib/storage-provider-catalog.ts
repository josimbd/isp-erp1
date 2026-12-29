/** Presentation-only presets. Never substitute catalog URLs for configured endpoints. */
export type StoragePreset={id:string;name:string;kind?:string;detail:string;guide?:string;initials:string;color:string;selfHosted?:boolean};
export type StoragePresetGroup={label:string;items:readonly StoragePreset[]};
const item=(id:string,name:string,initials:string,color:string,guide?:string,kind?:string,selfHosted=false):StoragePreset=>({id,name,initials,color,guide,kind,selfHosted,detail:kind?"Requires an admitted private adapter, account credentials and verified free quota.":"Reference only: not an active storage adapter."});
export const storageProviderCatalog:readonly StoragePresetGroup[]=[
 {label:"Self-hosted & own server",items:[
  item("minio","MinIO / Garage / Custom S3","S3","#C72C48",undefined,"s3_compatible",true),
  item("nextcloud","Nextcloud / ownCloud","NC","#0082C9","https://docs.nextcloud.com/","webdav",true),
  item("ftp","FTP / SFTP (secure agent required)","FS","#64748B",undefined,undefined,true),
  item("webdav","Private HTTPS WebDAV","DAV","#64748B",undefined,"webdav",true),
  item("filebrowser","FileBrowser / HTTP Backup Agent","FB","#567C9D",undefined,undefined,true),
  item("rest","Custom REST Archive / Webhook","API","#6750A4",undefined,"custom_rest",true),
 ]},
 {label:"Firebase & Google Cloud",items:[
  item("firebase","Firebase Storage","F","#E67619","https://console.firebase.google.com","firebase_storage"),
  item("gcs","Google Cloud Storage","GC","#2671DB","https://console.cloud.google.com/storage","firebase_storage"),
  item("rtdb","Firebase Realtime Database","RT","#E67619","https://console.firebase.google.com","firebase_rtdb"),
  item("firestore","Firestore","FS","#E67619","https://console.firebase.google.com","firebase_firestore"),
 ]},
 {label:"S3-compatible cloud object storage",items:[
  item("r2","Cloudflare R2","R2","#E66C19","https://dash.cloudflare.com","cloudflare_r2"),
  item("b2","Backblaze B2","B2","#C42730","https://www.backblaze.com/cloud-storage","backblaze_b2"),
  item("oracle","Oracle Cloud Object Storage","O","#C74634","https://cloud.oracle.com","s3_compatible"),
  item("storj","Storj DCS","SJ","#1761FF","https://www.storj.io","s3_compatible"),
  item("idrive","IDrive e2","e2","#176BBD","https://www.idrive.com/e2/","s3_compatible"),
  item("filebase","Filebase","FB","#0C67CB","https://console.filebase.com","s3_compatible"),
  item("aws","AWS S3","S3","#B86C19","https://aws.amazon.com/s3/","s3_compatible"),
  item("wasabi","Wasabi","W","#16854B","https://wasabi.com/","s3_compatible"),
  item("spaces","DigitalOcean Spaces","DO","#0069FF","https://www.digitalocean.com/products/spaces","s3_compatible"),
  item("tencent","Tencent COS","TC","#0064D2","https://www.tencentcloud.com/products/cos","s3_compatible"),
  item("alibaba","Alibaba OSS","AO","#D55016","https://www.alibabacloud.com/product/object-storage-service","s3_compatible"),
  item("d1","Cloudflare D1","D1","#E66C19","https://dash.cloudflare.com","cloudflare_d1_backup"),
  item("kv","Cloudflare KV","KV","#E66C19","https://dash.cloudflare.com","cloudflare_kv"),
 ]},
 {label:"Developer & media storage",items:[
  item("supabase","Supabase Storage","SB","#18794E","https://supabase.com/dashboard","supabase_storage"),
  item("appwrite","Appwrite Storage","AW","#CE315E","https://cloud.appwrite.io"),
  item("cloudinary","Cloudinary","CL","#4259AF","https://console.cloudinary.com","cloudinary"),
  item("imagekit","ImageKit.io","IK","#1366DB","https://imagekit.io/dashboard"),
  item("uploadthing","Uploadthing","UT","#B71E2B","https://uploadthing.com/dashboard"),
 ]},
 {label:"Private Git & bot archive services",items:[
  item("github","GitHub Private Repo","GH","#374151","https://github.com/settings/tokens","github_private_vault"),
  item("gitlab","GitLab Private Repo","GL","#CB5329","https://gitlab.com/-/user_settings/personal_access_tokens","gitlab_private_vault"),
  item("hf","Hugging Face Private Dataset","HF","#A0710D","https://huggingface.co/settings/tokens"),
  item("telegram","Telegram Private Channel Bot","TG","#1184B9","https://t.me/BotFather"),
  item("discord","Discord Webhook Backup","DC","#565FDC","https://discord.com/developers/applications"),
 ]},
 {label:"Cloud drives",items:[
  item("mega","MEGA.nz","M","#C51E2D","https://mega.nz"),
  item("pcloud","pCloud","PC","#126D86","https://docs.pcloud.com"),
  item("box","Box.com","BOX","#0868B0","https://app.box.com/developers/console"),
  item("onedrive","OneDrive / Microsoft Graph","OD","#0867C6","https://portal.azure.com"),
  item("yandex","Yandex Disk","YD","#B57B08","https://oauth.yandex.com"),
  item("dropbox","Dropbox","DB","#0057E5","https://www.dropbox.com/developers/apps"),
 ]},
];
