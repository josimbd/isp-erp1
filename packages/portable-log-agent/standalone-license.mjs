import {createPublicKey,verify} from 'node:crypto';
import fs from 'node:fs/promises';

// Private commercial signing keys never belong on a collector. The operator
// provisions the trusted public key separately from the signed entitlement.
export async function verifyStandaloneLicense(publicKeyFile,licenseFile,now=Date.now()){
 for(const file of [publicKeyFile,licenseFile]){const st=await fs.lstat(file);if(!st.isFile()||st.isSymbolicLink()||st.size>32768)throw Error('Unsafe entitlement file');}
 const [pem,raw]=await Promise.all([fs.readFile(publicKeyFile,'utf8'),fs.readFile(licenseFile,'utf8')]);
 const key=createPublicKey(pem), envelope=JSON.parse(raw);
 if(key.asymmetricKeyType!=='ed25519'||typeof envelope.payload!=='string'||typeof envelope.signature!=='string'||envelope.payload.length>8192||envelope.signature.length>128)throw Error('Invalid offline entitlement');
 const payload=Buffer.from(envelope.payload,'base64url');
 if(!verify(null,payload,key,Buffer.from(envelope.signature,'base64url')))throw Error('Offline entitlement signature rejected');
 const claims=JSON.parse(payload);
 if(claims.product!=='jupiterbd-log-server'||typeof claims.license_id!=='string'||typeof claims.expires_at!=='string'||!(Date.parse(claims.expires_at)>now)||!(Date.parse(claims.not_before)<=now))throw Error('Offline entitlement expired or incompatible');
 return {licenseId:claims.license_id,expiresAt:Date.parse(claims.expires_at)};
}
