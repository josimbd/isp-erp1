"""SQLite-only isolated proposal rehearsal. No live D1 or ERP connection."""
import sqlite3
from pathlib import Path
import unittest

SQL=(Path(__file__).parent.parent/'migrations'/'2026-12-27-optical-distribution-proposed.sql').read_text()
class OpticalMigration(unittest.TestCase):
    def setUp(self):
        self.db=sqlite3.connect(':memory:')
        self.db.executescript("""
        PRAGMA foreign_keys=ON;
        PRAGMA recursive_triggers=ON;
        CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name TEXT);
        CREATE TABLE nms_olt_onus(id INTEGER PRIMARY KEY,olt_device_id INTEGER,pon_port_key TEXT,onu_key TEXT);
        CREATE TABLE network_pppoe_sessions(id INTEGER PRIMARY KEY,pppoe_username TEXT);
        INSERT INTO network_devices VALUES(1,'Synthetic legacy OLT');
        INSERT INTO nms_olt_onus VALUES(1,1,'PON 1','A');
        INSERT INTO network_pppoe_sessions VALUES(1,'synthetic-pppoe');
        """)
        self.db.executescript(SQL)
        self.db.executescript(SQL)
        self.profile('A','ponA','legacy:1','PON 1',3,512)
        self.profile('B','ponB','legacy:1','PON 1',3,512)
        self.split('A','rootA','PON_PORT','ponA',8)
        self.split('B','rootB','PON_PORT','ponB',4)
        self.db.commit()
    def profile(self,t,id,olt,pon,cap,maxout):
        self.db.execute('INSERT INTO optical_pon_profiles(id,tenant_id,olt_id,pon_port,max_onus,max_splitter_outputs,capacity_evidence) VALUES(?,?,?,?,?,?,?)',(id,t,olt,pon,cap,maxout,'fixture owner data' if cap is not None else None))
    def split(self,t,id,pt,pid,n,ratio=None,label=None,olt='legacy:1',pon='PON 1'):
        self.db.execute('INSERT INTO optical_splitters(id,tenant_id,olt_id,pon_port,parent_type,parent_id,name,split_ratio,total_outputs,custom_ratio_label) VALUES(?,?,?,?,?,?,?,?,?,?)',(id,t,olt,pon,pt,pid,id,ratio or f'1:{n}',n,label))
    @staticmethod
    def out(s,n): return f'{s}:out:{n}'
    def stage(self,t,id,physical=None,pon='PON 1',olt='legacy:1',verified=True):
        self.db.execute('''INSERT INTO optical_unassigned_pool(id,tenant_id,olt_id,pon_port,onu_mac_or_sn,sync_source,source_namespace,source_record_id,canonical_onu_key,identity_verified,last_seen_at)
        VALUES(?,?,?,?,?,'OLT_SNMP','fixture',?,?,?,?)''',(id,t,olt,pon,'SN-'+id,id,physical or id,int(verified),'2026-12-27T00:00:00Z'))
    def allocate(self,t,s,n,id):
        self.db.execute("UPDATE optical_splitter_outputs SET allocation_type='CLIENT_ONU',allocated_id=? WHERE tenant_id=? AND id=?",(id,t,self.out(s,n)))
    def release(self,t,s,n):
        self.db.execute("UPDATE optical_splitter_outputs SET allocation_type='FREE',allocated_id=NULL WHERE tenant_id=? AND id=?",(t,self.out(s,n)))
    def reject(self,op):
        with self.assertRaises(sqlite3.IntegrityError): op()
    def scalar(self,sql,args=()):
        return self.db.execute(sql,args).fetchone()[0]
    def test_legacy_rows_are_byte_equivalent_and_new_schema_reentrant(self):
        self.assertEqual(self.db.execute('SELECT * FROM network_devices').fetchall(),[(1,'Synthetic legacy OLT')])
        self.assertEqual(self.db.execute('SELECT * FROM nms_olt_onus').fetchall(),[(1,1,'PON 1','A')])
        self.assertEqual(self.db.execute('SELECT * FROM network_pppoe_sessions').fetchall(),[(1,'synthetic-pppoe')])
        self.assertFalse(self.db.execute('PRAGMA foreign_key_check').fetchall())
    def test_exact_output_generation(self):
        self.assertEqual(self.scalar("SELECT COUNT(*) FROM optical_splitter_outputs WHERE tenant_id='A' AND splitter_id='rootA'"),8)
        self.assertEqual(self.scalar("SELECT MAX(output_port_no) FROM optical_splitter_outputs WHERE tenant_id='A' AND splitter_id='rootA'"),8)
    def test_dynamic_512_ports(self):
        self.split('A','large','SPLITTER_OUTPUT',self.out('rootA',1),512)
        self.assertEqual(self.scalar("SELECT COUNT(*) FROM optical_splitter_outputs WHERE tenant_id='A' AND splitter_id='large'"),512)
    def test_custom_unequal(self):
        self.split('A','fbt','SPLITTER_OUTPUT',self.out('rootA',1),2,'CUSTOM','10/90')
        self.db.execute("UPDATE optical_splitter_outputs SET custom_loss_db=10.7,custom_loss_evidence='vendor sheet' WHERE id=?",(self.out('fbt',1),))
        self.assertEqual(self.scalar("SELECT custom_loss_db FROM optical_splitter_outputs WHERE id=?",(self.out('fbt',1),)),10.7)
    def test_unknown_loss_not_measured(self):
        self.assertEqual(self.db.execute("SELECT insertion_loss_db,loss_configured FROM optical_splitters WHERE id='rootA'").fetchone(),(0.0,0))
        self.reject(lambda:self.db.execute("UPDATE optical_splitters SET loss_configured=1 WHERE id='rootA'"))
    def test_ratio_mismatch(self):
        self.reject(lambda:self.split('A','bad','SPLITTER_OUTPUT',self.out('rootA',1),8,'1:16'))
    def test_output_capacity_limit(self):
        self.reject(lambda:self.split('A','bad','SPLITTER_OUTPUT',self.out('rootA',1),513))
    def test_duplicate_root(self):
        self.reject(lambda:self.split('A','bad','PON_PORT','ponA',4))
    def test_wrong_root(self):
        self.reject(lambda:self.split('A','bad','PON_PORT','ponB',4))
    def test_cross_tenant_child(self):
        self.reject(lambda:self.split('A','bad','SPLITTER_OUTPUT',self.out('rootB',1),2))
    def test_cross_pon_child(self):
        self.profile('A','pon2','legacy:1','PON 2',3,512)
        self.reject(lambda:self.split('A','bad','SPLITTER_OUTPUT',self.out('rootA',1),2,pon='PON 2'))
    def test_child_allocation_and_duplicate_parent(self):
        self.split('A','child','SPLITTER_OUTPUT',self.out('rootA',1),16)
        self.assertEqual(self.db.execute("SELECT allocation_type,allocated_id FROM optical_splitter_outputs WHERE id=?",(self.out('rootA',1),)).fetchone(),('CHILD_SPLITTER','child'))
        self.reject(lambda:self.split('A','other','SPLITTER_OUTPUT',self.out('rootA',1),2))
        self.reject(lambda:self.release('A','rootA',1))
    def test_cascade_move_and_cycle(self):
        self.split('A','child','SPLITTER_OUTPUT',self.out('rootA',1),16)
        self.split('A','grand','SPLITTER_OUTPUT',self.out('child',2),4)
        self.reject(lambda:self.db.execute("UPDATE optical_splitters SET parent_id=? WHERE id='child'",(self.out('grand',1),)))
        self.db.execute("UPDATE optical_splitters SET parent_id=? WHERE id='child'",(self.out('rootA',2),))
        self.assertEqual(self.scalar("SELECT allocation_type FROM optical_splitter_outputs WHERE id=?",(self.out('rootA',1),)),'FREE')
        self.assertEqual(self.scalar("SELECT allocated_id FROM optical_splitter_outputs WHERE id=?",(self.out('rootA',2),)),'child')
    def test_map_unmap_projection(self):
        self.stage('A','onu1');self.allocate('A','rootA',1,'onu1')
        self.assertEqual(self.scalar("SELECT is_mapped FROM optical_unassigned_pool WHERE id='onu1'"),1)
        self.reject(lambda:self.allocate('A','rootA',2,'onu1'))
        self.release('A','rootA',1)
        self.assertEqual(self.scalar("SELECT is_mapped FROM optical_unassigned_pool WHERE id='onu1'"),0)
        self.allocate('A','rootA',2,'onu1')
    def test_direct_mapping_flag_mutation_rejected(self):
        self.stage('A','onu1')
        self.reject(lambda:self.db.execute("UPDATE optical_unassigned_pool SET is_mapped=1 WHERE id='onu1'"))
    def test_cross_tenant_onu(self):
        self.stage('B','onu1')
        self.reject(lambda:self.allocate('A','rootA',1,'onu1'))
    def test_unverified_onu_cannot_allocate(self):
        self.stage('A','onu1',verified=False)
        self.reject(lambda:self.allocate('A','rootA',1,'onu1'))
    def test_unknown_or_different_pon_cannot_allocate(self):
        self.stage('A','onu1',pon=None,olt=None)
        self.reject(lambda:self.allocate('A','rootA',1,'onu1'))
    def test_double_allocated_output(self):
        self.stage('A','onu1');self.stage('A','onu2');self.allocate('A','rootA',1,'onu1')
        self.reject(lambda:self.allocate('A','rootA',1,'onu2'))
    def test_capacity_across_cascade_and_atomic_rollback(self):
        self.split('A','child','SPLITTER_OUTPUT',self.out('rootA',1),8)
        for i in range(1,5): self.stage('A',f'onu{i}')
        self.allocate('A','child',1,'onu1');self.allocate('A','rootA',2,'onu2');self.db.commit()
        with self.assertRaises(sqlite3.IntegrityError):
            with self.db:
                self.allocate('A','child',2,'onu3')
                self.allocate('A','rootA',3,'onu4')
        self.assertEqual(self.scalar("SELECT is_mapped FROM optical_unassigned_pool WHERE id='onu3'"),0)
        self.assertEqual(self.scalar("SELECT allocation_type FROM optical_splitter_outputs WHERE id=?",(self.out('child',2),)),'FREE')
    def test_unknown_capacity_blocks_client_mapping_not_discovery(self):
        self.profile('A','pon2','legacy:1','PON 2',None,512)
        self.split('A','root2','PON_PORT','pon2',2,pon='PON 2')
        self.stage('A','onu1',pon='PON 2')
        self.reject(lambda:self.allocate('A','root2',1,'onu1'))
    def test_capacity_downgrade_rejected(self):
        self.stage('A','onu1');self.stage('A','onu2');self.allocate('A','rootA',1,'onu1');self.allocate('A','rootA',2,'onu2')
        self.reject(lambda:self.db.execute("UPDATE optical_pon_profiles SET max_onus=1 WHERE id='ponA'"))
    def test_mapped_identity_change_rejected(self):
        self.stage('A','onu1');self.allocate('A','rootA',1,'onu1')
        self.reject(lambda:self.db.execute("UPDATE optical_unassigned_pool SET canonical_onu_key='another' WHERE id='onu1'"))
    def test_duplicate_canonical_identity(self):
        self.stage('A','onu1','canonical')
        self.reject(lambda:self.stage('A','onu2','canonical'))
        self.stage('B','onu3','canonical') # another tenant independent
    def test_stale_and_malformed_time_rejected(self):
        self.stage('A','onu1')
        self.reject(lambda:self.db.execute("UPDATE optical_unassigned_pool SET last_seen_at='2026-12-26T00:00:00Z' WHERE id='onu1'"))
        self.reject(lambda:self.db.execute("UPDATE optical_unassigned_pool SET last_seen_at='invalid' WHERE id='onu1'"))
    def test_fault_output_blocks_new_mapping_but_preserves_existing(self):
        self.stage('A','onu1');self.allocate('A','rootA',1,'onu1')
        self.db.execute("UPDATE optical_splitter_outputs SET status='FAULT' WHERE id=?",(self.out('rootA',1),))
        self.assertEqual(self.scalar("SELECT is_mapped FROM optical_unassigned_pool WHERE id='onu1'"),1)
        self.db.execute("UPDATE optical_splitter_outputs SET status='FAULT' WHERE id=?",(self.out('rootA',2),))
        self.stage('A','onu2');self.reject(lambda:self.allocate('A','rootA',2,'onu2'))
    def test_no_deletes(self):
        self.reject(lambda:self.db.execute("DELETE FROM optical_splitter_outputs WHERE tenant_id='A'"))
        self.reject(lambda:self.db.execute("DELETE FROM optical_splitters WHERE id='rootA'"))
    def test_no_port_resize_or_renumber(self):
        self.reject(lambda:self.db.execute("UPDATE optical_splitters SET total_outputs=16,split_ratio='1:16' WHERE id='rootA'"))
        self.reject(lambda:self.db.execute("UPDATE optical_splitter_outputs SET output_port_no=99 WHERE id=?",(self.out('rootA',1),)))
        self.reject(lambda:self.db.execute("INSERT INTO optical_splitter_outputs(id,tenant_id,splitter_id,output_port_no) VALUES('bad','A','rootA',9)"))
    def test_audit_append_only(self):
        self.db.execute("INSERT INTO optical_audit_events(id,tenant_id,actor_ref,operation,entity_ref,request_id,request_digest) VALUES(?,?,?,?,?,?,?)",('a','A','staff:1','map','rootA','req','a'*64))
        self.reject(lambda:self.db.execute("UPDATE optical_audit_events SET operation='changed' WHERE id='a'"))
        self.reject(lambda:self.db.execute("DELETE FROM optical_audit_events WHERE id='a'"))
    def test_replay_receipt_unique_tenant_scoped(self):
        q='INSERT INTO optical_sync_receipts(id,tenant_id,source_namespace,source_event_id,payload_digest) VALUES(?,?,?,?,?)'
        self.db.execute(q,('r1','A','fixture','e','a'*64));self.reject(lambda:self.db.execute(q,('r2','A','fixture','e','b'*64)))
        self.db.execute(q,('r3','B','fixture','e','b'*64))
    def box(self,t,id,status='ACTIVE',lat=23.7,lon=90.4,photo=None):
        self.db.execute("INSERT INTO optical_tj_boxes(id,tenant_id,box_code,box_name,branch_id,latitude,longitude,photo_url,status) VALUES(?,?,?,?,1,?,?,?,?)",(id,t,id,id,lat,lon,photo,status))
    def test_multiple_splitters_in_same_tj_and_cross_tenant_guard(self):
        self.box('A','tjA');self.box('B','tjB')
        self.db.execute("UPDATE optical_splitters SET tj_box_id='tjA' WHERE id='rootA'")
        self.split('A','child','SPLITTER_OUTPUT',self.out('rootA',1),4)
        self.db.execute("UPDATE optical_splitters SET tj_box_id='tjA' WHERE id='child'")
        self.assertEqual(self.scalar("SELECT COUNT(*) FROM optical_splitters WHERE tenant_id='A' AND tj_box_id='tjA'"),2)
        self.reject(lambda:self.db.execute("UPDATE optical_splitters SET tj_box_id='tjB' WHERE id='rootA'"))
    def test_gps_and_private_photo_ref(self):
        self.box('A','tjA',photo='optical/tj/opaque-key')
        self.reject(lambda:self.box('A','badLat',lat=91))
        self.reject(lambda:self.box('A','badPair',lat=None))
        self.reject(lambda:self.box('A','badPhoto',photo='https://public.example/image.jpg'))
        self.reject(lambda:self.box('A','badPath',photo='optical/tj/../secret'))
    def test_tj_fault_preserves_mapped_clients_blocks_new_allocations(self):
        self.box('A','tjA');self.db.execute("UPDATE optical_splitters SET tj_box_id='tjA' WHERE id='rootA'")
        self.stage('A','onu1');self.stage('A','onu2');self.allocate('A','rootA',1,'onu1')
        self.db.execute("UPDATE optical_tj_boxes SET status='FAULT' WHERE id='tjA'")
        self.assertEqual(self.scalar("SELECT is_mapped FROM optical_unassigned_pool WHERE id='onu1'"),1)
        self.reject(lambda:self.allocate('A','rootA',2,'onu2'))
        self.reject(lambda:self.split('A','child','SPLITTER_OUTPUT',self.out('rootA',2),4))
    def test_configured_manufacturer_profile(self):
        self.db.execute("INSERT INTO optical_splitter_profiles(id,tenant_id,name,split_ratio,total_outputs,default_loss_db,loss_evidence) VALUES('pA','A','1x8 fixture','1:8',8,10.5,'fixture datasheet')")
        self.db.execute("UPDATE optical_splitters SET profile_id='pA',insertion_loss_db=10.5,loss_configured=1,loss_evidence='fixture datasheet' WHERE id='rootA'")
        self.reject(lambda:self.db.execute("UPDATE optical_splitters SET profile_id='pA' WHERE id='rootB'"))
        self.assertEqual(self.scalar("SELECT loss_configured FROM optical_splitters WHERE id='rootA'"),1)
    def test_switch_verified_scope_and_stale_evidence_unmap(self):
        q="INSERT INTO optical_switch_uplinks(id,tenant_id,switch_id,switch_port_key,vlan_key,olt_id,olt_uplink_port,evidence_status,evidence_ref,sync_source) VALUES(?,?,?,?,?,?,?,?,?,?)"
        self.db.execute(q,('swA','A','switch-1','GE1','v203','legacy:1','uplink1','VERIFIED','fixture LLDP','SWITCH_SNMP'))
        self.db.execute(q,('swB','B','switch-1','GE1','v203','legacy:1','uplink1','VERIFIED','fixture LLDP','SWITCH_SNMP'))
        self.stage('A','onu1')
        self.reject(lambda:self.db.execute("UPDATE optical_unassigned_pool SET switch_uplink_id='swB',switch_id='switch-1' WHERE id='onu1'"))
        self.db.execute("UPDATE optical_unassigned_pool SET switch_uplink_id='swA',switch_id='switch-1' WHERE id='onu1'")
        self.allocate('A','rootA',1,'onu1')
        self.db.execute("UPDATE optical_switch_uplinks SET evidence_status='AMBIGUOUS' WHERE id='swA'")
        self.release('A','rootA',1)
        self.assertEqual(self.scalar("SELECT is_mapped FROM optical_unassigned_pool WHERE id='onu1'"),0)
    def test_optional_pon_feature_off_default(self):
        self.db.execute("INSERT INTO optical_workspace_settings(tenant_id) VALUES('A')")
        self.assertEqual(self.db.execute("SELECT enabled,auto_sync_enabled FROM optical_workspace_settings WHERE tenant_id='A'").fetchone(),(0,0))
    def test_receipt_no_rewrite(self):
        self.db.execute("INSERT INTO optical_sync_receipts(id,tenant_id,source_namespace,source_event_id,payload_digest) VALUES(?,?,?,?,?)",('r','A','src','ev','b'*64))
        self.reject(lambda:self.db.execute("UPDATE optical_sync_receipts SET staged_count=2 WHERE id='r'"))
        self.reject(lambda:self.db.execute("DELETE FROM optical_sync_receipts WHERE id='r'"))
if __name__=='__main__':unittest.main(verbosity=2)
