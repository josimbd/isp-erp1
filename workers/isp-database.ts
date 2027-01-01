import {DurableObject} from "cloudflare:workers";
import {runStatements,type SqlStore,type Statement} from "../app/lib/isp-db/run";

/** One object is one ISP's database. Only this Worker can reach it. */
export class IspDatabase extends DurableObject {
 run(statements:Statement[]){return runStatements(this.ctx.storage as unknown as SqlStore,statements);}
}
