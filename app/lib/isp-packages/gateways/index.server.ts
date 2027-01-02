/** Every gateway an ISP can pay JOSLink through. Each one is offered only once
 * its merchant settings are present. */
import {bkash} from "./bkash.server";
import type {Gateway} from "./types";

export const gateways=[bkash] as Gateway[];
