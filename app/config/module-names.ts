import type {ModuleKey} from "./modules.registry";

// English and Bangla names for every place that lists, switches or sells a module.
export const moduleNames:Record<ModuleKey,readonly [string,string]>={
 dashboard:["Dashboard","ড্যাশবোর্ড"],
 clients:["Clients","গ্রাহক"],
 billing:["Billing","বিলিং"],
 payments:["Payments","পেমেন্ট"],
 mikrotik:["MikroTik","মাইক্রোটিক"],
 pppoe_monitoring:["PPPoE monitoring","PPPoE মনিটরিং"],
 olt_onu:["OLT / ONU","OLT / ONU"],
 switch_monitoring:["Switch monitoring","সুইচ মনিটরিং"],
 btrc_logs:["BTRC logs","বিটিআরসি লগ"],
 collector:["Collector","কালেক্টর"],
 hrm:["HRM & attendance","এইচআরএম ও হাজিরা"],
 accounting:["Accounting","হিসাব"],
 branches:["Branches & POPs","ব্রাঞ্চ ও POP"],
 customer_portal:["Customer portal","গ্রাহক পোর্টাল"],
 mobile:["Mobile","মোবাইল"],
 notifications:["Notifications / SMS","নোটিফিকেশন / এসএমএস"],
 ai_support:["AI support","এআই সাপোর্ট"],
 backup_restore:["Backup & recovery","ব্যাকআপ ও রিকভারি"],
 branding:["Branding","ব্র্যান্ডিং"],
 white_label_app:["White-label app","হোয়াইট-লেবেল অ্যাপ"],
 inventory:["Inventory","ইনভেন্টরি"],
 support:["Support","সাপোর্ট"],
 reseller:["POP / Reseller Wallet","POP / রিসেলার ওয়ালেট"],
 fiber:["Fiber management","ফাইবার ম্যানেজমেন্ট"],
 vas:["OTT & VAS","OTT ও VAS"]
};
