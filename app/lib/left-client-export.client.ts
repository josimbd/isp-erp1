// The authenticated row export uses the same server filter and permission as
// CSV. The pre-existing SheetJS dependency builds the workbook in the browser,
// avoiding native filesystem/stream dependencies in a Cloudflare Worker.
export async function downloadLeftClientsExcel(data:{columns?:unknown;rows?:unknown;fingerprint?:unknown}){
 if(typeof data.fingerprint!=='string'||!(/^[0-9a-f]{24}$/).test(data.fingerprint))throw new Error('Export fingerprint unavailable');
 if(!Array.isArray(data.columns)||data.columns.length<1||data.columns.length>30||!data.columns.every(x=>typeof x==='string')||!Array.isArray(data.rows)||data.rows.length>5000)throw new Error('Invalid export');
 const width=data.columns.length;
 const validCell=(v:unknown)=>typeof v==='string'||(typeof v==='number'&&Number.isFinite(v));
 if(!data.rows.every(row=>Array.isArray(row)&&row.length===width&&row.every(validCell)))throw new Error('Invalid export cells');
 const XLSX=await import('xlsx');
 const sheet=XLSX.utils.aoa_to_sheet([data.columns,...data.rows] as (string|number)[][]);
 // Only primitive values are accepted. Explicitly reject executable cell formulas.
 for(const [address,cell] of Object.entries(sheet))if(!address.startsWith('!')&&cell&&typeof cell==='object'&&('f' in cell||'F' in cell))throw new Error('Invalid cell formula');
 const workbook=XLSX.utils.book_new();
 // Keep the approved tenant-derived export fingerprint as workbook metadata;
 // no tenant identifier or private customer fields are added to the workbook.
 workbook.Props={...workbook.Props,Comments:'ERP report fingerprint v1: '+data.fingerprint};
 XLSX.utils.book_append_sheet(workbook,sheet,'Left Clients');
 XLSX.writeFile(workbook,'left-clients.xlsx',{bookType:'xlsx'});
}
