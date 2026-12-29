import {hashPassword,verifyPassword} from "../app/lib/auth.server";

type Policy={signup:number,days:number,session_minutes:number,attempts:number,window_seconds:number,client_limit:number};
type Account={id:string,company:string,expires:number,digest:string,salt:string,iterations:number};
const root="/isp-demo";
const escape=(s:string)=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
async function digest(s:string){
 const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s));
 return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
}
function page(body:string,status=200){
 return new Response(`<!doctype html><html lang="bn"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>JupiterBD ERP · ISP Demo</title>
 <style>:root{color-scheme:light dark}body{margin:auto;padding:20px;max-width:580px;font:16px/1.6 system-ui;background:light-dark(#f3f6fa,#10233f)}main{padding:22px;background:light-dark(white,#13294b);border-radius:14px;overflow-wrap:anywhere}strong{color:light-dark(#006ca2,#70ceff)}input,button{display:block;box-sizing:border-box;width:100%;padding:11px;margin:6px 0 14px;font:inherit;border:1px solid #8292aa;border-radius:9px}button{background:linear-gradient(110deg,#006999,#7a2382);color:white;font-weight:bold;cursor:pointer}article{border-top:1px solid #8292aa;padding:12px 0}</style>
 <main><strong>JupiterBD ERP · ISP Demo</strong>${body}<p><a href="/login">মূল ERP লগইন</a></p></main></html>`,{status,headers:{
 "Content-Type":"text/html; charset=utf-8","Cache-Control":"private, no-store",
 "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
 "Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"}});
}
function redirect(token=""){
 return new Response(null,{status:303,headers:{Location:token?root:root+"/login","Cache-Control":"no-store",
 "Set-Cookie":"__Host-ispdemo="+token+"; Secure; HttpOnly; SameSite=Lax; Path=/"+(token?"":"; Max-Age=0")}});
}
export async function ispDemo(req:Request,db:D1Database,occupied=false,available:string[]=[]){
 const url=new URL(req.url),path=url.pathname.slice(root.length),now=Date.now();
 const post=req.method==="POST";
 if(url.protocol!=="https:"||post&&req.headers.get("Origin")!==url.origin)return page("অনুরোধ গ্রহণ করা যায়নি।",403);
 if(!post&&req.method!=="GET")return page("",405);
 const policy=await db.prepare("SELECT * FROM isp_demo_policy WHERE id=1").first<Policy>();
 if(!policy)return page("<p>ডেমো এখন উপলব্ধ নেই।</p>",503);
 const bad=()=>page("<p>তথ্য যাচাই করুন।</p><a href='/isp-demo'>আবার চেষ্টা করুন</a>",400);
 let data=new URLSearchParams();
 if(post){
  const length=Number(req.headers.get("Content-Length"));
  if(!length||length>4096||!req.headers.get("Content-Type")?.startsWith("application/x-www-form-urlencoded"))return bad();
  data=new URLSearchParams(await req.text());
 }
 const value=(key:string)=>data.get(key)?.trim()||"";
 if(path==="/status"&&!post)return Response.json({signup:policy.signup===1},{headers:{"Cache-Control":"no-store"}});
 if(path==="/register"&&occupied)return post?page("এই ঠিকানায় নিবন্ধন হয়েছে।",409):redirect();
 if(path==="/register"&&available.length&&policy.signup&&!post){
  return page("<h2>আপনার ISP ঠিকানা বেছে নিন</h2>"+available.map(origin=>'<p><a href="'+origin+root+'/register">'+origin+'</a></p>').join(""));
 }
 if(path==="/register"&&available.length&&post)return bad();
 if(path==="/register"||path==="/login"){
  const create=path==="/register";
  if(create&&!policy.signup)return page("নিবন্ধন বন্ধ। <a href='/isp-demo/login'>ডেমো লগইন</a>",403);
  const form=(error="",status=200)=>page(`<h2>${create?"নতুন ISP নিবন্ধন":"ডেমো লগইন"}</h2>${error}
  <form method="post" action="${root+path}">
  ${create?'<p>'+policy.days+' দিনের আলাদা ডেমো। শুধু পরীক্ষামূলক তথ্য দিন।</p><label>ISP নাম<input name="company" required maxlength="100"></label>':""}
  <label>ইমেইল<input type="email" autocomplete="username" name="email" required maxlength="254"></label>
  <label>পাসওয়ার্ড (অন্তত ১২ অক্ষর)<input name="password" type="password" autocomplete="${create?"new":"current"}-password" required minlength="12" maxlength="128"></label>
  <button>${create?"ডেমো তৈরি করে প্রবেশ করুন":"প্রবেশ করুন"}</button></form>
  ${create?'<a href="/isp-demo/login">ডেমো লগইন</a>':policy.signup?'<a href="/isp-demo/register">নতুন ISP নিবন্ধন</a>':""}`,status);
  if(!post)return form();
  const email=value("email").toLowerCase(),password=data.get("password")||"",company=value("company");
  if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)||email.length>254||password.length<12||password.length>128||create&&(!company||company.length>100))return form("তথ্য যাচাই করুন।",400);
  const bucket=await digest(req.headers.get("CF-Connecting-IP")||"shared");
  const quota=await db.prepare("INSERT INTO isp_demo_limits VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET hits=CASE WHEN until_ms<=? THEN 1 ELSE hits+1 END,until_ms=CASE WHEN until_ms<=? THEN excluded.until_ms ELSE until_ms END RETURNING hits")
   .bind(bucket,now+policy.window_seconds*1000,now,now).first<{hits:number}>();
  if(!quota||quota.hits>policy.attempts)return form("পরে চেষ্টা করুন।",429);
  if(quota.hits===1)await db.prepare("DELETE FROM isp_demo_limits WHERE until_ms<=?").bind(now).run();
  const token=crypto.randomUUID()+crypto.randomUUID(),hash=await digest(token),end=now+policy.session_minutes*60000;
  if(create){
   const h=await hashPassword(password);
   const inserted=await db.prepare("INSERT INTO isp_demo_accounts(id,company,email,digest,salt,iterations,expires,session_hash,session_end) SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM isp_demo_policy WHERE id=1 AND signup=1) ON CONFLICT(email) DO NOTHING")
    .bind(crypto.randomUUID(),company,email,h.passwordHash,h.passwordSalt,h.iterations,now+policy.days*86400000,hash,end).run();
   return inserted.meta.changes?redirect(token):form("নিবন্ধন হয়নি। আগে অ্যাকাউন্ট খুলে থাকলে লগইন করুন।",409);
  }
  const account=await db.prepare("SELECT * FROM isp_demo_accounts WHERE email=?").bind(email).first<Account>();
  if(account&&await verifyPassword(password,account.digest,account.salt,account.iterations)){
   const saved=await db.prepare("UPDATE isp_demo_accounts SET session_hash=?,session_end=? WHERE id=? AND digest=?").bind(hash,end,account.id,account.digest).run();
   if(saved.meta.changes)return redirect(token);
  }
  return form("লগইন তথ্য অথবা ডেমোর মেয়াদ যাচাই করুন।",401);
 }
 const token=req.headers.get("Cookie")?.match(/(?:^|;\s*)__Host-ispdemo=([a-f0-9-]{72})(?:;|$)/)?.[1];
 if(!token)return redirect();
 const hash=await digest(token);
 const account=await db.prepare("SELECT id,company,expires FROM isp_demo_accounts WHERE session_hash=? AND session_end>?").bind(hash,now).first<Account>();
 if(!account)return redirect();
 const tenant=account.id;
 const upgrade=await db.prepare("SELECT live_origin FROM isp_demo_upgrades WHERE account=?").bind(tenant).first<{live_origin:string|null}>();
 const logout='<form method="post" action="/isp-demo/logout"><button name="logout" value="1">লগআউট</button></form>';
 if(post&&path==="/upgrade"){
  await db.prepare("INSERT INTO isp_demo_upgrades(account,requested) VALUES(?,?) ON CONFLICT(account) DO NOTHING").bind(tenant,now).run();
  return new Response(null,{status:303,headers:{Location:root,"Cache-Control":"no-store"}});
 }
 const activation=upgrade?'<p>লাইভের আবেদন পর্যালোচনাধীন।</p>':'<form action="/isp-demo/upgrade" method="post"><p>ডেমোর তথ্য আসল বিলের সঙ্গে মিশবে না।</p><button name="apply" value="1">লাইভ ISP চালুর আবেদন</button></form>';
 if(!(post&&path==="/logout")){
  if(upgrade?.live_origin){
   if(post)return page("",403);
   const destination=new URL(upgrade.live_origin);
   if(destination.protocol!=="https:"||destination.origin!==upgrade.live_origin)return page("",503);
   return page(`<h2>${escape(account.company)}</h2><a href="${destination.origin}/login">লাইভ ERP লগইন</a>${logout}`);
  }
  if(account.expires<=now)return post?page("",403):page("<p>ডেমোর মেয়াদ শেষ।</p>"+activation+logout);
 }
 if(post){
  if(path==="/logout"){
   await db.prepare("UPDATE isp_demo_accounts SET session_hash=NULL,session_end=NULL WHERE id=? AND session_hash=?").bind(tenant,hash).run();
   return redirect();
  }
  const id=value("id");
  if(!/^[a-f0-9-]{36}$/.test(id))return bad();
  if(path==="/add"){
   const client=value("client"),amount=Number(value("amount"));
   if(!client||client.length>100||!Number.isSafeInteger(amount)||amount<=0)return bad();
   const result=await db.prepare("INSERT INTO isp_demo_bills(tenant,id,client,taka) SELECT ?,?,?,? WHERE (SELECT count(*) FROM isp_demo_bills WHERE tenant=?)<? ON CONFLICT DO NOTHING").bind(tenant,id,client,amount,tenant,policy.client_limit).run();
   if(!result.meta.changes)return page("সীমা পূর্ণ অথবা বিলটি আগেই তৈরি হয়েছে। <a href='/isp-demo'>ফিরুন</a>",409);
  }else if(path==="/pay"){
   await db.prepare("UPDATE isp_demo_bills SET paid=1 WHERE tenant=? AND id=?").bind(tenant,id).run();
  }else return bad();
  return new Response(null,{status:303,headers:{Location:root,"Cache-Control":"no-store"}});
 }
 if(path)return page("",404);
 const {results}=await db.prepare("SELECT id,client,taka,paid FROM isp_demo_bills WHERE tenant=? ORDER BY rowid DESC").bind(tenant).all<{id:string,client:string,taka:number,paid:number}>();
 return page(`<h2>${escape(account.company)}</h2>মেয়াদ শেষ · ${new Date(account.expires).toLocaleString("bn-BD",{timeZone:"Asia/Dhaka"})} (ঢাকা)
 <p>ক্লায়েন্ট ${results.length} · বকেয়া ৳${results.reduce((sum,b)=>sum+(b.paid?0:b.taka),0)}</p>
 <p>শুধু ডেমো তথ্য দিন। এখানে বাস্তব লেনদেন হয় না।</p>
 <form method="post" action="/isp-demo/add"><input type="hidden" name="id" value="${crypto.randomUUID()}"><label>ক্লায়েন্টের নাম<input required maxlength="100" name="client"></label><label>বিল (৳)<input name="amount" type="number" required min="1"></label><button>ক্লায়েন্ট ও বিল যোগ করুন</button></form>
 ${results.map(b=>`<article>${escape(b.client)} · ৳${b.taka} · ${b.paid?"পরিশোধিত":'<form method="post" action="/isp-demo/pay"><button name="id" value="'+b.id+'">ডেমো বিল গ্রহণ</button></form>'}</article>`).join("")}
 ${activation}${logout}`);
}
