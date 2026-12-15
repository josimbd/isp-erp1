import type {StorageProviderProfile} from "./storage-routing-draft.server";
export const nativeProviderKinds:readonly string[];
export class StorageTransportError extends Error{code:string}
export type NativeTestReceipt={state:"verified_read";write_verified:false;applied:false};
export type ArchiveAdmission={tenant:string;profileId:string;kind:string;origin:string;archive:string};
export type StorageRecord={tenant:string;family:string;id:string;createdAt:number;expiresAt:number;wire:string;digest:string};
export type NativeStorageReceipt={state:"verified";key:string;digest:string;duplicate:boolean};
export type NativeStorageAdapter={kind:string;test():Promise<NativeTestReceipt>;get(record:StorageRecord):Promise<string|null>;put(record:StorageRecord):Promise<NativeStorageReceipt>};
export function createNativeStorageAdapter(profile:StorageProviderProfile,credentials:Record<string,string>,tenant:string,fetcher?:typeof fetch,archiveAdmissions?:ArchiveAdmission[]):Promise<NativeStorageAdapter>;
export function createTelegramBackupAdapter(profile:StorageProviderProfile,credentials:Record<string,string>,tenant:string,fetcher?:typeof fetch):Promise<{kind:string;test():Promise<NativeTestReceipt>}>;
