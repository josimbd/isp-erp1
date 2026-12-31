export const rate=(value:number)=>(Number(value||0)/1e6).toFixed(2);
// Portable monospaced bar graph for the PDF, using one shared scale across
// recorded days and both directions. The exact data table follows the graph.
// No fabricated values for missing days and no zero substitution for invalid rates.
export function trafficPdfChart(rows:readonly {period:string;average_rx_bps:number;average_tx_bps:number}[]):string[]{
 const valid=(v:number)=>Number.isFinite(v)&&v>=0;
 const maximum=Math.max(0,...rows.flatMap(r=>[r.average_rx_bps,r.average_tx_bps]).filter(valid));
 const width=40;
 const line=(kind:string,value:number)=>{
  if(!valid(value))return kind+"  unavailable";
  const bars=maximum>0?Math.min(width,Math.round(value/maximum*width)):0;
  return kind+"  "+("#".repeat(bars)).padEnd(width," ")+"  "+rate(value)+" Mbps";
 };
 return ["Recorded daily average throughput (RX / TX)","Shared bar scale: 0 to "+rate(maximum)+" Mbps; "+width+" characters.","Only dates with recorded samples are shown.","",...rows.flatMap(r=>[r.period,line("RX",r.average_rx_bps),line("TX",r.average_tx_bps),""])];
}
