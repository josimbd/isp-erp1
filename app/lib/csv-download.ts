type Cell=string|number;
/** Quotes a cell and neutralises spreadsheet formulas in recorded text. */
export function csvCell(value:Cell){
 const raw=String(value),safe=typeof value==="string"&&/^[\s\u0000-\u001f]*[=+@-]/.test(raw)?"'"+raw:raw;
 return '"'+safe.replace(/"/g,'""')+'"';
}
export function downloadCsv(name:string,rows:Cell[][]){
 const url=URL.createObjectURL(new Blob(["\uFEFF"+rows.map(row=>row.map(csvCell).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"}));
 const link=document.createElement("a");
 link.href=url;link.download=name;
 document.body.appendChild(link);link.click();link.remove();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
}
