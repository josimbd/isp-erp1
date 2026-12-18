from pathlib import Path
import sqlite3


ROOT = Path(__file__).resolve().parents[1]
SQL = (ROOT / 'migrations/enterprise/0001_inv_setup.sql').read_text(encoding='utf-8')


def rejected(db, query):
    try:
        db.execute(query)
    except sqlite3.IntegrityError:
        return
    raise AssertionError(f'Unexpected success: {query}')


def check(legacy):
    with sqlite3.connect(':memory:') as db:
        db.execute('PRAGMA foreign_keys=ON')
        if legacy:
            db.executescript((ROOT / 'schema.sql').read_text(encoding='utf-8-sig'))
            db.execute("INSERT INTO inventory_items(name,category,sku) VALUES('fixture','fixture','fixture')")
        schema_query = "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT GLOB 'inv_*' AND tbl_name NOT GLOB 'inv_*' ORDER BY name"
        old_schema = db.execute(schema_query).fetchall()
        old_items = db.execute('SELECT * FROM inventory_items ORDER BY id').fetchall() if legacy else []
        db.executescript(SQL)
        db.executescript(SQL)
        assert db.execute(schema_query).fetchall() == old_schema
        if legacy:
            assert db.execute('SELECT * FROM inventory_items ORDER BY id').fetchall() == old_items
        for tenant in ('first', 'second'):
            db.execute('INSERT INTO inv_settings(tenant_id,business_name,currency_symbol,timezone,enable_pos_profile,revision) VALUES(?,?,?,?,0,1)', (tenant, tenant, 'unit', 'UTC'))
        db.execute("INSERT INTO inv_warranty_policies(id,tenant_id,name,duration_days,terms,status) VALUES('policy','first','test',10,'',1)")
        rejected(db, "INSERT INTO inv_categories(id,tenant_id,name,is_serialized,default_warranty_policy_id,status) VALUES('cat','second','test',0,'policy',1)")
        rejected(db, "INSERT INTO inv_master_lists(id,tenant_id,list_type,label,status) VALUES('list','first','INVALID','test',1)")
        db.execute("UPDATE inv_settings SET revision=2 WHERE tenant_id='first' AND revision=1")
        db.execute("INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id,revision) SELECT 'a','first',1,'publish','settings','first',2 WHERE changes()=1")
        db.execute("UPDATE inv_settings SET revision=2 WHERE tenant_id='first' AND revision=1")
        db.execute("INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id,revision) SELECT 'b','first',1,'publish','settings','first',2 WHERE changes()=1")
        assert db.execute('SELECT id FROM inv_audit_logs').fetchall() == [('a',)]
        assert db.execute('PRAGMA foreign_key_check').fetchall() == []


check(legacy=False)
check(legacy=True)
print('Enterprise setup migration: reapply, legacy preservation, tenant FK and revision audit passed')