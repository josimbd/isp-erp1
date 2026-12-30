export const quickSetupPath="/settings/quick-setup";
export type SetupState="pending"|"later"|"complete_deferred"|"complete_reviewed";
export function setupComplete(state:SetupState){return state==="complete_deferred"||state==="complete_reviewed";}
