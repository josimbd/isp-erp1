import {execFileSync} from "node:child_process";
execFileSync(process.execPath,["apps/control-plane/test-cache-trial-claims.mjs"],{stdio:"inherit",timeout:180000});
