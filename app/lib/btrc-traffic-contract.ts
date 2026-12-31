import type {AuthEnv,StaffSession,hasPermission} from "./auth.server";
import type {csvReport,brandedPdfReport} from "./btrc-reporting.server";

export type {AuthEnv,StaffSession};
export type Router={id:number;name:string};
export type Sample={period:string;samples:number;average_rx_bps:number;average_tx_bps:number;peak_rx_bps:number;peak_tx_bps:number;first_sample:string;last_sample:string};
export type BtrcTrafficDependencies={hasPermission:typeof hasPermission;csvReport:typeof csvReport;brandedPdfReport:typeof brandedPdfReport};
export type BtrcTrafficData={routers:Router[];routerId:number;interfaces:{name:string}[];selectedInterface:string;from:string;to:string;samples:Sample[];exportAllowed:boolean};
export type BtrcTrafficReader=(env:AuthEnv,session:StaffSession,request:Request)=>Promise<BtrcTrafficData|Response>;
export type BtrcTrafficViewProps={data:BtrcTrafficData;t:(text:string)=>string};
