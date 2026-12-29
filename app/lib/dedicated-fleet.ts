export const fleetModules=["clients","billing","network","inventory","accounting","support","hrm","sms","btrc"] as const;
export type FleetModule=typeof fleetModules[number];
export type FleetRegistration={
 company:string;domain:string;accountId:string;zoneId:string;consentRef:string;expiresOn:string;
 moduleLimits:Partial<Record<FleetModule,number>>;autoUpdate:boolean;
};
export type FleetInstall=FleetRegistration&{id:string;credential:string;license:string;version:null;state:string};
export function fleetResourceNames(installId:string){const prefix="erp-dedicated-"+installId.replaceAll("-","");return {worker:prefix,d1:prefix+"-db",kv:prefix+"-cache",r2:[prefix+"-documents",prefix+"-branding",prefix+"-backups",prefix+"-mobile"]};}
export type FleetPlan={id:string;installId:string;sourceSha:string;sourceTree:string;manifestSha256:string;digest:string;status:string};
export type FleetView={enabled:boolean;installations:FleetInstall[];plans:FleetPlan[];events:{installId:string;stage:string;createdMs:number}[]};
