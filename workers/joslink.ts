/** Entry of the JOSLink (commercial) installation: the same ERP Worker, plus the
 * class that gives each ISP its own database. The own-ISP Worker keeps app.ts. */
export {default} from "./app";
export {IspDatabase} from "./isp-database";
