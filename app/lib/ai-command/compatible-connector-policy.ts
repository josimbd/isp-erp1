// Pure preparation only. No fetch, provider credentials, model SDK, network
// validation service, automatic retries or dispatch in this review.
export const compatibleAdapters=["OPENAI","DEEPSEEK","GROQ","OPENROUTER","OPENAI_COMPATIBLE","CUSTOM_HTTPS"] as const;
type CompatibleAdapter=typeof compatibleAdapters[number];

export const aiProviderPresets=[
 {adapter_kind:"LOCAL_RULES",label:"Built-in AI",tier:1,connector:"LOCAL",credential_supported:false},
 {adapter_kind:"CLOUDFLARE_WORKERS_AI",label:"Cloudflare Workers AI",tier:2,connector:"UNVERIFIED_EXTERNAL",credential_supported:true},
 {adapter_kind:"GITHUB_COPILOT_SDK",label:"GitHub AI / Copilot",tier:3,connector:"UNVERIFIED_EXTERNAL",credential_supported:true},
 {adapter_kind:"GEMINI",label:"Google AI Studio Gemini",tier:4,connector:"UNVERIFIED_EXTERNAL",credential_supported:true},
 {adapter_kind:"GOOGLE_ANTIGRAVITY",label:"Google Antigravity Agent",tier:4,connector:"UNSUPPORTED_INTERFACE",credential_supported:false},
 {adapter_kind:"OPENAI",label:"OpenAI",tier:4,connector:"COMPATIBLE_PREPARATION_ONLY",credential_supported:true},
 {adapter_kind:"ANTHROPIC",label:"Claude / Anthropic",tier:4,connector:"UNVERIFIED_EXTERNAL",credential_supported:true},
 {adapter_kind:"DEEPSEEK",label:"DeepSeek",tier:4,connector:"COMPATIBLE_PREPARATION_ONLY",credential_supported:true},
 {adapter_kind:"GROQ",label:"Groq",tier:4,connector:"COMPATIBLE_PREPARATION_ONLY",credential_supported:true},
 {adapter_kind:"OPENROUTER",label:"OpenRouter",tier:4,connector:"COMPATIBLE_PREPARATION_ONLY",credential_supported:true},
 {adapter_kind:"OPENAI_COMPATIBLE",label:"OpenAI-compatible API",tier:4,connector:"COMPATIBLE_PREPARATION_ONLY",credential_supported:true},
 {adapter_kind:"CUSTOM_HTTPS",label:"Custom HTTPS (OpenAI-compatible)",tier:4,connector:"COMPATIBLE_PREPARATION_ONLY",credential_supported:true},
] as const;

// Metadata is never an outbound trust grant. Reject obvious local/reserved
// hosts, encoded/folded IPs, URL credentials, non-default port, query and
// fragment. A valid-looking public DNS name can still resolve privately;
// actual requests stay disabled until a trusted egress service enforces the
// approved origin, DNS/public-route validation, pinning and redirect denial.
export function canonicalPublicHttps(value:string):URL {
 if(typeof value!=="string"||value.length>500||value!==value.trim()||/[%\\\u0000-\u0020\u007f]|\/\.\.?(?:\/|$)/.test(value))throw Error("Invalid endpoint metadata");
 const u=new URL(value);
 if(u.protocol!=="https:"||u.username||u.password||u.search||u.hash||u.port||
  !/^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/i.test(u.hostname)||
  /\.(local|internal|localhost|test|invalid|example|onion|home|lan|arpa)$/i.test(u.hostname)) throw Error("Public HTTPS endpoint metadata required");
 if(/%|\\|\/\/|\.{2}/.test(u.pathname)||!/^\/[A-Za-z0-9_./-]*$/.test(u.pathname))throw Error("Unsupported endpoint path");
 return u;
}
const categories=["OPTICAL_SIGNAL","PON_STATE","PPPOE_STATE","SWITCH_UPLINK","GENERAL_GUIDE"] as const;
const conditions=["UNKNOWN","ONLINE","OFFLINE","MARGINAL","CRITICAL","INTERMITTENT"] as const;
const purposes=["READ_DIAGNOSTIC","DRAFT_SUPPORT","DRAFT_OUTAGE","DRAFT_GUIDE"] as const;
const languages=["BN","EN","BN_EN"] as const;
export type SafeDiagnosticSummary={
 category:typeof categories[number];condition:typeof conditions[number];purpose:typeof purposes[number];language:typeof languages[number];
};
function inSet<T extends string>(values:readonly T[],value:unknown):value is T{return typeof value==="string"&&(values as readonly string[]).includes(value)}
// Only a finite, reviewed vocabulary crosses the provider boundary. Do not
// redact free-text heuristically: reject it along with unknown object keys.
export function sanitizedDiagnosticSummary(input:unknown):SafeDiagnosticSummary {
 if(!input||typeof input!=="object"||Array.isArray(input))throw Error("Safe diagnostic summary required");
 const obj=input as Record<string,unknown>;
 if(Object.keys(obj).length!==4||!inSet(categories,obj.category)||!inSet(conditions,obj.condition)||!inSet(purposes,obj.purpose)||!inSet(languages,obj.language))throw Error("Unknown or unsafe diagnostic summary");
 return {category:obj.category,condition:obj.condition,purpose:obj.purpose,language:obj.language};
}
export function prepareCompatibleRequest(input:{
 adapter:CompatibleAdapter;configuredEndpoint:string;platformApprovedEndpoint:string;modelRef:string;summary:unknown;
}){
 if(!compatibleAdapters.includes(input.adapter))throw Error("Unsupported compatible adapter");
 const configured=canonicalPublicHttps(input.configuredEndpoint),approved=canonicalPublicHttps(input.platformApprovedEndpoint);
 if(configured.href!==approved.href)throw Error("Exact platform endpoint approval needed");
 if(!/^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,179}$/.test(input.modelRef)||input.modelRef.includes("://"))throw Error("Invalid configured model reference");
 const data=sanitizedDiagnosticSummary(input.summary);
 // Request is a preview, not a request capability. Never attach a key,
 // cookie, callback URL, raw ERP input, tenant/customer ID or device details.
 return {
  status:"PREPARED_NOT_DISPATCHABLE" as const,
  endpoint:configured.href,
  request:{method:"POST" as const,redirect:"error" as const,credentials:"omit" as const,
   headers:{"Content-Type":"application/json"},
   body:JSON.stringify({model:input.modelRef,messages:[
    {role:"system",content:"Provide general ISP troubleshooting guidance. Do not request customer data, credentials, device identifiers or device changes. Advice only; no actions."},
    {role:"user",content:JSON.stringify(data)}
   ]})},
 };
}
