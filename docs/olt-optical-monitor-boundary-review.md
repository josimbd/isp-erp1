# OLT optical monitoring optional leaf

This review extracts the existing read-only `/network/olt-snmp-monitoring`
route (including its Weak ONU view), not the shared OLT/ONU collector,
hardware settings, device APIs, OLT Dashboard, or network health engine.
Native UI and lazy server reader must both exist; missing either denies
direct access. Module entitlement, session and role, installation identity,
Branch/POP hardware grants and family visibility remain authoritative.
The native root projection uses only existing configuration and permission
metadata to hide unavailable links. Dashboard and discovery shortcuts use
that same projection; dashboard/shared health computations are retained.

The original bounded optical queries, fresh/stale semantics, weak
threshold, verified customer mapping and UI remain. The administrator scope
check additionally includes direct-POP assignments, avoiding an implicit
head-office exemption for scoped-only admins. Existing router relation
queries remain conservative (no expansion of scope). Existing staff list
refresh and Event Bus teardown are owned by the mounted optional view; route
unmount/error disposes the view. No new device/collector polling, collector
receiver changes, hardware writes or real customer data. A loader failure
is sanitized and isolated from siblings.

Native synthetic Vite/SSR, SQLite and Chromium proof:
`npm run test:olt-optical-module-isolation` exercises present, OFF, missing
package, missing reader, missing view and injected fault, actual direct
loader and metadata gate. It verifies scoped existing samples, stale
records, weak mapped customer identity restrictions, direct-POP admin
relation denial and sibling shared hardware health; no external requests.
Existing loader VM and PON rendering harnesses use the native interface.
This demonstrates the bounded optional leaf, not a physically removable
entire OLT module or selective production QA. Full hosted QA remains
mandatory. No production activation or code rollback claim.
