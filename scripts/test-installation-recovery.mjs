import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,relative,isAbsolute,sep} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {runJob,setup} from '../tools/disaster-recovery/agent.mjs';
import {hashFile,unseal} from '../tools/disaster-recovery/archive.mjs';
const mode=process.argv[2]??'full';
assert.ok(['full','backup','restore'].includes(mode),'expected backup or restore');

const root=await mkdtemp(join(tmpdir(),'erp-recovery-fixture-'));
try{
 const archives=join(root,'archives'),recovery=join(root,'recovery'),source=join(root,'source.sqlite'),settings=join(root,'settings.json'),cfg=join(root,'agent.json');
 await mkdir(archives);await mkdir(recovery);await writeFile(settings,'{"locale":"bn"}');
 const db=new DatabaseSync(source);db.exec("CREATE TABLE customers(id INTEGER PRIMARY KEY);CREATE TABLE settings(key,value);CREATE TABLE staff(id INTEGER PRIMARY KEY);CREATE TABLE tenant_installation_state(tenant_id);INSERT INTO tenant_installation_state VALUES('test-tenant');INSERT INTO customers VALUES(1);");db.close();
 process.env.FIXTURE_ARCHIVE_KEY=randomBytes(32).toString('hex');
 await writeFile(cfg,JSON.stringify({tenant:'test-tenant',erp_origin:'https://example.invalid',archive_root:archives,recovery_root:recovery,sqlite_source:source,export_config:settings,key_env:'FIXTURE_ARCHIVE_KEY',python:process.platform==='win32'?'python':'python3'}));
 const ctx=await setup(cfg),first=randomUUID(),second=randomUUID(),firstSlot=randomUUID(),secondSlot=randomUUID();
 const backupStatus=await runJob(ctx,{id:first,kind:'backup'});
 assert.match(backupStatus,/authenticated/);
 const archive=join(ctx.archives,first),binaryMembers=['database','configuration'];
 const initialCiphertextHashes={};
 for(const member of binaryMembers){
  const filename=join(archive,member+'.gcm'),ciphertext=await readFile(filename);
  assert.equal(ciphertext.includes(Buffer.from(member==='database'?'SQLite format 3':'{"locale":"bn"}')),false);
  initialCiphertextHashes[member]=await hashFile(filename);
 }
 await runJob(ctx,{id:first,kind:'backup'});
 for(const member of binaryMembers)assert.equal(await hashFile(join(archive,member+'.gcm')),initialCiphertextHashes[member]);
 await assert.rejects(readFile(join(ctx.recovery,'active.json')),e=>e.code==='ENOENT');
 if(mode==='backup'){
  const verification=join(root,'verification-only');await mkdir(verification);
  const hashes={};
  for(const member of binaryMembers){
   const output=join(verification,member);
   hashes[member]=await unseal(join(archive,member+'.gcm'),output,ctx.key,[ctx.cfg.tenant,first,member]);
   assert.equal(await hashFile(output),hashes[member]);
  }
  const check=new DatabaseSync(join(verification,'database'),{readOnly:true});
  assert.equal(check.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.equal(check.prepare('SELECT tenant_id FROM tenant_installation_state').get().tenant_id,ctx.cfg.tenant);
  assert.equal(check.prepare('SELECT count(*) n FROM customers').get().n,1);
  check.close();
  assert.equal(await readFile(join(verification,'configuration'),'utf8'),'{"locale":"bn"}');
  console.log('PASS actual local backup-only: authenticated encryption, SHA-256, database read-back and no selected restore slot.');
 } else {
 await runJob(ctx,{kind:'restore',id:firstSlot,archive:first});
 const changed=new DatabaseSync(source);changed.exec('INSERT INTO customers VALUES(2)');changed.close();await writeFile(settings,'{"locale":"en"}');
 await runJob(ctx,{id:second,kind:'backup'});await runJob(ctx,{kind:'restore',id:secondSlot,archive:second});
 const pointer=join(ctx.recovery,'active.json'),state=()=>readFile(pointer,'utf8').then(JSON.parse);
 assert.equal((await state()).active.archive,second);
 const rollback={id:randomUUID(),kind:'rollback'};await runJob(ctx,rollback);await runJob(ctx,rollback);
 const after=await state();assert.equal(after.active.archive,first);assert.equal(after.previous.archive,second);
 const restored=new DatabaseSync(join(ctx.recovery,after.active.slot,'database'),{readOnly:true});
 assert.equal(restored.prepare('SELECT count(*) n FROM customers').get().n,1);restored.close();
 assert.equal(await readFile(join(ctx.recovery,after.active.slot,'configuration'),'utf8'),'{"locale":"bn"}');
 for(const member of binaryMembers)assert.equal(await hashFile(join(ctx.recovery,after.active.slot,member)),after.active.hashes[member]);

 const path=join(ctx.archives,second,'database.gcm'),encrypted=await readFile(path);encrypted[35]^=1;await writeFile(path,encrypted);
 await assert.rejects(runJob(ctx,{id:randomUUID(),kind:'restore',archive:second}));
 assert.deepEqual(await state(),after);
 const live=new DatabaseSync(source,{readOnly:true});assert.equal(live.prepare('SELECT count(*) n FROM customers').get().n,2);live.close();
 console.log('PASS actual local restore: isolated SQLite recovery, verified SHA-256, idempotent rollback, tamper rejection and unchanged source.');
 }
}finally{
 const parent=await realpath(tmpdir()),target=await realpath(root),sub=relative(parent,target);
 if(!sub.startsWith('erp-recovery-fixture-')||sub.includes(sep)||isAbsolute(sub))throw Error('Invalid fixture cleanup');
 await rm(target,{recursive:true});
}
