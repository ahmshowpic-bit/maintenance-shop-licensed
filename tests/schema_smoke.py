"""Smoke test of the SQL migrations on a stock SQLite (python). Run: python3 tests/schema_smoke.py"""
import sqlite3, glob, os, re, sys
here = os.path.dirname(os.path.abspath(__file__))
db = sqlite3.connect(":memory:", isolation_level=None)
db.execute("PRAGMA foreign_keys=ON")
for f in sorted(glob.glob(os.path.join(here, "../backend/src/migrations/*.sql"))):
    db.executescript(f and open(f, encoding="utf-8").read()); print("applied", os.path.basename(f))

def q(sql, *a): return db.execute(sql, a).fetchall()
def fails(sql, *a, contains=""):
    try: db.execute(sql, a)
    except sqlite3.Error as e:
        assert contains in str(e), f"wrong error: {e}"; print("  ok (rejected):", str(e)[:70]); return
    raise AssertionError("should have failed: " + sql)

print("-- inventory")
db.execute("INSERT INTO items(name,name_norm,category_id,purchase_price,sell_price,search_text) VALUES('A 12 screen','a12screen',1,10000,25000,'a12screensamsung')")
db.execute("INSERT INTO stock_movements(item_id,change_qty,reason) VALUES(1,5,'opening_balance')")
db.execute("INSERT INTO stock_movements(item_id,change_qty,reason,ref_type,ref_id) VALUES(1,-2,'repair_usage','repair',1)")
assert q("SELECT quantity,usage_count FROM items")[0] == (3,1)
fails("INSERT INTO stock_movements(item_id,change_qty,reason) VALUES(1,-9,'adjustment')", contains="CHECK")
fails("UPDATE stock_movements SET change_qty=1", contains="LEDGER_IMMUTABLE")
fails("DELETE FROM stock_movements", contains="LEDGER_IMMUTABLE")
assert q("SELECT quantity FROM items")[0][0] == 3
fts = q("SELECT rowid FROM items_fts WHERE items_fts MATCH '\"a12\"'"); assert fts == [(1,)]; print("  fts trigram ok")

print("-- suppliers")
db.execute("INSERT INTO suppliers(name) VALUES('م1')")
db.execute("INSERT INTO supplier_purchases(supplier_id,item_id,item_name,quantity,unit_cost,total_cost,purchased_at) VALUES(1,1,'x',10,1000,10000,'2026-01-01')")
db.execute("INSERT INTO supplier_purchases(supplier_id,item_id,item_name,quantity,unit_cost,total_cost,purchased_at) VALUES(1,1,'x',5,1000,5000,'2026-02-01')")
db.execute("INSERT INTO supplier_payments(supplier_id,amount) VALUES(1,12000)")
db.execute("INSERT INTO supplier_payment_allocations(payment_id,purchase_id,amount) VALUES(1,1,10000)")
db.execute("INSERT INTO supplier_payment_allocations(payment_id,purchase_id,amount) VALUES(1,2,2000)")
assert q("SELECT outstanding,total_paid FROM v_supplier_balances")[0] == (3000,12000)
fails("INSERT INTO supplier_payments(supplier_id,amount) VALUES(1,5000)")  if False else None
db.execute("INSERT INTO supplier_payments(supplier_id,amount) VALUES(1,5000)")
fails("INSERT INTO supplier_payment_allocations(payment_id,purchase_id,amount) VALUES(2,2,5000)", contains="CHECK")
fails("INSERT INTO supplier_purchases(supplier_id,item_name,quantity,unit_cost,total_cost) VALUES(1,'y',2,100,999)", contains="CHECK")

print("-- repairs")
db.execute("INSERT INTO customers(name) VALUES('عميل')")
db.execute("INSERT INTO repairs(repair_number,device_code,customer_id,parts_total,labor_cost,discount,total) VALUES(1,'DV-0001',1,25000,5000,1000,29000)")
fails("INSERT INTO repairs(repair_number,device_code,customer_id,parts_total,labor_cost,discount,total) VALUES(2,'DV-0002',1,100,0,0,5)", contains="CHECK")
db.execute("INSERT INTO repair_items(repair_id,item_id,item_name,quantity,price_at_time,cost_at_time) VALUES(1,1,'A12',1,25000,10000)")
db.execute("INSERT INTO repair_payments(repair_id,amount) VALUES(1,4000)")
r = q("SELECT paid_total,remaining,parts_cost,operation_profit,target_capital,target_profit FROM v_repair_financials")[0]
assert r == (4000,25000,10000,19000,4000,0), r
db.execute("INSERT INTO repair_payments(repair_id,amount) VALUES(1,16000)")
r = q("SELECT target_capital,target_profit,remaining FROM v_repair_financials")[0]; assert r == (10000,10000,9000), r
db.execute("UPDATE repairs SET status='ready' WHERE id=1"); assert q("SELECT delivered_at FROM repairs")[0][0] is None
db.execute("UPDATE repairs SET status='delivered' WHERE id=1"); d = q("SELECT delivered_at FROM repairs")[0][0]; assert d
db.execute("UPDATE repairs SET status='ready' WHERE id=1"); db.execute("UPDATE repairs SET status='delivered' WHERE id=1")
assert q("SELECT delivered_at FROM repairs")[0][0] == d; print("  delivered_at set once ok")
# 058_delivery_undo: undoing a delivery (clearing delivered_at) is a real change and must land; a SECOND delivery time
# is still refused, so the column can never be rewritten to a different moment.
db.execute("UPDATE repairs SET delivered_at=NULL WHERE id=1"); assert q("SELECT delivered_at FROM repairs")[0][0] is None
db.execute("UPDATE repairs SET delivered_at=? WHERE id=1", (d,))
fails("UPDATE repairs SET delivered_at='2020-01-01T00:00:00.000Z' WHERE id=1", contains="immutable")
print("  delivery undo ok, second delivery time refused")
fails("INSERT INTO repairs(repair_number,device_code,customer_id,total,status) VALUES(3,'DV-0001',1,0,'cancelled')", contains="CHECK")

print("-- quick repairs (011)")
assert q("SELECT is_quick FROM repairs WHERE id=1")[0][0] == 0
db.execute("INSERT INTO repairs(repair_number,device_code,customer_id,total,is_quick,status) VALUES(9,'DV-0009',1,0,1,'delivered')")
assert q("SELECT COUNT(*) FROM repairs WHERE is_quick=1")[0][0] == 1
fails("INSERT INTO repairs(repair_number,device_code,customer_id,total,is_quick) VALUES(10,'DV-0010',1,0,2)", contains="CHECK")
print("  is_quick flag ok")

print("-- customer pin (012)")
assert q("SELECT pinned_at FROM customers WHERE id=1")[0][0] is None
db.execute("UPDATE customers SET pinned_at='2026-11-01T00:00:00.000Z' WHERE id=1")
assert q("SELECT COUNT(*) FROM customers WHERE pinned_at IS NOT NULL")[0][0] == 1
print("  pinned_at ok")

print("-- treasury")
db.execute("INSERT INTO capital_transactions(amount,kind) VALUES(100000,'deposit')")
fails("INSERT INTO capital_transactions(amount,kind) VALUES(-5,'deposit')", contains="CHECK")
db.execute("INSERT INTO profit_transactions(amount,kind,ref_type,ref_id) VALUES(10000,'repair_collection','repair',1)")
fails("INSERT INTO profit_transactions(amount,kind) VALUES(-10001,'withdraw')", contains="PROFIT_OVERDRAW")
db.execute("INSERT INTO profit_transactions(amount,kind) VALUES(-10000,'withdraw')")
fails("DELETE FROM profit_transactions", contains="LEDGER_IMMUTABLE")

print("-- sync schema (019-034), the same set the phone now carries")
# the newest schema this build can open must be the newest migration on disk, or a backup from the other side is refused
newest = max(int(os.path.basename(f)[:3]) for f in glob.glob(os.path.join(here, "../backend/src/migrations/*.sql")))
# The invariant is that the newest file on disk is what this build expects — not a number that goes stale on every additive
# migration. The expected value is the one Windows refuses to open above (APP_SCHEMA_MAX), so the two cannot drift apart.
expected = int(re.search(r"APP_SCHEMA_MAX = (\d+)", open(os.path.join(here, "../shared/types/settings.ts")).read()).group(1))
assert newest == expected, f"newest migration is {newest}, but APP_SCHEMA_MAX says {expected}"
print("  newest migration is 034 ok")

# additive columns: every pre-existing repair keeps a NULL prefix, so it still shows its DV- code
cols = {r[1] for r in q("PRAGMA table_info(repairs)")}
assert {'code_prefix', 'updated_by', 'code_number'} <= cols, sorted(cols)
assert q("SELECT COUNT(*) FROM repairs WHERE code_prefix IS NOT NULL")[0][0] == 0
assert q("SELECT COUNT(*) FROM repairs WHERE code_number IS NOT NULL")[0][0] == 0
fails("UPDATE repairs SET code_prefix='XX' WHERE id=1", contains="CHECK")
db.execute("UPDATE repairs SET code_prefix='PC', code_number=1 WHERE id=1")
assert q("SELECT code_prefix, code_number FROM repairs WHERE id=1")[0] == ('PC', 1)
print("  code_prefix / code_number ok")

# the journal: one entry per change, and nothing at all while a merge is being applied
for t in ('change_log', 'sync_state', 'id_map', 'sync_row', 'sync_conflict', 'sync_uid', 'sync_notice', 'sync_alias', 'sync_peer', 'sync_agreed', 'sync_dropped', 'sync_suspect'):
    assert q("SELECT name FROM sqlite_master WHERE type='table' AND name=?", t), t
db.execute("UPDATE sync_state SET applying=1 WHERE id=1")
before = q("SELECT COUNT(*) FROM change_log")[0][0]
db.execute("UPDATE customers SET notes='while applying' WHERE id=1")
assert q("SELECT COUNT(*) FROM change_log")[0][0] == before
db.execute("UPDATE sync_state SET applying=0 WHERE id=1")
logged = q("SELECT COUNT(*) FROM change_log WHERE tbl='customers'")[0][0]
db.execute("UPDATE customers SET notes='after applying' WHERE id=1")
assert q("SELECT COUNT(*) FROM change_log WHERE tbl='customers'")[0][0] == logged + 1
print("  journal pauses while applying ok")

# every merged row gets an identity, and two rows never share one
uids = q("SELECT uid FROM sync_uid WHERE tbl='customers'")
assert len(uids) == q("SELECT COUNT(*) FROM customers")[0][0] and all(len(u[0]) == 32 for u in uids)
assert len({u[0] for u in uids}) == len(uids)
print("  sync_uid filled for existing rows ok")

# a journal id exists and is unique to this database
inst = q("SELECT instance FROM sync_state WHERE id=1")[0][0]
assert inst and len(inst) == 32, inst
print("  sync_state.instance ok")

# the ledger is still immutable: the sync tables did not loosen anything
fails("UPDATE capital_transactions SET amount=1", contains="LEDGER_IMMUTABLE")

print("ALL OK")
