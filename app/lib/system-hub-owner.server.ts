import {isLicenseAuthority,type LicenseEnv} from "./commercial-license-config.server";
import {platformSettingsOwner} from "./master-settings-access.server";
import type {AuthEnv,StaffSession} from "./auth.server";

/** The System Hub belongs to the product owner's own installation. An ISP's
 * separate installation has its own Super Admin, who owns that ISP's settings
 * but never the Hub, so the staff role alone is not enough. Pass `owner` when
 * this request has already run platformSettingsOwner. */
export async function systemHubOwner(env:AuthEnv,actor:StaffSession,owner?:boolean){
 return isLicenseAuthority(env as LicenseEnv)&&(owner??await platformSettingsOwner(env,actor));
}
