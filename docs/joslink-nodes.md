# JOSLink nodes: ISP databases in other Cloudflare accounts

The JOSLink installation (joslinkbd.com) keeps the register of ISPs. A **node** is the
same ERP in another Cloudflare account. An ISP placed on a node has its database there.
The ISP's address does not change: JOSLink receives the request and passes it on.

## Before the first node
- Apply `apps/control-plane/migrations/joslink-packages/0003_nodes.sql` to the central database.
- JOSLink needs `ISP_HOSTING_MODE=shared-v1` and `SMS_VAULT_ROOT_KEY`.

## Each new account, once
1. System Hub > ISPs & packages > Cloudflare accounts: add the account with the node
   Worker's address, then press **Show key**.
2. In that account, turn on R2 and create the four buckets named in
   `wrangler.joslink-node.jsonc`.
3. Deploy with `wrangler.joslink-node.jsonc` (build and deploy lines are at its top).
4. On that Worker set the variables `JOSLINK_NODE_ID`, `JOSLINK_MAIN_ORIGIN` (for example
   `https://erp.joslinkbd.com`) and `JOSLINK_BASE_DOMAIN`, and the secrets
   `JOSLINK_NODE_SECRET` (the key shown) and `SMS_VAULT_ROOT_KEY` (a new random value of
   32 characters or more; never change it afterwards).

No Cloudflare API token is stored in the ERP.

## Every release
Deploy the same commit to JOSLink and to every node. Static files are served by JOSLink,
so a node on an older build shows broken pages.

## Limits
- An ISP's account is chosen before it is first switched on. Moving a database later is
  not built.
- Every request still arrives at the JOSLink account first, so its Worker request limit
  covers all ISPs. A node adds storage and processing, not request allowance.
- The node must be in a different account from JOSLink.
