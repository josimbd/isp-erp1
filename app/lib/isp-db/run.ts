/** Runs D1-style statements on one SQLite Durable Object. One call is one
 * transaction, as D1's batch is. */
export type Statement={sql:string;args:unknown[]};
export type Result={success:true;results:Record<string,unknown>[];meta:{changes:number;last_row_id:number;changed_db:boolean;duration:number}};
export type SqlStore={sql:{exec(sql:string,...args:unknown[]):{toArray():Record<string,unknown>[]}};transactionSync<T>(work:()=>T):T};

export function runStatements(storage:SqlStore,statements:Statement[]):Result[]{
 const one=<T>(sql:string)=>storage.sql.exec(sql).toArray()[0] as T;
 return storage.transactionSync(()=>statements.map(({sql,args})=>{
  const before=one<{n:number}>("SELECT total_changes() n").n;
  const rows=storage.sql.exec(sql,...args).toArray();
  const after=one<{n:number;c:number;id:number}>("SELECT total_changes() n,changes() c,last_insert_rowid() id");
  // D1 returns a blob as an array of bytes.
  for(const row of rows)for(const key in row)if(row[key] instanceof ArrayBuffer)row[key]=Array.from(new Uint8Array(row[key] as ArrayBuffer));
  const changed=after.n!==before;
  return {success:true,results:rows,meta:{changes:changed?after.c:0,last_row_id:after.id,changed_db:changed,duration:0}};
 }));
}
