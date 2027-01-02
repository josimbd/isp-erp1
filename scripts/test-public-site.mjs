import {execFileSync} from "node:child_process";
execFileSync(process.execPath,["apps/control-plane/test-public-site.mjs"],{stdio:"inherit",timeout:180000});
