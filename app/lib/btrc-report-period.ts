export function strictDate(v:string){
 return /^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
}
export function strictMonth(v:string){return /^\d{4}-(0[1-9]|1[0-2])$/.test(v)&&v.slice(0,4)!=="0000";}
export function currentMonth(){return new Date(Date.now()+21600000).toISOString().slice(0,7);}
export type Period={period:"monthly"|"yearly"|"custom"|"lifetime";month:string;year:string;from:string;to:string};
export function readReportPeriod(p:URLSearchParams,defaultMonth:string):Period{
 const period=p.get("period")||"monthly",month=p.get("month")||defaultMonth,year=p.get("year")||month.slice(0,4),from=p.get("from")||"",to=p.get("to")||"";
 if(!["monthly","yearly","custom","lifetime"].includes(period)||month&&!strictMonth(month)||!/^[0-9]{4}$/.test(year)||year==="0000"||
   period==="custom"&&(!strictDate(from)||!strictDate(to)||from>to))throw new Response("Invalid report period",{status:400,headers:{"Cache-Control":"private, no-store"}});
 return {period:period as Period["period"],month,year,from,to};
}
export function periodContainsMonth(p:Period,month:string){
 return p.period==="lifetime"||p.period==="monthly"&&p.month===month||p.period==="yearly"&&month.startsWith(p.year+"-")||p.period==="custom"&&month>=p.from.slice(0,7)&&month<=p.to.slice(0,7);
}
export function periodQuery(p:Period){return new URLSearchParams({period:p.period,month:p.month,year:p.year,from:p.from,to:p.to});}
export function reportName(p:Period){return p.period==="monthly"?p.month:p.period==="yearly"?p.year:p.period==="custom"?p.from+"-to-"+p.to:"lifetime";}
