import {hasPermission} from "./auth.server";
import {csvReport,brandedPdfReport,reportHeaders} from "./btrc-reporting.server";
import type {BtrcTrafficDependencies,BtrcTrafficReader} from "./btrc-traffic-contract";

// A missing optional package never grants access or triggers traffic reads.
const modules=import.meta.glob<{createBtrcTrafficReport(deps:BtrcTrafficDependencies):BtrcTrafficReader}>("../../src/modules/btrc-traffic/report.server.ts");
const views=import.meta.glob("../../src/modules/btrc-traffic/TrafficGraph.tsx");
const load=modules["../../src/modules/btrc-traffic/report.server.ts"];
export function btrcTrafficAvailable(){
 return !!load&&Object.hasOwn(views,"../../src/modules/btrc-traffic/TrafficGraph.tsx");
}
export async function btrcTrafficReader(){
 if(!btrcTrafficAvailable()||!load)throw new Response("BTRC traffic report unavailable",{status:404,headers:reportHeaders});
 return (await load()).createBtrcTrafficReport({hasPermission,csvReport,brandedPdfReport});
}
