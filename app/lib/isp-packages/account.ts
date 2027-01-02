/** A hosted ISP's own software account, as its ERP page shows it. */
export type SoftwareAccount={portal:string|null;name:string;packageName:string|null;term:string|null;expiresAt:number|null;monthly:number|null;due:number;
 terms:{months:number;amount:number}[];gateways:{key:string;name:string}[];
 invoices:{number:string;months:number;amountMinor:number;gateway:string;trxId:string|null;paidAt:number}[]};
export type SoftwareBilling={summary():Promise<SoftwareAccount|null>;pay(gateway:string,months:number):Promise<string|null>};
