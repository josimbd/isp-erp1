import {digestHex} from "./auth.server";
import {encryptMerchant} from "./payment-merchant-vault.server";
import {canWriteD1Telemetry} from "./storage-governance.server";
import {aiCommandFail,ensureAiSettings} from "./ai-command/identity.server";
import type {AiStorageDependencies,AiStorageModule,AiCommandScope} from "./ai-storage-contract";

// Presence is build-derived, not a configuration grant. Both parts must exist.
const modules=import.meta.glob<{createAiStorageModule(deps:AiStorageDependencies):AiStorageModule}>(
 "../../src/modules/ai-storage/storage.server.ts");
const views=import.meta.glob("../../src/modules/ai-storage/StorageWorkspace.tsx");
const load=modules["../../src/modules/ai-storage/storage.server.ts"];
export function aiStorageAvailable(){return !!load&&Object.hasOwn(views,"../../src/modules/ai-storage/StorageWorkspace.tsx");}
export async function aiStorageForAuthorizedRequest(scope:AiCommandScope){
 if(!scope.canConfigure)throw aiCommandFail(403,"Storage owner permission required");
 if(!aiStorageAvailable()||!load)throw aiCommandFail(404,"AI storage unavailable");
 return (await load()).createAiStorageModule({digestHex,encryptMerchant,canWriteD1Telemetry,aiCommandFail,ensureAiSettings});
}
