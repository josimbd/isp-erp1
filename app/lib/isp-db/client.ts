/** The D1Database shape the ERP already uses, over one ISP's own database. */
import type {Result,Statement} from "./run";
export type IspDatabaseStub={run(statements:Statement[]):Promise<Result[]>};

function value(input:unknown){
 if(typeof input==="boolean")return input?1:0;
 if(input===null||typeof input==="string"||typeof input==="number"&&Number.isFinite(input)||input instanceof ArrayBuffer)return input;
 if(ArrayBuffer.isView(input))return input.buffer.slice(input.byteOffset,input.byteOffset+input.byteLength);
 throw new TypeError("Unsupported database value");
}
export function ispDatabase(stub:IspDatabaseStub):D1Database{
 const own=new WeakMap<object,Statement>();
 const statement=(sql:string,args:unknown[]):D1PreparedStatement=>{
  const run=async()=>(await stub.run([{sql,args}]))[0];
  const prepared={
   bind:(...values:unknown[])=>statement(sql,values.map(value)),
   all:run,run,
   first:async(column?:string)=>{
    const row=(await run()).results[0];
    if(!row)return null;
    if(column===undefined)return row;
    if(!(column in row))throw Error("D1_ERROR: no such column: "+column);
    return row[column];
   }
  } as unknown as D1PreparedStatement;
  own.set(prepared,{sql,args});
  return prepared;
 };
 return {
  prepare:(sql:string)=>statement(sql,[]),
  batch:async(statements:D1PreparedStatement[])=>statements.length?stub.run(statements.map(item=>{
   const found=own.get(item);
   if(!found)throw TypeError("A statement from another database cannot join this batch");
   return found;
  })):[]
 } as unknown as D1Database;
}
