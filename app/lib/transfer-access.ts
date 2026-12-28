// A stale tab cannot generate a new file after rights have been revoked.
export async function authorizedExport(key:"clients.export"|"billing.export"|"payments.export",format:"csv"|"xls"|"print/pdf",create:()=>void){
 try{
  const response=await fetch("/api/transfer-authorize",{method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",
    headers:{"Content-Type":"application/json"},body:JSON.stringify({key,format})});
  if(response.ok&&(await response.json() as {success:boolean}).success){create();return;}
 }catch{/* An unavailable audit store cannot authorize a transfer. */}
 window.alert("Export unavailable. Refresh to check your permissions.");
}
