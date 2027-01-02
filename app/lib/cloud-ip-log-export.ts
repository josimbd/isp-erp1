import {LOG_HEADERS,rowCells,type LogRow} from "./cloud-ip-log-query.ts";
const enc=new TextEncoder();
const xml=(v:unknown)=>String(v??"").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;");
const crcTable=Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=(n&1)?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
function crc32(bytes:Uint8Array){let n=0xffffffff;for(const b of bytes)n=crcTable[(n^b)&255]^(n>>>8);return (n^0xffffffff)>>>0;}
// Small standards-based ZIP archive, stored (no compression). Bounded by
// EXPORT_LIMIT; no filesystem or Node stream dependencies in the Worker.
function zip(entries:Record<string,string>){
  const chunks:Uint8Array[]=[],directory:Uint8Array[]=[];let offset=0,totalDirectory=0;
  for(const [name,content] of Object.entries(entries)){
    const filename=enc.encode(name),body=enc.encode(content),crc=crc32(body);
    const header=new Uint8Array(30+filename.length),h=new DataView(header.buffer);
    h.setUint32(0,0x04034b50,true);h.setUint16(4,20,true);h.setUint16(6,0x800,true);h.setUint16(12,0x21,true);h.setUint32(14,crc,true);h.setUint32(18,body.length,true);h.setUint32(22,body.length,true);h.setUint16(26,filename.length,true);header.set(filename,30);
    const central=new Uint8Array(46+filename.length),c=new DataView(central.buffer);
    c.setUint32(0,0x02014b50,true);c.setUint16(4,20,true);c.setUint16(6,20,true);c.setUint16(8,0x800,true);c.setUint16(14,0x21,true);c.setUint32(16,crc,true);c.setUint32(20,body.length,true);c.setUint32(24,body.length,true);c.setUint16(28,filename.length,true);c.setUint32(42,offset,true);central.set(filename,46);
    chunks.push(header,body);directory.push(central);offset+=header.length+body.length;totalDirectory+=central.length;
  }
  const end=new Uint8Array(22),e=new DataView(end.buffer);e.setUint32(0,0x06054b50,true);e.setUint16(8,directory.length,true);e.setUint16(10,directory.length,true);e.setUint32(12,totalDirectory,true);e.setUint32(16,offset,true);
  const out=new Uint8Array(offset+totalDirectory+22);let at=0;for(const chunk of [...chunks,...directory,end]){out.set(chunk,at);at+=chunk.length;}return out;
}
export function logXlsx(rows:LogRow[]){
  return tableXlsx(LOG_HEADERS,rows.map(rowCells),"IP Log",[22,25,28,12,22,25,10,25,10,25,10]);
}
export function tableXlsx(headers:readonly string[],rows:readonly (readonly unknown[])[],sheet:string,widths:readonly number[]){
  if(!headers.length||headers.length>26||rows.length>10000||widths.length!==headers.length)throw Error("Workbook limits exceeded");
  const lines=[headers,...rows],last=String.fromCharCode(64+headers.length);
  const data=lines.map((line,i)=>'<row r="'+(i+1)+'">'+line.map((v,j)=>{
    const ref=String.fromCharCode(65+j)+(i+1);
    // Inline strings are never executable formulas, even for malicious names.
    return typeof v==="number"&&Number.isFinite(v)?'<c r="'+ref+'"><v>'+v+'</v></c>':'<c r="'+ref+'" t="inlineStr"><is><t xml:space="preserve">'+xml(v)+'</t></is></c>';
  }).join("")+"</row>").join("");
  const decl='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const ns="http://schemas.openxmlformats.org/spreadsheetml/2006/main",rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships",packageRel="http://schemas.openxmlformats.org/package/2006/relationships";
  return zip({
    "[Content_Types].xml":decl+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    "_rels/.rels":decl+'<Relationships xmlns="'+packageRel+'"><Relationship Id="rId1" Type="'+rel+'/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    "xl/workbook.xml":decl+'<workbook xmlns="'+ns+'" xmlns:r="'+rel+'"><sheets><sheet name="'+xml(sheet)+'" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":decl+'<Relationships xmlns="'+packageRel+'"><Relationship Id="rId1" Type="'+rel+'/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml":decl+'<worksheet xmlns="'+ns+'"><dimension ref="A1:'+last+lines.length+'"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>'+widths.map((width,i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+width+'" customWidth="1"/>').join("")+'</cols><sheetData>'+data+'</sheetData><autoFilter ref="A1:'+last+lines.length+'"/></worksheet>'
  });
}
export function logPrintHtml(rows:LogRow[],from:string,to:string,source:string){
  const table=rows.map(row=>"<tr>"+rowCells(row).map(v=>"<td>"+xml(v)+"</td>").join("")+"</tr>").join("");
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Jupiter Online Log Report</title><style>@page{size:A4 landscape;margin:9mm}body{font:12px Arial,sans-serif;color:#111;background:white;margin:16px}h1{font-size:18px;margin:0 0 5px}p{margin:4px 0 10px}table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:10px}thead{display:table-header-group}th,td{border:1px solid #777;padding:4px;text-align:left;overflow-wrap:anywhere;white-space:pre-wrap}th{background:#ddd}tr{break-inside:avoid}th:nth-child(1){width:11%}th:nth-child(2),th:nth-child(3),th:nth-child(5),th:nth-child(6),th:nth-child(8),th:nth-child(10){width:11%}th:nth-child(4),th:nth-child(7),th:nth-child(9),th:nth-child(11){width:4.5%}.help{background:#eef2ff;padding:10px;margin-bottom:10px}@media print{body{margin:0}.help{display:none}}</style></head><body><div class="help">Use your browser Print command (Ctrl+P or Print menu), then choose Save as PDF. A report prepared here is not proof that it was printed or downloaded.</div><h1>Jupiter Online Log Report</h1><p>Log Report: '+xml(from)+' to '+xml(to)+' (Asia/Dhaka) · '+xml(source==='flows'?'Flow':'NAT')+' · '+rows.length+' records</p><table><thead><tr>'+LOG_HEADERS.map(h=>'<th>'+xml(h)+'</th>').join("")+'</tr></thead><tbody>'+table+'</tbody></table><p>Router IP and MAC: matching historical session NAS and caller ID evidence only. Blank means unavailable.</p></body></html>';
}
