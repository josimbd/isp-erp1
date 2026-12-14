#!/usr/bin/env python3
"""Bounded, offline final-delta rehearsal preflight. Never connects to Cloudflare.

Read private, quiescent restored snapshots and the explicit role manifest.
No DROP, DELETE, remote import, or production cutover. Extra database records
remain separate evidence; control-plane/recovery tables must not be merged
into a customer database by matching table names.
"""
import argparse
import hashlib
import json
import pathlib
from contextlib import closing, ExitStack
from module_reconcile import open_snapshot, table_names, delta_identity_review
from module_stage import stage, file_hash, ROLES

EXTRA_ROLES = {"preview","master_control","tenant_a","tenant_b","encrypted_restore","recovery_probe","other"}


def load_private_json(path):
    p=pathlib.Path(path).resolve(strict=True)
    if p.stat().st_mode & 0o077 or not p.is_file() or p.stat().st_size>4*1024*1024:
        raise ValueError("Expected private bounded JSON")
    with p.open(encoding="utf-8") as f:
        return json.load(f)


def pinned(spec):
    if set(spec)!={"path","sha256"}:
        raise ValueError("Every snapshot needs a path and exact SHA-256")
    p=pathlib.Path(spec["path"]).resolve(strict=True)
    if not isinstance(spec["sha256"],str) or len(spec["sha256"])!=64 or file_hash(p)!=spec["sha256"]:
        raise ValueError("Snapshot checksum mismatch")
    with closing(open_snapshot(p)) as db:
        if db.execute("PRAGMA integrity_check").fetchall()!=[("ok",)]:
            raise ValueError("Snapshot integrity failed")
    return p


def inspect(config, manifest, max_rows=1000000):
    if set(config)!={"source","targets","extras","manifest_sha256"}:
        raise ValueError("Expected explicit 18-database inventory")
    if set(config["targets"])!=ROLES or set(config["extras"])!=EXTRA_ROLES:
        raise ValueError("Expected ten module roles and seven separately owned extras")
    roles=manifest["roles"]
    if set(roles)!=ROLES:
        raise ValueError("Invalid role manifest")
    ownership={}
    for role,spec in roles.items():
        for name in spec["tables"]:
            if name in ownership:
                raise ValueError("Duplicate table allocation")
            ownership[name]=role
    source=pinned(config["source"])
    targets={role:pinned(spec) for role,spec in config["targets"].items()}
    extras={role:pinned(spec) for role,spec in config["extras"].items()}
    paths=[source,*targets.values(),*extras.values()]
    identities=[(p.stat().st_dev,p.stat().st_ino) for p in paths]
    if len(set(identities))!=18:
        raise ValueError("Snapshot paths must be distinct physical files")
    before=[file_hash(p) for p in paths]
    expected=[config["source"]["sha256"],*[spec["sha256"] for spec in config["targets"].values()],*[spec["sha256"] for spec in config["extras"].values()]]
    if before!=expected:
        raise ValueError("Snapshot changed after pin verification")
    results={}
    external={}
    with ExitStack() as stack:
        src=stack.enter_context(closing(open_snapshot(source)))
        source_tables=table_names(src)
        for role,p in sorted(targets.items()):
            db=stack.enter_context(closing(open_snapshot(p)))
            existing=table_names(db)
            expected={t for t,r in ownership.items() if r==role}
            canonical=sorted(expected)
            rows=[delta_identity_review(src,db,t,max_rows) for t in canonical]
            unassigned=sorted(existing-expected)
            # Projections and archive objects are listed for separate strict review;
            # their mere names do not prove that their rows can be discarded.
            extras_summary=[]
            for t in unassigned:
                count=db.execute('SELECT COUNT(*) FROM "'+t.replace('"','""')+'"').fetchone()[0]
                extras_summary.append({"table":t,"rows":count})
            results[role]={"tables":rows,"unexpected_target_tables":extras_summary,
                           "identity_parity":bool(rows) and all(r["equal"] for r in rows)}
        for role,p in sorted(extras.items()):
            db=stack.enter_context(closing(open_snapshot(p)))
            tables=table_names(db)
            shared=[]
            unique=[]
            for t in sorted(tables):
                if t in source_tables:
                    shared.append(delta_identity_review(src,db,t,max_rows))
                else:
                    count=db.execute('SELECT COUNT(*) FROM "'+t.replace('"','""')+'"').fetchone()[0]
                    unique.append({"table":t,"rows":count})
            external[role]={"shared":shared,"separate_schema":unique,
                            "requires_independent_archive_and_owner_review":True}
    after=[file_hash(p) for p in paths]
    unassigned_source=sorted(source_tables-set(ownership))
    absent_source=sorted(set(ownership)-source_tables)
    current_mapping_complete=not unassigned_source and not absent_source
    full_identity_parity=current_mapping_complete and before==after and all(x["identity_parity"] for x in results.values())
    return {"schema_mapping_complete":current_mapping_complete,"unassigned_source_tables":unassigned_source,
            "mapped_missing_source_tables":absent_source,"targets":results,"extras":external,
            "snapshots_unchanged":before==after,"canonical_identity_parity":full_identity_parity,
            "source_sha256":before[0],"production_ready":False,"deletion_authorized":False,
            "relocation_authorized":False,
            "note":"Counts and typed identities only; strict DDL/FK/sequence, trigger runtime, control-plane ownership, final quiescence, independent archive recovery and rollback gates remain separate."}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("inventory",type=pathlib.Path)
    p.add_argument("manifest",type=pathlib.Path)
    p.add_argument("--max-rows",type=int,default=1000000)
    p.add_argument("--rehearse-new-directory",type=pathlib.Path,help="Create fresh offline module rehearsal, never modify existing targets")
    args=p.parse_args()
    config=load_private_json(args.inventory)
    if file_hash(args.manifest)!=config["manifest_sha256"]:
        raise ValueError("Pinned role manifest changed")
    manifest=load_private_json(args.manifest)
    review=inspect(config,manifest,args.max_rows)
    if args.rehearse_new_directory:
        if not review["schema_mapping_complete"] or not review["snapshots_unchanged"]:
            raise ValueError("Mapping incomplete or snapshot changed; no rehearsal")
        if any(r.get("staged_only",0)>0 for group in review["targets"].values() for r in group["tables"]):
            raise ValueError("Target-only identities require review before fresh rehearsal")
        # All seven extras and old module copies remain intact, with separate
        # archival review required. stage() never writes any supplied snapshot.
        verified_source=pinned(config["source"])
        review["offline_rehearsal"]=stage(verified_source,args.rehearse_new_directory,manifest)
        if file_hash(verified_source)!=review["source_sha256"]:
            raise ValueError("Source changed after rehearsal; do not use output")
    print(json.dumps(review,indent=2))
    if not review["canonical_identity_parity"]:
        raise SystemExit(2)

if __name__=="__main__":
    main()
