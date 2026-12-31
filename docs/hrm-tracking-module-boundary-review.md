# HR Employee Tracking: optional projection boundary

Review only. The native Employee Tracking tab and existing read-only
`/api/hrm/employee-tracking` route use an optional Vite UI/server package
in `src/modules/hrm-employee-tracking`. This is a leaf boundary, not a
claim that HR/payroll/attendance is independently deployable.

* Both UI and reader artifacts must be present. Existing module entitlement,
  staff session, tracking permission and branch/POP scope are checked before
  loading or reading the optional projection. The attendance-report response
  advertises the tab only when the actual native tracking authority is valid.
  Missing package/denial never returns location data.
* The original projection SQL, GPS verification, scope fences and duty
  calculation remain in the package. Pending/unverified GPS and selfie
  metadata are not disclosed through the optional reader. Staff and
  tenant identities are still authoritative server values.
* The existing native tab reuses the common search control and brand styles.
  A per-date request lease prevents overlapping refreshes and stale responses.
  Date changes, revocation and unmount abort the stale request. Authorization
  loss hides the tab; faults clear stale location data and halt automatic
  polling until an explicit refresh. Rendering/loading faults are isolated
  from the attendance summary.
* Existing attendance/self summaries, review actions, CSV and payroll
  computations are unchanged. Only the tracking capability calculation
  becomes fail-closed for missing modules and scope/permission mismatch.
* No new location collection, GPS permissions, tracking service, runtime
  schema, map-provider call, or production data. Existing maps links for
  verified stored coordinates are retained but not opened during testing.

## Validation

`npm run test:hrm-tracking-module-isolation` exercises actual Vite client
and SSR routes against local synthetic SQLite scope/attendance fixtures.
It covers present, disabled, absent, injected reader/render fault,
missing UI and missing server; direct API denial, tenant/branch/POP
scope, verified/masked location values, 31-second polling stop,
manual retry, native summary/sibling behavior. No external calls.
The existing `test-staff-api-scope.mjs` uses the same extracted reader,
with only the package lookup adapted to its VM harness. HR absence
and reliability entrypoints provide sibling/core regression evidence.

This is native isolated route/build evidence, not whole-ERP physical
deployment or exact-head hosted qualification. Existing mandatory full
PR QA and evidence gates remain required. No selective production
qualification, per-module code rollback or new runtime activation.
