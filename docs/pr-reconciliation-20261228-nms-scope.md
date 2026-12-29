# NMS operational and technical response scopes — review evidence

Base: `ec235b810b7415a3f963b2264e6612c89f7e7f12`. Historical source PR #890 tip `d220c09be28f14a89da750940d14e88eddd15260` proposed masking diagnostic data in the NMS operational response. Its older Branch-only scope, connection-path management implementation and historical code are not copied.

## Verified gaps and recovery

- The current `/api/nms` loader returned an arbitrary stored diagnostic to a scoped NMS-view-only staff user. A real SQLite migration fixture reproduced the raw value.
- A scoped administrator could receive NULL/deleted-device alerts and global fiber routes; an ordinary scoped user could see a route to hardware for which the POP had no view grant. The latter was reproduced independently.
- The same loader returned technical connection fields, agent diagnostics, and unconstrained historical ONU snapshot JSON to operational users. Collector alerts spread arbitrary response keys. Scoped audit users could retrieve raw prior audit JSON.
- The existing authenticated tenant D1 and current hardware view policy are reused. Only head-office actors can see global/deleted alert history. Fiber routes require both currently scoped endpoints; cascaded splitter descendants require a visible root and consistent Branch/POP, with direct POP assignments supported. Rule selection for collector reads is constrained to currently visible devices and matching rule scopes.
- Operational roles get localized generic alert summaries, sanitized known ONU snapshot fields, and safe agent identifiers/status/counts. A known PON key is retained for GIS outage tracing. Technical connection/agent details require existing permission and hardware-edit scope; authorized alert managers retain device-scoped diagnostic messages and delivery outcome. Collector response fields/timestamps are allowlisted. Explicit operational requests cannot elevate privileges.
- Head-office audit history remains available to authorized administrators; scoped staff keep own audit event metadata without raw historical payloads. No rows or credentials are modified.

## Scope and safety

Actual read-only loader test: `node scripts/test-nms-operational-scope.cjs` invokes the production route and existing hardware authorization helpers with in-memory SQLite and an injected collector response. It covers unauthenticated and denied callers, scoped staff/admin, direct POP, unassigned actor, hardware-denied paths, mixed scope routes, invalid child ancestry, deleted/global history, separate technical permissions, historical unknown/nested JSON, collector foreign/malformed data and allowed delivery status. No network calls, live credential, real customer data, hardware change or production access. Fixture-only bridge/VLAN columns match the existing runtime fixture convention; installation migration coverage for these optional columns is separate.

The separate GIS feed/imagery route, older historical unified connection-path code and actual collector/OLT field acceptance remain distinct review tasks; this is not a claim of end-to-end live hardware qualification. No new schema, transport-mode, RouterOS scripts, payment or billing change. Revert this review commit before release if necessary; no D1 rollback needed. The existing complete QA and protected-boundary gates remain required.
