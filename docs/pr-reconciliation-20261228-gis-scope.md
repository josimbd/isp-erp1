# GIS topology scope reconciliation — #905

Historical source PR #905 exact tip `d040fc8b4e7dfccae1d7fedb4227ab5d9ac43578` proposed a parallel FTTX monitor/map/trace/branding model, additional splitter/client mapping tables and vendor-name aliases. The current Optical Distribution/TJ workspace, GIS and verified customer observation paths are authoritative. The older competing splitter schema, fixed 32-output limit, vendor aliases, independent branding and native/mobile prototype are not copied over the current tenant-configurable design. Unknown physical mappings and OUI assignments remain unknown.

## Actual verified defect

The existing `gisView` and `gisWrite` helper used only legacy Branch/POP scope and administrator-role exemption. With a real SQLite fixture and current OLT/Switch records, removing the switch hardware grant still returned a saved joint/core mapping. The fixture failed on that evidence before the patch. The same older scope did not support direct POP correctly and allowed a raw administrator snapshot to manage tenant-wide imagery after assignment.

## Existing route and permissions repaired

- Feed read requires both endpoint hardware **view** grants and the root OLT scope; feed write requires the existing NMS view/topology permission and hardware **edit** grants, just as the existing fiber-route editor does. Direct POP and head-office scope use the current enterprise scope view. Archived endpoints are excluded.
- A feed write repeats current hardware scope, the reviewed route core count and exact geometry in the atomic SQL write. A committed scope or geometry change refuses the old request, with no audit write for a refused modification.
- Customer-drop locations require customer view, current customer/router scope, the existing unique verified ONU identity guard, an allowed OLT, and the mapped splitter's lineage back to that same OLT. Direct POP is supported by the existing enterprise customer scope; an inherited root from another OLT cannot disclose a mismatched field path.
- Tenant-wide imagery and OTDR management are head-office only. Imagery save also checks current head-office membership in the DB batch. No actual map provider or external integration was contacted.

`node scripts/test-fiber-gis.mjs` runs the actual existing helper against isolated SQLite. It exercises authorized root mappings, denied hardware endpoint read and write, direct POP, separate verified customer paths/coordinates, missing customer permission, commit-time hardware grant and geometry changes, scope assignment during imagery write, cross-tenant imagery and existing core conflict checks. All passed locally. Scope/data CAS is proven for these fields, not arbitrary role revocation after authentication or live hardware behavior. This test already belongs to the existing network QA lane; no new workflow, migration, credentials or frozen routing change. Rollback is the review commit only; no D1 rollback needed.
