/** What JOSLink needs from a payment gateway. Payments, licences and the page
 * the ISP sees are the same for all of them, so a new gateway is one file that
 * fills this in, added to the list in index.server.ts. */
export type Order={order_id:string;tenant_id:string;gateway:string;months:number;amount_minor:number;payment_id:string|null;signature_hash:string|null;checkout_url:string|null;trx_id:string|null;status:string;return_to:string;created_at_ms:number};
export type Gateway<Client=unknown>={
 /** Stored with each payment, so it must never change. */
 key:string;
 name:string;
 /** Null until the owner has set this gateway's merchant settings. */
 client(env:object):Promise<Client|null>;
 /** Opens a payment for exactly this amount, returning to callbackURL. */
 start(client:Client,order:{id:string;amountMinor:number},callbackURL:string):Promise<{paymentId:string;checkoutUrl:string;signatureHash:string}>;
 /** Whether the browser's return really belongs to this order, and what it claims. */
 returned(url:URL,order:Order):Promise<"claimed"|"not-paid"|null>;
 /** Asks the gateway itself. Returns its transaction ID only for a completed
  * payment of exactly this order and amount. `first` is the one browser return. */
 paid(client:Client,order:Order,first:boolean):Promise<string|null>;
};
