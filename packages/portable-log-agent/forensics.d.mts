export type RawForensicResult={source:"raw_syslog";truncated:boolean;rows:{source_ip:string;received_at:string;raw:string}[];error?:"unavailable"};
export function rawCsv(result:RawForensicResult):string;
export function rawPdf(result:RawForensicResult):Uint8Array<ArrayBuffer>;
export function textPdf(lines:string[],maxLines?:number):Uint8Array<ArrayBuffer>;
