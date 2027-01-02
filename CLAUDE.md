# JupiterBD ERP

এই ফাইলের সাথে `AGENTS.md` ও `AI_RULES.md`-এর নিয়মও মেনে চলতে হবে। Also follow `AGENTS.md` and `AI_RULES.md`.

## স্থায়ী আর্কিটেকচার নিয়ম (Permanent Constitution)

মালিকের নির্দেশ, ২ জানুয়ারি ২০২৭ (Asia/Dhaka)। Owner's permanent architecture rules; they apply to every task in this repository.

### ১. ১০০% নো-কোড System Hub নিয়ন্ত্রণ (Zero Hardcoding)

- সব পেমেন্ট গেটওয়ে (bKash, PayBill, Nagad, Upay, SSLCOMMERZ ও ভবিষ্যতের যেকোনো গেটওয়ে), সব SMS গেটওয়ে (Masking/Non-Masking, Operator-wise rate), এবং সব বাহ্যিক API (MikroTik, OLT, WhatsApp, Email, Webhook, Proxy/Relay)-এর URL, Port, IP, API Key, Secret, On/Off সুইচ, এবং হেলথ স্ট্যাটাস সরাসরি **System Hub** UI থেকে নিয়ন্ত্রণযোগ্য হতে হবে।
- কখনোই কোনো IP, URL, Port, Gateway সেটিং বা ISP-নির্দিষ্ট তথ্য ব্যাকএন্ড কোডে হার্ডকোড করা যাবে না।
- প্রতিটি Payment ও SMS রিকোয়েস্ট কোন আউটগোয়িং IP দিয়ে যাচ্ছে (সরাসরি নাকি Proxy দিয়ে), তার রিয়েল-টাইম লগ এবং Sandbox/Live UAT টেস্ট ও রিপোর্ট ডাউনলোড টুল System Hub-এ স্থায়ীভাবে থাকতে হবে।

### ২. মডিউল আইসোলেশন (Independent Modules)

- সিস্টেমের প্রতিটি মডিউল (Billing, Clients, MikroTik/OLT, SMS, Payment Gateway, Inventory, BTRC Reports, System Hub) সম্পূর্ণ আলাদা ও স্বতন্ত্র থাকতে হবে।
- একটি মডিউলে কোনো এরর, লোডিং সমস্যা বা কাজ চললে তা যেন অন্য কোনো মডিউলের স্বাভাবিক কাজ বা সাইটের মূল কার্যক্রমে কোনো বাধা না দেয় (Error Boundary ও Fail-safe আর্কিটেকচার মেনে চলতে হবে)।

### ৩. সুপার-ফাস্ট পারফরম্যান্স ও স্পিড নিয়ম

- সাইটের প্রতিটি পেজ ও মেনু ক্লিক যেন ১ সেকেন্ডের মধ্যে লোড হয়।
- অপ্রয়োজনীয় বারবার ডেটাবেস কোয়েরি (N+1 বা প্রতি ক্লিকে পুরো লেআউট রিলোড) এড়িয়ে চলতে হবে, প্রয়োজনীয় ডেটা ক্যাশ (KV/Memoization) করতে হবে এবং ডেটাবেস লোকেশনের (Singapore) সাথে সামঞ্জস্য রেখে দ্রুতগতির কোড লিখতে হবে।
- লিস্ট বা ভারী পেজে একবারে সব ডেটা না এনে Pagination বা Lazy Loading ব্যবহার করতে হবে।

### ৪. GitHub-এ দ্রুত কাজ শেষ করার নিয়ম (Fast CI & PR Workflow)

- ছোট বা মাঝারি কাজের জন্য ভারী `ERP Preflight` (যা ২-৩ ঘণ্টা নেয়) ট্রিগার না করে দ্রুতগতির `Validate ERP Build` এবং নির্দিষ্ট মডিউলের টেস্ট চালাবে।
- একই PR-এ নতুন কমিট পুশ করলে আগের পেন্ডিং বা চলমান CI রান স্বয়ংক্রিয়ভাবে বাতিল (Concurrency auto-cancel) হবে।
- আগে থেকে থাকা কোনো ডেটাবেস টেবিল, কলাম, সেটিংস বা চলমান ফিচার নষ্ট বা ওভাররাইট করা যাবে না।
