import type {StorageProviderProfile} from "./storage-routing-draft.server";
export const nativeProviderKinds:readonly string[];
export class StorageTransportError extends Error{code:string}
export type NativeTestReceipt={state:"verified_read";write_verified:false;applied:false};
export type ArchiveAdmission={tenant:string;profileId:string;kind:string;origin:string;archive:string};
export type StorageRecord={tenant:string;family:string;id:string;createdAt:number;expiresAt:number;wire:string;digest:string};
export type StorageRecordLocator=Omit<StorageRecord,"wire">;
export function storageRecordObjectKey(locator:StorageRecordLocator):string;
export type NativeStorageReceipt={state:"verified";key:string;digest:string;duplicate:boolean};
export type NativeStorageAdapter={kind:string;test():Promise<NativeTestReceipt>;get(record:StorageRecord):Promise<string|null>;readVerified(locator:StorageRecordLocator):Promise<StorageRecord|null>;put(record:StorageRecord):Promise<NativeStorageReceipt>};
export type NativeProviderProfile=Omit<StorageProviderProfile,"kind"> & {kind:StorageProviderProfile["kind"]|"firebase_storage"|"firebase_firestore"|"cloudflare_kv"|"s3_compatible"|"custom_rest"};
export function createNativeStorageAdapter(profile:NativeProviderProfile,credentials:Record<string,string>,tenant:string,fetcher?:typeof fetch,archiveAdmissions?:ArchiveAdmission[]):Promise<NativeStorageAdapter>;
export function retentionExpiry(family:string,createdAt:number):number;
export function sha256(value:string|Uint8Array):Promise<string>;
export function makeStorageRecord(input:{tenant:string;family:string;id:string;createdAt:number;payload:unknown;keyHex?:string}):Promise<StorageRecord>;
export function openStorageRecord(input:StorageRecord,keyHex?:string):Promise<string>;
export function createTelegramBackupAdapter(profile:StorageProviderProfile,credentials:Record<string,string>,tenant:string,fetcher?:typeof fetch):Promise<{kind:string;test():Promise<NativeTestReceipt>}>;
