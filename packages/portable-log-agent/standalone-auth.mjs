import {randomBytes,scrypt,timingSafeEqual,createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {promisify} from 'node:util';
const derive=promisify(scrypt);
const hash=s=>createHash('sha256').update(s).digest('hex');
export async function loadPanelAuth(file,now=Date.now){
 const st=await fs.lstat(file);
 if(!st.isFile()||st.isSymbolicLink()||st.size>4096||(process.platform!=='win32'&&(st.mode&0o077)))throw Error('Panel password verifier must be private');
 const {salt,verifier}=JSON.parse(await fs.readFile(file,'utf8'));
 if(!/^[a-f0-9]{32}$/.test(salt)||!/^[a-f0-9]{64}$/.test(verifier))throw Error('Invalid panel password verifier');
 const expected=Buffer.from(verifier,'hex'),sessions=new Map();
 let failed=0,blockedUntil=0,checking=false;
 return {
  async login(password){
   if(now()<blockedUntil||checking)return null;
   if(typeof password!=='string'||password.length>512)return null;
   checking=true;
   let valid=false;try{valid=timingSafeEqual(await derive(password,Buffer.from(salt,'hex'),32),expected);}finally{checking=false;}
   if(!valid){if(++failed>=5){failed=0;blockedUntil=now()+60000;}return null;}
   failed=0;const token=randomBytes(32).toString('hex');
   for(const [k,v] of sessions)if(v.expires<=now())sessions.delete(k);
   if(sessions.size>=32)sessions.delete(sessions.keys().next().value);
   sessions.set(hash(token),{expires:now()+1800000,csrf:randomBytes(32).toString('hex')});
   return token;
  },
  get(token){const s=typeof token==='string'&&sessions.get(hash(token));return s&&s.expires>now()?s:null;},
  revoke(token){if(typeof token==='string')sessions.delete(hash(token));}
 };
}
