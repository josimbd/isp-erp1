import type {ComponentType,ComponentProps} from "react";
import type {digestHex} from "./auth.server";
import type {encryptMerchant} from "./payment-merchant-vault.server";
import type {canWriteD1Telemetry} from "./storage-governance.server";
import type {aiCommandFail,ensureAiSettings,AiCommandScope} from "./ai-command/identity.server";
import type {SmartFieldGuide} from "../components/ai-command/SmartFieldGuide";

export type {AiCommandScope};
export type AiStorageDependencies={digestHex:typeof digestHex;encryptMerchant:typeof encryptMerchant;canWriteD1Telemetry:typeof canWriteD1Telemetry;aiCommandFail:typeof aiCommandFail;ensureAiSettings:typeof ensureAiSettings};
export type AiStorageModule={aiStorageState(scope:AiCommandScope):Promise<unknown>;aiStorageWrite(scope:AiCommandScope,input:Record<string,unknown>):Promise<void>};
export type AiStorageWorkspaceProps={language:string;mainEnabled:boolean;FieldGuide:ComponentType<ComponentProps<typeof SmartFieldGuide>>;onUnavailable:()=>void};
