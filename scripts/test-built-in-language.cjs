// Read-only deterministic locale and external translator regression checks.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),cache=new Map();
function load(file){
 file=path.resolve(file);if(cache.has(file))return cache.get(file).exports;
 const mod={exports:{}};cache.set(file,mod);
 const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 vm.runInThisContext('(function(require,module,exports){'+code+'\n})',{filename:file})(id=>{assert.ok(id.startsWith('.'),'Unexpected runtime import '+id);let p=path.resolve(path.dirname(file),id);if(!fs.existsSync(p))p+='.ts';else if(fs.statSync(p).isDirectory())p=path.join(p,'index.ts');return load(p)},mod,mod.exports);
 return mod.exports;
}
const {en}=load(path.join(root,'app/locales/en.ts')),{bn}=load(path.join(root,'app/locales/bn.ts'));
const {translateText,messageKey}=load(path.join(root,'app/locales/index.ts'));
const {requestLanguage}=load(path.join(root,'app/lib/language-preference.ts'));
const pairs=[
  [
    "Close navigation menu",
    "নেভিগেশন মেনু বন্ধ করুন"
  ],
  [
    "Open tickets",
    "খোলা সাপোর্ট টিকিট"
  ],
  [
    "Unpaid invoices",
    "অপরিশোধিত ইনভয়েস"
  ],
  [
    "Cloud IP Log Report",
    "ক্লাউড IP লগ রিপোর্ট"
  ],
  [
    "Smart NOC & Live Chat",
    "স্মার্ট NOC ও লাইভ চ্যাট"
  ],
  [
    "ISP Management Platform",
    "ISP ব্যবস্থাপনা প্ল্যাটফর্ম"
  ],
  [
    "Mobile navigation",
    "মোবাইল নেভিগেশন"
  ],
  [
    "Open menu",
    "মেনু খুলুন"
  ],
  [
    "Retry loading sites",
    "সাইটের তালিকা পুনরায় লোড করুন"
  ],
  [
    "Website name",
    "ওয়েবসাইটের নাম"
  ],
  [
    "Domain, IPv4, or IPv6 address",
    "ডোমেইন, IPv4 বা IPv6 ঠিকানা"
  ],
  [
    "BTRC log source status",
    "BTRC লগের উৎসের অবস্থা"
  ],
  [
    "Customer Code / PPPoE / IP / Domain",
    "গ্রাহক কোড / PPPoE / IP / ডোমেইন"
  ],
  [
    "Copy unavailable",
    "কপি করা যাচ্ছে না"
  ],
  [
    "Copy customer code",
    "গ্রাহক কোড কপি করুন"
  ],
  [
    "Copy PPPoE username",
    "PPPoE ব্যবহারকারীর নাম কপি করুন"
  ],
  [
    "Manage client bills, payments and service status",
    "গ্রাহকের বিল, পেমেন্ট ও সেবার অবস্থা পরিচালনা করুন"
  ],
  [
    "Previous month",
    "আগের মাস"
  ],
  [
    "Next month",
    "পরের মাস"
  ],
  [
    "Invoice import is not available yet",
    "ইনভয়েস ইমপোর্ট এখনো চালু হয়নি"
  ],
  [
    "Customize actions",
    "অ্যাকশন সাজান"
  ],
  [
    "Billing summary",
    "বিলিংয়ের সারসংক্ষেপ"
  ],
  [
    "Collections and dues for this invoice month",
    "নির্বাচিত বিলের মাসের আদায় ও বকেয়া"
  ],
  [
    "Outstanding balance",
    "অপরিশোধিত ব্যালান্স"
  ],
  [
    "Card details",
    "কার্ডের বিস্তারিত"
  ],
  [
    "Hide details",
    "বিস্তারিত লুকান"
  ],
  [
    "Stale / unknown",
    "পুরোনো / অজানা"
  ],
  [
    "Online percentage",
    "অনলাইন থাকার শতকরা হার"
  ],
  [
    "Optical data unavailable; other client information is unchanged.",
    "অপটিক্যাল তথ্য পাওয়া যাচ্ছে না; গ্রাহকের অন্য তথ্য অপরিবর্তিত।"
  ],
  [
    "Recorded bridge interface; not a verified physical switch port",
    "রেকর্ড করা ব্রিজ ইন্টারফেস; যাচাইকৃত ফিজিক্যাল সুইচ পোর্ট নয়"
  ],
  [
    "Select all clients on this page",
    "এই পৃষ্ঠার সব গ্রাহক নির্বাচন করুন"
  ],
  [
    "Read-only monitoring. You do not have permission to change Internet ON/OFF.",
    "শুধু পর্যবেক্ষণ করা যাবে। ইন্টারনেট ON/OFF পরিবর্তনের অনুমতি নেই।"
  ],
  [
    "Subscriber workspace",
    "গ্রাহক ব্যবস্থাপনার কর্মক্ষেত্র"
  ],
  [
    "Service, billing & network",
    "সেবা, বিলিং ও নেটওয়ার্ক"
  ],
  [
    "List settings",
    "তালিকার সেটিংস"
  ],
  [
    "Expired service date or unpaid invoice balance",
    "সেবার মেয়াদ শেষ অথবা ইনভয়েসে বকেয়া আছে"
  ],
  [
    "Blocked or deactivated client accounts",
    "ব্লক করা বা নিষ্ক্রিয় গ্রাহক অ্যাকাউন্ট"
  ],
  [
    "Verified IP / MAC search is temporarily unavailable. Text search remains available.",
    "যাচাইকৃত IP / MAC অনুসন্ধান সাময়িকভাবে বন্ধ। লেখা দিয়ে অনুসন্ধান করা যাবে।"
  ],
  [
    "Search left clients",
    "সংযোগ ছেড়ে যাওয়া গ্রাহক খুঁজুন"
  ],
  [
    "Select all left clients on this page",
    "এই পৃষ্ঠার সংযোগ ছেড়ে যাওয়া সব গ্রাহক নির্বাচন করুন"
  ],
  [
    "Recovery details",
    "পুনরুদ্ধারের বিস্তারিত"
  ],
  [
    "Client code or transaction ID",
    "গ্রাহক কোড অথবা লেনদেন ID"
  ],
  [
    "Provider settlement history matching the current filters.",
    "বর্তমান ফিল্টার অনুযায়ী প্রোভাইডার সেটেলমেন্টের ইতিহাস।"
  ],
  [
    "Filtered amount",
    "ফিল্টার অনুযায়ী পরিমাণ"
  ],
  [
    "Completed amount",
    "সম্পন্ন লেনদেনের পরিমাণ"
  ],
  [
    "Pending review",
    "পর্যালোচনার অপেক্ষায়"
  ],
  [
    "Payment history pages",
    "পেমেন্ট ইতিহাসের পৃষ্ঠাগুলো"
  ],
  [
    "Select customer for Receive Bill",
    "বিল গ্রহণের জন্য গ্রাহক নির্বাচন করুন"
  ],
  [
    "Transaction Details",
    "লেনদেনের বিস্তারিত তথ্য"
  ],
  [
    "Transfer payment",
    "পেমেন্ট স্থানান্তর করুন"
  ],
  [
    "Unassigned payment review requires installation super-admin permission.",
    "বরাদ্দ না হওয়া পেমেন্ট পর্যালোচনায় ইনস্টলেশনের সুপার অ্যাডমিনের অনুমতি প্রয়োজন।"
  ],
  [
    "Webhook Payment Transferring",
    "ওয়েবহুক পেমেন্ট স্থানান্তর"
  ],
  [
    "Client ID / Name / Mobile",
    "গ্রাহক ID / নাম / মোবাইল"
  ],
  [
    "Invoice / Due",
    "ইনভয়েস / বকেয়া"
  ],
  [
    "Select payable invoice",
    "পরিশোধযোগ্য ইনভয়েস নির্বাচন করুন"
  ],
  [
    "Merchant Webhook",
    "মার্চেন্ট ওয়েবহুক"
  ],
  [
    "Bank (legacy exact)",
    "ব্যাংক (পুরোনো নির্দিষ্ট ধরন)"
  ],
  [
    "bKash (all records)",
    "bKash (সব রেকর্ড)"
  ],
  [
    "Nagad (all records)",
    "Nagad (সব রেকর্ড)"
  ],
  [
    "Cash / Manual",
    "নগদ / ম্যানুয়াল"
  ],
  [
    "Sandbox Test",
    "স্যান্ডবক্স পরীক্ষা"
  ],
  [
    "Inventory sections",
    "ইনভেন্টরির বিভাগসমূহ"
  ],
  [
    "Branch / POP / Reseller locations",
    "ব্রাঞ্চ / POP / রিসেলারের অবস্থান"
  ],
  [
    "Sync inventory locations",
    "ইনভেন্টরির লোকেশন সিঙ্ক করুন"
  ],
  [
    "Locations synced.",
    "লোকেশন সিঙ্ক হয়েছে।"
  ],
  [
    "Inventory settings saved.",
    "ইনভেন্টরি সেটিংস সংরক্ষিত হয়েছে।"
  ],
  [
    "Stock transfer & client device assignment",
    "মজুত স্থানান্তর ও গ্রাহকের ডিভাইস বরাদ্দ"
  ],
  [
    "From inventory location",
    "যে ইনভেন্টরি লোকেশন থেকে"
  ],
  [
    "Destination POP / Reseller / Branch",
    "গন্তব্য POP / রিসেলার / ব্রাঞ্চ"
  ],
  [
    "Choose a category",
    "ক্যাটাগরি বেছে নিন"
  ],
  [
    "Choose a unit",
    "একক বেছে নিন"
  ],
  [
    "Choose a branch",
    "ব্রাঞ্চ বেছে নিন"
  ],
  [
    "Selling price",
    "বিক্রয়মূল্য"
  ],
  [
    "Inventory summary",
    "ইনভেন্টরির সারসংক্ষেপ"
  ],
  [
    "Stock value estimate",
    "মজুতের আনুমানিক মূল্য"
  ],
  [
    "Low stock alerts",
    "কম মজুতের সতর্কতা"
  ],
  [
    "Registered serials / MACs",
    "নিবন্ধিত সিরিয়াল / MAC"
  ],
  [
    "Loading category summary…",
    "ক্যাটাগরির সারসংক্ষেপ লোড হচ্ছে…"
  ],
  [
    "No categories recorded for the selected branches.",
    "নির্বাচিত ব্রাঞ্চগুলোর জন্য কোনো ক্যাটাগরি রেকর্ড করা নেই।"
  ],
  [
    "Device status",
    "ডিভাইসের অবস্থা"
  ],
  [
    "Master SMS",
    "মূল SMS নিয়ন্ত্রণ"
  ],
  [
    "Enterprise Control & Setup",
    "এন্টারপ্রাইজ নিয়ন্ত্রণ ও সেটআপ"
  ],
  [
    "D1 binding capacity",
    "D1 বাইন্ডিংয়ের ধারণক্ষমতা"
  ],
  [
    "Cloudflare account quotas",
    "Cloudflare অ্যাকাউন্টের কোটা"
  ],
  [
    "Current D1 and R2 account metrics are unavailable.",
    "D1 ও R2 অ্যাকাউন্টের বর্তমান মেট্রিক পাওয়া যাচ্ছে না।"
  ]
];
for(const [english,bengali] of pairs){
 assert.equal(en[english],english);assert.equal(bn[english],bengali);
 assert.equal(translateText(english,'bn'),bengali,english);
 assert.equal(translateText(english,'en'),english,english);
 assert.equal(translateText(bengali,'en'),english,bengali);
 assert.equal(messageKey(english),english);assert.equal(messageKey(bengali),english);
}
assert.equal(requestLanguage(null),'bn');assert.equal(requestLanguage('jupiter-ui-language=en'),'en');assert.equal(requestLanguage('a=1; jupiter-ui-language=bn; b=2'),'bn');assert.equal(requestLanguage('jupiter-ui-language=invalid'),'bn');
const rootSource=fs.readFileSync(path.join(root,'app/root.tsx'),'utf8');
assert.match(rootSource,/<html lang=\{language\} translate="no">/);assert.match(rootSource,/<meta name="google" content="notranslate"/);
const prohibited=/(?:translate\.google(?:apis|usercontent)?\.com|translation\.googleapis\.com|translate_a\/element\.js|googleTranslateElementInit|google\s*\.\s*translate\s*\.\s*TranslateElement|\bgoogtrans\b|\bgoog-te-(?:banner|gadget|combo|menu)|@google-cloud\/translate|google-translate-api)/i;
const findings=[];
function walk(dir){if(!fs.existsSync(dir))return;for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(e.isSymbolicLink())continue;const f=path.join(dir,e.name);if(e.isDirectory()){if(!['node_modules','.git','vendor'].includes(e.name))walk(f);}else if(/\.(?:tsx?|jsx?|mjs|cjs|html?|json|css)$/i.test(e.name)){if(prohibited.test(fs.readFileSync(f,'utf8')))findings.push(path.relative(root,f));}}}
for(const dir of ['app','workers','public'])walk(path.join(root,dir));
for(const f of ['package.json','index.html','vite.config.ts'])if(fs.existsSync(path.join(root,f))&&prohibited.test(fs.readFileSync(path.join(root,f),'utf8')))findings.push(f);
assert.deepEqual(findings,[],'Review external translator references; preserve notranslate protection.');
console.log('PASS '+pairs.length+' built-in dictionary pairs, reverse lookup, request cookie and external translator source guard');
