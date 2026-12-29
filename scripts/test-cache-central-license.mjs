import {execFileSync} from "node:child_process";
execFileSync(process.execPath,["apps/control-plane/test-cache-licenses.mjs"],{stdio:"inherit",timeout:180000});
