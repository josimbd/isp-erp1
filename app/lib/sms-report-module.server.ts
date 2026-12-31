import {smsReportPackagePresent} from "./sms";
import {smsProjectionTable} from "./sms-log.server";
import {readSmsReportBalances} from "./sms-report-balance.server";
import type {SmsReportDependencies,SmsReportReader} from "./sms-report-contract";
const readers=import.meta.glob<{createSmsReportReader(deps:SmsReportDependencies):SmsReportReader}>("../../src/modules/SMS_Gateway/delivery-report/report.server.ts");
const views=import.meta.glob("../../src/modules/SMS_Gateway/delivery-report/SmsDeliveryReport.tsx");
const load=readers["../../src/modules/SMS_Gateway/delivery-report/report.server.ts"];
export function smsReportAvailable(){return !!load&&smsReportPackagePresent(readers,views);}
export async function smsReportReader(){
 if(!smsReportAvailable()||!load)return null;
 return (await load()).createSmsReportReader({smsProjectionTable,readBalances:readSmsReportBalances});
}
