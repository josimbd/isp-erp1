# Payment proxy collector adapter

The ERP action `payment-proxy-install` starts one fixed, short-lived systemd
unit on the enrolled Ubuntu node recorded as this tenant's backup payment
proxy. The existing collector HTTPS credential, tenant-bound action lease,
Super Admin role, payment settings rights and staff passkey still apply.
The operation sends no URL, shell command, port, certificate or secret in
the action queue. An action ID means queued. A successful host ACK means
the installed TLS listener returned the exact requested configuration revision after reloading Nginx, not that a payment,
DNS path, external egress check or gateway allowlist has been verified.

## One-time host prerequisites

The installed collector must include the capability. The existing installer
installs its fixed unit and permits the node account to **start only that
unit**; it does not grant the node permission to run Nginx commands or write
host files. Existing collectors do not automatically acquire it. Roll out the
reviewed collector version separately using the existing operator procedure.
No packages, gateways or payment settings are installed or activated by that
capability registration.

The host owner must provision Ubuntu Nginx first (with the stock
`sites-enabled` include and an active service), a dedicated configured listen
address/port, DNS, a trusted certificate and private key, a CA bundle for
gateway TLS, and optionally an independent HTTPS egress observer. The two root
files below must be in the root-owned, non-group-writable
`/etc/jupiter-collector-node` directory:

- Add `"allow_payment_proxy": true` to the existing `policy.json` without
  changing its other attributes. Without the opt-in, no deployment action is
  advertised. Keep the policy root-owned and not group/world-writable.
- Create `payment-proxy.json` root-owned with mode `0600`. Use the real
  deployment-specific values, never examples, and match the backup endpoint
  in ERP. The fields are `listen_ip` (literal interface address), `port`
  (integer), `server_name` (HTTPS certificate DNS name), `certificate`,
  `certificate_key`, `ca_bundle` (absolute local paths under `/etc`), `token`
  (the ERP-generated 64-character hexadecimal **backup** secret), and
  `gateways` (the opted-in subsets of `bkash` and `nagad`).
- Each gateway entry contains its trusted `upstream_host` DNS name, a finite
  `routes` array of reviewed `{method,path}` entries, and the approved
  credential/metadata `headers` list used by that provider. Enter the exact
  production or sandbox policy from the provider profile approved for this
  host. This is a root-managed allowlist, not a generic forward proxy.
  GET/POST paths are literal, with at most one optional `:id` final segment
  matching a bounded alphanumeric/underscore/hyphen identifier. No query strings
  or client-supplied upstream headers are supported. Use another reviewed
  routing design if a provider profile requires a different protocol.
- Optional `egress` object: `host` (DNS name of a separately approved
  trusted HTTPS observer), `path` (exact plain path), and `source_ip` (local
  interface address, typically IPv4) are required together. It exposes a fixed,
  secret-authenticated `GET /_jupiter/payment-proxy/egress`. No credential,
  body or client headers are relayed to the observer. The observer must respond
  with its observed address as JSON `{"ip":"…"}`; it must determine that IP
  from the connection, not a header or a supplied value. The configured source
  bind is applied identically to gateway calls and the observer. One observer
  result is not evidence that a provider with destination-specific routing
  sees the same address. Providers must still verify their actual source IPs.
  Without the observer, the health test reports local readiness only and no
  outbound address should be offered for allowlisting.

Keep the same secret in the approved ERP vault and root-only host policy;
never paste it into a ticket, command history, log or repository. A directly
selectable MikroTik router is an egress route, not an authenticated Nginx
service. To use it as primary, supply an approved HTTPS reverse-proxy service
whose outbound traffic is routed through that WAN. The ERP does not install
a payment proxy on RouterOS.

The root setup intentionally cannot be performed by the current ERP-to-node
typed job. After bootstrapping, future application of the unchanged permitted
bind address and pre-provisioned policy can be triggered from Settings →
Payments without SSH. To change the bind address/port, use a separate host
maintenance window. Both software and local policy are disabled by default.

## Protocol and checks

Use HTTPS to the configured proxy origin. The only authenticated local
readiness check is `GET /_jupiter/payment-proxy/health`, with
`X-Proxy-Secret`. It returns `{"ready":true}` only and never an inferred IP.
Provider calls are `/<gateway><exact provider path>` with the same secret.
The proxy does not forward that header, arbitrary routing headers, cookies,
or unrelated requests. A valid token never grants access to other URLs.
Provider TLS is verified; proxy retries are disabled. The Worker must not
retry a payment operation with an ambiguous result and must independently
verify authorization/settlement as before.

The candidate touches only `sites-available/jupiter-payment-proxy` and its
managed symlink. It rejects unmanaged paths, binding conflicts and unexpected
config output. Nginx verifies inclusion and syntax before reload. The script verifies the
new local vhost with the configured CA bundle and TLS name; include the CA
that signed your listener certificate. On validation, reload or listener
check failure, it restores the previous file/symlink (or removes them when
new). This uses a normal Nginx reload, not a restart. No checkout, merchant
activation, IP-whitelist registration or live configuration has been tested
by the synthetic test suites.
