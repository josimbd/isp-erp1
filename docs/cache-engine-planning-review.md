# Cache engine review: no installation

The offline planner `app/lib/cache-server/cache-engine-plan.mjs` rejects unsafe or incomplete candidate metadata and **always returns HOLD**, even when all fixture flags are supplied. The host evidence flags are declarations, not real probes. The plan may preview valid inputs, not runnable commands/configuration. No existing DNS/nginx/router/container is touched; no package downloads, private keys, certificates or cloud provisioning.

## Recommended architecture and verified upstream documentation

- [LanCache Monolithic](https://lancache.net/docs/containers/monolithic/): Linux container for HTTP game/static content with range support; encrypted traffic is passed through, not cached. No blanket claim that arbitrary websites, authenticated downloads or HTTPS can be cached.
- [LanCache DNS](https://lancache.net/docs/containers/dns/), [DNS variables](https://lancache.net/docs/containers/dns/variables/) and [Monolithic variables](https://lancache.net/docs/containers/monolithic/variables/): explicitly choose the cache IP and upstream resolver; no use of upstream default without owner review. TCP + UDP DNS reachability must be tested; avoid recursion loops.
- [LanCache cache-domain docs](https://lancache.net/docs/containers/monolithic/cache_domains/): community lists may change. Use a reviewed, immutable repository commit and policy artifact with exact authorized DNS and HTTP/SNI domain handling. Stock LanCache containers are NOT proven to enforce these restrictive proxy/destination behaviors. A custom reviewed policy integration/artifact and negative UAT are prerequisites, not completed features.
- [nginx for Windows](https://nginx.org/en/docs/windows.html): native build has reduced performance/scaling, only one worker effectively processes work and no UDP. Recommend a dedicated Linux VM with host/LAN reachability verified instead of installing native nginx as a full ISP engine or promising WSL networking.
- [nginx command switches](https://nginx.org/en/docs/switches.html): actual runtime must report version/build modules and pass isolated configuration syntax/file checks (`nginx -V`, `nginx -t`) before activation.

## Review and recovery gates

1. Owner-provided private LAN/CGNAT subscriber ranges only. Bind exact verified LAN address, no public interfaces. Inspect all existing TCP/UDP listeners; never stop or replace a conflicting resolver, proxy, nginx service or data store. Ensure firewall rules cover container forwarding and IPv6, not just host INPUT. Restrict egress to approved publisher domains/destinations; protect against DNS rebinding and unauthorized private/reserved targets.
2. Confirm a dedicated empty, symlink-free storage root; allocate explicit cache limit and reserve. Verify host OS, architecture, capacity, official image provenance and immutable digest for actual target architecture; disallow floating tags or changing catalog at runtime. Verify package/container integrity on isolated target under reviewed install steps.
3. In isolated UAT only, test approved and rejected subscriber DNS access over TCP/UDP; approved HTTP cold/warm cache, ranges and cache-key/privacy separation; reject arbitrary Host/CONNECT/private/authenticated content; TLS SNI uncached pass-through for approved hosts only, with original end-to-end certificate verified, no TLS interception. Test upstream fallback and negative proxy, egress and DNS loop cases.
4. Preserve existing router and DHCP/DNS values; capture before/after, rollback receipt and ability to restore previous resolver. Do not introduce automatic router changes. Rollback only owned dedicated containers/configs, restore prior subscriber DNS after approval, retain cache data. Management tunnel is separate; never tunnel DNS or proxy service publicly.
5. No actual package download/install, host modifications, binding, Cloudflare Tunnel, reverse-proxy activation or production deployment has been performed. Need target-specific authenticated read-only evidence plus owner-approved execution and staged subscriber UAT.

Offline check: `node scripts/test-cache-engine-plan.mjs` validates reject/accept-input behavior with synthetic values only.
