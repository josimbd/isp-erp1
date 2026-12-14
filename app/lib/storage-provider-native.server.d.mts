import type {StorageProviderProfile} from "./storage-routing-draft.server";
export const nativeProviderKinds:readonly string[];
export class StorageTransportError extends Error{code:string}
export type NativeTestReceipt={state:"verified_read";write_verified:false;applied:false};
export function createNativeStorageAdapter(profile:StorageProviderProfile,credentials:Record<string,string>,tenant:string,fetcher?:typeof fetch):Promise<{kind:string;test():Promise<NativeTestReceipt>}>;
export function createTelegramBackupAdapter(profile:StorageProviderProfile,credentials:Record<string,string>,tenant:string,fetcher?:typeof fetch):Promise<{kind:string;test():Promise<NativeTestReceipt>}>;
